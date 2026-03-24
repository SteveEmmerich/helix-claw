import { describe, it, expect } from "bun:test";
import { Hono } from "hono";
import { HelixAgentBridge } from "../src/bridge.js";
import { RestTransport } from "../src/transports/rest.js";
import { WebSocketTransport } from "../src/transports/websocket.js";
import { GatewayServer } from "../src/server.js";
import type { Provider, CompletionResponse, ModelInfo, StreamEvent } from "@helix/ai";
import { ok, err, modelId, providerId, requestId } from "@helix/ai";
import type { AgentBridge } from "../src/types.js";

function makeResponse(text: string): CompletionResponse {
  return {
    id: requestId("resp_1"),
    model: modelId("mock"),
    stopReason: "end_turn",
    message: { role: "assistant", content: [{ type: "text", text }] },
    usage: { promptTokens: 1, completionTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 2 },
    cost: { promptCostUsd: 0, completionCostUsd: 0, cacheReadCostUsd: 0, cacheWriteCostUsd: 0, totalCostUsd: 0 },
    durationMs: 1,
  };
}

function streamFrom(response: CompletionResponse, signal?: AbortSignal): ReadableStream<StreamEvent> {
  return new ReadableStream<StreamEvent>({
    start(controller) {
      if (signal) {
        signal.addEventListener("abort", () => {
          controller.error(new Error("aborted"));
        });
      }
      controller.enqueue({ type: "text_delta", delta: response.message.content[0]?.type === "text" ? response.message.content[0].text : "" });
      controller.enqueue({ type: "done", response });
      controller.close();
    },
  });
}

function makeProvider(): Provider {
  return {
    id: providerId("mock"),
    displayName: "Mock",
    listModels: async () => ok([] as ModelInfo[]),
    complete: async () => err(new Error("not used")),
    stream: async (req) => ok(streamFrom(makeResponse("hello"), req.signal)),
  };
}

function makeSlowProvider(): Provider {
  return {
    id: providerId("slow"),
    displayName: "Slow",
    listModels: async () => ok([] as ModelInfo[]),
    complete: async () => err(new Error("not used")),
    stream: async (req) =>
      ok(
        new ReadableStream<StreamEvent>({
          start(controller) {
            controller.enqueue({ type: "text_delta", delta: "starting" });
            const timer = setTimeout(() => {
              controller.enqueue({ type: "done", response: makeResponse("done") });
              controller.close();
            }, 10_000);
            req.signal?.addEventListener("abort", () => {
              clearTimeout(timer);
              controller.error(new Error("aborted"));
            });
          },
        })
      ),
  };
}

const model = "mock-model";

describe("HelixAgentBridge", () => {
  it("send() yields events and ends with done", async () => {
    const bridge = new HelixAgentBridge({ provider: makeProvider(), model, sessionDbPath: "/tmp/helixclaw-test.db" });
    const events = [] as Array<{ type: string }>;
    for await (const ev of bridge.send("hi")) events.push(ev as { type: string });
    expect(events.length).toBeGreaterThan(0);
    expect(events[events.length - 1]?.type).toBe("done");
  });

  it("abort() cancels an in-progress run", async () => {
    const bridge = new HelixAgentBridge({ provider: makeSlowProvider(), model, sessionDbPath: "/tmp/helixclaw-test-abort.db" });
    const sessionId = "s_abort";
    const events: Array<{ type: string }> = [];
    const run = async () => {
      for await (const ev of bridge.send("hi", sessionId)) {
        events.push(ev as { type: string });
        if (events.length === 1) {
          bridge.abort(sessionId);
        }
      }
    };
    await Promise.race([run(), new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 2000))]);
    expect(events.length).toBeGreaterThan(0);
  });
});

describe("RestTransport", () => {
  it("registers routes and streams NDJSON", async () => {
    const bridge: AgentBridge = {
      send: async function* () {
        yield { type: "text_delta", delta: "hi" };
        yield { type: "done", finalMessage: "hi", costUsd: 0, turns: 1, totalTokens: 2, durationMs: 1 };
      },
      abort: () => {},
      sessions: () => [],
    };

    const app = new Hono();
    const transport = new RestTransport({
      app,
      bridge,
      sessionStorage: {
        save: async () => {},
        load: async () => undefined,
        list: async () => [],
        delete: async () => {},
        fork: async () => {
          throw new Error("not implemented");
        },
      },
      skillService: {
        discover: async () => [],
        audit: async () => [],
        install: async () => ({ ok: true }),
        remove: async () => {},
      },
      listModels: async () => [],
      ollamaStatus: async () => "connected",
      pullModel: async () =>
        new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(JSON.stringify({ status: "success" }) + "\n"));
            controller.close();
          },
        }),
    });
    await transport.start(bridge);

    const res = await app.fetch(
      new Request("http://localhost/api/message", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "hi" }),
      })
    );
    const text = await res.text();
    const lines = text.trim().split("\n");
    expect(lines.length).toBeGreaterThanOrEqual(2);
    const last = JSON.parse(lines[lines.length - 1] ?? "{}");
    expect(last.type).toBe("done");

    const endpoints = [
      { method: "GET", path: "/api/health" },
      { method: "GET", path: "/api/sessions" },
      { method: "GET", path: "/api/approvals" },
      { method: "GET", path: "/api/scheduler/status" },
      { method: "GET", path: "/api/skills" },
      { method: "GET", path: "/api/models" },
      { method: "GET", path: "/api/system/costs" },
      { method: "GET", path: "/api/system/health" },
      { method: "GET", path: "/api/config" },
      { method: "POST", path: "/api/skills/install", body: { source: "local" } },
      { method: "POST", path: "/api/models/pull", body: { model: "test" } },
      { method: "PUT", path: "/api/config", body: { model: "x" } },
      { method: "POST", path: "/api/scheduler/rules", body: { id: "r1", prompt: "hi" } },
      { method: "PUT", path: "/api/scheduler/rules/r1", body: { prompt: "hi" } },
      { method: "DELETE", path: "/api/scheduler/rules/r1" },
      { method: "POST", path: "/api/scheduler/rules/r1/trigger" },
      { method: "POST", path: "/api/approvals/1/approve", body: { resolvedBy: "test" } },
      { method: "POST", path: "/api/approvals/1/deny", body: { resolvedBy: "test" } },
      { method: "POST", path: "/internal/approvals", body: {}, headers: { "x-internal": "true" } },
    ];

    for (const endpoint of endpoints) {
      const res = await app.fetch(
        new Request(`http://localhost${endpoint.path}`, {
          method: endpoint.method,
          headers: { "Content-Type": "application/json", ...(endpoint.headers ?? {}) },
          body: endpoint.body ? JSON.stringify(endpoint.body) : undefined,
        })
      );
      expect(res.status).not.toBe(404);
    }
  });
});

describe("WebSocketTransport", () => {
  it("handles message and abort events", async () => {
    const bridge: AgentBridge = {
      send: async function* () {
        yield { type: "text_delta", delta: "hi" };
        yield { type: "done", finalMessage: "hi", costUsd: 0, turns: 1, totalTokens: 2, durationMs: 1 };
      },
      abort: () => {
        aborted = true;
      },
      sessions: () => [],
    };
    let aborted = false;
    const wsTransport = new WebSocketTransport();
    await wsTransport.start(bridge);

    const sent: string[] = [];
    const ws = {
      send: (msg: string) => sent.push(msg),
      close: () => {},
    } as unknown as WebSocket;

    const handler = wsTransport.handler();
    handler.open?.(ws);
    await handler.message?.(ws, JSON.stringify({ type: "message", content: "hello" }));
    await handler.message?.(ws, JSON.stringify({ type: "abort", sessionId: "s1" }));

    expect(sent.some((msg) => JSON.parse(msg).type === "text_delta")).toBe(true);
    expect(aborted).toBe(true);
  });
});

describe("GatewayServer", () => {
  it("use() registers multiple transports and stop() calls stop on all", async () => {
    const { mkdtemp, rm } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const dir = await mkdtemp(join(tmpdir(), "hlx-gateway-"));
    const calls: string[] = [];
    const transportA = {
      id: "a",
      start: async () => {
        calls.push("start-a");
      },
      stop: async () => {
        calls.push("stop-a");
      },
    };
    const transportB = {
      id: "b",
      start: async () => {
        calls.push("start-b");
      },
      stop: async () => {
        calls.push("stop-b");
      },
    };
    const server = new GatewayServer({
      provider: makeProvider(),
      model,
      sessionDbPath: join(dir, "sessions.db"),
    });
    server.use(transportA).use(transportB);
    await server.start();
    await server.stop();
    expect(calls).toEqual(["start-a", "start-b", "stop-a", "stop-b"]);
    await rm(dir, { recursive: true, force: true });
  });
});
