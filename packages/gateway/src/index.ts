import { homedir } from "node:os";
import { join } from "node:path";
import { MemoryManager, detectEmbeddingProvider } from "@helix/memory";
import { HelixAgentBridge } from "./bridge.js";
import { DiscordTransport } from "./transports/discord.js";
import { TelegramTransport } from "./transports/telegram.js";

export type {
  Transport,
  AgentBridge,
  SessionSummary,
  GatewayEvent,
  GatewayConfig,
} from "./types.js";
export { HelixAgentBridge } from "./bridge.js";
export { app } from "./app.js";
export type { HelixConfig } from "./config.js";
export { ConfigManager } from "./config.js";
export { GatewayServer } from "./server.js";
export { RestTransport } from "./transports/rest.js";
export { WebSocketTransport } from "./transports/websocket.js";
export { TelegramTransport } from "./transports/telegram.js";
export { DiscordTransport } from "./transports/discord.js";
export { CloudflareTunnel, NgrokTunnel, TunnelManager } from "./tunnel.js";

export async function startGatewayServer(config: GatewayConfig): Promise<GatewayServer> {
  let bridge = config.bridge;
  let memory = config.memory;
  if (!bridge) {
    const embeddingProvider = await detectEmbeddingProvider({
      provider: config.provider.id,
      ollamaBaseUrl: process.env.OLLAMA_BASE_URL ?? "http://localhost:11434",
    });
    memory ??= new MemoryManager({
      dbPath: join(homedir(), ".hlx", "memory.db"),
      embeddingProvider,
      poisoningProtection: true,
    });
    await memory.init();
    bridge = new HelixAgentBridge({
      provider: config.provider,
      model: config.model,
      systemPrompt: config.systemPrompt,
      maxTurns: config.maxTurns,
      researchAutonomous: config.researchAutonomous,
      researchChat: config.researchChat,
      researchMaxTurns: config.researchMaxTurns,
      sessionDbPath: config.sessionDbPath,
      safety: config.safety,
      skillLoader: config.skillLoader,
      memory,
    });
  }

  const server = new GatewayServer({ ...config, bridge, memory });
  const bridgeInstance = server.bridge();
  server
    .use(
      new RestTransport({
        app,
        bridge: bridgeInstance,
        sessionStorage: config.sessionStorage,
        scheduler: config.scheduler,
        safety: config.safety,
        memory,
        skillService: config.skillService,
        configManager: config.configManager,
        listModels: config.listModels,
        ollamaStatus: config.ollamaStatus,
        pullModel: config.pullModel,
        broadcast: (event) => server.broadcast(event),
      })
    )
    .use(new WebSocketTransport());
  if (process.env.TELEGRAM_BOT_TOKEN) {
    const allowedUserIds = process.env.TELEGRAM_ALLOWED_USERS
      ? process.env.TELEGRAM_ALLOWED_USERS.split(",")
          .map((id) => Number(id))
          .filter((id) => !Number.isNaN(id))
      : undefined;
    server.use(
      new TelegramTransport({
        token: process.env.TELEGRAM_BOT_TOKEN,
        allowedUserIds,
        safety: config.safety,
        skillService: config.skillService,
        healthUrl: `http://localhost:${config.port ?? 3000}/api/health`,
      })
    );
  }
  if (process.env.DISCORD_BOT_TOKEN) {
    const allowedGuildIds = process.env.DISCORD_ALLOWED_GUILDS
      ? process.env.DISCORD_ALLOWED_GUILDS.split(",").map((id) => id.trim())
      : undefined;
    server.use(
      new DiscordTransport({
        token: process.env.DISCORD_BOT_TOKEN,
        allowedGuildIds,
        safety: config.safety,
        skillService: config.skillService,
        healthUrl: `http://localhost:${config.port ?? 3000}/api/health`,
      })
    );
  }
  await server.start();
  return server;
}
