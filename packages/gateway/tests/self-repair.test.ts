import { test, expect } from "bun:test";
import { err, ok, providerId, requestId, type CompletionRequest, type Provider } from "@helix/ai";
import { SelfRepair } from "../src/self-repair.js";

function createProvider(getShouldFail: () => boolean): Provider {
  return {
    id: providerId("ollama"),
    displayName: "Mock",
    listModels: async () => ok([]),
    complete: async (request: CompletionRequest) => {
      if (getShouldFail()) return err(new Error("fail"));
      return ok({
        id: requestId("req_1"),
        model: request.model,
        stopReason: "end_turn",
        message: { role: "assistant", content: [{ type: "text", text: "ok" }] },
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
    stream: async () => err(new Error("not used")),
  };
}

test("SelfRepair aborts stuck sessions and marks stuck ticks", async () => {
  const aborted: string[] = [];
  const episodeWrites: string[] = [];
  const broadcast: Array<Record<string, unknown>> = [];

  const bridge = {
    runningSessions: () => [{ id: "s1", startedAt: Date.now() - 10_000 }],
    abort: (id: string) => aborted.push(id),
    memory: () => ({
      writeEpisode: async (summary: string) => {
        episodeWrites.push(summary);
        return { ok: true, value: "id" } as const;
      },
      stats: async () => ({}) as const,
      init: async () => {},
      decay: async () => {},
    }),
    provider: () => createProvider(() => false),
    model: () => "model-x",
  } as unknown as Parameters<typeof SelfRepair>[0]["bridge"];

  const stuck: Array<{ id: string; ruleId: string }> = [{ id: "t1", ruleId: "r1" }];
  const tickErrors: Array<{ id: string; error: string }> = [];
  const released: string[] = [];

  const scheduler = {
    stuckTicks: () => stuck,
    markTickError: (id: string, error: string) => tickErrors.push({ id, error }),
    releaseLock: (ruleId: string) => released.push(ruleId),
    pause: () => {},
    resume: () => {},
  } as unknown as Parameters<typeof SelfRepair>[0]["scheduler"];

  const selfRepair = new SelfRepair({
    bridge,
    scheduler,
    stuckThresholdMs: 1,
    broadcast: (event) => broadcast.push(event as Record<string, unknown>),
  });

  await selfRepair.runOnce({ forceProviderCheck: true });

  expect(aborted).toEqual(["s1"]);
  expect(episodeWrites.length).toBe(1);
  expect(tickErrors[0]?.id).toBe("t1");
  expect(released[0]).toBe("r1");
  expect(broadcast.some((e) => e.action === "aborted_stuck")).toBe(true);
  expect(broadcast.some((e) => e.action === "released_stuck_tick")).toBe(true);
});

test("SelfRepair pauses and resumes scheduler based on provider health", async () => {
  let shouldFail = true;
  const provider = createProvider(() => shouldFail);
  let paused = 0;
  let resumed = 0;
  const broadcast: Array<Record<string, unknown>> = [];

  const bridge = {
    runningSessions: () => [],
    abort: () => {},
    memory: () => undefined,
    provider: () => provider,
    model: () => "model-x",
  } as unknown as Parameters<typeof SelfRepair>[0]["bridge"];

  const scheduler = {
    stuckTicks: () => [],
    markTickError: () => {},
    releaseLock: () => {},
    pause: () => {
      paused += 1;
    },
    resume: () => {
      resumed += 1;
    },
  } as unknown as Parameters<typeof SelfRepair>[0]["scheduler"];

  const selfRepair = new SelfRepair({ bridge, scheduler, broadcast: (e) => broadcast.push(e as Record<string, unknown>) });

  await selfRepair.runOnce({ forceProviderCheck: true });
  await selfRepair.runOnce({ forceProviderCheck: true });
  await selfRepair.runOnce({ forceProviderCheck: true });

  expect(paused).toBe(1);
  expect(broadcast.some((e) => e.action === "provider_unhealthy")).toBe(true);

  shouldFail = false;
  await selfRepair.runOnce({ forceProviderCheck: true });

  expect(resumed).toBe(1);
  expect(broadcast.some((e) => e.action === "provider_recovered")).toBe(true);
});
