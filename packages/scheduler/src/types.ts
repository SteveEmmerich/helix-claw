import type { Result } from "@helix/ai";

export interface ScheduleWindow {
  readonly start: string;
  readonly end: string;
  readonly timezone?: string;
  readonly days?: readonly number[];
}

export interface ScheduleRule {
  readonly id: string;
  readonly description: string;
  readonly interval?: number;
  readonly cron?: string;
  readonly events?: readonly string[];
  readonly window?: ScheduleWindow;
  readonly prompt: string;
  readonly contextNote?: string;
}

export interface TickRecord {
  readonly id: string;
  readonly ruleId: string;
  readonly status: "running" | "completed" | "failed" | "skipped" | "timeout" | "interrupted";
  readonly startedAt: number;
  readonly finishedAt?: number;
  readonly error?: string;
}

export interface SchedulerStatus {
  readonly running: boolean;
  readonly ruleCount: number;
  readonly activeTicks: number;
}

export interface TickOutcome {
  readonly costUsd?: number;
  readonly turns?: number;
  readonly error?: string;
}

export interface SchedulerConfig {
  readonly run: (input: {
    rule: ScheduleRule;
    sessionId: string;
    prompt: string;
    signal: AbortSignal;
  }) => Promise<Result<TickOutcome>>;
  readonly dbPath?: string;
  readonly tickTimeoutMs?: number;
}
