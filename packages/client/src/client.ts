import type { GatewayEvent } from "@helixclaw/gateway";
import {
  AuthError,
  ConnectionError,
  GatewayError,
  InvalidResponseError,
  NotFoundError,
  RateLimitError,
  TimeoutError,
} from "./errors.js";
import { streamNdjson } from "./stream.js";
import type {
  ApprovalRequest,
  HealthStatus,
  HelixConfig,
  LeakEvent,
  MemoryContext,
  MemorySearchResult,
  MemoryType,
  ScheduleRule,
  SchedulerStatus,
  SelfRepairEvent,
  Session,
  SessionSummary,
  SkillSummary,
} from "./types.js";
import { WebSocketManager } from "./ws.js";

export interface ClientConfig {
  url: string;
  token: string;
  wsUrl?: string;
  reconnect?: boolean;
  reconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
  timeout?: number;
}

export interface ChatOptions {
  sessionId?: string;
  autonomous?: boolean;
}

type EventHandler = (payload: unknown) => void;

export class HelixClawClient {
  readonly #url: string;
  readonly #token: string;
  readonly #timeout: number;
  readonly #ws: WebSocketManager;
  readonly #handlers = new Map<string, Set<EventHandler>>();

  constructor(config: ClientConfig) {
    this.#url = config.url.replace(/\/$/, "");
    this.#token = config.token;
    this.#timeout = config.timeout ?? 30_000;

    const wsUrl = config.wsUrl ?? defaultWsUrl(this.#url, this.#token);
    this.#ws = new WebSocketManager({
      url: wsUrl,
      reconnect: config.reconnect ?? true,
      reconnectDelayMs: config.reconnectDelayMs ?? 1000,
      maxReconnectDelayMs: config.maxReconnectDelayMs ?? 30000,
    });

    this.#ws.on("message", (payload) => this.#handleWsMessage(payload));
    this.#ws.on("connected", () => this.#emit("connected"));
    this.#ws.on("disconnected", () => this.#emit("disconnected"));
    this.#ws.on("reconnecting", (payload) => this.#emit("reconnecting", payload));
    this.#ws.on("error", (payload) => this.#emit("error", payload));
  }

  async connect(): Promise<void> {
    await this.#ws.connect();
  }

  async disconnect(): Promise<void> {
    await this.#ws.disconnect();
  }

  isConnected(): boolean {
    return this.#ws.status() === "connected";
  }

  chat(message: string, opts?: ChatOptions): AsyncIterable<GatewayEvent> {
    const body = {
      message,
      sessionId: opts?.sessionId,
      autonomous: opts?.autonomous,
    };
    return this.#chatStream("/api/message", body);
  }

  abort(sessionId: string): void {
    this.#ws.send({ type: "abort", sessionId });
  }

  async getSessions(): Promise<SessionSummary[]> {
    const data = await this.#getJson<{ sessions: SessionSummary[] }>("/api/sessions");
    return data.sessions ?? [];
  }

  async getSession(id: string): Promise<Session | null> {
    const data = await this.#getJson<{ session: Session }>(`/api/sessions/${id}`);
    return data?.session ?? null;
  }

  async deleteSession(id: string): Promise<void> {
    await this.#request(`/api/sessions/${id}`, { method: "DELETE" });
  }

  async getApprovals(): Promise<ApprovalRequest[]> {
    const data = await this.#getJson<{ approvals: ApprovalRequest[] }>("/api/approvals");
    return data.approvals ?? [];
  }

  async approve(id: string, resolvedBy?: string): Promise<void> {
    await this.#request(`/api/approvals/${id}/approve`, {
      method: "POST",
      body: resolvedBy ? JSON.stringify({ resolvedBy }) : undefined,
    });
  }

  async deny(id: string, resolvedBy?: string): Promise<void> {
    await this.#request(`/api/approvals/${id}/deny`, {
      method: "POST",
      body: resolvedBy ? JSON.stringify({ resolvedBy }) : undefined,
    });
  }

  async getMemory(): Promise<MemoryContext> {
    const data = await this.#getJson<{ context: MemoryContext }>("/api/memory");
    if (!data.context) throw new InvalidResponseError("Missing memory context");
    return data.context;
  }

  async searchMemory(query: string): Promise<MemorySearchResult[]> {
    const data = await this.#postJson<{ results: MemorySearchResult[] }>("/api/memory/search", {
      query,
    });
    return data.results ?? [];
  }

  async remember(content: string, memoryType: MemoryType): Promise<void> {
    await this.#postJson("/api/memory/remember", { content, memoryType });
  }

  async getSkills(): Promise<SkillSummary[]> {
    const data = await this.#getJson<{ skills: SkillSummary[] }>("/api/skills");
    return data.skills ?? [];
  }

  async installSkill(source: string): Promise<void> {
    await this.#postJson("/api/skills/install", { source });
  }

  async removeSkill(id: string): Promise<void> {
    await this.#request(`/api/skills/${id}`, { method: "DELETE" });
  }

  async getSchedulerStatus(): Promise<SchedulerStatus> {
    const data = await this.#getJson<{ status: SchedulerStatus }>("/api/scheduler/status");
    return data.status;
  }

  async addRule(rule: ScheduleRule): Promise<void> {
    await this.#postJson("/api/scheduler/rules", rule);
  }

  async removeRule(id: string): Promise<void> {
    await this.#request(`/api/scheduler/rules/${id}`, { method: "DELETE" });
  }

  async triggerRule(id: string): Promise<void> {
    await this.#postJson(`/api/scheduler/rules/${id}/trigger`, {});
  }

  async getHealth(): Promise<HealthStatus> {
    return await this.#getJson<HealthStatus>("/api/system/health");
  }

  async getConfig(): Promise<HelixConfig> {
    const data = await this.#getJson<{ config: HelixConfig }>("/api/config");
    if (!data.config) throw new InvalidResponseError("Missing config");
    return data.config;
  }

  async updateConfig(config: Partial<HelixConfig>): Promise<void> {
    await this.#request("/api/config", { method: "PUT", body: JSON.stringify(config) });
  }

  async requestJson<T>(path: string, init: RequestInit): Promise<T> {
    const res = await this.#request(path, init);
    return (await res.json()) as T;
  }

  async requestResponse(path: string, init: RequestInit): Promise<Response> {
    return await this.#request(path, init);
  }

  on(event: string, handler: EventHandler): void {
    const set = this.#handlers.get(event) ?? new Set<EventHandler>();
    set.add(handler);
    this.#handlers.set(event, set);
  }

  off(event: string, handler: EventHandler): void {
    const set = this.#handlers.get(event);
    if (!set) return;
    set.delete(handler);
  }

  #handleWsMessage(payload: unknown): void {
    if (!payload || typeof payload !== "object") return;
    const event = payload as GatewayEvent;
    this.#emit(event.type, event as unknown);
    if (event.type === "self_repair") {
      this.#emit("self_repair", event as unknown as SelfRepairEvent);
    }
    if (event.type === "leak_detected") {
      this.#emit("leak_detected", event as unknown as LeakEvent);
    }
  }

  #emit(event: string, payload?: unknown): void {
    const set = this.#handlers.get(event);
    if (!set) return;
    for (const handler of set) handler(payload);
  }

  async #getJson<T>(path: string): Promise<T> {
    const res = await this.#request(path, { method: "GET" });
    return (await res.json()) as T;
  }

  async #postJson<T = Record<string, unknown>>(path: string, body: unknown): Promise<T> {
    const res = await this.#request(path, {
      method: "POST",
      body: JSON.stringify(body),
    });
    return (await res.json()) as T;
  }

  #headers(): HeadersInit {
    return {
      "Content-Type": "application/json",
      Authorization: `Bearer ${this.#token}`,
      "x-helix-token": this.#token,
    };
  }

  async #request(path: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.#timeout);
    let res: Response;
    try {
      res = await fetch(`${this.#url}${path}`, {
        ...init,
        headers: { ...this.#headers(), ...(init.headers ?? {}) },
        signal: controller.signal,
      });
    } catch (e) {
      clearTimeout(timeout);
      if (e instanceof DOMException && e.name === "AbortError") {
        throw new TimeoutError();
      }
      throw new ConnectionError("Network request failed");
    } finally {
      clearTimeout(timeout);
    }

    if (!res.ok) throw mapHttpError(res);
    return res;
  }

  async *#chatStream(path: string, body: unknown): AsyncIterable<GatewayEvent> {
    const res = await this.#request(path, {
      method: "POST",
      body: JSON.stringify(body),
    });
    for await (const event of streamNdjson(res)) {
      yield event;
    }
  }
}

function mapHttpError(res: Response): Error {
  if (res.status === 401) return new AuthError();
  if (res.status === 404) return new NotFoundError();
  if (res.status === 429) return new RateLimitError();
  if (res.status >= 500) return new GatewayError(`Gateway error (${res.status})`);
  return new GatewayError(`Request failed (${res.status})`);
}

function defaultWsUrl(baseUrl: string, token: string): string {
  const url = new URL(baseUrl);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = "/ws";
  if (token) url.searchParams.set("token", token);
  return url.toString();
}
