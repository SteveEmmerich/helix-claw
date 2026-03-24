import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { modelId } from "@helix/ai";
import type { Provider } from "@helix/ai";
import type { MemoryManager } from "@helix/memory";
import type { Scheduler } from "@helixclaw/scheduler";
import type { HelixAgentBridge } from "./bridge.js";
import type { GatewayEvent } from "./types.js";

export interface SelfRepairConfig {
  readonly bridge: HelixAgentBridge;
  readonly scheduler: Scheduler;
  readonly checkIntervalMs?: number;
  readonly stuckThresholdMs?: number;
  readonly memory?: MemoryManager;
  readonly broadcast?: (event: GatewayEvent) => void;
}

export interface SelfRepairStatus {
  running: boolean;
  lastCheckAt: Date | null;
  stuckSessionsRecovered: number;
  stuckTicksRecovered: number;
  providerHealthy: boolean;
  providerFailures: number;
}

export class SelfRepair {
  readonly #config: SelfRepairConfig;
  #timer: ReturnType<typeof setInterval> | null = null;
  #lastProviderCheck = 0;
  #providerFailures = 0;
  #providerHealthy = true;
  #stuckSessionsRecovered = 0;
  #stuckTicksRecovered = 0;
  #lastCheckAt: Date | null = null;

  constructor(config: SelfRepairConfig) {
    this.#config = config;
  }

  start(): void {
    if (this.#timer) return;
    const interval = this.#config.checkIntervalMs ?? 60_000;
    this.#timer = setInterval(() => {
      this.#runChecks().catch((e) => console.error("[self-repair] check failed:", e));
    }, interval);
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  status(): SelfRepairStatus {
    return {
      running: Boolean(this.#timer),
      lastCheckAt: this.#lastCheckAt,
      stuckSessionsRecovered: this.#stuckSessionsRecovered,
      stuckTicksRecovered: this.#stuckTicksRecovered,
      providerHealthy: this.#providerHealthy,
      providerFailures: this.#providerFailures,
    };
  }

  async runOnce(opts?: { forceProviderCheck?: boolean; now?: number }): Promise<void> {
    await this.#runChecks(opts);
  }

  async #runChecks(opts?: { forceProviderCheck?: boolean; now?: number }): Promise<void> {
    const now = opts?.now ?? Date.now();
    this.#lastCheckAt = new Date(now);
    const threshold = this.#config.stuckThresholdMs ?? 300_000;
    await this.#checkStuckSessions(threshold);
    await this.#checkStuckTicks(threshold);
    await this.#checkProviderHealth(now, opts?.forceProviderCheck ?? false);
    await this.#checkMemoryHealth();
    await this.#checkDiskSpace();
  }

  async #checkStuckSessions(thresholdMs: number): Promise<void> {
    const running = this.#config.bridge.runningSessions();
    for (const session of running) {
      if (Date.now() - session.startedAt < thresholdMs) continue;
      console.warn(
        `[self-repair] Session ${session.id} stuck for ${Math.round(
          (Date.now() - session.startedAt) / 60000
        )}min — aborting`
      );
      this.#config.bridge.abort(session.id);
      this.#stuckSessionsRecovered += 1;
      const memory = this.#config.memory ?? this.#config.bridge.memory();
      await memory?.writeEpisode(`Session ${session.id} was aborted (stuck)`, "aborted", {
        sessionId: session.id,
        importance: 0.7,
      });
      this.#config.broadcast?.({
        type: "self_repair",
        action: "aborted_stuck",
        sessionId: session.id,
      } as GatewayEvent);
    }
  }

  async #checkStuckTicks(thresholdMs: number): Promise<void> {
    const stuck = this.#config.scheduler.stuckTicks(thresholdMs);
    for (const tick of stuck) {
      console.warn(`[self-repair] Tick ${tick.id} stuck — marking as error`);
      this.#config.scheduler.markTickError(tick.id, "Stuck job recovered");
      this.#config.scheduler.releaseLock(tick.ruleId);
      this.#stuckTicksRecovered += 1;
      this.#config.broadcast?.({
        type: "self_repair",
        action: "released_stuck_tick",
        tickId: tick.id,
      } as GatewayEvent);
    }
  }

  async #checkProviderHealth(now: number, force = false): Promise<void> {
    if (!force && now - this.#lastProviderCheck < 300_000) return;
    this.#lastProviderCheck = now;
    const provider = this.#config.bridge.provider() as Provider;
    try {
      const res = await provider.complete({
        model: modelId(this.#config.bridge.model()),
        messages: [{ role: "user", content: "ok" }],
        maxTokens: 1,
      });
      if (!res.ok) throw res.error;
      if (!this.#providerHealthy) {
        this.#providerHealthy = true;
        this.#providerFailures = 0;
        this.#config.scheduler.resume();
        this.#config.broadcast?.({
          type: "self_repair",
          action: "provider_recovered",
        } as GatewayEvent);
      }
    } catch (_e) {
      this.#providerFailures += 1;
      this.#providerHealthy = false;
      if (this.#providerFailures >= 3) {
        console.warn("[self-repair] Provider unhealthy — pausing scheduler");
        this.#config.scheduler.pause();
        this.#config.broadcast?.({
          type: "self_repair",
          action: "provider_unhealthy",
        } as GatewayEvent);
      }
    }
  }

  async #checkMemoryHealth(): Promise<void> {
    const memory = this.#config.memory ?? this.#config.bridge.memory();
    if (!memory) return;
    try {
      await memory.stats();
    } catch (e) {
      console.error("[self-repair] Memory DB check failed:", e);
      try {
        await memory.init();
      } catch (initError) {
        console.error("[self-repair] Memory DB reinit failed:", initError);
      }
    }
  }

  async #checkDiskSpace(): Promise<void> {
    const base = join(homedir(), ".hlx");
    const size = await dirSize(base).catch(() => 0);
    if (size > 1_000_000_000) {
      console.warn("[self-repair] ~/.hlx exceeded 1GB — triggering memory decay");
      const memory = this.#config.memory ?? this.#config.bridge.memory();
      await memory?.decay();
    }
    if (size > 5_000_000_000) {
      this.#config.broadcast?.({
        type: "self_repair",
        action: "disk_pressure",
      } as GatewayEvent);
    }
  }
}

async function dirSize(path: string): Promise<number> {
  let total = 0;
  let entries: string[] = [];
  try {
    entries = await readdir(path);
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = join(path, entry);
    const st = await stat(full);
    if (st.isDirectory()) {
      total += await dirSize(full);
    } else {
      total += st.size;
    }
  }
  return total;
}
