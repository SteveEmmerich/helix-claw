import type { DLP, LeakApprovalRequest } from "@helix/security";
import type { SkillSummary } from "@helix/skills";
import type { ApprovalRequest, SafetyLayer } from "@helixclaw/safety";
import { Bot, InlineKeyboard } from "grammy";
import type { AgentBridge } from "../types.js";
import type { Transport } from "./base.js";

interface TelegramApi {
  sendChatAction(chatId: number, action: "typing"): Promise<unknown>;
  sendMessage(chatId: number, text: string, options?: Record<string, unknown>): Promise<unknown>;
  answerCallbackQuery(id: string, options?: Record<string, unknown>): Promise<unknown>;
  setWebhook?(url: string): Promise<unknown>;
}

interface TelegramContext {
  chat?: { id: number } | null;
  from?: { id: number } | null;
  message?: { text?: string } | null;
  callbackQuery?: { data?: string; id: string } | null;
}

interface TelegramBotLike {
  api: TelegramApi;
  on(event: "message:text", handler: (ctx: TelegramContext) => void | Promise<void>): void;
  command(command: string, handler: (ctx: TelegramContext) => void | Promise<void>): void;
  callbackQuery(
    trigger: RegExp | string,
    handler: (ctx: TelegramContext) => void | Promise<void>
  ): void;
  start(): void;
  stop(): void;
}

export interface TelegramConfig {
  readonly token: string;
  readonly allowedUserIds?: number[];
  readonly maxResponseLength?: number;
  readonly splitLongMessages?: boolean;
  readonly safety?: SafetyLayer;
  readonly dlp?: DLP;
  readonly healthUrl?: string;
  readonly skillService?: { discover(): Promise<SkillSummary[]> };
  readonly botFactory?: (token: string) => TelegramBotLike;
}

function isAllowed(allowed: number[] | undefined, ctx: TelegramContext): boolean {
  if (!allowed || allowed.length === 0) return true;
  const id = ctx.from?.id;
  if (!id) return false;
  return allowed.includes(id);
}

function chunkMessage(text: string, maxLength: number): string[] {
  if (text.length <= maxLength) return [text];
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += maxLength) {
    chunks.push(text.slice(i, i + maxLength));
  }
  return chunks;
}

export class TelegramTransport implements Transport {
  readonly id = "telegram";
  readonly #config: TelegramConfig;
  #bridge: AgentBridge | null = null;
  #bot: TelegramBotLike | null = null;
  readonly #approvalChat = new Map<string, number>();
  readonly #leakChat = new Map<string, number>();

  constructor(config: TelegramConfig) {
    this.#config = config;
  }

  async start(bridge: AgentBridge): Promise<void> {
    this.#bridge = bridge;
    const bot = this.#config.botFactory
      ? this.#config.botFactory(this.#config.token)
      : (new Bot(this.#config.token) as unknown as TelegramBotLike);
    this.#bot = bot;

    bot.command("start", async (ctx) => {
      if (!isAllowed(this.#config.allowedUserIds, ctx)) return;
      const chatId = ctx.chat?.id;
      if (!chatId) return;
      await bot.api.sendMessage(
        chatId,
        "👋 HelixClaw is running. Send me a message to get started.\nType /help for available commands."
      );
    });

    bot.command("help", async (ctx) => {
      if (!isAllowed(this.#config.allowedUserIds, ctx)) return;
      const chatId = ctx.chat?.id;
      if (!chatId) return;
      await bot.api.sendMessage(
        chatId,
        "/status — Check agent status\n/sessions — List recent sessions\n/skills — List available skills\nJust send a message to chat with the agent"
      );
    });

    bot.command("status", async (ctx) => {
      if (!isAllowed(this.#config.allowedUserIds, ctx)) return;
      const chatId = ctx.chat?.id;
      if (!chatId) return;
      const healthUrl = this.#config.healthUrl ?? "http://localhost:3000/api/health";
      try {
        const res = await fetch(healthUrl);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const data = (await res.json()) as {
          ok: boolean;
          uptime?: number;
          activeSessions?: number;
          activeApprovals?: number;
          schedulerRunning?: boolean;
          version?: string;
        };
        await bot.api.sendMessage(
          chatId,
          `Gateway: ${data.ok ? "healthy" : "unhealthy"}\nSessions: ${data.activeSessions ?? 0}\nApprovals: ${data.activeApprovals ?? 0}\nScheduler: ${data.schedulerRunning ? "running" : "stopped"}\nUptime: ${Math.floor(data.uptime ?? 0)}s\nVersion: ${data.version ?? "unknown"}`
        );
      } catch {
        await bot.api.sendMessage(chatId, "Unable to fetch status.");
      }
    });

    bot.command("sessions", async (ctx) => {
      if (!isAllowed(this.#config.allowedUserIds, ctx)) return;
      const chatId = ctx.chat?.id;
      if (!chatId) return;
      const sessions = bridge.sessions().slice(0, 5);
      if (sessions.length === 0) {
        await bot.api.sendMessage(chatId, "No sessions yet.");
        return;
      }
      const lines = sessions.map(
        (s) => `${s.title ?? s.id} · ${new Date(s.updatedAt).toLocaleString()}`
      );
      await bot.api.sendMessage(chatId, `Recent sessions:\n${lines.join("\n")}`);
    });

    bot.command("skills", async (ctx) => {
      if (!isAllowed(this.#config.allowedUserIds, ctx)) return;
      const chatId = ctx.chat?.id;
      if (!chatId) return;
      if (!this.#config.skillService) {
        await bot.api.sendMessage(chatId, "Skills service unavailable.");
        return;
      }
      const skills = await this.#config.skillService.discover();
      if (skills.length === 0) {
        await bot.api.sendMessage(chatId, "No skills installed.");
        return;
      }
      const lines = skills.slice(0, 10).map((s) => `${s.tier} ${s.id} — ${s.description}`);
      await bot.api.sendMessage(chatId, lines.join("\n"));
    });

    bot.on("message:text", async (ctx) => {
      if (!isAllowed(this.#config.allowedUserIds, ctx)) return;
      if (!this.#bridge) return;
      const chatId = ctx.chat?.id;
      const text = ctx.message?.text;
      if (!chatId || !text) return;
      const sessionId = `telegram:${chatId}`;
      await bot.api.sendChatAction(chatId, "typing");
      const safety = this.#config.safety;
      const dlp = this.#config.dlp;
      const knownApprovals = new Set((safety?.pending() ?? []).map((r) => r.id));
      const knownLeaks = new Set((dlp?.pending() ?? []).map((r) => r.id));
      let buffer = "";

      try {
        for await (const event of this.#bridge.send(text, sessionId, {
          channel: "telegram",
          source: "telegram",
        })) {
          if (event.type === "text_delta") {
            buffer += event.delta;
          }
          if (event.type === "tool_call") {
            await bot.api.sendMessage(chatId, `🔧 Using tool: ${event.name}...`);
            if (safety) {
              const pending = safety.pending();
              for (const request of pending) {
                if (!knownApprovals.has(request.id)) {
                  knownApprovals.add(request.id);
                  this.#approvalChat.set(request.id, chatId);
                  await this.#sendApproval(chatId, request);
                }
              }
            }
            if (dlp) {
              const pendingLeaks = dlp.pending();
              for (const request of pendingLeaks) {
                if (!knownLeaks.has(request.id)) {
                  knownLeaks.add(request.id);
                  this.#leakChat.set(request.id, chatId);
                  await this.#sendLeak(chatId, request);
                }
              }
            }
          }
          if (event.type === "done") {
            const output = buffer.trim().length > 0 ? buffer : event.finalMessage;
            await this.#sendResponse(chatId, output);
            buffer = "";
          }
          if (event.type === "error") {
            await bot.api.sendMessage(chatId, "Sorry, something went wrong.");
          }
        }
      } catch {
        await bot.api.sendMessage(chatId, "Sorry, something went wrong.");
      }
    });

    bot.callbackQuery(/^(approve|deny):(.+)/, async (ctx) => {
      if (!isAllowed(this.#config.allowedUserIds, ctx)) return;
      const payload = ctx.callbackQuery?.data ?? "";
      const [action, requestId] = payload.split(":");
      if (!requestId) return;
      if (action === "approve") {
        if (bridge.approve) await bridge.approve(requestId, "telegram");
        else if (this.#config.safety) await this.#config.safety.approve(requestId, "telegram");
      } else {
        if (bridge.deny) await bridge.deny(requestId, "telegram");
        else if (this.#config.safety) await this.#config.safety.deny(requestId, "telegram");
      }
      await bot.api.answerCallbackQuery(ctx.callbackQuery?.id ?? "", { text: "Received" });
    });

    bot.callbackQuery(
      /^leak:(approve_redacted|approve_original|allowlist|deny):(.+)/,
      async (ctx) => {
        if (!isAllowed(this.#config.allowedUserIds, ctx)) return;
        const payload = ctx.callbackQuery?.data ?? "";
        const parts = payload.split(":");
        const action = parts[1];
        const requestId = parts[2];
        if (!requestId || !action) return;
        const dlp = this.#config.dlp;
        if (!dlp) return;
        if (action === "approve_redacted") dlp.approveRedacted(requestId);
        if (action === "approve_original") dlp.approveOriginal(requestId);
        if (action === "allowlist") dlp.addToAllowlist(requestId);
        if (action === "deny") dlp.deny(requestId);
        await bot.api.answerCallbackQuery(ctx.callbackQuery?.id ?? "", { text: "Received" });
      }
    );

    bot.start();
  }

  async stop(): Promise<void> {
    this.#bot?.stop();
    this.#bot = null;
  }

  async setWebhook(url: string): Promise<void> {
    if (!this.#bot?.api?.setWebhook) return;
    await this.#bot.api.setWebhook(url);
  }

  async #sendApproval(chatId: number, request: ApprovalRequest): Promise<void> {
    if (!this.#bot) return;
    const keyboard = new InlineKeyboard()
      .text("✅ Approve", `approve:${request.id}`)
      .text("❌ Deny", `deny:${request.id}`);
    await this.#bot.api.sendMessage(chatId, `Approval required: ${request.dryRun.summary}`, {
      reply_markup: keyboard,
    });
  }

  async #sendResponse(chatId: number, text: string): Promise<void> {
    if (!this.#bot) return;
    const max = this.#config.maxResponseLength ?? 4096;
    const split = this.#config.splitLongMessages ?? true;
    if (!split || text.length <= max) {
      await this.#bot.api.sendMessage(chatId, text || "(no response)");
      return;
    }
    for (const chunk of chunkMessage(text, max)) {
      await this.#bot.api.sendMessage(chatId, chunk);
    }
  }

  async #sendLeak(chatId: number, request: LeakApprovalRequest): Promise<void> {
    if (!this.#bot) return;
    const keyboard = new InlineKeyboard()
      .text("Send redacted", `leak:approve_redacted:${request.id}`)
      .text("Send original", `leak:approve_original:${request.id}`)
      .row()
      .text("Never ask again", `leak:allowlist:${request.id}`)
      .text("Block", `leak:deny:${request.id}`);
    await this.#bot.api.sendMessage(
      chatId,
      `🔐 Sensitive data detected (${request.direction})\nTool: ${request.toolName}\nTypes: ${request.leakTypes.join(", ")}\n${request.preview}`,
      { reply_markup: keyboard }
    );
  }
}
