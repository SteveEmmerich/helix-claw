import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Provider, ToolDefinition } from "@helix/ai";
import { Agent, defineTool } from "@helix/core";
import type { SkillLoader } from "@helix/core";
import { SessionManager } from "@helix/core";
import { createMemoryTools, parseHeartbeat } from "@helix/memory";
import type { LibrarianSkill, MemoryManager } from "@helix/memory";
import { LibrarianSkill as MemoryLibrarian } from "@helix/memory";
import type { SecurityConfig } from "@helix/security";
import { SqliteSessionStorage } from "@helix/storage-sqlite";
import type { SafetyLayer } from "@helixclaw/safety";
import type { Scheduler } from "@helixclaw/scheduler";
import type { AgentBridge, GatewayEvent, SessionSummary } from "./types.js";

interface BridgeConfig {
  readonly provider: Provider;
  readonly model: string;
  readonly tools?: readonly ToolDefinition[];
  readonly systemPrompt?: string;
  readonly maxTurns?: number;
  readonly researchAutonomous?: boolean;
  readonly researchChat?: boolean;
  readonly researchMaxTurns?: number;
  readonly sessionDbPath?: string;
  readonly sessionStorage?: SqliteSessionStorage;
  readonly safety?: SafetyLayer;
  readonly skillLoader?: SkillLoader;
  readonly memory?: MemoryManager;
  readonly librarian?: LibrarianSkill;
  readonly security?: SecurityConfig;
}

interface SessionRuntime {
  readonly agent: Agent;
  readonly abort: AbortController;
}

export interface QueuedMessage {
  readonly id: string;
  readonly content: string;
  readonly enqueuedAt: Date;
  readonly source: "websocket" | "rest" | "telegram" | "discord";
}

const QUEUE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS message_queue (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    content TEXT NOT NULL,
    source TEXT NOT NULL,
    enqueued_at INTEGER NOT NULL,
    status TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_queue_session ON message_queue(session_id, status);
  CREATE INDEX IF NOT EXISTS idx_queue_enqueued ON message_queue(enqueued_at);
`;

class MessageQueue {
  readonly #db: Database;
  readonly #queues: Map<string, QueuedMessage[]> = new Map();
  readonly #limit: number;

  constructor(dbPath: string, limit = 10) {
    const dir = dirname(dbPath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    this.#db = new Database(dbPath, { create: true });
    this.#db.exec(QUEUE_SCHEMA);
    this.#limit = limit;
    this.#load();
  }

  #load(): void {
    const rows = this.#db
      .query(
        "SELECT id, session_id, content, source, enqueued_at FROM message_queue WHERE status = 'queued' ORDER BY enqueued_at ASC"
      )
      .all() as Array<{
      id: string;
      session_id: string;
      content: string;
      source: QueuedMessage["source"];
      enqueued_at: number;
    }>;
    for (const row of rows) {
      const list = this.#queues.get(row.session_id) ?? [];
      list.push({
        id: row.id,
        content: row.content,
        source: row.source,
        enqueuedAt: new Date(row.enqueued_at),
      });
      this.#queues.set(row.session_id, list);
    }
  }

  size(sessionId: string): number {
    return this.#queues.get(sessionId)?.length ?? 0;
  }

  enqueue(
    sessionId: string,
    content: string,
    source: QueuedMessage["source"]
  ): { ok: true; position: number } | { ok: false; error: string } {
    const list = this.#queues.get(sessionId) ?? [];
    if (list.length >= this.#limit) return { ok: false, error: "Queue full" };
    const id = crypto.randomUUID();
    const enqueuedAt = Date.now();
    this.#db
      .query(
        "INSERT INTO message_queue (id, session_id, content, source, enqueued_at, status) VALUES (?, ?, ?, ?, ?, 'queued')"
      )
      .run(id, sessionId, content, source, enqueuedAt);
    list.push({ id, content, source, enqueuedAt: new Date(enqueuedAt) });
    this.#queues.set(sessionId, list);
    return { ok: true, position: list.length };
  }

  dequeue(sessionId: string): QueuedMessage | undefined {
    const list = this.#queues.get(sessionId);
    if (!list || list.length === 0) return undefined;
    const next = list.shift();
    if (!next) return undefined;
    this.#db.query("UPDATE message_queue SET status = 'processing' WHERE id = ?").run(next.id);
    this.#queues.set(sessionId, list);
    return next;
  }

  markDone(id: string, status: "done" | "failed"): void {
    this.#db.query("UPDATE message_queue SET status = ? WHERE id = ?").run(status, id);
  }

  clear(sessionId: string): void {
    this.#queues.delete(sessionId);
    this.#db.query("DELETE FROM message_queue WHERE session_id = ?").run(sessionId);
  }
}

interface EventQueue<T> {
  push(item: T): void;
  close(): void;
  iterable: AsyncIterable<T>;
}

function loadSoul(cwd: string): string | null {
  const paths = [join(cwd, "SOUL.md"), join(process.env.HOME ?? "", ".hlx", "SOUL.md")];
  for (const path of paths) {
    if (existsSync(path)) return readFileSync(path, "utf8");
  }
  return null;
}

function createQueue<T>(): EventQueue<T> {
  const queue: T[] = [];
  let closed = false;
  let resolve: ((value: IteratorResult<T>) => void) | null = null;

  const iterable: AsyncIterable<T> = {
    [Symbol.asyncIterator]() {
      return {
        next(): Promise<IteratorResult<T>> {
          if (queue.length > 0) {
            const value = queue.shift();
            if (value === undefined) {
              return Promise.resolve({ value: undefined as T, done: true });
            }
            return Promise.resolve({ value, done: false });
          }
          if (closed) return Promise.resolve({ value: undefined as T, done: true });
          return new Promise((res) => {
            resolve = res;
          });
        },
      };
    },
  };

  return {
    iterable,
    push(item: T) {
      if (closed) return;
      if (resolve) {
        const r = resolve;
        resolve = null;
        r({ value: item, done: false });
        return;
      }
      queue.push(item);
    },
    close() {
      closed = true;
      if (resolve) {
        const r = resolve;
        resolve = null;
        r({ value: undefined as T, done: true });
      }
    },
  };
}

export class HelixAgentBridge implements AgentBridge {
  #provider: Provider;
  #model: string;
  readonly #tools: readonly ToolDefinition[];
  #systemPrompt?: string;
  #maxTurns?: number;
  #researchAutonomous = true;
  #researchChat = false;
  #researchMaxTurns = 3;
  readonly #sessions: Map<string, SessionRuntime> = new Map();
  readonly #manager: SessionManager;
  readonly #storage: SqliteSessionStorage;
  readonly #queue: MessageQueue;
  readonly #runningSessions = new Map<string, number>();
  readonly #pendingSessions = new Set<string>();
  #broadcast?: (event: GatewayEvent) => void;
  readonly #safety?: SafetyLayer;
  readonly #skillLoader?: SkillLoader;
  readonly #memory?: MemoryManager;
  readonly #security?: SecurityConfig;
  #librarian?: LibrarianSkill;
  #sessionCache: SessionSummary[] = [];

  constructor(config: BridgeConfig) {
    const soul = loadSoul(process.cwd());
    const systemPrompt = soul
      ? `${soul}\n\n---\n\n${config.systemPrompt ?? ""}`.trim()
      : config.systemPrompt;

    this.#provider = config.provider;
    this.#model = config.model;
    this.#systemPrompt = systemPrompt;
    this.#maxTurns = config.maxTurns;
    this.#researchAutonomous = config.researchAutonomous ?? true;
    this.#researchChat = config.researchChat ?? false;
    this.#researchMaxTurns = config.researchMaxTurns ?? 3;
    this.#safety = config.safety;
    this.#skillLoader = config.skillLoader;
    this.#memory = config.memory;
    this.#security = config.security;
    const queueDbPath = config.sessionDbPath ?? `${process.env.HOME ?? ""}/.hlx/sessions.db`;
    this.#queue = new MessageQueue(queueDbPath, 10);
    this.#librarian =
      config.librarian ??
      (config.memory
        ? new MemoryLibrarian(config.memory, config.provider, config.model)
        : undefined);

    const readFileTool = defineTool({
      name: "read_file",
      description: "Read a file from the local filesystem.",
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Path to the file to read" },
        },
        required: ["path"],
      },
      execute: async ({ path }: { path: string }) => {
        const file = Bun.file(path);
        if (!(await file.exists())) return { error: "File not found" };
        return { content: await file.text() };
      },
    });

    const writeFileTool = defineTool({
      name: "write_file",
      description: "Write content to a file on the local filesystem.",
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Path to the file to write" },
          content: { type: "string", description: "Content to write" },
        },
        required: ["path", "content"],
      },
      execute: async ({ path, content }: { path: string; content: string }) => {
        await Bun.write(path, content);
        return { ok: true };
      },
    });

    const listDirectoryTool = defineTool({
      name: "list_directory",
      description: "List files in a directory on the local filesystem.",
      inputSchema: {
        type: "object",
        properties: {
          path: { type: "string", description: "Path to the directory" },
        },
        required: ["path"],
      },
      execute: async ({ path }: { path: string }) => {
        const entries: string[] = [];
        for await (const entry of Bun.readdir(path)) {
          entries.push(entry);
        }
        return { entries };
      },
    });

    const bashTool = defineTool({
      name: "bash",
      description: "Run a bash command and return stdout/stderr.",
      inputSchema: {
        type: "object",
        properties: {
          command: { type: "string", description: "Command to run" },
        },
        required: ["command"],
      },
      execute: async ({ command }: { command: string }, signal) => {
        const proc = Bun.spawn(["bash", "-c", command], {
          signal,
          stdout: "pipe",
          stderr: "pipe",
          cwd: process.cwd(),
        });
        const [stdout, stderr] = await Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
        ]);
        await proc.exited;
        return { stdout, stderr, exitCode: proc.exitCode };
      },
    });

    const memoryTools = this.#memory ? createMemoryTools(this.#memory) : [];
    if (memoryTools.length > 0) {
      console.log("[memory] Memory tools registered:", memoryTools.map((t) => t.name).join(", "));
    }

    const tools = [
      readFileTool,
      writeFileTool,
      listDirectoryTool,
      bashTool,
      ...memoryTools,
      ...(config.tools ?? []),
    ];

    const skillExecuteTool = defineTool({
      name: "skill_execute",
      description: "Execute a skill's script with the given input.",
      inputSchema: {
        type: "object",
        properties: {
          skillId: { type: "string", description: "The skill ID to execute" },
          scriptName: { type: "string", description: "Script filename in scripts/" },
          input: { type: "object", description: "Input to pass to the script" },
          capabilities: { type: "object", description: "Optional sandbox capabilities" },
        },
        required: ["skillId", "scriptName"],
      },
      execute: async ({
        skillId,
        scriptName,
        input,
        capabilities,
      }: {
        skillId: string;
        scriptName: string;
        input?: unknown;
        capabilities?: unknown;
      }) => {
        if (!this.#skillLoader?.execute) {
          return { error: "Skill loader not configured" };
        }
        const result = await this.#skillLoader.execute({
          skillId,
          script: scriptName,
          input: input ?? {},
          tools,
          capabilities,
        });
        return result;
      },
    });

    const fullTools = [skillExecuteTool, ...tools];
    this.#tools = this.#safety ? this.#safety.wrapAll(fullTools) : fullTools;

    this.#storage =
      config.sessionStorage ?? new SqliteSessionStorage({ path: config.sessionDbPath });
    this.#manager = new SessionManager(this.#storage);
  }

  sessions(): SessionSummary[] {
    return this.#sessionCache;
  }

  async approve(requestId: string, resolvedBy = "telegram"): Promise<void> {
    if (!this.#safety) return;
    await this.#safety.approve(requestId, resolvedBy);
  }

  async deny(requestId: string, resolvedBy = "telegram"): Promise<void> {
    if (!this.#safety) return;
    await this.#safety.deny(requestId, resolvedBy);
  }

  async listSessions(): Promise<SessionSummary[]> {
    return this.sessionsAsync();
  }

  async sessionsAsync(): Promise<SessionSummary[]> {
    const sessions = await this.#manager.list();
    const mapped = sessions.map((s) => ({
      id: s.id,
      title: s.title,
      updatedAt: s.updatedAt,
      messageCount: s.messageCount,
      totalCostUsd: s.totalCostUsd,
      totalTokens: s.totalTokens,
    }));
    this.#sessionCache = mapped;
    return mapped;
  }

  abort(sessionId: string): void {
    const runtime = this.#sessions.get(sessionId);
    if (!runtime) return;
    runtime.abort.abort();
    this.#sessions.delete(sessionId);
    this.#runningSessions.delete(sessionId);
    this.#queue.clear(sessionId);
  }

  setBroadcast(fn: (event: GatewayEvent) => void): void {
    this.#broadcast = fn;
  }

  queuedCount(sessionId: string): number {
    return this.#queue.size(sessionId);
  }

  runningSessions(): Array<{ id: string; startedAt: number }> {
    return Array.from(this.#runningSessions.entries()).map(([id, startedAt]) => ({
      id,
      startedAt,
    }));
  }

  memory(): MemoryManager | undefined {
    return this.#memory;
  }

  provider(): Provider {
    return this.#provider;
  }

  model(): string {
    return this.#model;
  }

  send(
    message: string,
    sessionId?: string,
    options?: {
      autonomous?: boolean;
      channel?: string;
      source?: "websocket" | "rest" | "telegram" | "discord";
    }
  ): AsyncIterable<GatewayEvent> {
    const queue = createQueue<GatewayEvent>();

    const run = async () => {
      const source = options?.source ?? "rest";
      let activeId: string | null = null;
      const pendingId = sessionId;
      if (pendingId) {
        if (this.#runningSessions.has(pendingId) || this.#pendingSessions.has(pendingId)) {
          const result = this.#queue.enqueue(pendingId, message, source);
          if (!result.ok) {
            queue.push({ type: "error", message: result.error, sessionId: pendingId });
            queue.close();
            return;
          }
          const queuedEvent = {
            type: "message_queued",
            sessionId: pendingId,
            position: result.position,
          } as GatewayEvent;
          queue.push(queuedEvent);
          this.#broadcast?.(queuedEvent);
          queue.close();
          return;
        }
        this.#pendingSessions.add(pendingId);
      }
      try {
        const { id } = await this.#getOrCreateAgent(sessionId);
        activeId = id;

        if (this.#runningSessions.has(id)) {
          const result = this.#queue.enqueue(id, message, source);
          if (!result.ok) {
            queue.push({ type: "error", message: result.error, sessionId: id });
            queue.close();
            return;
          }
          const queuedEvent = {
            type: "message_queued",
            sessionId: id,
            position: result.position,
          } as GatewayEvent;
          queue.push(queuedEvent);
          this.#broadcast?.(queuedEvent);
          queue.close();
          return;
        }

        if (pendingId) this.#pendingSessions.delete(pendingId);
        this.#runningSessions.set(id, Date.now());

        const runResult = await this.#runAgentMessage({
          message,
          sessionId: id,
          options,
          pushEvent: (event) => queue.push(event),
        });
        if (!runResult.ok) {
          queue.push({ type: "error", message: runResult.error, sessionId: id });
        }
      } catch (e) {
        const error = e instanceof Error ? e.message : String(e);
        queue.push({ type: "error", message: error, sessionId });
      } finally {
        if (activeId) {
          this.#runningSessions.delete(activeId);
          this.#pendingSessions.delete(activeId);
          await this.#processQueue(activeId, options?.channel);
        }
        queue.close();
      }
    };

    run().catch(() => {});

    return queue.iterable;
  }

  async #runAgentMessage(args: {
    message: string;
    sessionId: string;
    options?: { autonomous?: boolean; channel?: string };
    pushEvent: (event: GatewayEvent) => void;
  }): Promise<{ ok: true } | { ok: false; error: string }> {
    const startedAt = Date.now();
    const { agent, abort } = await this.#getOrCreateAgent(args.sessionId);
    const result = await agent.run({
      input: args.message,
      signal: abort.signal,
      autonomous: args.options?.autonomous,
      researchPhase: args.options?.autonomous ? this.#researchAutonomous : this.#researchChat,
      researchMaxTurns: this.#researchMaxTurns,
      sessionId: args.sessionId,
      channel: args.options?.channel,
      onEvent: async (event) => {
        if (event.type === "stream_event") {
          if (event.event.type === "text_delta") {
            args.pushEvent({
              type: "text_delta",
              delta: event.event.delta,
              sessionId: args.sessionId,
            });
          }
          return;
        }
        if (event.type === "tool_call") {
          args.pushEvent({
            type: "tool_call",
            name: event.name,
            input: event.input,
            sessionId: args.sessionId,
          });
          return;
        }
        if (event.type === "tool_result") {
          args.pushEvent({
            type: "tool_result",
            name: event.name,
            output: event.output,
            isError: event.isError,
            sessionId: args.sessionId,
          });
        }
      },
    });

    if (!result.ok) {
      return { ok: false, error: result.error.message };
    }

    await this.#manager.syncFromAgent(result.value.state);
    if (this.#librarian && result.value.state.messages.length > 3) {
      this.#librarian
        .processSession(args.sessionId, result.value.state.messages)
        .catch((e) => console.error("[memory] Librarian failed:", e));
    }
    args.pushEvent({
      type: "done",
      finalMessage: result.value.finalMessage,
      costUsd: result.value.state.totalCostUsd,
      turns: result.value.state.turns,
      totalTokens: result.value.state.totalTokens,
      durationMs: Date.now() - startedAt,
      sessionId: args.sessionId,
    });
    return { ok: true };
  }

  async #processQueue(sessionId: string, channel?: string): Promise<void> {
    let next = this.#queue.dequeue(sessionId);
    while (next) {
      const remaining = this.#queue.size(sessionId);
      this.#broadcast?.({
        type: "queue_processing",
        sessionId,
        remaining,
      });

      this.#runningSessions.set(sessionId, Date.now());
      const result = await this.#runAgentMessage({
        message: next.content,
        sessionId,
        options: { autonomous: false, channel },
        pushEvent: (event) => this.#broadcast?.(event),
      });
      this.#runningSessions.delete(sessionId);
      this.#queue.markDone(next.id, result.ok ? "done" : "failed");
      next = this.#queue.dequeue(sessionId);
    }
  }

  async deleteSession(id: string): Promise<void> {
    await this.#storage.delete(id);
    this.#sessions.delete(id);
  }

  async getSession(id: string) {
    return this.#storage.load(id);
  }

  async getConfig(): Promise<Record<string, unknown>> {
    return {
      provider: this.#provider.id,
      model: this.#model,
      systemPrompt: this.#systemPrompt,
      maxTurns: this.#maxTurns,
      researchAutonomous: this.#researchAutonomous,
      researchChat: this.#researchChat,
      researchMaxTurns: this.#researchMaxTurns,
    };
  }

  updateConfig(config: {
    provider: Provider;
    model: string;
    systemPrompt?: string;
    maxTurns?: number;
    researchAutonomous?: boolean;
    researchChat?: boolean;
    researchMaxTurns?: number;
  }) {
    this.#provider = config.provider;
    this.#model = config.model;
    this.#systemPrompt = config.systemPrompt;
    this.#maxTurns = config.maxTurns;
    this.#researchAutonomous = config.researchAutonomous ?? this.#researchAutonomous;
    this.#researchChat = config.researchChat ?? this.#researchChat;
    this.#researchMaxTurns = config.researchMaxTurns ?? this.#researchMaxTurns;
    if (this.#memory) {
      this.#librarian = new MemoryLibrarian(this.#memory, config.provider, config.model);
    }
  }

  async #getOrCreateAgent(
    sessionId?: string
  ): Promise<{ agent: Agent; id: string; abort: AbortController }> {
    if (sessionId) {
      const existing = this.#sessions.get(sessionId);
      if (existing) return { agent: existing.agent, id: sessionId, abort: existing.abort };

      const loaded = await this.#manager.load(sessionId);
      if (!loaded) {
        await this.#manager.create({ id: sessionId });
      }
      const agent = new Agent({
        provider: this.#provider,
        model: this.#model,
        systemPrompt: loaded?.messages.some((m) => m.role === "system")
          ? undefined
          : this.#systemPrompt,
        tools: this.#tools,
        maxTurns: this.#maxTurns,
        skillLoader: this.#skillLoader,
        memory: this.#memory,
        security: this.#security,
      });
      if (loaded?.messages) agent.inject(loaded.messages);
      const abort = new AbortController();
      this.#sessions.set(sessionId, { agent, abort });
      return { agent, id: sessionId, abort };
    }

    const created = await this.#manager.create({});
    const agent = new Agent({
      provider: this.#provider,
      model: this.#model,
      systemPrompt: this.#systemPrompt,
      tools: this.#tools,
      maxTurns: this.#maxTurns,
      skillLoader: this.#skillLoader,
      memory: this.#memory,
      security: this.#security,
    });
    const abort = new AbortController();
    this.#sessions.set(created.metadata.id, { agent, abort });
    return { agent, id: created.metadata.id, abort };
  }
}

export async function loadHeartbeat(scheduler: Scheduler, _bridge: AgentBridge): Promise<void> {
  const paths = [join(process.cwd(), "HEARTBEAT.md"), join(homedir(), ".hlx", "HEARTBEAT.md")];
  for (const path of paths) {
    if (!existsSync(path)) continue;
    const content = readFileSync(path, "utf8");
    const schedules = parseHeartbeat(content);
    schedules.forEach((schedule, index) => {
      scheduler.addRule({
        id: `heartbeat-${index}`,
        description: schedule.description,
        interval: schedule.interval,
        cron: schedule.cron,
        prompt: schedule.prompt,
      });
      console.log(`[heartbeat] Registered: ${schedule.description}`);
    });
    console.log(`[heartbeat] Loaded ${schedules.length} schedules from ${path}`);
    return;
  }
}
