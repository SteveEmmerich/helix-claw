import { mkdirSync, watch } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export type HelixProvider = "ollama" | "anthropic" | "openai" | "google";

export interface HelixConfig {
  provider: HelixProvider;
  model: string;
  ollamaBaseUrl: string;
  apiKey: string | null;
  systemPrompt: string;
  maxTurns: number;
  dashboardToken: string;
  researchAutonomous: boolean;
  researchChat: boolean;
  researchMaxTurns: number;
}

const defaultConfig: HelixConfig = {
  provider: "ollama",
  model: "kimi-k2.5:cloud",
  ollamaBaseUrl: "http://localhost:11434",
  apiKey: null,
  systemPrompt: "You are HelixClaw, an autonomous AI assistant.",
  maxTurns: 20,
  dashboardToken: "helixclaw",
  researchAutonomous: true,
  researchChat: false,
  researchMaxTurns: 3,
};

function configPath(): string {
  return join(homedir(), ".helixclaw", "config.json");
}

const VALID_PROVIDERS: readonly HelixProvider[] = ["ollama", "anthropic", "openai", "google"];

function normalizeProvider(value: unknown): HelixProvider {
  if (typeof value !== "string") return defaultConfig.provider;
  return (VALID_PROVIDERS as readonly string[]).includes(value)
    ? (value as HelixProvider)
    : defaultConfig.provider;
}

function normalizeConfig(raw: Partial<HelixConfig> | null | undefined): HelixConfig {
  if (!raw) return { ...defaultConfig };
  return {
    provider: normalizeProvider(raw.provider),
    model: raw.model ?? defaultConfig.model,
    ollamaBaseUrl: raw.ollamaBaseUrl ?? defaultConfig.ollamaBaseUrl,
    apiKey: raw.apiKey ?? defaultConfig.apiKey,
    systemPrompt: raw.systemPrompt ?? defaultConfig.systemPrompt,
    maxTurns: raw.maxTurns ?? defaultConfig.maxTurns,
    dashboardToken: raw.dashboardToken ?? defaultConfig.dashboardToken,
    researchAutonomous: raw.researchAutonomous ?? defaultConfig.researchAutonomous,
    researchChat: raw.researchChat ?? defaultConfig.researchChat,
    researchMaxTurns: raw.researchMaxTurns ?? defaultConfig.researchMaxTurns,
  };
}

export class ConfigManager {
  readonly #path: string;
  #watcher: ReturnType<typeof watch> | null = null;
  #watchTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(path = configPath()) {
    this.#path = path;
  }

  path(): string {
    return this.#path;
  }

  defaults(): HelixConfig {
    return { ...defaultConfig };
  }

  async load(): Promise<HelixConfig> {
    try {
      const raw = await readFile(this.#path, "utf-8");
      const data = JSON.parse(raw) as Partial<HelixConfig>;
      return normalizeConfig(data);
    } catch {
      console.error(`[gateway] Failed to read config at ${this.#path}`);
      return { ...defaultConfig };
    }
  }

  async save(config: HelixConfig): Promise<void> {
    await mkdir(dirname(this.#path), { recursive: true });
    const content = `${JSON.stringify(config, null, 2)}\n`;
    await writeFile(this.#path, content, "utf-8");
  }

  watch(cb: () => void): void {
    if (this.#watcher) return;
    const dir = dirname(this.#path);
    try {
      mkdirSync(dir, { recursive: true });
    } catch {
      console.error(`[gateway] Failed to create config directory: ${dir}`);
    }
    try {
      this.#watcher = watch(dir, (_event, filename) => {
        if (!filename || !filename.endsWith("config.json")) return;
        if (this.#watchTimer) clearTimeout(this.#watchTimer);
        this.#watchTimer = setTimeout(() => cb(), 200);
      });
    } catch {
      console.error(`[gateway] Failed to watch config directory: ${dir}`);
    }
  }
}
