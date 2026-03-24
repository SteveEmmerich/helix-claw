import { test, expect } from "bun:test";
import { Hono } from "hono";
import { RestTransport } from "../src/transports/rest.js";
import { WebSocketTransport } from "../src/transports/websocket.js";
import { SafetyLayer } from "@helixclaw/safety";
import { WebhookNotifier } from "@helixclaw/safety/notifiers/webhook";
import type { AgentBridge } from "../src/types.js";
import type { ToolDefinition } from "@helix/ai";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";

class FakeSocket {
  readonly messages: string[] = [];
  send(message: string) {
    this.messages.push(message);
  }
  close() {}
}

test("approval webhook broadcasts and resolve events fire", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hlx-approvals-"));
  const safety = new SafetyLayer({ dbPath: join(dir, "db.sqlite"), timeoutMs: 2000 });

  const bridge: AgentBridge = {
    send: async function* () {},
    abort: () => {},
    sessions: () => [],
  };

  const app = new Hono();
  const wsTransport = new WebSocketTransport();
  await wsTransport.start(bridge);
  const restTransport = new RestTransport({
    app,
    bridge,
    safety,
    broadcast: (event) => wsTransport.broadcast(event),
  });
  await restTransport.start(bridge);

  const socket = new FakeSocket() as unknown as WebSocket;
  wsTransport.handler().open?.(socket);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = (input: RequestInfo | URL, init?: RequestInit) =>
    app.fetch(new Request(typeof input === "string" ? input : input.toString(), init));

  safety.addNotifier(
    new WebhookNotifier({
      url: "http://localhost/internal/approvals",
      headers: { "x-internal": "true" },
    })
  );

  const tool: ToolDefinition = {
    name: "write_file",
    description: "write",
    inputSchema: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
    execute: async () => "ok",
  };

  const wrapped = safety.wrap(tool);
  const execPromise = wrapped.execute({ path: "/tmp/x" }, new AbortController().signal).catch(() => null);

  const pending = safety.pending();
  expect(pending.length).toBe(1);

  await new Promise((resolve) => setTimeout(resolve, 10));
  const messages = (socket as unknown as FakeSocket).messages.map((m) => JSON.parse(m));
  expect(messages.some((m) => m.type === "approval_request")).toBe(true);

  const rejectRes = await app.fetch(new Request("http://localhost/internal/approvals", { method: "POST" }));
  expect(rejectRes.status).toBe(403);

  await app.fetch(
    new Request(`http://localhost/api/approvals/${pending[0]!.id}/approve`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ resolvedBy: "test" }),
    })
  );

  const afterApprove = (socket as unknown as FakeSocket).messages.map((m) => JSON.parse(m));
  expect(afterApprove.some((m) => m.type === "approval_resolved")).toBe(true);

  await execPromise;
  globalThis.fetch = originalFetch;
  await rm(dir, { recursive: true, force: true });
});
