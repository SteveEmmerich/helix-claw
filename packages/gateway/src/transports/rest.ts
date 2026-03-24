import { rm } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SessionMetadata, SessionStorage } from "@helix/core";
import type { MemoryManager } from "@helix/memory";
import type { AllowlistManager, CredentialVault, DLP } from "@helix/security";
import type { SkillSummary } from "@helix/skills";
import type { SafetyLayer } from "@helixclaw/safety";
import type { Scheduler } from "@helixclaw/scheduler";
import type { Context, Hono } from "hono";
import type { HelixConfig } from "../config.js";
import type { SelfRepair } from "../self-repair.js";
import type { AgentBridge, GatewayEvent } from "../types.js";
import type { Transport } from "./base.js";

interface SkillService {
  discover(): Promise<SkillSummary[]>;
  audit(): Promise<SkillSummary[]>;
  install(
    source: string,
    opts: { tier?: string; force?: boolean }
  ): Promise<{
    ok: boolean;
    result?: unknown;
    error?: string | null;
  }>;
  remove(id: string): Promise<void>;
}

interface RestTransportDeps {
  readonly app: Hono;
  readonly bridge: AgentBridge & {
    sessionsAsync?: () => Promise<ReturnType<AgentBridge["sessions"]>>;
    listSessions?: () => Promise<ReturnType<AgentBridge["sessions"]>>;
    deleteSession?: (id: string) => Promise<void>;
  };
  readonly sessionStorage?: SessionStorage;
  readonly scheduler?: Scheduler;
  readonly safety?: SafetyLayer;
  readonly memory?: MemoryManager;
  readonly selfRepair?: SelfRepair;
  readonly tunnel?: {
    status(): "connected" | "connecting" | "disconnected";
    url(): string | null;
    provider(): string | null;
  };
  readonly security?: { vault: CredentialVault; dlp: DLP; allowlist: AllowlistManager };
  readonly skillService?: SkillService;
  readonly configManager?: {
    load(): Promise<HelixConfig>;
    save(config: HelixConfig): Promise<void>;
  };
  readonly listModels?: (config: HelixConfig) => Promise<Array<Record<string, unknown>>>;
  readonly ollamaStatus?: (config: HelixConfig) => Promise<"connected" | "disconnected">;
  readonly pullModel?: (model: string, config: HelixConfig) => Promise<ReadableStream<Uint8Array>>;
  readonly broadcast?: (event: GatewayEvent) => void;
}

function shouldBroadcast(event: GatewayEvent): boolean {
  return !["text_delta", "done", "error"].includes(event.type);
}

function streamNdjson(
  iterable: AsyncIterable<GatewayEvent>,
  broadcast?: (event: GatewayEvent) => void
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      (async () => {
        try {
          for await (const event of iterable) {
            if (broadcast && shouldBroadcast(event)) {
              broadcast(event);
            }
            controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
          }
        } catch (e) {
          const message = e instanceof Error ? e.message : String(e);
          controller.enqueue(encoder.encode(`${JSON.stringify({ type: "error", message })}\n`));
        } finally {
          controller.close();
        }
      })().catch((e) => {
        console.error("[gateway] NDJSON stream error:", e);
      });
    },
  });
}

export class RestTransport implements Transport {
  readonly id = "rest";
  readonly #deps: RestTransportDeps;
  readonly #startedAt = Date.now();
  #registered = false;
  #active = false;

  constructor(deps: RestTransportDeps) {
    this.#deps = deps;
  }

  async start(_bridge: AgentBridge): Promise<void> {
    if (!this.#registered) {
      this.#registerRoutes();
      this.#registered = true;
    }
    this.#active = true;
  }

  async stop(): Promise<void> {
    this.#active = false;
  }

  #registerRoutes(): void {
    const app = this.#deps.app;

    const guard = async (c: Context) => {
      if (!this.#active) {
        return c.json({ ok: false, error: "transport stopped" }, 503);
      }
      return null;
    };

    const jsonWithBigInt = (data: unknown) =>
      JSON.stringify(data, (_, value) => (typeof value === "bigint" ? Number(value) : value));
    const memoryJson = (data: unknown) =>
      new Response(jsonWithBigInt(data), { headers: { "Content-Type": "application/json" } });
    const toIso = (value: number | bigint | null | undefined) =>
      value === null || value === undefined ? null : new Date(Number(value)).toISOString();
    const mapFact = (fact: {
      createdAt: number | bigint;
      updatedAt: number | bigint;
      lastAccessed?: number | bigint | null;
    }) => ({
      ...fact,
      createdAt: toIso(fact.createdAt),
      updatedAt: toIso(fact.updatedAt),
      lastAccessed: toIso(fact.lastAccessed ?? null),
    });
    const mapEpisode = (episode: { createdAt: number | bigint }) => ({
      ...episode,
      createdAt: toIso(episode.createdAt),
    });
    const mapProcedure = (procedure: {
      createdAt: number | bigint;
      updatedAt: number | bigint;
    }) => ({
      ...procedure,
      createdAt: toIso(procedure.createdAt),
      updatedAt: toIso(procedure.updatedAt),
    });
    const mapSearch = (result: { createdAt?: number | bigint | null }) => ({
      ...result,
      createdAt: toIso(result.createdAt ?? null),
    });

    app.post("/api/message", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const body = await c.req.json().catch(() => ({}));
      const message = typeof body?.message === "string" ? body.message : "";
      const sessionId = typeof body?.sessionId === "string" ? body.sessionId : undefined;
      const stream = streamNdjson(
        this.#deps.bridge.send(message, sessionId, {
          channel: "dashboard",
          source: "rest",
        }),
        this.#deps.broadcast
      );
      return new Response(stream, { headers: { "Content-Type": "application/x-ndjson" } });
    });

    app.get("/api/sessions", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const q = c.req.query("q");
      if (q && this.#deps.sessionStorage) {
        const search = (
          this.#deps.sessionStorage as {
            searchMessages?: (
              query: string,
              limit?: number
            ) => Array<{
              sessionId: string;
              snippet: string;
            }>;
          }
        ).searchMessages;
        if (search) {
          const matches = search(q, 20);
          const sessions = (
            await Promise.all(
              matches.map(async (match) => {
                const loaded = await this.#deps.sessionStorage?.load(match.sessionId);
                if (!loaded) return null;
                const meta = loaded.metadata;
                return {
                  id: meta.id,
                  title: meta.title,
                  updatedAt: meta.updatedAt,
                  messageCount: meta.messageCount,
                  totalCostUsd: meta.totalCostUsd,
                  totalTokens: meta.totalTokens,
                  excerpt: match.snippet,
                };
              })
            )
          ).filter(Boolean);
          return c.json({ sessions });
        }
      }

      if (this.#deps.sessionStorage) {
        const sessions = await this.#deps.sessionStorage.list();
        const summaries = sessions.map((s: SessionMetadata) => ({
          id: s.id,
          title: s.title,
          updatedAt: s.updatedAt,
          messageCount: s.messageCount,
          totalCostUsd: s.totalCostUsd,
          totalTokens: s.totalTokens,
        }));
        return c.json({ sessions: summaries });
      }

      const sessions = this.#deps.bridge.listSessions
        ? await this.#deps.bridge.listSessions()
        : this.#deps.bridge.sessionsAsync
          ? await this.#deps.bridge.sessionsAsync()
          : this.#deps.bridge.sessions();
      return c.json({ sessions });
    });

    app.get("/api/sessions/:id", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const id = c.req.param("id");
      if (!this.#deps.sessionStorage) return c.json({ ok: false }, 404);
      const session = await this.#deps.sessionStorage.load(id);
      if (!session) return c.json({ ok: false }, 404);
      const queuedMessages = this.#deps.bridge.queuedCount ? this.#deps.bridge.queuedCount(id) : 0;
      return c.json({ session: { ...session, queuedMessages } });
    });

    app.put("/api/sessions/:id", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const id = c.req.param("id");
      if (!this.#deps.sessionStorage) return c.json({ ok: false }, 404);
      const body = await c.req.json().catch(() => ({}));
      const title = typeof body?.title === "string" ? body.title : undefined;
      if (!title) return c.json({ ok: false, error: "title required" }, 400);
      const session = await this.#deps.sessionStorage.load(id);
      if (!session) return c.json({ ok: false }, 404);
      const updated = {
        ...session,
        metadata: {
          ...session.metadata,
          title,
          updatedAt: Date.now(),
        },
      };
      await this.#deps.sessionStorage.save(updated);
      return c.json({ ok: true });
    });

    app.delete("/api/sessions/:id", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const id = c.req.param("id");
      if (this.#deps.sessionStorage) await this.#deps.sessionStorage.delete(id);
      else if (this.#deps.bridge.deleteSession) await this.#deps.bridge.deleteSession(id);
      return c.json({ ok: true });
    });

    app.get("/api/health", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const scheduler = this.#deps.scheduler;
      const safety = this.#deps.safety;
      return c.json({
        ok: true,
        uptime: process.uptime(),
        activeSessions: this.#deps.bridge.sessions().length,
        activeApprovals: safety ? safety.pending().length : 0,
        schedulerRunning: scheduler ? scheduler.isRunning() : false,
        lastTickAt: scheduler ? scheduler.lastTickAt() : null,
        version: "0.1.0",
      });
    });

    app.get("/api/approvals", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const safety = this.#deps.safety;
      return c.json({
        approvals: safety ? safety.pending() : [],
        history: safety ? safety.history(100) : [],
      });
    });

    app.post("/api/approvals/:id/approve", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const id = c.req.param("id");
      const body = await c.req.json().catch(() => ({}));
      const resolvedBy = typeof body?.resolvedBy === "string" ? body.resolvedBy : "api";
      if (this.#deps.safety) await this.#deps.safety.approve(id, resolvedBy);
      this.#deps.broadcast?.({ type: "approval_resolved", id, status: "approved" });
      return c.json({ ok: true });
    });

    app.post("/api/approvals/:id/deny", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const id = c.req.param("id");
      const body = await c.req.json().catch(() => ({}));
      const resolvedBy = typeof body?.resolvedBy === "string" ? body.resolvedBy : "api";
      if (this.#deps.safety) await this.#deps.safety.deny(id, resolvedBy);
      this.#deps.broadcast?.({ type: "approval_resolved", id, status: "denied" });
      return c.json({ ok: true });
    });

    app.get("/api/vault", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const vault = this.#deps.security?.vault;
      return c.json({ entries: vault ? vault.list() : [] });
    });

    app.post("/api/vault", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const vault = this.#deps.security?.vault;
      if (!vault) return c.json({ ok: false, error: "vault unavailable" }, 503);
      const body = await c.req.json().catch(() => ({}));
      const name = typeof body?.name === "string" ? body.name : null;
      const value = typeof body?.value === "string" ? body.value : null;
      if (!name || !value) return c.json({ ok: false, error: "name and value required" }, 400);
      const result = await vault.store(name, value, {
        type: typeof body?.type === "string" ? body.type : undefined,
        description: typeof body?.description === "string" ? body.description : undefined,
        tags: Array.isArray(body?.tags) ? body.tags.map(String) : undefined,
        allowedTools: Array.isArray(body?.allowedTools) ? body.allowedTools.map(String) : undefined,
      });
      if (!result.ok) return c.json({ ok: false, error: result.error.message }, 400);
      return c.json({ ok: true, id: result.value });
    });

    app.delete("/api/vault/:name", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const vault = this.#deps.security?.vault;
      if (!vault) return c.json({ ok: false, error: "vault unavailable" }, 503);
      const name = c.req.param("name");
      const result = await vault.delete(name);
      if (!result.ok) return c.json({ ok: false, error: result.error.message }, 400);
      return c.json({ ok: true });
    });

    app.post("/api/vault/:name/rotate", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const vault = this.#deps.security?.vault;
      if (!vault) return c.json({ ok: false, error: "vault unavailable" }, 503);
      const name = c.req.param("name");
      const body = await c.req.json().catch(() => ({}));
      const value = typeof body?.value === "string" ? body.value : null;
      if (!value) return c.json({ ok: false, error: "value required" }, 400);
      const result = await vault.rotate(name, value);
      if (!result.ok) return c.json({ ok: false, error: result.error.message }, 400);
      return c.json({ ok: true });
    });

    app.get("/api/vault/audit", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const vault = this.#deps.security?.vault;
      return c.json({ audit: vault ? vault.audit(100) : [] });
    });

    app.get("/api/security/leaks", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const dlp = this.#deps.security?.dlp;
      return c.json({ leaks: dlp ? dlp.pending() : [] });
    });

    app.post("/api/security/leaks/:id/approve-redacted", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const dlp = this.#deps.security?.dlp;
      const id = c.req.param("id");
      dlp?.approveRedacted(id);
      this.#deps.broadcast?.({ type: "leak_resolved", id, status: "approved_redacted" });
      return c.json({ ok: true });
    });

    app.post("/api/security/leaks/:id/approve-original", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const dlp = this.#deps.security?.dlp;
      const id = c.req.param("id");
      dlp?.approveOriginal(id);
      this.#deps.broadcast?.({ type: "leak_resolved", id, status: "approved_original" });
      return c.json({ ok: true });
    });

    app.post("/api/security/leaks/:id/allowlist", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const dlp = this.#deps.security?.dlp;
      const id = c.req.param("id");
      dlp?.addToAllowlist(id);
      this.#deps.broadcast?.({ type: "leak_resolved", id, status: "added_to_allowlist" });
      return c.json({ ok: true });
    });

    app.post("/api/security/leaks/:id/deny", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const dlp = this.#deps.security?.dlp;
      const id = c.req.param("id");
      dlp?.deny(id);
      this.#deps.broadcast?.({ type: "leak_resolved", id, status: "denied" });
      return c.json({ ok: true });
    });

    app.get("/api/security/allowlist", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const allowlist = this.#deps.security?.allowlist;
      return c.json({ allowlist: allowlist ? allowlist.list() : [] });
    });

    app.delete("/api/security/allowlist/:id", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const allowlist = this.#deps.security?.allowlist;
      if (!allowlist) return c.json({ ok: false, error: "allowlist unavailable" }, 503);
      const id = c.req.param("id");
      allowlist.revoke(id);
      return c.json({ ok: true });
    });

    app.get("/api/scheduler/status", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      return c.json({
        status: this.#deps.scheduler?.status() ?? null,
        history: this.#deps.scheduler?.history(100) ?? [],
      });
    });

    app.post("/api/scheduler/rules", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const rule = await c.req.json().catch(() => null);
      if (rule) this.#deps.scheduler?.addRule(rule);
      return c.json({ ok: true });
    });

    app.put("/api/scheduler/rules/:id", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const id = c.req.param("id");
      const rule = await c.req.json().catch(() => null);
      if (rule) this.#deps.scheduler?.removeRule(id);
      if (rule) this.#deps.scheduler?.addRule({ ...rule, id });
      return c.json({ ok: true });
    });

    app.delete("/api/scheduler/rules/:id", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      this.#deps.scheduler?.removeRule(c.req.param("id"));
      return c.json({ ok: true });
    });

    app.post("/api/scheduler/rules/:id/trigger", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const id = c.req.param("id");
      this.#deps.scheduler?.emit(`rule:${id}`);
      return c.json({ ok: true });
    });

    app.get("/api/skills", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const skills = this.#deps.skillService ? await this.#deps.skillService.discover() : [];
      return c.json({ skills });
    });

    app.get("/api/skills/search", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const q = (c.req.query("q") ?? "").toLowerCase().trim();
      const skills = this.#deps.skillService ? await this.#deps.skillService.discover() : [];
      if (!q) return c.json({ skills });
      const filtered = skills.filter((skill) => {
        const haystack = `${skill.id} ${skill.name} ${skill.description ?? ""}`.toLowerCase();
        return haystack.includes(q);
      });
      return c.json({ skills: filtered });
    });

    app.post("/api/skills/install", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const body = await c.req.json().catch(() => ({}));
      const source = typeof body?.source === "string" ? body.source : "";
      const tier = typeof body?.tier === "string" ? body.tier : undefined;
      const force = Boolean(body?.force);
      if (!source) return c.json({ ok: false, error: "source required" }, 400);
      if (!this.#deps.skillService) {
        return c.json({ ok: false, error: "skill service unavailable" }, 500);
      }
      const result = await this.#deps.skillService.install(source, { tier, force });
      return c.json({ ok: result.ok, result });
    });

    app.delete("/api/skills/:id", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const id = c.req.param("id");
      if (this.#deps.skillService) {
        await this.#deps.skillService.remove(id);
      } else {
        const path = join(homedir(), ".hlx", "skills", "registry", id);
        await rm(path, { recursive: true, force: true });
      }
      return c.json({ ok: true });
    });

    app.get("/api/skills/audit", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const skills = this.#deps.skillService ? await this.#deps.skillService.audit() : [];
      return c.json({ skills });
    });

    app.get("/api/skills/:id", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const id = c.req.param("id");
      const skills = this.#deps.skillService ? await this.#deps.skillService.discover() : [];
      const skill = skills.find((entry) => entry.id === id);
      if (!skill) return c.json({ ok: false }, 404);
      return c.json({ skill });
    });

    app.get("/api/memory", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      try {
        if (!this.#deps.memory) return c.json({ ok: false }, 404);
        const context = await this.#deps.memory.loadContext();
        const stats = await this.#deps.memory.stats();
        return memoryJson({ context, stats });
      } catch (e) {
        console.error("[memory] API error:", e);
        return c.json({ error: String(e) }, 500);
      }
    });

    app.get("/api/memory/facts", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      try {
        if (!this.#deps.memory) return c.json({ ok: false }, 404);
        const facts = await this.#deps.memory.listFacts();
        return memoryJson({ facts: facts.map((fact) => mapFact(fact)) });
      } catch (e) {
        console.error("[memory] API error:", e);
        return c.json({ error: String(e) }, 500);
      }
    });

    app.get("/api/memory/episodes", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      try {
        if (!this.#deps.memory) return c.json({ ok: false }, 404);
        const episodes = await this.#deps.memory.listEpisodes();
        return memoryJson({ episodes: episodes.map((episode) => mapEpisode(episode)) });
      } catch (e) {
        console.error("[memory] API error:", e);
        return c.json({ error: String(e) }, 500);
      }
    });

    app.get("/api/memory/procedures", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      try {
        if (!this.#deps.memory) return c.json({ ok: false }, 404);
        const procedures = await this.#deps.memory.listProcedures();
        return memoryJson({ procedures: procedures.map((procedure) => mapProcedure(procedure)) });
      } catch (e) {
        console.error("[memory] API error:", e);
        return c.json({ error: String(e) }, 500);
      }
    });

    app.post("/api/memory/search", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      try {
        if (!this.#deps.memory) return c.json({ ok: false }, 404);
        const body = await c.req.json().catch(() => ({}));
        const query = typeof body?.query === "string" ? body.query : "";
        const results = query ? await this.#deps.memory.search(query) : [];
        return memoryJson({ results: results.map((result) => mapSearch(result)) });
      } catch (e) {
        console.error("[memory] API error:", e);
        return c.json({ error: String(e) }, 500);
      }
    });

    app.post("/api/memory/remember", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      try {
        if (!this.#deps.memory) return c.json({ ok: false }, 404);
        const body = await c.req.json().catch(() => ({}));
        const content = typeof body?.content === "string" ? body.content : "";
        const memoryType = typeof body?.memoryType === "string" ? body.memoryType : "fact";
        const importance = typeof body?.importance === "number" ? body.importance : 0.5;
        if (!content) return c.json({ ok: false, error: "content required" }, 400);

        if (memoryType === "fact") {
          const result = await this.#deps.memory.writeFact(content, {
            importance,
            category: typeof body?.category === "string" ? body.category : undefined,
          });
          return c.json(
            result.ok ? { ok: true, id: result.value } : { ok: false, error: result.error.message }
          );
        }
        if (memoryType === "episode") {
          const result = await this.#deps.memory.writeEpisode(content, {
            outcome: typeof body?.outcome === "string" ? body.outcome : undefined,
            importance,
          });
          return c.json(
            result.ok ? { ok: true, id: result.value } : { ok: false, error: result.error.message }
          );
        }
        if (memoryType === "procedure") {
          const title = typeof body?.title === "string" ? body.title : "";
          if (!title) return c.json({ ok: false, error: "title required" }, 400);
          const result = await this.#deps.memory.writeProcedure(title, content, {
            context: typeof body?.context === "string" ? body.context : undefined,
          });
          return c.json(
            result.ok ? { ok: true, id: result.value } : { ok: false, error: result.error.message }
          );
        }
        return c.json({ ok: false, error: "invalid memoryType" }, 400);
      } catch (e) {
        console.error("[memory] API error:", e);
        return c.json({ error: String(e) }, 500);
      }
    });

    app.delete("/api/memory/:id", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      try {
        if (!this.#deps.memory) return c.json({ ok: false }, 404);
        const id = c.req.param("id");
        await this.#deps.memory.deleteById(id);
        return c.json({ ok: true });
      } catch (e) {
        console.error("[memory] API error:", e);
        return c.json({ error: String(e) }, 500);
      }
    });

    app.get("/api/memory/export", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      try {
        if (!this.#deps.memory) return c.json({ ok: false }, 404);
        const content = await this.#deps.memory.export();
        return new Response(content, { headers: { "Content-Type": "text/markdown" } });
      } catch (e) {
        console.error("[memory] API error:", e);
        return c.json({ error: String(e) }, 500);
      }
    });

    app.post("/api/memory/decay", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      try {
        if (!this.#deps.memory) return c.json({ ok: false }, 404);
        await this.#deps.memory.decay();
        return c.json({ ok: true });
      } catch (e) {
        console.error("[memory] API error:", e);
        return c.json({ error: String(e) }, 500);
      }
    });

    app.get("/api/memory/audit", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      try {
        if (!this.#deps.memory) return c.json({ ok: false }, 404);
        const audit = await this.#deps.memory.audit();
        return memoryJson({ audit });
      } catch (e) {
        console.error("[memory] API error:", e);
        return c.json({ error: String(e) }, 500);
      }
    });

    app.get("/api/system/costs", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const sessions = this.#deps.sessionStorage ? await this.#deps.sessionStorage.list() : [];
      const totals = sessions.reduce(
        (acc, s) => {
          acc.totalCostUsd += s.totalCostUsd ?? 0;
          acc.totalTokens += s.totalTokens ?? 0;
          acc.sessionCount += 1;
          return acc;
        },
        { totalCostUsd: 0, totalTokens: 0, sessionCount: 0 }
      );

      const now = new Date();
      const byDay: Array<{ date: string; totalCostUsd: number }> = [];
      for (let i = 29; i >= 0; i--) {
        const day = new Date(now);
        day.setDate(now.getDate() - i);
        const key = day.toISOString().slice(0, 10);
        byDay.push({ date: key, totalCostUsd: 0 });
      }
      const dayMap = new Map(byDay.map((d) => [d.date, d]));
      for (const s of sessions) {
        const updated = new Date(s.updatedAt);
        const key = updated.toISOString().slice(0, 10);
        const bucket = dayMap.get(key);
        if (bucket) bucket.totalCostUsd += s.totalCostUsd ?? 0;
      }

      return c.json({ totals, byDay });
    });

    app.get("/api/system/health", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const scheduler = this.#deps.scheduler;
      const safety = this.#deps.safety;
      const selfRepair = this.#deps.selfRepair;
      const tunnel = this.#deps.tunnel;
      return c.json({
        ok: true,
        uptime: process.uptime(),
        activeSessions: this.#deps.bridge.sessions().length,
        activeApprovals: safety ? safety.pending().length : 0,
        schedulerRunning: scheduler ? scheduler.isRunning() : false,
        lastTickAt: scheduler ? scheduler.lastTickAt() : null,
        version: "0.1.0",
        selfRepair: selfRepair ? selfRepair.status() : null,
        tunnel: tunnel
          ? {
              status: tunnel.status(),
              url: tunnel.url(),
              provider: tunnel.provider(),
            }
          : null,
      });
    });

    app.get("/api/config", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const value = this.#deps.configManager ? await this.#deps.configManager.load() : null;
      if (!value) return c.json({ config: {} });
      const availableModels = this.#deps.listModels ? await this.#deps.listModels(value) : [];
      const ollamaStatus = this.#deps.ollamaStatus
        ? await this.#deps.ollamaStatus(value)
        : "disconnected";
      return c.json({
        config: {
          provider: value.provider,
          model: value.model,
          ollamaBaseUrl: value.ollamaBaseUrl,
          apiKey: null,
          systemPrompt: value.systemPrompt,
          maxTurns: value.maxTurns,
          dashboardToken: value.dashboardToken,
          researchAutonomous: value.researchAutonomous,
          researchChat: value.researchChat,
          researchMaxTurns: value.researchMaxTurns,
          availableModels,
          ollamaStatus,
        },
      });
    });

    app.put("/api/config", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const body = await c.req.json().catch(() => ({}));
      const errors: string[] = [];
      const allowedProviders = ["ollama", "anthropic", "openai", "google"];
      if (body.provider !== undefined) {
        if (typeof body.provider !== "string") {
          errors.push("provider must be a string");
        } else if (!allowedProviders.includes(body.provider)) {
          errors.push(`provider must be one of: ${allowedProviders.join(", ")}`);
        }
      }
      if (body.model !== undefined && typeof body.model !== "string") {
        errors.push("model must be a string");
      }
      if (body.apiKey !== undefined && body.apiKey !== null && typeof body.apiKey !== "string") {
        errors.push("apiKey must be a string or null");
      }
      if (body.systemPrompt !== undefined && typeof body.systemPrompt !== "string") {
        errors.push("systemPrompt must be a string");
      }
      if (body.maxTurns !== undefined && typeof body.maxTurns !== "number") {
        errors.push("maxTurns must be a number");
      }
      if (body.researchAutonomous !== undefined && typeof body.researchAutonomous !== "boolean") {
        errors.push("researchAutonomous must be a boolean");
      }
      if (body.researchChat !== undefined && typeof body.researchChat !== "boolean") {
        errors.push("researchChat must be a boolean");
      }
      if (body.researchMaxTurns !== undefined && typeof body.researchMaxTurns !== "number") {
        errors.push("researchMaxTurns must be a number");
      }
      if (errors.length > 0) return c.json({ ok: false, errors }, 400);
      if (this.#deps.configManager) {
        const current = await this.#deps.configManager.load();
        const next: HelixConfig = { ...current, ...body };
        await this.#deps.configManager.save(next);
        return c.json({ ok: true, reloading: true });
      }
      return c.json({ ok: false }, 500);
    });

    app.get("/api/models", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      if (!this.#deps.configManager || !this.#deps.listModels) return c.json({ models: [] });
      const current = await this.#deps.configManager.load();
      const models = await this.#deps.listModels(current);
      return c.json({ models });
    });

    app.post("/api/models/pull", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      if (!this.#deps.configManager || !this.#deps.pullModel) return c.json({ ok: false }, 500);
      const body = await c.req.json().catch(() => ({}));
      const model = typeof body?.model === "string" ? body.model : "";
      if (!model) return c.json({ ok: false, error: "model required" }, 400);
      const current = await this.#deps.configManager.load();
      if (current.provider !== "ollama") {
        return c.json({ ok: false, error: "model pulling only supported for ollama" }, 400);
      }
      const stream = await this.#deps.pullModel(model, current);
      return new Response(stream, { headers: { "Content-Type": "application/x-ndjson" } });
    });

    app.post("/internal/approvals", async (c) => {
      const blocked = await guard(c);
      if (blocked) return blocked;
      const header = c.req.header("x-internal");
      if (header !== "true") return c.json({ ok: false }, 403);
      const request = await c.req.json().catch(() => null);
      if (!request) return c.json({ ok: false }, 400);
      this.#deps.broadcast?.({ type: "approval_request", request });
      return c.json({ ok: true });
    });
  }
}
