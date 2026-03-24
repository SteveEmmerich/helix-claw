import { test, expect } from "bun:test";
import type { ApprovalRequest } from "@helixclaw/safety";
import { DiscordTransport } from "../src/transports/discord.js";

function stream(events: Array<Record<string, unknown>>) {
  return {
    async *[Symbol.asyncIterator]() {
      for (const event of events) {
        yield event as never;
      }
    },
  } as AsyncIterable<Record<string, unknown>>;
}

class FakeClient {
  handlers = new Map<string, Function>();
  on(event: string, handler: Function) {
    this.handlers.set(event, handler);
  }
  async login() {
    return "ok";
  }
  destroy() {}
}

test("Discord transport filters unknown guilds", async () => {
  let calls = 0;
  const bridge = {
    send: () => {
      calls += 1;
      return stream([]);
    },
  } as any;
  const client = new FakeClient();
  const transport = new DiscordTransport({
    token: "test",
    allowedGuildIds: ["allowed"],
    clientFactory: () => client as any,
    slashCommands: false,
  });
  await transport.start(bridge);

  const handler = client.handlers.get("messageCreate") as Function;
  await handler({
    content: "!hi",
    author: { bot: false },
    guildId: "blocked",
    channelId: "c1",
    channel: { sendTyping: async () => {}, send: async () => {} },
  });

  expect(calls).toBe(0);
});

test("Discord transport calls bridge.send with session id and splits long messages", async () => {
  const sent: unknown[] = [];
  let sessionId: string | undefined;
  const bridge = {
    send: (_message: string, sid?: string) => {
      sessionId = sid;
      return stream([
        { type: "done", finalMessage: "x".repeat(2100) },
      ]);
    },
  } as any;
  const client = new FakeClient();
  const transport = new DiscordTransport({
    token: "test",
    clientFactory: () => client as any,
    slashCommands: false,
  });
  await transport.start(bridge);

  const handler = client.handlers.get("messageCreate") as Function;
  await handler({
    content: "!hello",
    author: { bot: false },
    guildId: "g1",
    channelId: "c1",
    channel: {
      sendTyping: async () => {},
      send: async (payload: unknown) => {
        sent.push(payload);
      },
    },
  });

  expect(sessionId).toBe("discord:g1:c1");
  expect(sent.length).toBe(2);
});

test("Discord transport sends approval buttons when safety pending", async () => {
  const sends: Array<{ content?: string; components?: unknown }> = [];
  const approval: ApprovalRequest = {
    id: "req1",
    tool: "write_file",
    requestedAt: Date.now(),
    status: "pending",
    dryRun: { summary: "Would write" },
  } as ApprovalRequest;
  const bridge = {
    send: () =>
      stream([
        { type: "tool_call", name: "write_file", input: {} },
        { type: "done", finalMessage: "ok" },
      ]),
  } as any;
  let pendingCalls = 0;
  const safety = {
    pending: () => {
      pendingCalls += 1;
      return pendingCalls > 1 ? [approval] : [];
    },
  } as any;
  const client = new FakeClient();
  const transport = new DiscordTransport({
    token: "test",
    safety,
    clientFactory: () => client as any,
    slashCommands: false,
  });
  await transport.start(bridge);

  const handler = client.handlers.get("messageCreate") as Function;
  await handler({
    content: "!approve",
    author: { bot: false },
    guildId: "g1",
    channelId: "c1",
    channel: {
      sendTyping: async () => {},
      send: async (payload: { content?: string; components?: unknown }) => {
        sends.push(payload);
      },
    },
  });

  expect(sends.some((msg) => (msg.content ?? "").includes("Approval required"))).toBe(true);
  expect(sends.some((msg) => msg.components)).toBe(true);
});
