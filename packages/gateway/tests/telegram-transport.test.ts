import { test, expect } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { SafetyLayer } from "@helixclaw/safety";
import type { AgentBridge } from "../src/types.js";
import { TelegramTransport } from "../src/transports/telegram.js";

interface HandlerMap {
  message?: (ctx: { chat?: { id: number }; from?: { id: number }; message?: { text?: string } }) => void | Promise<void>;
  commands: Record<string, (ctx: { chat?: { id: number }; from?: { id: number } }) => void | Promise<void>>;
  callbacks: Array<{
    trigger: RegExp | string;
    handler: (ctx: { callbackQuery?: { data?: string; id: string }; from?: { id: number } }) => void | Promise<void>;
  }>;
}

class FakeBot {
  readonly api = {
    sendChatAction: async () => {},
    sendMessage: async (_chatId: number, _text: string, _options?: Record<string, unknown>) => {},
    answerCallbackQuery: async () => {},
  };
  readonly handlers: HandlerMap = { commands: {}, callbacks: [] };

  on(event: "message:text", handler: HandlerMap["message"]) {
    if (event === "message:text") this.handlers.message = handler ?? undefined;
  }

  command(command: string, handler: HandlerMap["commands"][string]) {
    this.handlers.commands[command] = handler;
  }

  callbackQuery(trigger: RegExp | string, handler: HandlerMap["callbacks"][number]["handler"]) {
    this.handlers.callbacks.push({ trigger, handler });
  }

  start() {}
  stop() {}
}

test("TelegramTransport filters allowed users", async () => {
  const bot = new FakeBot();
  let called = false;
  const bridge: AgentBridge = {
    send: async function* () {
      called = true;
    },
    abort: () => {},
    sessions: () => [],
  };

  const transport = new TelegramTransport({
    token: "test",
    allowedUserIds: [123],
    botFactory: () => bot,
  });
  await transport.start(bridge);

  await bot.handlers.message?.({ chat: { id: 1 }, from: { id: 999 }, message: { text: "hello" } });
  expect(called).toBe(false);
  await transport.stop();
});

test("TelegramTransport sends with correct sessionId and approvals", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hlx-telegram-"));
  const safety = new SafetyLayer({ dbPath: join(dir, "approvals.db"), timeoutMs: 1000 });
  const bot = new FakeBot();
  const sent: Array<{ chatId: number; text: string; options?: Record<string, unknown> }> = [];
  bot.api.sendMessage = async (chatId, text, options) => {
    sent.push({ chatId, text, options });
  };

  const bridge: AgentBridge = {
    send: async function* (_message: string, sessionId?: string) {
      expect(sessionId).toBe("telegram:7");
      const tool = {
        name: "write_file",
        description: "write",
        inputSchema: { type: "object", properties: {}, required: [] },
        execute: async () => "ok",
      };
      const wrapped = safety.wrap(tool);
      void wrapped.execute({ path: "/tmp/x", content: "y" }, new AbortController().signal).catch(() => {});
      yield { type: "tool_call", name: "write_file", input: { path: "/tmp/x" }, sessionId };
      yield { type: "done", finalMessage: "done", costUsd: 0, turns: 1, totalTokens: 1, durationMs: 1, sessionId };
    },
    abort: () => {},
    sessions: () => [],
    approve: async (id) => safety.approve(id, "test"),
    deny: async (id) => safety.deny(id, "test"),
  };

  const transport = new TelegramTransport({
    token: "test",
    botFactory: () => bot,
    safety,
  });
  await transport.start(bridge);

  await bot.handlers.message?.({ chat: { id: 7 }, from: { id: 7 }, message: { text: "write" } });

  const approvalMessage = sent.find((msg) => msg.text.includes("Approval required"));
  expect(approvalMessage).toBeTruthy();
  expect(approvalMessage?.options?.reply_markup).toBeTruthy();

  const pending = safety.pending();
  expect(pending.length).toBe(1);

  const callback = bot.handlers.callbacks[0];
  if (callback) {
    await callback.handler({
      callbackQuery: { data: `approve:${pending[0]!.id}`, id: "cb1" },
      from: { id: 7 },
    });
  }

  const afterApprove = safety.history(10).find((entry) => entry.id === pending[0]!.id);
  expect(afterApprove?.status).toBe("approved");

  await transport.stop();
  await rm(dir, { recursive: true, force: true });
});

test("TelegramTransport deny callback calls bridge.deny", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hlx-telegram-deny-"));
  const safety = new SafetyLayer({ dbPath: join(dir, "approvals.db"), timeoutMs: 1000 });
  const bot = new FakeBot();
  const bridge: AgentBridge = {
    send: async function* (_message: string, sessionId?: string) {
      const tool = {
        name: "write_file",
        description: "write",
        inputSchema: { type: "object", properties: {}, required: [] },
        execute: async () => "ok",
      };
      const wrapped = safety.wrap(tool);
      void wrapped.execute({ path: "/tmp/x", content: "y" }, new AbortController().signal).catch(() => {});
      yield { type: "tool_call", name: "write_file", input: { path: "/tmp/x" }, sessionId };
      yield { type: "done", finalMessage: "done", costUsd: 0, turns: 1, totalTokens: 1, durationMs: 1, sessionId };
    },
    abort: () => {},
    sessions: () => [],
    approve: async (id) => safety.approve(id, "test"),
    deny: async (id) => safety.deny(id, "test"),
  };

  const transport = new TelegramTransport({ token: "test", botFactory: () => bot, safety });
  await transport.start(bridge);

  await bot.handlers.message?.({ chat: { id: 9 }, from: { id: 9 }, message: { text: "write" } });
  const pending = safety.pending();
  expect(pending.length).toBe(1);

  const callback = bot.handlers.callbacks[0];
  if (callback) {
    await callback.handler({
      callbackQuery: { data: `deny:${pending[0]!.id}`, id: "cb2" },
      from: { id: 9 },
    });
  }

  const afterDeny = safety.history(10).find((entry) => entry.id === pending[0]!.id);
  expect(afterDeny?.status).toBe("denied");

  await transport.stop();
  await rm(dir, { recursive: true, force: true });
});
