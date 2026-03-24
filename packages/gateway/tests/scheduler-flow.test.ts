import { afterAll, beforeAll, expect, test } from "bun:test";
import { Hono } from "hono";
import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  modelId,
  ok,
  providerId,
  requestId,
  type CompletionRequest,
  type Provider,
} from "@helix/ai";
import { SqliteSessionStorage } from "@helix/storage-sqlite";
import { Scheduler } from "@helixclaw/scheduler";
import { GatewayServer } from "../src/server.js";
import { RestTransport } from "../src/transports/rest.js";
import { WebSocketTransport } from "../src/transports/websocket.js";
import type { GatewayEvent } from "../src/types.js";

type SchedulerRuntime = {
  stop: () => void;
  scheduler: Scheduler;
  events: Array<GatewayEvent>;
  lastPrompt: { value: string | null; firedAt: number | null };
  wsTransport: WebSocketTransport;
};

let runtime: SchedulerRuntime | null = null;

function createMockProvider(): Provider {
  return {
    id: providerId("mock"),
    displayName: "Mock Provider",
    listModels: async () => ok([]),
    complete: async (request: CompletionRequest) => ok(makeResponse(request)),
    stream: async (request: CompletionRequest) =>
      ok(
        new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "done", response: makeResponse(request) });
            controller.close();
          },
        })
      ),
  };
}

function makeResponse(request: CompletionRequest) {
  return {
    id: requestId(`req_${crypto.randomUUID()}`),
    model: request.model,
    stopReason: "end_turn",
    message: { role: "assistant", content: [{ type: "text", text: "scheduled" }] },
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
}

class FakeSocket {
  readonly messages: string[] = [];
  send(message: string) {
    this.messages.push(message);
  }
  close() {}
}

async function waitForSocketEvent(
  socket: FakeSocket,
  predicate: (event: GatewayEvent) => boolean,
  timeoutMs = 1500
): Promise<GatewayEvent> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const events = socket.messages.map((m) => JSON.parse(m)) as GatewayEvent[];
    const match = events.find(predicate);
    if (match) return match;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for socket event");
}

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), "hlx-scheduler-flow-"));
  const sessionDbPath = join(dir, "sessions.db");
  const sessionStorage = new SqliteSessionStorage({ path: sessionDbPath });
  const events: Array<GatewayEvent> = [];
  const lastPrompt = { value: null as string | null, firedAt: null as number | null };

  const server = new GatewayServer({
    provider: createMockProvider(),
    model: String(modelId("mock-model")),
    systemPrompt: "test",
    maxTurns: 3,
    sessionDbPath,
    sessionStorage,
  });

  const app = new Hono();
  const wsTransport = new WebSocketTransport();
  const scheduler = new Scheduler({
    dbPath: join(dir, "scheduler.db"),
    run: async ({ prompt, sessionId, signal, rule }) => {
      lastPrompt.value = prompt;
      lastPrompt.firedAt = Date.now();
      if (rule.id === "slow") {
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      for await (const event of server.bridge().send(prompt, sessionId, { autonomous: true })) {
        if (signal.aborted) break;
        events.push(event);
        wsTransport.broadcast(event);
        if (event.type === "error") return ok({ error: event.message });
      }
      return ok({ costUsd: 0, turns: 1 });
    },
  });

  const restTransport = new RestTransport({
    app,
    bridge: server.bridge(),
    sessionStorage,
    scheduler,
    broadcast: (event) => server.broadcast(event),
  });

  server.use(restTransport).use(wsTransport);
  await server.start();

  await scheduler.start();

  runtime = {
    stop: () => {
      // noop
    },
    scheduler,
    events,
    lastPrompt,
    wsTransport,
  };
});

afterAll(async () => {
  runtime?.stop();
  runtime = null;
});

test("scheduler flow: interval ticks emit events", async () => {
  if (!runtime) return;
  const { scheduler, lastPrompt, wsTransport } = runtime;

  scheduler.addRule({
    id: `rule-${crypto.randomUUID()}`,
    description: "interval test",
    interval: 0.01,
    prompt: "Ping scheduler",
  });

  const socket = new FakeSocket() as unknown as WebSocket;
  wsTransport.handler().open?.(socket);

  await new Promise((resolve) => setTimeout(resolve, 1000));

  const history = scheduler.history(20);
  expect(history.length).toBeGreaterThan(0);
  expect(history.some((record) => record.status === "failed")).toBe(false);
  expect(history.some((record) => record.startedAt > 0)).toBe(true);

  expect(lastPrompt.value).toBe("Ping scheduler");
  expect(lastPrompt.firedAt).not.toBeNull();

  await waitForSocketEvent(socket as unknown as FakeSocket, (event) => event.type === "done");

  wsTransport.handler().close?.(socket);
});

test("scheduler flow: skips when already running", async () => {
  if (!runtime) return;
  const { scheduler } = runtime;
  const slowId = `slow-${crypto.randomUUID()}`;
  scheduler.addRule({
    id: slowId,
    description: "slow interval",
    events: ["slow_event"],
    prompt: "Slow rule",
  });

  scheduler.emit("slow_event");
  scheduler.emit("slow_event");
  await new Promise((resolve) => setTimeout(resolve, 200));

  const history = scheduler.history(50);
  const skipped = history.find(
    (record) => record.ruleId === slowId && record.status === "skipped"
  );
  expect(skipped).toBeTruthy();
  expect(skipped?.error ?? "").toContain("already-running");
});
