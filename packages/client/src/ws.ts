import { ConnectionError } from "./errors.js";
import type { ConnectionStatus } from "./types.js";

export interface WsConfig {
  url: string;
  reconnect?: boolean;
  reconnectDelayMs?: number;
  maxReconnectDelayMs?: number;
}

type Handler = (payload: unknown) => void;

type InternalEvent = "connected" | "disconnected" | "reconnecting" | "error" | "message";

export class WebSocketManager {
  #ws: WebSocket | null = null;
  #status: ConnectionStatus = "disconnected";
  #handlers = new Map<string, Set<Handler>>();
  #reconnect = true;
  #delayMs = 1000;
  #maxDelayMs = 30000;
  #attempt = 0;
  #closing = false;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #url: string;

  constructor(config: WsConfig) {
    this.#url = config.url;
    this.#reconnect = config.reconnect ?? true;
    this.#delayMs = config.reconnectDelayMs ?? 1000;
    this.#maxDelayMs = config.maxReconnectDelayMs ?? 30000;
  }

  status(): ConnectionStatus {
    return this.#status;
  }

  on(event: InternalEvent | string, handler: Handler): void {
    const set = this.#handlers.get(event) ?? new Set<Handler>();
    set.add(handler);
    this.#handlers.set(event, set);
  }

  off(event: InternalEvent | string, handler: Handler): void {
    const set = this.#handlers.get(event);
    if (!set) return;
    set.delete(handler);
  }

  send(message: unknown): void {
    if (this.#ws && this.#status === "connected") {
      this.#ws.send(JSON.stringify(message));
    }
  }

  async connect(): Promise<void> {
    if (this.#status === "connected" || this.#status === "connecting") return;
    if (typeof WebSocket === "undefined") {
      throw new ConnectionError("WebSocket is not available in this environment");
    }
    this.#status = "connecting";
    this.#closing = false;

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(this.#url);
      this.#ws = ws;
      let opened = false;

      ws.onopen = () => {
        opened = true;
        this.#status = "connected";
        this.#attempt = 0;
        this.#emit("connected");
        resolve();
      };

      ws.onmessage = (event) => {
        let parsed: unknown = event.data;
        if (typeof event.data === "string") {
          try {
            parsed = JSON.parse(event.data);
          } catch {
            // ignore
          }
        }
        this.#emit("message", parsed);
      };

      ws.onerror = () => {
        const error = new ConnectionError("WebSocket error");
        this.#emit("error", error);
        if (!opened) reject(error);
      };

      ws.onclose = () => {
        this.#ws = null;
        this.#status = "disconnected";
        this.#emit("disconnected");
        if (!this.#closing && this.#reconnect) {
          this.#scheduleReconnect();
        }
        if (!opened) {
          if (this.#closing) {
            resolve();
          } else {
            reject(new ConnectionError("WebSocket closed before opening"));
          }
        }
      };
    });
  }

  async disconnect(): Promise<void> {
    this.#closing = true;
    if (this.#reconnectTimer) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = null;
    }
    if (this.#ws) {
      this.#ws.close();
      this.#ws = null;
    }
    this.#status = "disconnected";
  }

  #scheduleReconnect(): void {
    this.#attempt += 1;
    const delay = Math.min(this.#delayMs * 2 ** (this.#attempt - 1), this.#maxDelayMs);
    this.#emit("reconnecting", { attempt: this.#attempt, delay });
    this.#reconnectTimer = setTimeout(() => {
      this.connect().catch((e) => this.#emit("error", e));
    }, delay);
  }

  #emit(event: string, payload?: unknown): void {
    const set = this.#handlers.get(event);
    if (!set) return;
    for (const handler of set) handler(payload);
  }
}
