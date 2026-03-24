import type { AgentBridge, GatewayEvent } from "../types.js";
import type { Transport } from "./base.js";

interface WebSocketLike {
  send(data: string): void;
  close(): void;
}

type WebSocketHandler = {
  open?: (ws: WebSocket) => void;
  close?: (ws: WebSocket) => void;
  message?: (ws: WebSocket, message: string) => void | Promise<void>;
};

export class WebSocketTransport implements Transport {
  readonly id = "websocket";
  #bridge: AgentBridge | null = null;
  readonly #sockets = new Map<WebSocketLike, string>();
  readonly #handler: WebSocketHandler;

  constructor() {
    this.#handler = {
      open: (ws) => {
        this.#sockets.set(ws, crypto.randomUUID());
      },
      close: (ws) => {
        this.#sockets.delete(ws);
      },
      message: async (ws, raw) => {
        let data: unknown;
        try {
          data = JSON.parse(raw);
        } catch {
          ws.send(
            JSON.stringify({ type: "error", message: "Invalid JSON" } satisfies GatewayEvent)
          );
          return;
        }

        if (!this.#bridge) return;
        if (typeof data !== "object" || data === null) return;
        const msg = data as { type?: string; content?: string; sessionId?: string };

        if (msg.type === "abort" && msg.sessionId) {
          this.#bridge.abort(msg.sessionId);
          return;
        }

        if (msg.type === "message" && typeof msg.content === "string") {
          const connectionId = this.#sockets.get(ws);
          for await (const event of this.#bridge.send(msg.content, msg.sessionId, {
            channel: "dashboard",
            source: "websocket",
          })) {
            ws.send(JSON.stringify(event));
            if (connectionId && this.#shouldBroadcast(event)) {
              this.broadcast(event, connectionId);
            }
          }
        }
      },
    };
  }

  async start(bridge: AgentBridge): Promise<void> {
    this.#bridge = bridge;
  }

  async stop(): Promise<void> {
    for (const ws of this.#sockets.keys()) {
      try {
        ws.close();
      } catch (e) {
        console.error("[gateway] websocket close failed:", e);
      }
    }
    this.#sockets.clear();
  }

  handler(): WebSocketHandler {
    return this.#handler;
  }

  broadcast(event: GatewayEvent, excludeConnectionId?: string): void {
    const payload = JSON.stringify(event);
    for (const [ws, id] of this.#sockets) {
      if (excludeConnectionId && id === excludeConnectionId) continue;
      try {
        ws.send(payload);
      } catch (e) {
        console.error("[gateway] websocket send failed:", e);
      }
    }
  }

  #shouldBroadcast(event: GatewayEvent): boolean {
    return !["text_delta", "done", "error"].includes(event.type);
  }
}
