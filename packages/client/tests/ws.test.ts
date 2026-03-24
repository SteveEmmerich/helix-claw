import { test, expect } from "bun:test";
import { WebSocketManager } from "../src/ws.js";

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];
  closed = false;
  url: string;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
    setTimeout(() => this.onopen?.(), 0);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.closed = true;
    this.onclose?.();
  }
}

const OriginalWebSocket = globalThis.WebSocket;

test("WebSocketManager connects and disconnects", async () => {
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
  MockWebSocket.instances = [];
  const manager = new WebSocketManager({ url: "ws://localhost/ws", reconnect: false });
  await manager.connect();
  expect(manager.status()).toBe("connected");
  await manager.disconnect();
  expect(manager.status()).toBe("disconnected");
  globalThis.WebSocket = OriginalWebSocket;
});

test("WebSocketManager reconnects after unexpected close", async () => {
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
  MockWebSocket.instances = [];
  const manager = new WebSocketManager({
    url: "ws://localhost/ws",
    reconnect: true,
    reconnectDelayMs: 10,
    maxReconnectDelayMs: 20,
  });
  const attemptPromise = new Promise<number>((resolve) => {
    manager.on("reconnecting", (payload) => {
      const attempt = (payload as { attempt?: number })?.attempt ?? 0;
      resolve(attempt);
    });
  });
  await manager.connect();
  const ws = MockWebSocket.instances.at(-1)!;
  ws.onclose?.();
  const attempt = await attemptPromise;
  expect(attempt).toBeGreaterThan(0);
  globalThis.WebSocket = OriginalWebSocket;
});

test("WebSocketManager does not reconnect after deliberate disconnect", async () => {
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
  MockWebSocket.instances = [];
  const manager = new WebSocketManager({
    url: "ws://localhost/ws",
    reconnect: true,
    reconnectDelayMs: 10,
    maxReconnectDelayMs: 20,
  });
  let reconnecting = false;
  manager.on("reconnecting", () => {
    reconnecting = true;
  });
  await manager.connect();
  await manager.disconnect();
  await new Promise((resolve) => setTimeout(resolve, 15));
  expect(reconnecting).toBe(false);
  globalThis.WebSocket = OriginalWebSocket;
});
