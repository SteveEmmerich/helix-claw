import { test, expect } from "bun:test";
import { HelixAgentBridge } from "../src/bridge.js";
import type { Provider, CompletionRequest } from "@helix/ai";
import { ok, providerId, requestId } from "@helix/ai";
import { SafetyLayer } from "@helixclaw/safety";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

function makeToolCallProvider(): Provider {
  return {
    id: providerId("mock"),
    displayName: "Mock",
    listModels: async () => ok([]),
    complete: async () => {
      throw new Error("not used");
    },
    stream: async (request: CompletionRequest) => {
      const response = {
        id: requestId("req_1"),
        model: request.model,
        stopReason: "tool_use" as const,
        message: {
          role: "assistant",
          content: [
            {
              type: "tool_call" as const,
              id: "call_1",
              name: "skill_execute",
              input: { skillId: "alpha", scriptName: "index.ts", input: { ok: true } },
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

      return ok(
        new ReadableStream({
          start(controller) {
            controller.enqueue({ type: "done", response });
            controller.close();
          },
        })
      );
    },
  };
}

test("skill_execute tool routes to skillLoader.execute and is not safety-wrapped", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hlx-safety-"));
  let called = false;
  let received = null as null | { skillId: string; script: string };

  const skillLoader = {
    discover: async () => [],
    activate: async () => ({ instructions: "", requiresApproval: [] }),
    execute: async (args: { skillId: string; script: string }) => {
      called = true;
      received = { skillId: args.skillId, script: args.script };
      return { success: true, output: "ok" };
    },
  };

  const safety = new SafetyLayer({
    dbPath: join(dir, "db.sqlite"),
    readOnlyTools: ["skill_execute"],
    requiresApproval: () => "DATA_MUTATION",
  });

  const bridge = new HelixAgentBridge({
    provider: makeToolCallProvider(),
    model: "mock-model",
    safety,
    skillLoader,
    sessionDbPath: join(dir, "sessions.db"),
  });

  const events: Array<{ type: string }> = [];
  for await (const event of bridge.send("run")) {
    events.push(event as { type: string });
  }

  expect(called).toBe(true);
  expect(received?.skillId).toBe("alpha");
  expect(received?.script).toBe("index.ts");
  expect(safety.pending()).toHaveLength(0);
  expect(events.some((e) => e.type === "tool_result")).toBe(true);
  await rm(dir, { recursive: true, force: true });
});
