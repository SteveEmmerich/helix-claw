import { spawn } from "bun";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { resolve, join } from "node:path";
import { homedir } from "node:os";
import { mkdir } from "node:fs/promises";

const OLLAMA_BASE_URL = process.env["OLLAMA_BASE_URL"] ?? "http://127.0.0.1:11434";
const MODEL = "kimi-k2.5:cloud";

async function checkOllama(): Promise<void> {
  try {
    const res = await fetch(`${OLLAMA_BASE_URL}/api/tags`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { models?: Array<{ name: string }> };
    const names = (data.models ?? []).map((m) => m.name);
    if (!names.includes(MODEL)) {
      console.log(`[launch] model ${MODEL} not found, pulling...`);
      const pull = spawn({ cmd: ["ollama", "pull", MODEL], stdout: "inherit", stderr: "inherit" });
      const exitCode = await pull.exited;
      if (exitCode !== 0) {
        process.exit(exitCode);
      }
    }
  } catch (e) {
    console.error(`[launch] Ollama not reachable at ${OLLAMA_BASE_URL}. Start with: ollama serve`);
    const msg = e instanceof Error ? e.message : String(e);
    console.error(`[launch] ${msg}`);
    process.exit(1);
  }
}

async function ensureEnv(): Promise<void> {
  const envPath = resolve(".env");
  if (existsSync(envPath)) return;
  const content = ["HELIXCLAW_DASHBOARD_TOKEN=helixclaw", ""].join("\n");
  await writeFile(envPath, content, "utf-8");
  console.log("[launch] Created .env");
}

async function ensureConfig(): Promise<void> {
  const dir = join(homedir(), ".helixclaw");
  const configPath = join(dir, "config.json");
  await mkdir(dir, { recursive: true });
  if (existsSync(configPath)) return;
  const content = {
    provider: "ollama",
    model: MODEL,
    ollamaBaseUrl: OLLAMA_BASE_URL,
    apiKey: null,
    systemPrompt: "You are HelixClaw, an autonomous AI assistant.",
    maxTurns: 20,
    dashboardToken: "helixclaw",
    researchAutonomous: true,
    researchChat: false,
    researchMaxTurns: 3,
  };
  await writeFile(configPath, JSON.stringify(content, null, 2) + "\n", "utf-8");
  console.log(`[launch] Created ${configPath}`);
}

function prefixStream(prefix: string, stream: ReadableStream<Uint8Array> | null) {
  if (!stream) return;
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  (async () => {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const text = decoder.decode(value);
      for (const line of text.split("\n")) {
        if (line.trim().length === 0) continue;
        console.log(`${prefix} ${line}`);
      }
    }
  })().catch(() => {});
}

async function main(): Promise<void> {
  const noOpen = process.argv.includes("--no-open");
  if (!process.env["SKIP_OLLAMA_CHECK"]) {
    await checkOllama();
  }
  await ensureEnv();
  await ensureConfig();
  if (process.env.TELEGRAM_BOT_TOKEN) {
    console.log("[launch] Telegram transport enabled (TELEGRAM_BOT_TOKEN set)");
  }
  if (process.env.DISCORD_BOT_TOKEN) {
    console.log("[launch] Discord transport enabled (DISCORD_BOT_TOKEN set)");
  }

  const gateway = spawn({
    cmd: ["bun", "run", "packages/gateway/src/server.ts"],
    env: { ...process.env },
    stdout: "pipe",
    stderr: "pipe",
  });

  const dashboard = spawn({
    cmd: ["bun", "run", "--cwd", "apps/dashboard", "dev", "--", "--hostname", "127.0.0.1", "--port", "3001"],
    env: { ...process.env, HELIXCLAW_GATEWAY_URL: "http://localhost:3000" },
    stdout: "pipe",
    stderr: "pipe",
  });

  prefixStream("[gateway]", gateway.stdout);
  prefixStream("[gateway]", gateway.stderr);
  prefixStream("[dashboard]", dashboard.stdout);
  prefixStream("[dashboard]", dashboard.stderr);

  if (!noOpen) {
    setTimeout(() => {
      try {
        spawn({ cmd: ["open", "http://localhost:3001"], stdout: "ignore", stderr: "ignore" });
      } catch {
        // ignore
      }
    }, 3000);
  }

  const shutdown = async () => {
    console.log("\n[launch] Shutting down...");
    gateway.kill();
    dashboard.kill();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  await Promise.all([gateway.exited, dashboard.exited]);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
