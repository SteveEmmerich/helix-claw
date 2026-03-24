import { afterAll, beforeAll, expect, test } from "bun:test";
import { Hono } from "hono";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  modelId,
  ok,
  providerId,
  requestId,
  toolCallId,
  type CompletionRequest,
  type Provider,
} from "@helix/ai";
import { SqliteSessionStorage } from "@helix/storage-sqlite";
import { SafetyLayer } from "@helixclaw/safety";
import { WebhookNotifier } from "@helixclaw/safety/notifiers/webhook";
import { GatewayServer } from "../src/server.js";
import { RestTransport } from "../src/transports/rest.js";
import { WebSocketTransport } from "../src/transports/websocket.js";

type GatewayRuntime = {
  stop: () => void;
  safety: SafetyLayer;
  app: Hono;
  wsTransport: WebSocketTransport;
};

let runtime: GatewayRuntime | null = null;
let currentWritePath = "";
let currentWriteContent = "";

function createMockProvider(): Provider {
  return {
    id: providerId("mock"),
    displayName: "Mock Provider",
    listModels: async () => ok([]),
    complete: async (request: CompletionRequest) => {
      return ok(makeResponse(request));
    },
    stream: async (request: CompletionRequest) => {
      return ok(
        new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "done", response: makeResponse(request) });
            controller.close();
          },
        })
      );
    },
  };
}

function findToolResultMessage(request: CompletionRequest): string | null {
  for (const message of request.messages) {
    if (message.role !== "tool") continue;
    for (const part of message.content) {
      if (part.type === "tool_result" && typeof part.content === "string") {
        return part.content;
      }
    }
  }
  return null;
}

function makeResponse(request: CompletionRequest) {
  const toolResult = findToolResultMessage(request);
  if (toolResult) {
    let text = "Completed.";
    if (toolResult.includes("Approval denied")) text = "Cancelled by user.";
    if (toolResult.includes("Approval timed out")) text = "Continuing after timeout.";
    return {
      id: requestId(`req_${crypto.randomUUID()}`),
      model: request.model,
      stopReason: "end_turn",
      message: { role: "assistant", content: [{ type: "text", text }] },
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

  return {
    id: requestId(`req_${crypto.randomUUID()}`),
    model: request.model,
    stopReason: "tool_use",
    message: {
      role: "assistant",
      content: [
        {
          type: "tool_call",
          id: toolCallId(`call_${crypto.randomUUID()}`),
          name: "write_file",
          input: { path: currentWritePath, content: currentWriteContent },
        },
      ],
    },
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

async function waitForSocketEvent(
  socket: FakeSocket,
  predicate: (event: Record<string, unknown>) => boolean,
  timeoutMs = 1500
): Promise<Record<string, unknown>> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const events = socket.messages.map((m) => JSON.parse(m)) as Array<Record<string, unknown>>;
    const match = events.find(predicate);
    if (match) return match;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting for socket event");
}

beforeAll(async () => {
  const dir = await mkdtemp(join(tmpdir(), "hlx-approval-flow-"));
  const sessionDbPath = join(dir, "sessions.db");
  const sessionStorage = new SqliteSessionStorage({ path: sessionDbPath });
  const safety = new SafetyLayer({
    dbPath: join(dir, "approvals.db"),
    timeoutMs: 100,
    requiresApproval: (tool) => (tool.name === "write_file" ? "DATA_MUTATION" : undefined),
  });

  const server = new GatewayServer({
    provider: createMockProvider(),
    model: String(modelId("mock-model")),
    systemPrompt: "test",
    maxTurns: 3,
    sessionDbPath,
    sessionStorage,
    safety,
  });

  const app = new Hono();
  const wsTransport = new WebSocketTransport();
  const restTransport = new RestTransport({
    app,
    bridge: server.bridge(),
    sessionStorage,
    safety,
    broadcast: (event) => server.broadcast(event),
  });

  server.use(restTransport).use(wsTransport);
  await server.start();

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) =>
    app.fetch(new Request(typeof input === "string" ? input : input.toString(), init));

  safety.addNotifier(
    new WebhookNotifier({
      url: "http://localhost/internal/approvals",
      headers: { "x-internal": "true" },
    })
  );

  runtime = {
    stop: () => {
      globalThis.fetch = originalFetch;
    },
    safety,
    app,
    wsTransport,
  };
});

afterAll(async () => {
  runtime?.stop();
  runtime = null;
});

test("approval flow: approve executes write_file", async () => {
  if (!runtime) return;
  const dir = await mkdtemp(join(tmpdir(), "hlx-approval-approve-"));
  const path = join(dir, "test.txt");
  currentWritePath = path;
  currentWriteContent = "hello";

  const socket = new FakeSocket() as unknown as WebSocket;
  runtime.wsTransport.handler().open?.(socket);

  const res = await runtime.app.fetch(
    new Request("http://localhost/api/message", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "write test.txt" }),
    })
  );
  const streamEventsPromise = readNdjson(res);

  await waitForSocketEvent(socket as unknown as FakeSocket, (event) => event.type === "tool_call");

  const approvalsRes = await runtime.app.fetch(new Request("http://localhost/api/approvals"));
  const approvalsJson = (await approvalsRes.json()) as {
    approvals: Array<{ id: string; dryRun: { summary: string } }>;
  };
  expect(approvalsJson.approvals.length).toBe(1);
  expect(approvalsJson.approvals[0]?.dryRun.summary.length).toBeGreaterThan(0);

  const approvalEvent = await waitForSocketEvent(
    socket as unknown as FakeSocket,
    (event) => event.type === "approval_request"
  );
  const approvalId = approvalsJson.approvals[0]!.id;
  expect(approvalEvent?.type).toBe("approval_request");

  await runtime.app.fetch(
    new Request(`http://localhost/api/approvals/${approvalId}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resolvedBy: "test" }),
    })
  );

  await waitForSocketEvent(
    socket as unknown as FakeSocket,
    (event) => event.type === "approval_resolved" && event.status === "approved"
  );

  const approvalsAfter = await runtime.app.fetch(new Request("http://localhost/api/approvals"));
  const approvalsAfterJson = (await approvalsAfter.json()) as { approvals: Array<unknown> };
  expect(approvalsAfterJson.approvals.length).toBe(0);

  const streamEvents = await streamEventsPromise;
  expect(streamEvents.some((event) => event.type === "done")).toBe(true);

  const written = await Bun.file(path).text();
  expect(written).toBe("hello");

  runtime.wsTransport.handler().close?.(socket);
  await rm(dir, { recursive: true, force: true });
});

test("approval flow: deny blocks write_file", async () => {
  if (!runtime) return;
  const dir = await mkdtemp(join(tmpdir(), "hlx-approval-deny-"));
  const path = join(dir, "deny.txt");
  currentWritePath = path;
  currentWriteContent = "blocked";

  const socket = new FakeSocket() as unknown as WebSocket;
  runtime.wsTransport.handler().open?.(socket);

  const res = await runtime.app.fetch(
    new Request("http://localhost/api/message", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "write test.txt", sessionId: `deny-${crypto.randomUUID()}` }),
    })
  );
  const streamEventsPromise = readNdjson(res);

  await waitForSocketEvent(socket as unknown as FakeSocket, (event) => event.type === "tool_call");
  await waitForSocketEvent(
    socket as unknown as FakeSocket,
    (event) => event.type === "approval_request"
  );

  const approvalsRes = await runtime.app.fetch(new Request("http://localhost/api/approvals"));
  const approvalsJson = (await approvalsRes.json()) as {
    approvals: Array<{ id: string }>;
  };
  const approvalId = approvalsJson.approvals[0]!.id;

  await runtime.app.fetch(
    new Request(`http://localhost/api/approvals/${approvalId}/deny`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resolvedBy: "test" }),
    })
  );

  await waitForSocketEvent(
    socket as unknown as FakeSocket,
    (event) => event.type === "approval_resolved" && event.status === "denied"
  );

  const streamEvents = await streamEventsPromise;
  const done = streamEvents.find((event) => event.type === "done") as
    | { finalMessage?: string }
    | undefined;
  expect(done).toBeTruthy();
  expect(done?.finalMessage ?? "").toContain("Cancelled");

  const exists = await Bun.file(path).exists();
  expect(exists).toBe(false);

  runtime.wsTransport.handler().close?.(socket);
  await rm(dir, { recursive: true, force: true });
});

test("approval flow: timeout marks request and continues", async () => {
  if (!runtime) return;
  const dir = await mkdtemp(join(tmpdir(), "hlx-approval-timeout-"));
  const path = join(dir, "timeout.txt");
  currentWritePath = path;
  currentWriteContent = "timeout";

  const socket = new FakeSocket() as unknown as WebSocket;
  runtime.wsTransport.handler().open?.(socket);

  const res = await runtime.app.fetch(
    new Request("http://localhost/api/message", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "write test.txt",
        sessionId: `timeout-${crypto.randomUUID()}`,
      }),
    })
  );
  const streamEventsPromise = readNdjson(res);

  await new Promise((resolve) => setTimeout(resolve, 150));

  const approvalsRes = await runtime.app.fetch(new Request("http://localhost/api/approvals"));
  const approvalsJson = (await approvalsRes.json()) as {
    approvals: Array<{ id: string }>;
    history: Array<{ status: string }>;
  };
  expect(approvalsJson.approvals.length).toBe(0);
  expect(approvalsJson.history.some((entry) => entry.status === "timeout")).toBe(true);

  const streamEvents = await streamEventsPromise;
  expect(streamEvents.some((event) => event.type === "done")).toBe(true);

  const exists = await Bun.file(path).exists();
  expect(exists).toBe(false);

  runtime.wsTransport.handler().close?.(socket);
  await rm(dir, { recursive: true, force: true });
});
