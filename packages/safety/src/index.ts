import { Database } from "bun:sqlite";
import { readFileSync, statSync } from "node:fs";
import type { ToolDefinition } from "@helix/ai";
import { createPatch } from "diff";

export type ApprovalCategory = "DATA_MUTATION" | "SIDE_EFFECT" | "SKILL_DECLARED";

export interface ApprovalDryRun {
  readonly summary: string;
  readonly details?: string;
  readonly preview?: string;
  readonly isReversible: boolean;
}

export interface ApprovalRequest {
  readonly id: string;
  readonly category: ApprovalCategory;
  readonly toolName: string;
  readonly input: unknown;
  readonly dryRun: ApprovalDryRun;
  readonly status: "pending" | "approved" | "denied" | "timeout";
  readonly createdAt: number;
  readonly resolvedAt?: number;
  readonly resolvedBy?: string;
}

export interface SafetyNotifier {
  readonly id: string;
  notify(request: ApprovalRequest): Promise<void>;
}

export interface SafetyConfig {
  readonly dbPath?: string;
  readonly timeoutMs?: number;
  readonly readOnlyTools?: readonly string[];
  readonly requiresApproval?: (tool: ToolDefinition) => ApprovalCategory | undefined;
  readonly onDeny?: (request: ApprovalRequest) => void;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS approvals (
    id TEXT PRIMARY KEY,
    category TEXT NOT NULL,
    tool_name TEXT NOT NULL,
    input_json TEXT NOT NULL,
    dry_run TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    resolved_at INTEGER,
    resolved_by TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_approvals_status ON approvals(status);
  CREATE INDEX IF NOT EXISTS idx_approvals_created ON approvals(created_at DESC);
`;

function defaultReadOnlyTools(): Set<string> {
  return new Set(["read_file", "list_dir", "web_search", "web_fetch", "recall", "get", "search"]);
}

function matchCategoryByName(name: string): ApprovalCategory | undefined {
  const lower = name.toLowerCase();
  const dataMutation = ["delete", "write", "db_write", "db_delete", "rm"];
  const sideEffect = [
    "send",
    "http_post",
    "http_put",
    "http_delete",
    "payment",
    "post",
    "put",
    "delete",
  ];

  if (dataMutation.some((token) => lower.includes(token))) return "DATA_MUTATION";
  if (sideEffect.some((token) => lower.includes(token))) return "SIDE_EFFECT";
  return undefined;
}

function nowMs(): number {
  return Date.now();
}

export class SafetyLayer {
  readonly #db: Database.Database;
  readonly #timeoutMs: number;
  readonly #readOnly: Set<string>;
  readonly #requiresApproval?: (tool: ToolDefinition) => ApprovalCategory | undefined;
  readonly #notifiers: SafetyNotifier[] = [];
  readonly #skillRules: Map<string, Set<string>> = new Map();
  readonly #pending = new Map<
    string,
    { resolve: (value: "approved" | "denied" | "timeout") => void }
  >();
  readonly #preResolved = new Map<string, "approved" | "denied">();
  readonly #onDeny?: (request: ApprovalRequest) => void;

  constructor(config: SafetyConfig = {}) {
    const dbPath = config.dbPath ?? `${process.env.HOME ?? ""}/.hlxclaw/approvals.db`;
    this.#db = new Database(dbPath, { create: true });
    this.#db.exec(SCHEMA);
    this.#timeoutMs = config.timeoutMs ?? 5 * 60_000;
    this.#readOnly = new Set(config.readOnlyTools ?? Array.from(defaultReadOnlyTools()));
    this.#requiresApproval = config.requiresApproval;
    this.#onDeny = config.onDeny;
  }

  addNotifier(notifier: SafetyNotifier): void {
    this.#notifiers.push(notifier);
  }

  addSkillRules(skillId: string, toolName: string): void {
    const existing = this.#skillRules.get(skillId) ?? new Set<string>();
    existing.add(toolName);
    this.#skillRules.set(skillId, existing);
  }

  wrap<TInput, TOutput>(tool: ToolDefinition<TInput, TOutput>): ToolDefinition<TInput, TOutput> {
    if (this.#isReadOnly(tool)) return tool;

    return {
      ...tool,
      execute: async (input, signal) => {
        const category = this.#categoryFor(tool);
        if (!category) return tool.execute(input, signal);

        const request = this.#createRequest(category, tool.name, input);
        await this.#notify(request);

        const decision = await this.#waitForDecision(request.id);
        if (decision === "timeout") {
          this.#markResolved(request.id, "timeout", "system");
          throw new Error("Approval timed out");
        }
        if (decision === "denied") {
          this.#markResolved(request.id, "denied", "system");
          this.#onDeny?.(this.#loadRequest(request.id));
          throw new Error("Approval denied");
        }

        this.#markResolved(request.id, "approved", "system");
        return tool.execute(input, signal);
      },
    };
  }

  wrapAll(tools: readonly ToolDefinition[]): ToolDefinition[] {
    return tools.map((t) => this.wrap(t));
  }

  async approve(requestId: string, resolvedBy: string): Promise<void> {
    this.#markResolved(requestId, "approved", resolvedBy);
    const pending = this.#pending.get(requestId);
    pending?.resolve("approved");
    if (pending) this.#pending.delete(requestId);
    else this.#preResolved.set(requestId, "approved");
  }

  async deny(requestId: string, resolvedBy: string): Promise<void> {
    this.#markResolved(requestId, "denied", resolvedBy);
    const pending = this.#pending.get(requestId);
    pending?.resolve("denied");
    if (pending) this.#pending.delete(requestId);
    else this.#preResolved.set(requestId, "denied");
  }

  pending(): ApprovalRequest[] {
    const rows = this.#db
      .query("SELECT * FROM approvals WHERE status = 'pending' ORDER BY created_at DESC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.#rowToRequest(r));
  }

  history(limit = 50): ApprovalRequest[] {
    const rows = this.#db
      .query("SELECT * FROM approvals ORDER BY created_at DESC LIMIT ?")
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.#rowToRequest(r));
  }

  #isReadOnly(tool: ToolDefinition): boolean {
    return this.#readOnly.has(tool.name);
  }

  #categoryFor(tool: ToolDefinition): ApprovalCategory | undefined {
    if (this.#requiresApproval) return this.#requiresApproval(tool);
    if ((tool as { requiresApproval?: boolean }).requiresApproval) return "SKILL_DECLARED";
    for (const tools of this.#skillRules.values()) {
      if (tools.has(tool.name)) return "SKILL_DECLARED";
    }
    return matchCategoryByName(tool.name);
  }

  #createRequest(category: ApprovalCategory, toolName: string, input: unknown): ApprovalRequest {
    const id = crypto.randomUUID();
    const request: ApprovalRequest = {
      id,
      category,
      toolName,
      input,
      dryRun: this.#dryRun(toolName, input),
      status: "pending",
      createdAt: nowMs(),
    };

    this.#db
      .query(
        "INSERT INTO approvals (id, category, tool_name, input_json, dry_run, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      )
      .run(
        request.id,
        request.category,
        request.toolName,
        JSON.stringify(request.input),
        JSON.stringify(request.dryRun),
        request.status,
        request.createdAt
      );

    return request;
  }

  #dryRun(toolName: string, input: unknown): ApprovalDryRun {
    const name = toolName.toLowerCase();
    const payload = input as Record<string, unknown> | null;

    if (name.includes("write_file") || name.includes("writefile")) {
      return this.#dryRunWriteFile(payload);
    }
    if (name.includes("delete_file") || name === "rm" || name.includes("rm ")) {
      return this.#dryRunDeleteFile(payload);
    }
    if (
      name.includes("http_post") ||
      name.includes("http_put") ||
      name.includes("http_delete") ||
      name.includes("http_get")
    ) {
      return this.#dryRunHttp(name, payload);
    }
    if (
      name.includes("send_email") ||
      name.includes("send_message") ||
      name.includes("notify") ||
      name.includes("slack")
    ) {
      return this.#dryRunMessage(payload);
    }
    if (
      name.includes("db_write") ||
      name.includes("db_delete") ||
      name.includes("insert") ||
      name.includes("update") ||
      name.includes("delete")
    ) {
      return this.#dryRunDataMutation(payload);
    }

    return {
      summary: `Would run ${toolName}`,
      details: `Input: ${JSON.stringify(input)}`,
      isReversible: false,
    };
  }

  async #notify(request: ApprovalRequest): Promise<void> {
    for (const notifier of this.#notifiers) {
      await notifier.notify(request);
    }
  }

  #waitForDecision(requestId: string): Promise<"approved" | "denied" | "timeout"> {
    return new Promise((resolve) => {
      const pre = this.#preResolved.get(requestId);
      if (pre) {
        this.#preResolved.delete(requestId);
        resolve(pre);
        return;
      }
      const timer = setTimeout(() => {
        this.#pending.delete(requestId);
        resolve("timeout");
      }, this.#timeoutMs);

      this.#pending.set(requestId, {
        resolve: (decision) => {
          clearTimeout(timer);
          resolve(decision);
        },
      });
    });
  }

  #markResolved(requestId: string, status: ApprovalRequest["status"], resolvedBy: string): void {
    this.#db
      .query("UPDATE approvals SET status = ?, resolved_at = ?, resolved_by = ? WHERE id = ?")
      .run(status, nowMs(), resolvedBy, requestId);
  }

  #rowToRequest(row: Record<string, unknown>): ApprovalRequest {
    let dryRun: ApprovalDryRun = { summary: "Dry run unavailable", isReversible: false };
    try {
      dryRun = JSON.parse(String(row.dry_run ?? "{}")) as ApprovalDryRun;
    } catch {
      dryRun = { summary: String(row.dry_run ?? "Dry run unavailable"), isReversible: false };
    }
    return {
      id: String(row.id),
      category: row.category as ApprovalCategory,
      toolName: String(row.tool_name),
      input: JSON.parse(String(row.input_json ?? "{}")),
      dryRun,
      status: row.status as ApprovalRequest["status"],
      createdAt: Number(row.created_at),
      resolvedAt: row.resolved_at ? Number(row.resolved_at) : undefined,
      resolvedBy: row.resolved_by ? String(row.resolved_by) : undefined,
    };
  }

  #loadRequest(id: string): ApprovalRequest {
    const row = this.#db.query("SELECT * FROM approvals WHERE id = ?").get(id) as Record<
      string,
      unknown
    >;
    return this.#rowToRequest(row);
  }

  #dryRunWriteFile(input: Record<string, unknown> | null): ApprovalDryRun {
    const path = typeof input?.path === "string" ? input.path : "unknown";
    const content = typeof input?.content === "string" ? input.content : "";
    const lines = content ? content.split("\n").length : 0;

    let existing = "";
    try {
      existing = readFileSync(path, "utf-8");
    } catch {
      existing = "";
    }

    if (!existing) {
      return {
        summary: `Would write ${lines} lines to ${path}`,
        details: "File does not exist yet. This would create a new file.",
        preview: content.slice(0, 800),
        isReversible: true,
      };
    }

    const diff = createPatch(path, existing, content, "before", "after");
    return {
      summary: `Would overwrite ${path} with ${lines} lines`,
      details: "Detected changes (unified diff):",
      preview: diff.split("\n").slice(0, 2000).join("\n"),
      isReversible: true,
    };
  }

  #dryRunDeleteFile(input: Record<string, unknown> | null): ApprovalDryRun {
    const path = typeof input?.path === "string" ? input.path : "unknown";
    try {
      const stat = statSync(path);
      const size = stat.size;
      return {
        summary: `Would delete ${path}`,
        details: `File size: ${size} bytes`,
        isReversible: false,
      };
    } catch {
      return {
        summary: `Would delete ${path}`,
        details: "File not found or inaccessible.",
        isReversible: false,
      };
    }
  }

  #dryRunHttp(name: string, input: Record<string, unknown> | null): ApprovalDryRun {
    const method = name.includes("http_post")
      ? "POST"
      : name.includes("http_put")
        ? "PUT"
        : name.includes("http_delete")
          ? "DELETE"
          : "GET";
    const url = typeof input?.url === "string" ? input.url : "unknown";
    const headers = input?.headers ? JSON.stringify(input.headers) : "{}";
    const body = input?.body ? JSON.stringify(input.body) : "";
    return {
      summary: `Would send ${method} ${url}`,
      details: `Headers: ${headers}`,
      preview: body.slice(0, 800),
      isReversible: false,
    };
  }

  #dryRunMessage(input: Record<string, unknown> | null): ApprovalDryRun {
    const to = String(input?.to ?? input?.recipient ?? "unknown");
    const content = String(input?.message ?? input?.content ?? "");
    return {
      summary: `Would send message to ${to}`,
      details: "Message preview:",
      preview: content.slice(0, 800),
      isReversible: false,
    };
  }

  #dryRunDataMutation(input: Record<string, unknown> | null): ApprovalDryRun {
    const records = Array.isArray(input?.records) ? input?.records : [];
    const count = records.length;
    const preview = count > 0 ? JSON.stringify(records.slice(0, 3), null, 2) : undefined;
    return {
      summary: `Would mutate ${count || "unknown"} records`,
      details: count ? "Showing up to 3 records preview." : "No record preview available.",
      preview,
      isReversible: false,
    };
  }
}

export class LogNotifier implements SafetyNotifier {
  readonly id: string;

  constructor(id = "log") {
    this.id = id;
  }

  async notify(request: ApprovalRequest): Promise<void> {
    console.log(`[helixclaw] approval requested (${request.id})`, request);
  }
}

export { WebhookNotifier } from "./notifiers/webhook.js";
