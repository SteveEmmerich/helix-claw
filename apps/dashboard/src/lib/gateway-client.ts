"use client";

import type { HelixConfig, SessionSummary } from "@helixclaw/client";
import { getHelixClawClient } from "./helix-client";

export type { SessionSummary };

export interface SessionDetail {
  metadata: SessionSummary;
  messages: unknown[];
}

export interface ApprovalDryRun {
  summary: string;
  details?: string;
  preview?: string;
  isReversible: boolean;
}

export interface ApprovalRequest {
  id: string;
  category: string;
  toolName: string;
  input: unknown;
  dryRun: ApprovalDryRun;
  status: "pending" | "approved" | "denied" | "timeout";
  createdAt: number;
  resolvedAt?: number;
  resolvedBy?: string;
}

export interface VaultEntry {
  id: string;
  name: string;
  type: string;
  description?: string | null;
  tags?: string[] | null;
  allowedTools?: string[] | null;
  createdAt: number;
  updatedAt: number;
  lastUsed?: number | null;
  useCount: number;
}

export interface VaultAuditEntry {
  id: string;
  credentialId: string;
  action: string;
  toolName?: string | null;
  sessionId?: string | null;
  createdAt: number;
}

export interface LeakApprovalRequest {
  id: string;
  toolName: string;
  direction: "input" | "output";
  leakTypes: string[];
  preview: string;
  originalHash: string;
  sessionId?: string | null;
  createdAt: number;
  status:
    | "pending"
    | "approved_redacted"
    | "approved_original"
    | "added_to_allowlist"
    | "denied"
    | "timeout";
}

export interface AllowlistEntry {
  id: string;
  toolName: string;
  leakType: string;
  patternHint?: string | null;
  createdAt: number;
}

export interface SchedulerStatus {
  running: boolean;
  ruleCount: number;
  activeTicks: number;
}

export interface TickRecord {
  id: string;
  ruleId: string;
  status: string;
  startedAt: number;
  finishedAt?: number;
  error?: string;
}

export interface CostsResponse {
  totals: { totalCostUsd: number; totalTokens: number; sessionCount: number };
  byDay: Array<{ date: string; totalCostUsd: number }>;
}

export interface SystemHealthResponse {
  ok: boolean;
  uptime: number;
  activeSessions: number;
  activeApprovals: number;
  schedulerRunning: boolean;
  lastTickAt: number | null;
  version: string;
  selfRepair?: {
    running: boolean;
    lastCheckAt: string | null;
    stuckSessionsRecovered: number;
    stuckTicksRecovered: number;
    providerHealthy: boolean;
    providerFailures: number;
  } | null;
  tunnel?: {
    status: "connected" | "connecting" | "disconnected";
    url: string | null;
    provider: string | null;
  } | null;
}

export interface ConfigResponse {
  config: HelixConfig & { availableModels?: ModelOption[]; ollamaStatus?: "connected" | "disconnected" };
}

export interface ModelOption {
  id: string;
  name: string;
  size?: string;
  contextWindow?: number;
  recommended?: boolean;
  installed?: boolean;
}

export interface SkillSummary {
  id: string;
  name: string;
  description: string;
  tier: string;
  version?: string;
  source?: string;
  installedAt?: number;
  lastUsedAt?: number;
  allowedTools?: string[];
  requiresApproval?: string[];
  scan?: { passed: boolean; warnings: unknown[]; errors: unknown[]; filesScanned: number };
  verify?: { verified: boolean; issuer: string | null; sourceRepo: string | null; error: string | null };
}

export interface MemoryContext {
  facts: string[];
  recentEpisodes: string[];
  procedures: string[];
  searchResults?: string[];
}

export interface MemoryStats {
  facts: number;
  factHot: number;
  episodes: number;
  episodesRecent: number;
  procedures: number;
  knowledge: number;
  providerId: string;
  dimensions: number;
  dbPath: string;
  dbSizeKb: number;
}

export interface MemoryFact {
  id: string;
  content: string;
  category: string;
  hotScore: number;
  importance: number;
  source: string;
  createdAt: string | null;
  updatedAt: string | null;
  lastAccessed?: string | null;
}

export interface MemoryEpisode {
  id: string;
  summary: string;
  outcome?: string | null;
  sessionId?: string | null;
  date: string;
  importance: number;
  tags: string[];
  channel?: string | null;
  createdAt: string | null;
}

export interface MemoryProcedure {
  id: string;
  title: string;
  content: string;
  context?: string | null;
  usageCount: number;
  createdAt: string | null;
  updatedAt: string | null;
}

export interface MemorySearchResult {
  id: string;
  content: string;
  memoryType: string;
  score: number;
  source?: string | null;
  createdAt?: string | null;
}

export const gatewayClient = {
  sessions: async () => {
    const client = getHelixClawClient();
    return { sessions: await client.getSessions() };
  },
  session: async (id: string) => {
    const client = getHelixClawClient();
    const session = await client.getSession(id);
    return { session: (session ?? { metadata: { id, updatedAt: 0, messageCount: 0 }, messages: [] }) as SessionDetail };
  },
  updateSession: async (id: string, data: { title: string }) => {
    const client = getHelixClawClient();
    return await client.requestJson<{ ok: boolean }>(`/api/sessions/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
  },
  approvals: async () => {
    const client = getHelixClawClient();
    return await client.requestJson<{ approvals: ApprovalRequest[]; history: ApprovalRequest[] }>(
      "/api/approvals",
      { method: "GET" }
    );
  },
  schedulerStatus: async () => {
    const client = getHelixClawClient();
    return await client.requestJson<{ status: SchedulerStatus | null; history: TickRecord[] }>(
      "/api/scheduler/status",
      { method: "GET" }
    );
  },
  systemCosts: async () => {
    const client = getHelixClawClient();
    return await client.requestJson<CostsResponse>("/api/system/costs", { method: "GET" });
  },
  systemHealth: async () => {
    const client = getHelixClawClient();
    return await client.getHealth();
  },
  config: async () => {
    const client = getHelixClawClient();
    return await client.requestJson<ConfigResponse>("/api/config", { method: "GET" });
  },
  updateConfig: async (config: Record<string, unknown>) => {
    const client = getHelixClawClient();
    return await client.requestJson<{ ok: boolean; reloading?: boolean }>("/api/config", {
      method: "PUT",
      body: JSON.stringify(config),
    });
  },
  models: async () => {
    const client = getHelixClawClient();
    return await client.requestJson<{ models: ModelOption[] }>("/api/models", { method: "GET" });
  },
  pullModel: async (model: string) => {
    const client = getHelixClawClient();
    return await client.requestResponse("/api/models/pull", {
      method: "POST",
      body: JSON.stringify({ model }),
    });
  },
  skills: async () => {
    const client = getHelixClawClient();
    return await client.requestJson<{ skills: SkillSummary[] }>("/api/skills", { method: "GET" });
  },
  skillsAudit: async () => {
    const client = getHelixClawClient();
    return await client.requestJson<{ skills: SkillSummary[] }>("/api/skills/audit", { method: "GET" });
  },
  approve: async (id: string, resolvedBy = "dashboard") => {
    const client = getHelixClawClient();
    await client.approve(id, resolvedBy);
    return { ok: true };
  },
  deny: async (id: string, resolvedBy = "dashboard") => {
    const client = getHelixClawClient();
    await client.deny(id, resolvedBy);
    return { ok: true };
  },
  vault: async () => {
    const client = getHelixClawClient();
    return await client.requestJson<{ entries: VaultEntry[] }>("/api/vault", { method: "GET" });
  },
  vaultAdd: async (payload: {
    name: string;
    value: string;
    type?: string;
    description?: string;
    tags?: string[];
    allowedTools?: string[];
  }) => {
    const client = getHelixClawClient();
    return await client.requestJson<{ ok: boolean; id?: string }>(`/api/vault`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },
  vaultDelete: async (name: string) => {
    const client = getHelixClawClient();
    return await client.requestJson<{ ok: boolean }>(`/api/vault/${encodeURIComponent(name)}`, {
      method: "DELETE",
    });
  },
  vaultRotate: async (name: string, value: string) => {
    const client = getHelixClawClient();
    return await client.requestJson<{ ok: boolean }>(`/api/vault/${encodeURIComponent(name)}/rotate`, {
      method: "POST",
      body: JSON.stringify({ value }),
    });
  },
  vaultAudit: async () => {
    const client = getHelixClawClient();
    return await client.requestJson<{ audit: VaultAuditEntry[] }>(`/api/vault/audit`, {
      method: "GET",
    });
  },
  leaks: async () => {
    const client = getHelixClawClient();
    return await client.requestJson<{ leaks: LeakApprovalRequest[] }>(`/api/security/leaks`, {
      method: "GET",
    });
  },
  leakApproveRedacted: async (id: string) => {
    const client = getHelixClawClient();
    return await client.requestJson<{ ok: boolean }>(`/api/security/leaks/${id}/approve-redacted`, {
      method: "POST",
    });
  },
  leakApproveOriginal: async (id: string) => {
    const client = getHelixClawClient();
    return await client.requestJson<{ ok: boolean }>(`/api/security/leaks/${id}/approve-original`, {
      method: "POST",
    });
  },
  leakAllowlist: async (id: string) => {
    const client = getHelixClawClient();
    return await client.requestJson<{ ok: boolean }>(`/api/security/leaks/${id}/allowlist`, {
      method: "POST",
    });
  },
  leakDeny: async (id: string) => {
    const client = getHelixClawClient();
    return await client.requestJson<{ ok: boolean }>(`/api/security/leaks/${id}/deny`, {
      method: "POST",
    });
  },
  allowlist: async () => {
    const client = getHelixClawClient();
    return await client.requestJson<{ allowlist: AllowlistEntry[] }>(`/api/security/allowlist`, {
      method: "GET",
    });
  },
  allowlistRevoke: async (id: string) => {
    const client = getHelixClawClient();
    return await client.requestJson<{ ok: boolean }>(`/api/security/allowlist/${id}`, {
      method: "DELETE",
    });
  },
  memory: async () => {
    const client = getHelixClawClient();
    return await client.requestJson<{ context: MemoryContext; stats: MemoryStats }>("/api/memory", {
      method: "GET",
    });
  },
  memoryFacts: async () => {
    const client = getHelixClawClient();
    return await client.requestJson<{ facts: MemoryFact[] }>("/api/memory/facts", { method: "GET" });
  },
  memoryEpisodes: async () => {
    const client = getHelixClawClient();
    return await client.requestJson<{ episodes: MemoryEpisode[] }>("/api/memory/episodes", {
      method: "GET",
    });
  },
  memoryProcedures: async () => {
    const client = getHelixClawClient();
    return await client.requestJson<{ procedures: MemoryProcedure[] }>("/api/memory/procedures", {
      method: "GET",
    });
  },
  memorySearch: async (query: string) => {
    const client = getHelixClawClient();
    return await client.requestJson<{ results: MemorySearchResult[] }>("/api/memory/search", {
      method: "POST",
      body: JSON.stringify({ query }),
    });
  },
  memoryRemember: async (body: Record<string, unknown>) => {
    const client = getHelixClawClient();
    return await client.requestJson<{ ok: boolean; id?: string; error?: string }>(
      "/api/memory/remember",
      { method: "POST", body: JSON.stringify(body) }
    );
  },
  memoryDelete: async (id: string) => {
    const client = getHelixClawClient();
    return await client.requestJson<{ ok: boolean }>(`/api/memory/${id}`, { method: "DELETE" });
  },
  memoryExport: async () => {
    const client = getHelixClawClient();
    return await client.requestResponse("/api/memory/export", { method: "GET" });
  },
  memoryDecay: async () => {
    const client = getHelixClawClient();
    return await client.requestJson<{ ok: boolean }>("/api/memory/decay", { method: "POST" });
  },
  memoryAudit: async () => {
    const client = getHelixClawClient();
    return await client.requestJson<{
      audit: Array<{ id: string; action: string; result: string; reason?: string | null }>;
    }>("/api/memory/audit", { method: "GET" });
  },
};
