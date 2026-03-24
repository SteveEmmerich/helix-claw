import { test, expect } from "bun:test";
import { Hono } from "hono";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { HelixAgentBridge } from "../src/bridge.js";
import { RestTransport } from "../src/transports/rest.js";
import { WebSocketTransport } from "../src/transports/websocket.js";
import { modelId, ok, providerId, requestId, type CompletionRequest, type Provider } from "@helix/ai";
import type { HelixConfig } from "../src/config.js";

function createMockProvider(requests: string[]): Provider {
  return {
    id: providerId("ollama"),
    displayName: "Mock Ollama",
    listModels: async () => ok([]),
    complete: async (request: CompletionRequest) => {
      requests.push(String(request.model));
      return ok({
        id: requestId(`req_${requests.length}`),
        model: request.model,
        stopReason: "end_turn",
        message: { role: "assistant", content: [{ type: "text", text: `model=${request.model}` }] },
        usage: {
          promptTokens: 1,
          completionTokens: 1,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalTokens: 2,
        },
        cost: {
          promptCostUsd: 0,
          completionCostUsd: 0,
          cacheReadCostUsd: 0,
          cacheWriteCostUsd: 0,
          totalCostUsd: 0,
        },
        durationMs: 1,
      });
    },
    stream: async (request: CompletionRequest) => {
      requests.push(String(request.model));
      const response = {
        id: requestId(`req_${requests.length}`),
        model: request.model,
        stopReason: "end_turn",
        message: { role: "assistant", content: [{ type: "text", text: `model=${request.model}` }] },
        usage: {
          promptTokens: 1,
          completionTokens: 1,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          totalTokens: 2,
        },
        cost: {
          promptCostUsd: 0,
          completionCostUsd: 0,
          cacheReadCostUsd: 0,
          cacheWriteCostUsd: 0,
          totalCostUsd: 0,
        },
        durationMs: 1,
      };

      return ok(
        new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "text_delta", delta: "hello" });
            controller.enqueue({ type: "done", response });
            controller.close();
          },
        })
      );
    },
  };
}

async function readNdjson(res: Response): Promise<Array<Record<string, unknown>>> {
  const reader = res.body?.getReader();
  if (!reader) return [];
  const decoder = new TextDecoder();
  let buffer = "";
  const events: Array<Record<string, unknown>> = [];
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      if (!line.trim()) continue;
      events.push(JSON.parse(line) as Record<string, unknown>);
    }
  }
  return events;
}

class FakeSocket {
  readonly messages: string[] = [];

  send(message: string) {
    this.messages.push(message);
  }

  close() {}
}

test("Gateway config reload broadcasts and switches model without WS duplication", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hlx-gateway-"));
  const sessionDbPath = join(dir, "sessions.db");
  const initialConfig: HelixConfig = {
    provider: "ollama",
    model: "model-a",
    ollamaBaseUrl: "http://localhost:11434",
    apiKey: null,
    systemPrompt: "test",
    maxTurns: 3,
    dashboardToken: "test",
  };

  const requests: string[] = [];
  let provider = createMockProvider(requests);

  const bridge = new HelixAgentBridge({
    provider,
    model: initialConfig.model,
    systemPrompt: initialConfig.systemPrompt,
    sessionDbPath,
  });

  const app = new Hono();
  const wsTransport = new WebSocketTransport();
  await wsTransport.start(bridge);
  const restTransport = new RestTransport({
    app,
    bridge,
    listModels: async () => [],
    ollamaStatus: async () => "connected",
    pullModel: async () =>
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(JSON.stringify({ status: "success" }) + "\n"));
          controller.close();
        },
      }),
    broadcast: (event) => wsTransport.broadcast(event),
  });
  await restTransport.start(bridge);

  const res = await app.fetch(
    new Request("http://localhost/api/message", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "hello" }),
    })
  );
  const events = await readNdjson(res);
  expect(events.some((e) => e.type === "text_delta")).toBe(true);
  expect(events.some((e) => e.type === "done")).toBe(true);
  expect(requests[0]).toBe(modelId("model-a"));

  const socketA = new FakeSocket() as unknown as WebSocket;
  const socketB = new FakeSocket() as unknown as WebSocket;
  const handler = wsTransport.handler();
  handler.open?.(socketA);
  handler.open?.(socketB);

  await handler.message?.(socketA, JSON.stringify({ type: "message", content: "ws hello" }));
  const socketAMessages = (socketA as unknown as FakeSocket).messages.map((m) => JSON.parse(m));
  const socketBMessages = (socketB as unknown as FakeSocket).messages.map((m) => JSON.parse(m));
  expect(socketAMessages.some((e) => e.type === "text_delta")).toBe(true);
  expect(socketBMessages.some((e) => e.type === "text_delta")).toBe(false);

  const restSessionId = "rest-session";
  const restRes = await app.fetch(
    new Request("http://localhost/api/message", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "rest hello", sessionId: restSessionId }),
    })
  );
  const restEvents = await readNdjson(restRes);
  expect(restEvents.some((e) => e.type === "done")).toBe(true);
  const socketAfterRest = (socketA as unknown as FakeSocket).messages.map((m) => JSON.parse(m));
  expect(socketAfterRest.some((e) => e.sessionId === restSessionId)).toBe(false);

  provider = createMockProvider(requests);
  bridge.updateConfig({
    provider,
    model: "model-b",
    systemPrompt: initialConfig.systemPrompt,
    maxTurns: initialConfig.maxTurns,
  });
  wsTransport.broadcast({ type: "config_reloaded", provider: "ollama", model: "model-b" });

  const reloadEvent = (socketA as unknown as FakeSocket).messages
    .map((msg) => JSON.parse(msg))
    .find((event) => event.type === "config_reloaded" && event.model === "model-b");
  expect(reloadEvent).toBeTruthy();

  const secondRes = await app.fetch(
    new Request("http://localhost/api/message", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "hello again" }),
    })
  );
  const secondEvents = await readNdjson(secondRes);
  expect(secondEvents.some((e) => e.type === "done")).toBe(true);
  expect(requests[requests.length - 1]).toBe(modelId("model-b"));

  await rm(dir, { recursive: true, force: true });
});
