import { test, expect } from "bun:test";
import { streamNdjson } from "../src/stream.js";
import type { GatewayEvent } from "@helixclaw/gateway";

function makeResponse(lines: string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      for (const line of lines) {
        controller.enqueue(encoder.encode(line));
      }
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

test("streamNdjson parses single-line NDJSON", async () => {
  const res = makeResponse([JSON.stringify({ type: "text_delta", delta: "hi" }) + "\n"]);
  const events: GatewayEvent[] = [];
  for await (const event of streamNdjson(res)) events.push(event);
  expect(events[0]?.type).toBe("text_delta");
});

test("streamNdjson handles split chunks", async () => {
  const chunk1 = '{"type":"text_delta","delta":"he';
  const chunk2 = 'llo"}\n{"type":"done","finalMessage":"ok","costUsd":0,"turns":1,"totalTokens":1,"durationMs":1}\n';
  const res = makeResponse([chunk1, chunk2]);
  const events: GatewayEvent[] = [];
  for await (const event of streamNdjson(res)) events.push(event);
  expect(events.length).toBe(2);
  expect(events[1]?.type).toBe("done");
});

test("streamNdjson skips malformed JSON", async () => {
  const res = makeResponse(["{bad}\n", '{"type":"text_delta","delta":"ok"}\n']);
  const events: GatewayEvent[] = [];
  for await (const event of streamNdjson(res)) events.push(event);
  expect(events.length).toBe(1);
});
