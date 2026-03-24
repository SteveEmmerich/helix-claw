"use client";

import { useEffect, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { gatewayClient, type ModelOption, type VaultEntry } from "@/lib/gateway-client";
import { useToastStore } from "@/lib/stores";

type Provider = "ollama" | "anthropic" | "openai" | "google";

const providerTabs: Provider[] = ["ollama", "anthropic", "openai", "google"];

const cloudModels: Record<Exclude<Provider, "ollama">, ModelOption[]> = {
  anthropic: [
    { id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5", contextWindow: 200000, recommended: true },
    { id: "claude-opus-4-1", name: "Claude Opus 4.1", contextWindow: 200000 },
  ],
  openai: [
    { id: "gpt-4.1", name: "GPT-4.1", contextWindow: 128000, recommended: true },
    { id: "gpt-4o", name: "GPT-4o", contextWindow: 128000 },
  ],
  google: [
    { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro", contextWindow: 1000000, recommended: true },
    { id: "gemini-2.0-flash", name: "Gemini 2.0 Flash", contextWindow: 1000000 },
  ],
};

export default function ConfigPage() {
  const [provider, setProvider] = useState<Provider>("ollama");
  const [model, setModel] = useState("kimi-k2.5:cloud");
  const [apiKey, setApiKey] = useState("");
  const [ollamaStatus, setOllamaStatus] = useState<"connected" | "disconnected">("disconnected");
  const [models, setModels] = useState<ModelOption[]>([]);
  const [pulling, setPulling] = useState<string | null>(null);
  const [pullLog, setPullLog] = useState<string[]>([]);
  const [researchAutonomous, setResearchAutonomous] = useState(true);
  const [researchChat, setResearchChat] = useState(false);
  const [researchMaxTurns, setResearchMaxTurns] = useState(3);
  const [vaultEntries, setVaultEntries] = useState<VaultEntry[]>([]);
  const [showAddVault, setShowAddVault] = useState(false);
  const [vaultName, setVaultName] = useState("");
  const [vaultValue, setVaultValue] = useState("");
  const [vaultType, setVaultType] = useState("api_key");
  const [vaultTools, setVaultTools] = useState("");
  const [vaultDescription, setVaultDescription] = useState("");
  const addToast = useToastStore((s) => s.addToast);

  useEffect(() => {
    gatewayClient.config().then((data) => {
      setProvider((data.config.provider as Provider) ?? "ollama");
      setModel(data.config.model ?? "kimi-k2.5:cloud");
      setApiKey(data.config.apiKey ?? "");
      setModels(data.config.availableModels ?? []);
      setOllamaStatus(data.config.ollamaStatus ?? "disconnected");
      setResearchAutonomous(data.config.researchAutonomous ?? true);
      setResearchChat(data.config.researchChat ?? false);
      setResearchMaxTurns(data.config.researchMaxTurns ?? 3);
    });
    gatewayClient
      .vault()
      .then((data) => setVaultEntries(data.entries))
      .catch(() => setVaultEntries([]));
  }, []);

  const installedModels = useMemo(() => models.filter((m) => m.installed), [models]);
  const recommendedModels = useMemo(() => models.filter((m) => m.recommended && !m.installed), [models]);
  const cloudOptions = provider === "ollama" ? [] : cloudModels[provider];

  useEffect(() => {
    if (provider === "ollama") return;
    if (!cloudOptions.find((opt) => opt.id === model)) {
      setModel(cloudOptions[0]?.id ?? model);
    }
  }, [provider, cloudOptions, model]);

  const saveConfig = async (override?: Partial<{ provider: Provider; model: string }>) => {
    const nextProvider = override?.provider ?? provider;
    const nextModel = override?.model ?? model;
    await gatewayClient.updateConfig({
      provider: nextProvider,
      model: nextModel,
      apiKey: apiKey || null,
    });
    setProvider(nextProvider);
    setModel(nextModel);
    addToast(`Switching to ${nextModel}...`, "info");
  };

  const saveResearch = async () => {
    await gatewayClient.updateConfig({
      researchAutonomous,
      researchChat,
      researchMaxTurns,
    });
    addToast("Research settings updated", "success");
  };

  const refreshVault = async () => {
    const data = await gatewayClient.vault();
    setVaultEntries(data.entries);
  };

  const addVaultEntry = async () => {
    if (!vaultName.trim() || !vaultValue.trim()) return;
    await gatewayClient.vaultAdd({
      name: vaultName.trim(),
      value: vaultValue,
      type: vaultType,
      description: vaultDescription || undefined,
      allowedTools: vaultTools
        ? vaultTools.split(",").map((t) => t.trim()).filter(Boolean)
        : undefined,
    });
    setVaultName("");
    setVaultValue("");
    setVaultTools("");
    setVaultDescription("");
    setShowAddVault(false);
    await refreshVault();
  };

  const startPull = async (modelId: string) => {
    setPulling(modelId);
    setPullLog([]);
    const res = await gatewayClient.pullModel(modelId);
    const reader = res.body?.getReader();
    if (!reader) return;
    const decoder = new TextDecoder();
    let buffer = "";
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.trim()) continue;
        setPullLog((prev) => [...prev, line]);
      }
    }
    setPulling(null);
    const refreshed = await gatewayClient.config();
    setModels(refreshed.config.availableModels ?? []);
    setOllamaStatus(refreshed.config.ollamaStatus ?? "disconnected");
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="text-lg font-semibold">Configuration</div>
      <div className="rounded-xl border border-panel2 bg-panel p-5">
        <div className="flex flex-wrap gap-2">
          {providerTabs.map((tab) => (
            <Button
              key={tab}
              variant={provider === tab ? "default" : "secondary"}
              className={provider === tab ? "bg-green-400 text-black hover:bg-green-300" : ""}
              onClick={() => setProvider(tab)}
            >
              {tab[0].toUpperCase() + tab.slice(1)}
            </Button>
          ))}
        </div>

        {provider === "ollama" ? (
          <div className="mt-6 space-y-6">
            <div className="flex items-center gap-2 text-sm">
              <span
                className={`h-2 w-2 rounded-full ${
                  ollamaStatus === "connected" ? "bg-green-400" : "bg-red-500"
                }`}
              />
              <span className="text-muted">
                {ollamaStatus === "connected"
                  ? "Connected to localhost:11434"
                  : "Ollama not running"}
              </span>
            </div>

            <div className="space-y-3">
              <div className="text-sm font-semibold">Installed models</div>
              <div className="grid gap-3 md:grid-cols-2">
                {installedModels.map((m) => (
                  <div key={m.id} className="rounded-lg border border-panel2 bg-panel2 p-4 text-sm">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="font-semibold">{m.name}</div>
                        <div className="text-xs text-muted">
                          {m.size ?? "local"} · {m.contextWindow ?? 0} ctx
                        </div>
                      </div>
                      {m.recommended ? (
                        <span className="rounded-full bg-green-400/20 px-2 py-1 text-xs text-green-400">
                          recommended
                        </span>
                      ) : null}
                    </div>
                    <Button className="mt-3" onClick={() => saveConfig({ provider: "ollama", model: m.id })}>
                      Use this model
                    </Button>
                  </div>
                ))}
              </div>
            </div>

            {recommendedModels.length > 0 ? (
              <div className="space-y-3">
                <div className="text-sm font-semibold">Recommended models</div>
                <div className="grid gap-3 md:grid-cols-2">
                  {recommendedModels.map((m) => (
                    <div key={m.id} className="rounded-lg border border-panel2 bg-panel2 p-4 text-sm">
                      <div className="flex items-center justify-between">
                        <div>
                          <div className="font-semibold">{m.name}</div>
                          <div className="text-xs text-muted">
                            {m.size ?? "local"} · {m.contextWindow ?? 0} ctx
                          </div>
                        </div>
                        <span className="rounded-full bg-green-400/20 px-2 py-1 text-xs text-green-400">
                          recommended
                        </span>
                      </div>
                      <Button
                        className="mt-3"
                        variant="secondary"
                        onClick={() => startPull(m.id)}
                        disabled={pulling === m.id}
                      >
                        {pulling === m.id ? "Pulling..." : `Pull ${m.id}`}
                      </Button>
                      {pulling === m.id && pullLog.length > 0 ? (
                        <div className="mt-3 rounded-md border border-panel2 bg-panel px-3 py-2 text-xs text-muted">
                          {pullLog.slice(-4).map((line) => (
                            <div key={line}>{line}</div>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="mt-6 space-y-4">
            <label className="flex flex-col gap-2 text-sm">
              API Key
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="Enter API key"
                className="rounded-md border border-panel2 bg-panel2 px-3 py-2"
              />
            </label>
            <label className="flex flex-col gap-2 text-sm">
              Model
              <select
                value={model}
                onChange={(e) => setModel(e.target.value)}
                className="rounded-md border border-panel2 bg-panel2 px-3 py-2"
              >
                {cloudOptions.map((option) => (
                  <option key={option.id} value={option.id}>
                    {option.name}
                  </option>
                ))}
              </select>
            </label>
            <Button onClick={() => saveConfig()}>Save</Button>
          </div>
        )}
      </div>

      <div className="rounded-xl border border-panel2 bg-panel p-5">
        <div className="text-sm font-semibold">Research phase</div>
        <div className="mt-4 space-y-4 text-sm">
          <label className="flex items-center justify-between gap-3">
            <span>Research phase for autonomous runs</span>
            <input
              type="checkbox"
              checked={researchAutonomous}
              onChange={(e) => setResearchAutonomous(e.target.checked)}
              className="h-4 w-4 accent-green-400"
            />
          </label>
          <label className="flex items-center justify-between gap-3">
            <span>Research phase for chat</span>
            <input
              type="checkbox"
              checked={researchChat}
              onChange={(e) => setResearchChat(e.target.checked)}
              className="h-4 w-4 accent-green-400"
            />
          </label>
          <label className="flex items-center justify-between gap-3">
            <span>Max research turns</span>
            <input
              type="number"
              min={1}
              max={10}
              value={researchMaxTurns}
              onChange={(e) => setResearchMaxTurns(Number(e.target.value))}
              className="w-24 rounded-md border border-panel2 bg-panel2 px-2 py-1 text-right"
            />
          </label>
          <Button onClick={saveResearch}>Save research settings</Button>
        </div>
      </div>

      <div className="rounded-xl border border-panel2 bg-panel p-5">
        <div className="flex items-center justify-between">
          <div className="text-sm font-semibold">Credentials</div>
          <Button variant="secondary" onClick={() => setShowAddVault((prev) => !prev)}>
            {showAddVault ? "Cancel" : "Add credential"}
          </Button>
        </div>
        {showAddVault ? (
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            <label className="flex flex-col gap-2 text-sm">
              Name
              <input
                value={vaultName}
                onChange={(e) => setVaultName(e.target.value)}
                className="rounded-md border border-panel2 bg-panel2 px-3 py-2"
                placeholder="anthropic_api_key"
              />
            </label>
            <label className="flex flex-col gap-2 text-sm">
              Type
              <select
                value={vaultType}
                onChange={(e) => setVaultType(e.target.value)}
                className="rounded-md border border-panel2 bg-panel2 px-3 py-2"
              >
                <option value="api_key">api_key</option>
                <option value="password">password</option>
                <option value="token">token</option>
                <option value="private_key">private_key</option>
                <option value="certificate">certificate</option>
                <option value="other">other</option>
              </select>
            </label>
            <label className="flex flex-col gap-2 text-sm md:col-span-2">
              Value
              <input
                type="password"
                value={vaultValue}
                onChange={(e) => setVaultValue(e.target.value)}
                className="rounded-md border border-panel2 bg-panel2 px-3 py-2"
                placeholder="Enter secret (never shown again)"
              />
            </label>
            <label className="flex flex-col gap-2 text-sm md:col-span-2">
              Allowed tools (comma-separated)
              <input
                value={vaultTools}
                onChange={(e) => setVaultTools(e.target.value)}
                className="rounded-md border border-panel2 bg-panel2 px-3 py-2"
                placeholder="bash, http_post"
              />
            </label>
            <label className="flex flex-col gap-2 text-sm md:col-span-2">
              Description
              <input
                value={vaultDescription}
                onChange={(e) => setVaultDescription(e.target.value)}
                className="rounded-md border border-panel2 bg-panel2 px-3 py-2"
                placeholder="Used for Anthropic API access"
              />
            </label>
            <div className="md:col-span-2 flex justify-end">
              <Button onClick={addVaultEntry}>Save credential</Button>
            </div>
          </div>
        ) : null}

        {vaultEntries.length === 0 ? (
          <div className="mt-4 text-xs text-muted">No credentials stored.</div>
        ) : (
          <div className="mt-4 grid gap-3">
            {vaultEntries.map((entry) => (
              <div key={entry.id} className="rounded-lg border border-panel2 bg-panel2 p-4 text-sm">
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-semibold">{entry.name}</div>
                    <div className="text-xs text-muted">{entry.type}</div>
                    {entry.allowedTools?.length ? (
                      <div className="mt-1 text-xs text-muted">
                        Tools: {entry.allowedTools.join(", ")}
                      </div>
                    ) : null}
                  </div>
                  <div className="text-xs text-muted">
                    Used {entry.useCount}x
                  </div>
                </div>
                <div className="mt-3 flex gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={async () => {
                      const next = window.prompt(`Rotate ${entry.name}: enter new value`);
                      if (!next) return;
                      await gatewayClient.vaultRotate(entry.name, next);
                      await refreshVault();
                      addToast(`Rotated ${entry.name}`, "success");
                    }}
                  >
                    Rotate
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={async () => {
                      await gatewayClient.vaultDelete(entry.name);
                      await refreshVault();
                      addToast(`Deleted ${entry.name}`, "error");
                    }}
                  >
                    Delete
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
