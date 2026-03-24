import { test, expect } from "bun:test";
import { HelixClawClient } from "../src/client.js";
import { AuthError, GatewayError } from "../src/errors.js";
import type { GatewayEvent } from "@helixclaw/gateway";

const OriginalFetch = globalThis.fetch;
const OriginalWebSocket = globalThis.WebSocket;

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  sent: string[] = [];

  constructor(_url: string) {
    MockWebSocket.instances.push(this);
    setTimeout(() => this.onopen?.(), 0);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.onclose?.();
  }
}

function responseFromEvents(events: GatewayEvent[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const event of events) {
        controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      }
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "Content-Type": "application/x-ndjson" } });
}

test("chat() yields text_delta and done events", async () => {
  globalThis.fetch = async () =>
    responseFromEvents([
      { type: "text_delta", delta: "hi" },
      { type: "done", finalMessage: "ok", costUsd: 0, turns: 1, totalTokens: 1, durationMs: 1 },
    ]);

  const client = new HelixClawClient({ url: "http://localhost:3000", token: "t" });
  const events: GatewayEvent[] = [];
  for await (const event of client.chat("hello")) events.push(event);
  expect(events.some((e) => e.type === "text_delta")).toBe(true);
  expect(events.some((e) => e.type === "done")).toBe(true);

  globalThis.fetch = OriginalFetch;
});

test("chat() throws AuthError on 401", async () => {
  globalThis.fetch = async () => new Response("", { status: 401 });
  const client = new HelixClawClient({ url: "http://localhost:3000", token: "t" });
  try {
    for await (const _ of client.chat("hello")) {
      // no-op
    }
    throw new Error("expected");
  } catch (e) {
    expect(e instanceof AuthError).toBe(true);
  }
  globalThis.fetch = OriginalFetch;
});

test("chat() throws GatewayError on 5xx", async () => {
  globalThis.fetch = async () => new Response("", { status: 500 });
  const client = new HelixClawClient({ url: "http://localhost:3000", token: "t" });
  try {
    for await (const _ of client.chat("hello")) {
      // no-op
    }
    throw new Error("expected");
  } catch (e) {
    expect(e instanceof GatewayError).toBe(true);
  }
  globalThis.fetch = OriginalFetch;
});

test("abort() sends abort message over WebSocket", async () => {
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
  MockWebSocket.instances = [];
  const client = new HelixClawClient({ url: "http://localhost:3000", token: "t" });
  await client.connect();
  client.abort("session-1");
  const ws = MockWebSocket.instances.at(-1)!;
  expect(ws.sent.some((msg) => msg.includes("abort"))).toBe(true);
  await client.disconnect();
  globalThis.WebSocket = OriginalWebSocket;
});

test("on/off event handlers work", async () => {
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
  MockWebSocket.instances = [];
  const client = new HelixClawClient({ url: "http://localhost:3000", token: "t" });
  await client.connect();
  let called = 0;
  const handler = () => {
    called += 1;
  };
  client.on("approval_request", handler);

  const ws = MockWebSocket.instances.at(-1)!;
  ws.onmessage?.({ data: JSON.stringify({ type: "approval_request", request: { id: "1" } }) });
  await new Promise((resolve) => setTimeout(resolve, 0));
  client.off("approval_request", handler);
  ws.onmessage?.({ data: JSON.stringify({ type: "approval_request", request: { id: "2" } }) });
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(called).toBe(1);
  await client.disconnect();
  globalThis.WebSocket = OriginalWebSocket;
});

test("getSessions returns SessionSummary[]", async () => {
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ sessions: [{ id: "s1", updatedAt: 0, messageCount: 1 }] }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  const client = new HelixClawClient({ url: "http://localhost:3000", token: "t" });
  const sessions = await client.getSessions();
  expect(sessions.length).toBe(1);
  globalThis.fetch = OriginalFetch;
});

test("approve() and deny() call correct endpoints", async () => {
  const calls: string[] = [];
  globalThis.fetch = async (input) => {
    calls.push(String(input));
    return new Response("", { status: 200 });
  };
  const client = new HelixClawClient({ url: "http://localhost:3000", token: "t" });
  await client.approve("a1");
  await client.deny("a2");
  expect(calls.some((c) => c.includes("/api/approvals/a1/approve"))).toBe(true);
  expect(calls.some((c) => c.includes("/api/approvals/a2/deny"))).toBe(true);
  globalThis.fetch = OriginalFetch;
});
