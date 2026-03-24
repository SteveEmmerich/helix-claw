import { homedir } from "node:os";
import { join } from "node:path";
import type { ModelInfo, Provider } from "@helix/ai";
import {
  AnthropicProvider,
  GoogleProvider,
  OllamaProvider,
  OpenAIProvider,
  err,
  ok,
  providerId,
} from "@helix/ai";
import { MemoryManager, detectEmbeddingProvider } from "@helix/memory";
import { AllowlistManager, CredentialVault, DLP, LeakScanner } from "@helix/security";
import { SkillLoader } from "@helix/skills";
import { SqliteSessionStorage } from "@helix/storage-sqlite";
import { LogNotifier, SafetyLayer } from "@helixclaw/safety";
import { WebhookNotifier } from "@helixclaw/safety/notifiers/webhook";
import { Scheduler } from "@helixclaw/scheduler";
import { app } from "./app.js";
import { HelixAgentBridge, loadHeartbeat } from "./bridge.js";
import { ConfigManager, type HelixConfig } from "./config.js";
import { SelfRepair } from "./self-repair.js";
import type { Transport } from "./transports/base.js";
import { DiscordTransport } from "./transports/discord.js";
import { RestTransport } from "./transports/rest.js";
import { TelegramTransport } from "./transports/telegram.js";
import { WebSocketTransport } from "./transports/websocket.js";
import { TunnelManager } from "./tunnel.js";
import type { GatewayConfig, GatewayEvent } from "./types.js";

function makeStubProvider(message: string): Provider {
  return {
    id: providerId("stub"),
    displayName: "Stub",
    listModels: async () => ok([] as ModelInfo[]),
    complete: async () => err(new Error(message)),
    stream: async () => err(new Error(message)),
  };
}

function resolveApiKey(config: HelixConfig): string | undefined {
  if (config.apiKey) return config.apiKey;
  if (config.provider === "openai") return process.env.OPENAI_API_KEY;
  if (config.provider === "google") return process.env.GOOGLE_API_KEY ?? process.env.GEMINI_API_KEY;
  if (config.provider === "anthropic") return process.env.ANTHROPIC_API_KEY;
  return undefined;
}

function createProvider(config: HelixConfig): Provider {
  if (config.provider === "openai") {
    const key = resolveApiKey(config);
    return key ? new OpenAIProvider({ apiKey: key }) : makeStubProvider("OPENAI_API_KEY missing");
  }

  if (config.provider === "google") {
    const key = resolveApiKey(config);
    return key ? new GoogleProvider({ apiKey: key }) : makeStubProvider("GOOGLE_API_KEY missing");
  }

  if (config.provider === "ollama") {
    return new OllamaProvider({
      baseUrl: config.ollamaBaseUrl,
      model: config.model,
    });
  }

  if (config.provider === "anthropic") {
    const key = resolveApiKey(config);
    return key
      ? new AnthropicProvider({ apiKey: key })
      : makeStubProvider("ANTHROPIC_API_KEY missing");
  }

  return makeStubProvider(`Unknown provider "${String(config.provider)}"`);
}

async function fetchOllamaTags(baseUrl: string) {
  const url = `${baseUrl.replace(/\/+$/, "")}/api/tags`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Ollama HTTP ${res.status}`);
  return (await res.json()) as {
    models?: Array<{ name: string; size?: number; details?: Record<string, unknown> }>;
  };
}

async function listModels(config: HelixConfig) {
  if (config.provider === "ollama") {
    try {
      const data = await fetchOllamaTags(config.ollamaBaseUrl);
      const installed = (data.models ?? []).map((model) => ({
        id: model.name,
        name: model.name.replace(/-/g, " "),
        size: model.name.includes(":cloud") ? "cloud" : undefined,
        contextWindow: 131072,
        installed: true,
      }));
      const recommended = [
        {
          id: "kimi-k2.5:cloud",
          name: "Kimi K2.5 Cloud",
          size: "cloud",
          contextWindow: 131072,
          recommended: true,
        },
        { id: "llama3.2", name: "Llama 3.2", contextWindow: 8192, recommended: true },
      ];
      const installedIds = new Set(installed.map((m) => m.id));
      const extras = recommended
        .filter((m) => !installedIds.has(m.id))
        .map((m) => ({ ...m, installed: false }));
      return [...installed, ...extras];
    } catch (e) {
      console.error("[gateway] Failed to fetch Ollama models:", e);
      return [
        {
          id: "kimi-k2.5:cloud",
          name: "Kimi K2.5 Cloud",
          size: "cloud",
          contextWindow: 131072,
          recommended: true,
          installed: false,
        },
      ];
    }
  }

  if (config.provider === "anthropic") {
    return [
      { id: "claude-opus-4-5", name: "Claude Opus 4.5", contextWindow: 200000 },
      { id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", contextWindow: 200000 },
      { id: "claude-haiku-4-5", name: "Claude Haiku 4.5", contextWindow: 200000 },
    ];
  }

  if (config.provider === "openai") {
    return [
      { id: "gpt-4o", name: "GPT-4o", contextWindow: 128000 },
      { id: "gpt-4o-mini", name: "GPT-4o Mini", contextWindow: 128000 },
      { id: "o3", name: "o3", contextWindow: 128000 },
      { id: "o4-mini", name: "o4-mini", contextWindow: 128000 },
    ];
  }

  if (config.provider === "google") {
    return [
      { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro", contextWindow: 1000000 },
      { id: "gemini-2.5-flash", name: "Gemini 2.5 Flash", contextWindow: 1000000 },
      { id: "gemini-2.0-flash", name: "Gemini 2.0 Flash", contextWindow: 1000000 },
    ];
  }

  return [];
}

async function ollamaStatus(config: HelixConfig): Promise<"connected" | "disconnected"> {
  if (config.provider !== "ollama") return "disconnected";
  try {
    await fetchOllamaTags(config.ollamaBaseUrl);
    return "connected";
  } catch (e) {
    console.error("[gateway] Ollama status check failed:", e);
    return "disconnected";
  }
}

async function pullModel(model: string, config: HelixConfig): Promise<ReadableStream<Uint8Array>> {
  const url = `${config.ollamaBaseUrl.replace(/\/+$/, "")}/api/pull`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: model, stream: true }),
  });
  if (!res.ok || !res.body) {
    const encoder = new TextEncoder();
    return new ReadableStream({
      start(controller) {
        controller.enqueue(
          encoder.encode(`${JSON.stringify({ status: "error", message: "Pull failed" })}\n`)
        );
        controller.close();
      },
    });
  }
  return res.body;
}

export class GatewayServer {
  readonly #config: GatewayConfig;
  readonly #bridge: HelixAgentBridge;
  readonly #transports: Transport[] = [];
  #websocket: WebSocketTransport | null = null;

  constructor(config: GatewayConfig) {
    this.#config = config;
    this.#bridge =
      config.bridge ??
      new HelixAgentBridge({
        provider: config.provider,
        model: config.model,
        systemPrompt: config.systemPrompt,
        maxTurns: config.maxTurns,
        researchAutonomous: config.researchAutonomous,
        researchChat: config.researchChat,
        researchMaxTurns: config.researchMaxTurns,
        sessionDbPath: config.sessionDbPath,
        sessionStorage: config.sessionStorage,
        safety: config.safety,
        skillLoader: config.skillLoader,
        memory: config.memory,
      });
    if ("setBroadcast" in this.#bridge) {
      this.#bridge.setBroadcast((event) => this.broadcast(event));
    }

    if (config.configManager?.watch) {
      config.configManager.watch(() => {
        this.#reloadConfig().catch((e) => console.error("[gateway] reload failed:", e));
      });
    }
  }

  use(transport: Transport): this {
    this.#transports.push(transport);
    if (transport instanceof WebSocketTransport) {
      this.#websocket = transport;
    }
    return this;
  }

  async start(): Promise<void> {
    if (this.#config.scheduler) {
      await loadHeartbeat(this.#config.scheduler, this.#bridge);
    }
    for (const transport of this.#transports) {
      await transport.start(this.#bridge);
    }
  }

  async stop(): Promise<void> {
    for (const transport of this.#transports) {
      await transport.stop();
    }
  }

  fetch(req: Request, server: Server): Response | undefined {
    if (new URL(req.url).pathname === "/ws" && this.#websocket) {
      const success = server.upgrade(req);
      if (success) return undefined;
    }
    return app.fetch(req);
  }

  websocket() {
    return this.#websocket?.handler();
  }

  bridge(): HelixAgentBridge {
    return this.#bridge;
  }

  broadcast(event: GatewayEvent): void {
    this.#websocket?.broadcast(event);
  }

  async #reloadConfig(): Promise<void> {
    if (!this.#config.configManager) return;
    const next = await this.#config.configManager.load();
    const provider = createProvider(next);
    this.#bridge.updateConfig({
      provider,
      model: next.model,
      systemPrompt: next.systemPrompt,
      maxTurns: next.maxTurns,
      researchAutonomous: next.researchAutonomous,
      researchChat: next.researchChat,
      researchMaxTurns: next.researchMaxTurns,
    });
    this.broadcast({ type: "config_reloaded", provider: next.provider, model: next.model });
    console.log(`[gateway] Reloaded — now using ${next.provider}/${next.model}`);
  }
}

let runtime: {
  port: number | string;
  fetch: (req: Request, bunServer: Server) => Response | undefined;
  websocket: ReturnType<GatewayServer["websocket"]>;
} | null = null;

if (import.meta.main) {
  const sessionDbPath = process.env.HELIX_SESSIONS_DB ?? "/tmp/helixclaw-sessions.db";
  const sessionStorage = new SqliteSessionStorage({ path: sessionDbPath });

  const safety = new SafetyLayer({
    dbPath: process.env.HELIXCLAW_APPROVALS_DB ?? "/tmp/helixclaw-approvals.db",
    readOnlyTools: [
      "read_file",
      "list_directory",
      "list_dir",
      "web_search",
      "web_fetch",
      "recall",
      "get",
      "search",
      "skill_execute",
    ],
    requiresApproval: (tool) => {
      if (tool.name === "write_file") return "DATA_MUTATION";
      if (tool.name === "bash") return "SIDE_EFFECT";
      return undefined;
    },
  });
  safety.addNotifier(new LogNotifier());

  const configManager = new ConfigManager();
  const currentConfig: HelixConfig = await configManager.load();
  const provider = createProvider(currentConfig);
  const embeddingProvider = await detectEmbeddingProvider({
    provider: currentConfig.provider,
    ollamaBaseUrl: currentConfig.ollamaBaseUrl,
    apiKey: resolveApiKey(currentConfig) ?? null,
  });
  const memory = new MemoryManager({
    dbPath: join(homedir(), ".hlx", "memory.db"),
    embeddingProvider,
    poisoningProtection: true,
  });
  await memory.init();

  const vault = new CredentialVault({
    dbPath: join(homedir(), ".hlx", "vault.db"),
  });
  await vault.init();
  const allowlist = new AllowlistManager({ db: vault.db });
  const dlp = new DLP(new LeakScanner(), allowlist, { db: vault.db });

  const skillLoader = new SkillLoader({ cwd: process.cwd() });
  const skillService = {
    discover: () => skillLoader.discover(),
    audit: () => skillLoader.audit(),
    install: async (source: string, opts: { tier?: string; force?: boolean }) => {
      const { install } = await import("@helix/skills");
      const result = await install(source, { tier: opts.tier, force: opts.force });
      return { ok: result.ok, result, error: result.error };
    },
    remove: async (id: string) => {
      const { rm } = await import("node:fs/promises");
      const { join } = await import("node:path");
      const { homedir } = await import("node:os");
      await rm(join(homedir(), ".hlx", "skills", "registry", id), { recursive: true, force: true });
    },
  };

  const bridgeSkillLoader = {
    discover: () => skillLoader.discover(),
    activate: async (id: string) => {
      const context = await skillLoader.activate(id);
      for (const tool of context.requiresApproval ?? []) {
        safety.addSkillRules(id, tool);
      }
      return context;
    },
    execute: (args: Parameters<SkillLoader["execute"]>[0]) => skillLoader.execute(args),
  };

  const bridge = new HelixAgentBridge({
    provider,
    model: currentConfig.model,
    systemPrompt: currentConfig.systemPrompt,
    maxTurns: currentConfig.maxTurns,
    researchAutonomous: currentConfig.researchAutonomous,
    researchChat: currentConfig.researchChat,
    researchMaxTurns: currentConfig.researchMaxTurns,
    sessionDbPath,
    sessionStorage,
    safety,
    skillLoader: bridgeSkillLoader,
    memory,
    security: { vault, dlp, scanToolInputs: true, scanToolOutputs: true },
  });

  const scheduler = new Scheduler({
    dbPath: process.env.HELIXCLAW_SCHEDULER_DB ?? "/tmp/helixclaw-scheduler.db",
    run: async ({ prompt, sessionId, signal }) => {
      try {
        let costUsd = 0;
        let turns = 0;
        for await (const event of bridge.send(prompt, sessionId, {
          autonomous: true,
          channel: "scheduler",
        })) {
          if (signal.aborted) break;
          if (event.type === "done") {
            costUsd = event.costUsd;
            turns = event.turns;
          }
          if (event.type === "error") {
            return err(new Error(event.message));
          }
        }
        return ok({ costUsd, turns });
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        return err(new Error(message));
      }
    },
  });

  const serverConfig: GatewayConfig = {
    provider,
    model: currentConfig.model,
    systemPrompt: currentConfig.systemPrompt,
    maxTurns: currentConfig.maxTurns,
    researchAutonomous: currentConfig.researchAutonomous,
    researchChat: currentConfig.researchChat,
    researchMaxTurns: currentConfig.researchMaxTurns,
    sessionDbPath,
    sessionStorage,
    scheduler,
    safety,
    memory,
    security: { vault, dlp, allowlist },
    skillService,
    configManager,
    listModels,
    ollamaStatus,
    pullModel,
    port: Number(process.env.PORT ?? 3000),
    bridge,
    skillLoader: bridgeSkillLoader,
  };

  const server = new GatewayServer(serverConfig);
  const tunnelProvider = process.env.HELIX_TUNNEL ?? "none";
  const tunnelManager =
    tunnelProvider && tunnelProvider !== "none"
      ? new TunnelManager({
          provider: tunnelProvider === "ngrok" ? "ngrok" : "cloudflare",
          ngrokAuthToken: process.env.NGROK_AUTH_TOKEN,
        })
      : null;
  const selfRepair = new SelfRepair({
    bridge,
    scheduler,
    memory,
    broadcast: (event) => server.broadcast(event),
  });
  selfRepair.start();
  const restTransport = new RestTransport({
    app,
    bridge,
    sessionStorage,
    scheduler,
    safety,
    memory,
    selfRepair,
    tunnel: tunnelManager ?? undefined,
    security: { vault, dlp, allowlist },
    skillService,
    configManager,
    listModels,
    ollamaStatus,
    pullModel,
    broadcast: (event) => server.broadcast(event),
  });
  server.use(restTransport).use(new WebSocketTransport());

  dlp.addNotifier({
    id: "websocket",
    notify: async (request) => {
      server.broadcast({ type: "leak_detected", request });
    },
  });

  let telegramTransport: TelegramTransport | null = null;
  let discordTransport: DiscordTransport | null = null;
  if (process.env.TELEGRAM_BOT_TOKEN) {
    const allowedUserIds = process.env.TELEGRAM_ALLOWED_USERS
      ? process.env.TELEGRAM_ALLOWED_USERS.split(",")
          .map((id) => Number(id))
          .filter((id) => !Number.isNaN(id))
      : undefined;
    telegramTransport = new TelegramTransport({
      token: process.env.TELEGRAM_BOT_TOKEN,
      allowedUserIds,
      safety,
      dlp,
      skillService,
      healthUrl: `http://localhost:${serverConfig.port ?? 3000}/api/health`,
    });
    server.use(telegramTransport);
    console.log("[gateway] Telegram transport enabled");
  }

  if (process.env.DISCORD_BOT_TOKEN) {
    const allowedGuildIds = process.env.DISCORD_ALLOWED_GUILDS
      ? process.env.DISCORD_ALLOWED_GUILDS.split(",").map((id) => id.trim())
      : undefined;
    discordTransport = new DiscordTransport({
      token: process.env.DISCORD_BOT_TOKEN,
      allowedGuildIds,
      safety,
      skillService,
      healthUrl: `http://localhost:${serverConfig.port ?? 3000}/api/health`,
    });
    server.use(discordTransport);
    console.log("[gateway] Discord transport enabled");
  }

  safety.addNotifier(
    new WebhookNotifier({
      url: `http://localhost:${serverConfig.port ?? 3000}/internal/approvals`,
      headers: { "x-internal": "true" },
    })
  );

  await server.start();

  if (tunnelManager) {
    try {
      const result = await tunnelManager.start(serverConfig.port ?? 3000);
      console.log(`[gateway] Tunnel established: ${result.url}`);
      if (telegramTransport) {
        await telegramTransport.setWebhook(result.url);
        console.log("[gateway] Telegram webhook updated");
      }
      if (discordTransport) {
        await discordTransport.setWebhook(result.url);
      }
    } catch (e) {
      console.error("[gateway] Tunnel failed to start:", e);
    }
  }

  runtime = {
    port: serverConfig.port ?? 3000,
    fetch(req: Request, bunServer: Server) {
      return server.fetch(req, bunServer);
    },
    websocket: server.websocket(),
  };
}

export default runtime ?? {
  port: Number(process.env.PORT ?? 3000),
  fetch: () => new Response("Gateway server not started", { status: 503 }),
  websocket: undefined,
};
