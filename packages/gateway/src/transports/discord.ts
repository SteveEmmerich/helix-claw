import type { SkillSummary } from "@helix/skills";
import type { ApprovalRequest, SafetyLayer } from "@helixclaw/safety";
import type { AgentBridge } from "../types.js";
import type { Transport } from "./base.js";

interface DiscordMessageLike {
  content?: string | null;
  author?: { bot?: boolean } | null;
  channelId?: string | null;
  guildId?: string | null;
  channel?: {
    sendTyping?: () => Promise<unknown>;
    send?: (options: unknown) => Promise<unknown>;
  } | null;
}

interface DiscordInteractionLike {
  isChatInputCommand?: () => boolean;
  isButton?: () => boolean;
  commandName?: string;
  customId?: string;
  guildId?: string | null;
  channelId?: string | null;
  options?: { getString?: (name: string) => string | null } | null;
  reply?: (options: unknown) => Promise<unknown>;
  channel?: {
    send?: (options: unknown) => Promise<unknown>;
  } | null;
}

interface DiscordClientLike {
  on(event: "messageCreate", handler: (message: DiscordMessageLike) => void | Promise<void>): void;
  on(
    event: "interactionCreate",
    handler: (interaction: DiscordInteractionLike) => void | Promise<void>
  ): void;
  login(token: string): Promise<string>;
  destroy(): void;
  user?: { id?: string } | null;
}

export interface DiscordConfig {
  readonly token: string;
  readonly allowedGuildIds?: string[];
  readonly allowedChannelIds?: string[];
  readonly commandPrefix?: string;
  readonly slashCommands?: boolean;
  readonly maxResponseLength?: number;
  readonly splitLongMessages?: boolean;
  readonly safety?: SafetyLayer;
  readonly skillService?: { discover(): Promise<SkillSummary[]> };
  readonly healthUrl?: string;
  readonly clientFactory?: () => DiscordClientLike;
}

function isAllowedGuild(
  allowed: string[] | undefined,
  guildId: string | null | undefined
): boolean {
  if (!allowed || allowed.length === 0) return true;
  if (!guildId) return false;
  return allowed.includes(guildId);
}

function isAllowedChannel(
  allowed: string[] | undefined,
  channelId: string | null | undefined
): boolean {
  if (!allowed || allowed.length === 0) return true;
  if (!channelId) return false;
  return allowed.includes(channelId);
}

function chunkMessage(text: string, maxLength: number): string[] {
  if (text.length <= maxLength) return [text];
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += maxLength) {
    chunks.push(text.slice(i, i + maxLength));
  }
  return chunks;
}

async function buildApprovalComponents(requestId: string): Promise<unknown> {
  try {
    const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = await import("discord.js");
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`approval:approve:${requestId}`)
        .setLabel("Approve")
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`approval:deny:${requestId}`)
        .setLabel("Deny")
        .setStyle(ButtonStyle.Danger)
    );
    return [row];
  } catch {
    return [
      {
        type: 1,
        components: [
          { type: 2, style: 3, label: "Approve", custom_id: `approval:approve:${requestId}` },
          { type: 2, style: 4, label: "Deny", custom_id: `approval:deny:${requestId}` },
        ],
      },
    ];
  }
}

export class DiscordTransport implements Transport {
  readonly id = "discord";
  readonly #config: DiscordConfig;
  #bridge: AgentBridge | null = null;
  #client: DiscordClientLike | null = null;

  constructor(config: DiscordConfig) {
    this.#config = config;
  }

  async start(bridge: AgentBridge): Promise<void> {
    this.#bridge = bridge;
    const client = this.#config.clientFactory
      ? this.#config.clientFactory()
      : await createDiscordClient();
    this.#client = client;

    client.on("messageCreate", async (message) => {
      if (!this.#bridge) return;
      if (message.author?.bot) return;
      const guildId = message.guildId ?? null;
      const channelId = message.channelId ?? null;
      if (!isAllowedGuild(this.#config.allowedGuildIds, guildId)) return;
      if (!isAllowedChannel(this.#config.allowedChannelIds, channelId)) return;

      const content = message.content ?? "";
      const prefix = this.#config.commandPrefix ?? "!";
      const isDirect = !guildId;
      const isPrefixed = content.startsWith(prefix);
      if (!isDirect && !isPrefixed) return;

      const prompt = isPrefixed ? content.slice(prefix.length).trim() : content.trim();
      if (!prompt) return;
      await message.channel?.sendTyping?.();

      const sessionId = `discord:${guildId ?? "dm"}:${channelId ?? "dm"}`;
      const maxLength = this.#config.maxResponseLength ?? 2000;
      const split = this.#config.splitLongMessages ?? true;
      const safety = this.#config.safety;
      const knownApprovals = new Set((safety?.pending() ?? []).map((r) => r.id));
      let buffer = "";
      let toolMessages = "";

      for await (const event of this.#bridge.send(prompt, sessionId, {
        channel: "discord",
        source: "discord",
      })) {
        if (event.type === "text_delta") buffer += event.delta;
        if (event.type === "tool_call") {
          toolMessages += `\n🔧 ${event.name}...`;
          if (safety) {
            for (const request of safety.pending()) {
              if (knownApprovals.has(request.id)) continue;
              knownApprovals.add(request.id);
              await this.#sendApproval(message, request);
            }
          }
        }
        if (event.type === "done") {
          const output = buffer.trim().length > 0 ? buffer : event.finalMessage;
          if (toolMessages.trim().length > 0) {
            await message.channel?.send?.({ content: toolMessages.trim() });
          }
          const chunks = split ? chunkMessage(output, maxLength) : [output];
          for (const chunk of chunks) {
            await message.channel?.send?.({ content: chunk });
          }
          buffer = "";
          toolMessages = "";
        }
        if (event.type === "error") {
          await message.channel?.send?.({ content: "Sorry, something went wrong." });
        }
      }
    });

    client.on("interactionCreate", async (interaction) => {
      if (!this.#bridge) return;
      const guildId = interaction.guildId ?? null;
      const channelId = interaction.channelId ?? null;
      if (!isAllowedGuild(this.#config.allowedGuildIds, guildId)) return;
      if (!isAllowedChannel(this.#config.allowedChannelIds, channelId)) return;

      if (interaction.isChatInputCommand?.()) {
        const command = interaction.commandName ?? "";
        if (command === "helixclaw") {
          const prompt = interaction.options?.getString?.("message") ?? "";
          if (!prompt) {
            await interaction.reply?.({ content: "Provide a message." });
            return;
          }
          const sessionId = `discord:${guildId ?? "dm"}:${channelId ?? "dm"}`;
          let buffer = "";
          for await (const event of this.#bridge.send(prompt, sessionId, {
            channel: "discord",
            source: "discord",
          })) {
            if (event.type === "text_delta") buffer += event.delta;
            if (event.type === "done") {
              await interaction.reply?.({ content: buffer.trim() || event.finalMessage });
            }
          }
          return;
        }
        if (command === "status") {
          const healthUrl = this.#config.healthUrl ?? "http://localhost:3000/api/health";
          try {
            const res = await fetch(healthUrl);
            const data = await res.json();
            await interaction.reply?.({
              content: `Gateway: ${data.ok ? "healthy" : "unhealthy"}\nSessions: ${data.activeSessions ?? 0}\nApprovals: ${data.activeApprovals ?? 0}\nScheduler: ${data.schedulerRunning ? "running" : "stopped"}`,
            });
          } catch {
            await interaction.reply?.({ content: "Unable to fetch status." });
          }
          return;
        }
        if (command === "skills") {
          if (!this.#config.skillService) {
            await interaction.reply?.({ content: "Skills service unavailable." });
            return;
          }
          const skills = await this.#config.skillService.discover();
          const lines = skills.slice(0, 10).map((s) => `${s.tier} ${s.id} — ${s.description}`);
          await interaction.reply?.({ content: lines.join("\n") || "No skills installed." });
          return;
        }
      }

      if (interaction.isButton?.()) {
        const customId = interaction.customId ?? "";
        const [scope, action, requestId] = customId.split(":");
        if (scope === "approval" && requestId) {
          if (action === "approve") {
            if (this.#bridge.approve) await this.#bridge.approve(requestId, "discord");
            else if (this.#config.safety) await this.#config.safety.approve(requestId, "discord");
          }
          if (action === "deny") {
            if (this.#bridge.deny) await this.#bridge.deny(requestId, "discord");
            else if (this.#config.safety) await this.#config.safety.deny(requestId, "discord");
          }
          await interaction.reply?.({ content: "Received" });
        }
      }
    });

    await client.login(this.#config.token);

    if (this.#config.slashCommands ?? true) {
      try {
        const { REST, Routes } = await import("discord.js");
        const rest = new REST({ version: "10" }).setToken(this.#config.token);
        const clientId = (client as unknown as { user?: { id?: string } }).user?.id;
        if (clientId) {
          await rest.put(Routes.applicationCommands(clientId), {
            body: [
              {
                name: "helixclaw",
                description: "Chat with HelixClaw",
                options: [
                  {
                    name: "message",
                    description: "Message to send",
                    type: 3,
                    required: true,
                  },
                ],
              },
              { name: "status", description: "Check gateway status" },
              { name: "skills", description: "List available skills" },
            ],
          });
        }
      } catch (e) {
        console.error("[discord] Failed to register slash commands:", e);
      }
    }
  }

  async stop(): Promise<void> {
    this.#client?.destroy();
    this.#client = null;
  }

  async setWebhook(_url: string): Promise<void> {
    // Discord transport does not use webhooks in this implementation.
  }

  async #sendApproval(message: DiscordMessageLike, request: ApprovalRequest): Promise<void> {
    const components = await buildApprovalComponents(request.id);
    await message.channel?.send?.({
      content: `Approval required: ${request.dryRun.summary}`,
      components,
    });
  }
}

async function createDiscordClient(): Promise<DiscordClientLike> {
  const { Client, GatewayIntentBits } = await import("discord.js");
  const client = new Client({
    intents: [
      GatewayIntentBits.Guilds,
      GatewayIntentBits.GuildMessages,
      GatewayIntentBits.MessageContent,
      GatewayIntentBits.DirectMessages,
    ],
  });
  return client as unknown as DiscordClientLike;
}
