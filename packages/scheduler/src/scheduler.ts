import { Database } from "bun:sqlite";
import { ok } from "@helix/ai";
import Cron from "croner";
import type {
  ScheduleRule,
  SchedulerConfig,
  SchedulerStatus,
  TickOutcome,
  TickRecord,
} from "./types.js";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS tick_records (
    id TEXT PRIMARY KEY,
    rule_id TEXT NOT NULL,
    status TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    finished_at INTEGER,
    error TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_tick_rule ON tick_records(rule_id);
  CREATE INDEX IF NOT EXISTS idx_tick_started ON tick_records(started_at DESC);

  CREATE TABLE IF NOT EXISTS tick_locks (
    rule_id TEXT PRIMARY KEY,
    locked_at INTEGER NOT NULL
  );
`;

function nowMs(): number {
  return Date.now();
}

function makePrompt(rule: ScheduleRule): string {
  return rule.contextNote ? `${rule.prompt}\n\nContext: ${rule.contextNote}` : rule.prompt;
}

function withinWindow(window: ScheduleRule["window"], date: Date): boolean {
  if (!window) return true;
  const days = window.days;
  if (days && !days.includes(date.getDay())) return false;

  const tz = window.timezone;
  const format = tz
    ? new Intl.DateTimeFormat("en-US", {
        timeZone: tz,
        hour12: false,
        hour: "2-digit",
        minute: "2-digit",
      })
    : new Intl.DateTimeFormat("en-US", {
        hour12: false,
        hour: "2-digit",
        minute: "2-digit",
      });

  const parts = format.formatToParts(date);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  const current = hour * 60 + minute;

  const [startH, startM] = window.start.split(":").map((v) => Number(v));
  const [endH, endM] = window.end.split(":").map((v) => Number(v));
  const start = (startH ?? 0) * 60 + (startM ?? 0);
  const end = (endH ?? 0) * 60 + (endM ?? 0);

  if (start <= end) return current >= start && current <= end;
  return current >= start || current <= end;
}

export class Scheduler {
  readonly #config: SchedulerConfig;
  readonly #db: Database.Database;
  readonly #rules = new Map<string, ScheduleRule>();
  readonly #jobs = new Map<string, Cron>();
  readonly #intervals = new Map<string, number>();
  readonly #running = new Set<string>();
  readonly #eventIndex = new Map<string, Set<string>>();
  #started = false;
  #paused = false;

  constructor(config: SchedulerConfig) {
    this.#config = config;
    const dbPath = config.dbPath ?? `${process.env.HOME ?? ""}/.hlxclaw/scheduler.db`;
    this.#db = new Database(dbPath, { create: true });
    this.#db.exec(SCHEMA);
  }

  async start(): Promise<void> {
    if (this.#started) return;
    if (this.#paused) this.#paused = false;
    this.#started = true;
    this.#db.query("UPDATE tick_records SET status = 'interrupted' WHERE status = 'running'").run();
    this.#db.query("DELETE FROM tick_locks").run();

    for (const rule of this.#rules.values()) {
      this.#schedule(rule);
    }
  }

  async stop(): Promise<void> {
    for (const job of this.#jobs.values()) job.stop();
    for (const id of this.#intervals.values()) clearInterval(id);
    this.#jobs.clear();
    this.#intervals.clear();
    this.#started = false;
  }

  pause(): void {
    if (!this.#started) return;
    void this.stop();
    this.#paused = true;
  }

  resume(): void {
    if (!this.#paused) return;
    void this.start();
    this.#paused = false;
  }

  isRunning(): boolean {
    return this.#started;
  }

  lastTickAt(): number | null {
    const row = this.#db
      .query("SELECT started_at as started FROM tick_records ORDER BY started_at DESC LIMIT 1")
      .get() as { started?: number } | undefined;
    return row?.started ?? null;
  }

  stuckTicks(thresholdMs: number): Array<{ id: string; ruleId: string; startedAt: number }> {
    const cutoff = nowMs() - thresholdMs;
    const rows = this.#db
      .query(
        "SELECT id, rule_id, started_at FROM tick_records WHERE status = 'running' AND started_at < ?"
      )
      .all(cutoff) as Array<{ id: string; rule_id: string; started_at: number }>;
    return rows.map((row) => ({
      id: row.id,
      ruleId: row.rule_id,
      startedAt: row.started_at,
    }));
  }

  markTickError(id: string, error: string): void {
    this.#db
      .query("UPDATE tick_records SET status = 'failed', finished_at = ?, error = ? WHERE id = ?")
      .run(nowMs(), error, id);
  }

  releaseLock(ruleId: string): void {
    this.#releaseLock(ruleId);
  }

  addRule(rule: ScheduleRule): void {
    this.#rules.set(rule.id, rule);
    this.#indexEvents(rule);
    if (this.#started) this.#schedule(rule);
  }

  removeRule(id: string): void {
    this.#rules.delete(id);
    this.#jobs.get(id)?.stop();
    this.#jobs.delete(id);
    const interval = this.#intervals.get(id);
    if (interval) clearInterval(interval);
    this.#intervals.delete(id);
    for (const set of this.#eventIndex.values()) set.delete(id);
  }

  emit(eventId: string): void {
    const rules = this.#eventIndex.get(eventId);
    if (!rules) return;
    for (const id of rules) {
      const rule = this.#rules.get(id);
      if (rule) this.#tick(rule, "event");
    }
  }

  status(): SchedulerStatus {
    return {
      running: this.#started,
      ruleCount: this.#rules.size,
      activeTicks: this.#running.size,
    };
  }

  history(limit = 50): TickRecord[] {
    const rows = this.#db
      .query(
        "SELECT id, rule_id, status, started_at, finished_at, error FROM tick_records ORDER BY started_at DESC LIMIT ?"
      )
      .all(limit) as Array<{
      id: string;
      rule_id: string;
      status: string;
      started_at: number;
      finished_at: number | null;
      error: string | null;
    }>;

    return rows.map((r) => ({
      id: r.id,
      ruleId: r.rule_id,
      status: r.status as TickRecord["status"],
      startedAt: r.started_at,
      finishedAt: r.finished_at ?? undefined,
      error: r.error ?? undefined,
    }));
  }

  #schedule(rule: ScheduleRule): void {
    if (rule.cron) {
      const job = new Cron(rule.cron, () => this.#tick(rule, "cron"));
      this.#jobs.set(rule.id, job);
    }

    if (rule.interval && rule.interval > 0) {
      const id = setInterval(
        () => this.#tick(rule, "interval"),
        rule.interval * 60_000
      ) as unknown as number;
      this.#intervals.set(rule.id, id);
    }
  }

  #indexEvents(rule: ScheduleRule): void {
    if (!rule.events) return;
    for (const eventId of rule.events) {
      const set = this.#eventIndex.get(eventId) ?? new Set<string>();
      set.add(rule.id);
      this.#eventIndex.set(eventId, set);
    }
  }

  #tick(rule: ScheduleRule, reason: string): void {
    if (!withinWindow(rule.window, new Date())) {
      this.#record({ rule, status: "skipped", error: "outside-window" });
      return;
    }

    if (this.#running.has(rule.id)) {
      this.#record({ rule, status: "skipped", error: `already-running:${reason}` });
      return;
    }

    if (!this.#acquireLock(rule.id)) {
      this.#record({ rule, status: "skipped", error: `lock-held:${reason}` });
      return;
    }

    this.#running.add(rule.id);
    const controller = new AbortController();
    const timeout = this.#config.tickTimeoutMs ?? 5 * 60_000;
    const timer = setTimeout(() => controller.abort(), timeout);

    this.#record({ rule, status: "running" });

    const sessionId = `scheduler:${rule.id}`;
    const prompt = makePrompt(rule);

    this.#config
      .run({ rule, sessionId, prompt, signal: controller.signal })
      .then((result) => {
        if (!result.ok) {
          this.#record({ rule, status: "failed", error: result.error.message });
          return;
        }
        if (result.value.error) {
          this.#record({ rule, status: "failed", error: result.value.error });
          return;
        }
        const status = controller.signal.aborted ? "timeout" : "completed";
        this.#record({ rule, status });
      })
      .catch((e) => {
        const message = e instanceof Error ? e.message : String(e);
        this.#record({ rule, status: "failed", error: message });
      })
      .finally(() => {
        clearTimeout(timer);
        this.#running.delete(rule.id);
        this.#releaseLock(rule.id);
      });
  }

  #record(input: { rule: ScheduleRule; status: TickRecord["status"]; error?: string }): void {
    const id = crypto.randomUUID();
    const startedAt = nowMs();
    const finishedAt = input.status === "running" ? null : nowMs();
    this.#db
      .query(
        "INSERT INTO tick_records (id, rule_id, status, started_at, finished_at, error) VALUES (?, ?, ?, ?, ?, ?)"
      )
      .run(id, input.rule.id, input.status, startedAt, finishedAt, input.error ?? null);
  }

  #acquireLock(ruleId: string): boolean {
    try {
      this.#db
        .query("INSERT INTO tick_locks (rule_id, locked_at) VALUES (?, ?)")
        .run(ruleId, nowMs());
      return true;
    } catch {
      return false;
    }
  }

  #releaseLock(ruleId: string): void {
    this.#db.query("DELETE FROM tick_locks WHERE rule_id = ?").run(ruleId);
  }
}

export function makeNoopRunner(): SchedulerConfig["run"] {
  return async () => ok({} as TickOutcome);
}
