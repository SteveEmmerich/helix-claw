import { describe, it, expect } from "bun:test";
import { SafetyLayer } from "../src/index.js";
import type { ToolDefinition } from "@helix/ai";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

const delay = (ms: number) => new Promise((res) => setTimeout(res, ms));

describe("SafetyLayer", () => {
  it("read-only tools bypass safety layer", async () => {
    const dir = await mkdtemp(join(tmpdir(), "hlx-safety-"));
    const safety = new SafetyLayer({ dbPath: join(dir, "db.sqlite") });

    let calls = 0;
    const tool: ToolDefinition<{ path: string }, string> = {
      name: "read_file",
      description: "read",
      inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      execute: async () => {
        calls += 1;
        return "ok";
      },
    };

    const wrapped = safety.wrap(tool);
    const out = await wrapped.execute({ path: "x" }, new AbortController().signal);
    expect(out).toBe("ok");
    expect(calls).toBe(1);
    expect(safety.pending()).toHaveLength(0);

    await rm(dir, { recursive: true, force: true });
  });

  it("DATA_MUTATION tool triggers approval flow", async () => {
    const dir = await mkdtemp(join(tmpdir(), "hlx-safety-"));
    const safety = new SafetyLayer({ dbPath: join(dir, "db.sqlite"), timeoutMs: 2000 });

    let executed = false;
    const tool: ToolDefinition<{ records: unknown[] }, string> = {
      name: "db_write",
      description: "write",
      inputSchema: { type: "object", properties: { records: { type: "array", items: { type: "object", properties: {} } } }, required: ["records"] },
      execute: async () => {
        executed = true;
        return "done";
      },
    };

    const wrapped = safety.wrap(tool);
    const execPromise = wrapped.execute({ records: [{ id: 1 }] }, new AbortController().signal);

    const pending = safety.pending();
    expect(pending.length).toBe(1);
    expect(pending[0]?.dryRun.summary.length).toBeGreaterThan(0);

    await safety.approve(pending[0]!.id, "test");
    const result = await execPromise;
    expect(result).toBe("done");
    expect(executed).toBe(true);

    await rm(dir, { recursive: true, force: true });
  });

  it("DENY cancels and attempts rollback", async () => {
    const dir = await mkdtemp(join(tmpdir(), "hlx-safety-"));
    let denied = false;
    const safety = new SafetyLayer({
      dbPath: join(dir, "db.sqlite"),
      timeoutMs: 2000,
      onDeny: () => { denied = true; },
    });

    const tool: ToolDefinition = {
      name: "db_delete",
      description: "delete",
      inputSchema: { type: "object", properties: {}, required: [] },
      execute: async () => "ok",
    };

    const wrapped = safety.wrap(tool);
    const execPromise = wrapped.execute({}, new AbortController().signal);

    const pending = safety.pending();
    await safety.deny(pending[0]!.id, "test");

    await expect(execPromise).rejects.toThrow();
    expect(denied).toBe(true);

    await rm(dir, { recursive: true, force: true });
  });

  it("TIMEOUT cancels action only", async () => {
    const dir = await mkdtemp(join(tmpdir(), "hlx-safety-"));
    const safety = new SafetyLayer({ dbPath: join(dir, "db.sqlite"), timeoutMs: 50 });

    const tool: ToolDefinition = {
      name: "http_post",
      description: "post",
      inputSchema: { type: "object", properties: {}, required: [] },
      execute: async () => "ok",
    };

    const wrapped = safety.wrap(tool);
    const execPromise = wrapped.execute({}, new AbortController().signal);

    await expect(execPromise).rejects.toThrow("Approval timed out");
    await delay(10);

    await rm(dir, { recursive: true, force: true });
  });
});
