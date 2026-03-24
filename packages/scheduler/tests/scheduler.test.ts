import { describe, it, expect } from "bun:test";
import { Scheduler } from "../src/index.js";
import { ok } from "@helix/ai";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const delay = (ms: number) => new Promise((res) => setTimeout(res, ms));

function formatTime(date: Date): string {
  const h = date.getHours().toString().padStart(2, "0");
  const m = date.getMinutes().toString().padStart(2, "0");
  return `${h}:${m}`;
}

describe("Scheduler", () => {
  it("fires interval rules", async () => {
    const dir = await mkdtemp(join(tmpdir(), "hlx-sched-"));
    const scheduler = new Scheduler({
      dbPath: join(dir, "db.sqlite"),
      run: async () => ok({}),
    });

    scheduler.addRule({ id: "r1", description: "t", interval: 0.001, prompt: "hi" });
    await scheduler.start();
    await delay(120);

    const history = scheduler.history();
    expect(history.length).toBeGreaterThan(0);
    await scheduler.stop();
    await delay(50);
    await rm(dir, { recursive: true, force: true });
  });

  it("skips when already running", async () => {
    const dir = await mkdtemp(join(tmpdir(), "hlx-sched-"));
    const scheduler = new Scheduler({
      dbPath: join(dir, "db.sqlite"),
      run: async () => {
        await delay(150);
        return ok({});
      },
    });

    scheduler.addRule({ id: "r2", description: "t", interval: 0.001, prompt: "hi" });
    await scheduler.start();
    await delay(180);

    const history = scheduler.history();
    const skipped = history.find((h) => h.status === "skipped");
    expect(skipped?.error?.startsWith("already-running")).toBe(true);
    await scheduler.stop();
    await delay(50);
    await rm(dir, { recursive: true, force: true });
  });

  it("records outside-window skips", async () => {
    const dir = await mkdtemp(join(tmpdir(), "hlx-sched-"));
    const scheduler = new Scheduler({
      dbPath: join(dir, "db.sqlite"),
      run: async () => ok({}),
    });

    const now = new Date();
    const start = new Date(now.getTime() + 2 * 60 * 60 * 1000);
    const end = new Date(now.getTime() + 3 * 60 * 60 * 1000);

    scheduler.addRule({
      id: "r3",
      description: "t",
      events: ["trigger"],
      window: { start: formatTime(start), end: formatTime(end) },
      prompt: "hi",
    });

    await scheduler.start();
    scheduler.emit("trigger");
    await delay(100);

    const history = scheduler.history();
    const skipped = history.find((h) => h.ruleId === "r3");
    expect(skipped?.error).toBe("outside-window");
    await scheduler.stop();
    await delay(20);
    await rm(dir, { recursive: true, force: true });
  });

  it("persists history across restart", async () => {
    const dir = await mkdtemp(join(tmpdir(), "hlx-sched-"));
    const dbPath = join(dir, "db.sqlite");

    const scheduler = new Scheduler({
      dbPath,
      run: async () => ok({}),
    });

    scheduler.addRule({ id: "r4", description: "t", events: ["go"], prompt: "hi" });
    await scheduler.start();
    scheduler.emit("go");
    await delay(20);
    await scheduler.stop();

    const scheduler2 = new Scheduler({
      dbPath,
      run: async () => ok({}),
    });

    const history = scheduler2.history();
    expect(history.length).toBeGreaterThan(0);
    await scheduler2.stop();
    await delay(50);
    await rm(dir, { recursive: true, force: true });
  });
});
