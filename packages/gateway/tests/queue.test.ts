import { describe, expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { modelId, ok, providerId, requestId, type CompletionResponse, type StreamEvent } from "@helix/ai";
import type { Provider } from "@helix/ai";
import { HelixAgentBridge } from "../src/bridge.js";

function streamFromResponse(resp: CompletionResponse): ReadableStream<StreamEvent> {
  return new ReadableStream<StreamEvent>({
    start(controller) {
      const textParts = resp.message.content.filter((c) => c.type === "text");
      for (const part of textParts) {
        if (part.type === "text") controller.enqueue({ type: "text_delta", delta: part.text });
      }
      controller.enqueue({ type: "done", response: resp });
      controller.close();
    },
  });
}

function makeTextResponse(text: string): CompletionResponse {
  return {
    id: requestId("resp_1"),
    model: modelId("mock-model"),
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
    durationMs: 10,
  };
}

function makeControlledStream(text: string) {
  let controller: ReadableStreamDefaultController<StreamEvent> | null = null;
  const stream = new ReadableStream<StreamEvent>({
    start(c) {
      controller = c;
    },
  });
  const finish = () => {
    if (!controller) return;
    controller.enqueue({ type: "text_delta", delta: text });
    controller.enqueue({ type: "done", response: makeTextResponse(text) });
    controller.close();
  };
  return { stream, finish };
}

function makeProvider(controlled: { stream: ReadableStream<StreamEvent>; finish: () => void }): Provider {
  let callIndex = 0;
  return {
    id: providerId("mock"),
    displayName: "Mock",
    listModels: async () => ok([]),
    complete: async () => ok(makeTextResponse("ok")),
    stream: async () => {
      callIndex += 1;
      if (callIndex === 1) return ok(controlled.stream);
      return ok(streamFromResponse(makeTextResponse("queued")));
    },
  };
}

describe("Session queue", () => {
  test("queues messages when session is running and processes in order", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hlx-queue-"));
    const dbPath = join(dir, "sessions.db");
    const controlled = makeControlledStream("first");
    const provider = makeProvider(controlled);
    const bridge = new HelixAgentBridge({ provider, model: "mock-model", sessionDbPath: dbPath });
    const events: string[] = [];
    bridge.setBroadcast((event) => {
      if (event.type === "queue_processing") events.push(`processing:${event.remaining}`);
      if (event.type === "done") events.push(`done:${event.finalMessage}`);
    });

    const iter1 = bridge.send("first", "session-1", { source: "rest" });
    const iter2 = bridge.send("second", "session-1", { source: "rest" });

    const queuedEvent = await iter2[Symbol.asyncIterator]().next();
    expect(queuedEvent.value?.type).toBe("message_queued");

    controlled.finish();
    for await (const _event of iter1) {
      // drain
    }

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(events.some((e) => e.startsWith("processing"))).toBeTrue();
    expect(events.some((e) => e.includes("done:queued"))).toBeTrue();
  });

  test("queue limit enforced", async () => {
    const dir = mkdtempSync(join(tmpdir(), "hlx-queue-"));
    const dbPath = join(dir, "sessions.db");
    const controlled = makeControlledStream("first");
    const provider = makeProvider(controlled);
    const bridge = new HelixAgentBridge({ provider, model: "mock-model", sessionDbPath: dbPath });

    bridge.send("first", "session-1", { source: "rest" });
    await new Promise((resolve) => setTimeout(resolve, 10));
    const iterables = [];
    for (let i = 0; i < 11; i++) {
      iterables.push(bridge.send(`msg-${i}`, "session-1", { source: "rest" }));
    }
    const last = await iterables[10][Symbol.asyncIterator]().next();
    expect(last.value?.type).toBe("error");
  });
});
