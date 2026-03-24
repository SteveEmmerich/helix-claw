import type { GatewayEvent, SessionSummary } from "@helixclaw/gateway";
import type { HelixClawError } from "./errors.js";

export type { GatewayEvent, SessionSummary };

export type ConnectionStatus = "connected" | "connecting" | "disconnected" | "error";

export interface ClientEvent {
  type: "connected" | "disconnected" | "reconnecting" | "error";
  attempt?: number;
  reason?: string;
  error?: HelixClawError;
}

export interface ApprovalDryRun {
  summary: string;
  details?: string;
  preview?: string;
  isReversible: boolean;
}

export type ApprovalCategory = "DATA_MUTATION" | "SIDE_EFFECT" | "SKILL_DECLARED";

export interface ApprovalRequest {
  id: string;
  category: ApprovalCategory;
  toolName: string;
  input: unknown;
  dryRun: ApprovalDryRun;
  status: "pending" | "approved" | "denied" | "timeout";
  createdAt: number;
  resolvedAt?: number;
  resolvedBy?: string;
}

export interface MemoryContext {
  facts: string[];
  recentEpisodes: string[];
  procedures: string[];
  searchResults?: string[];
}

export type MemoryType = "fact" | "episode" | "procedure";

export interface MemorySearchResult {
  id: string;
  content: string;
  score: number;
  memoryType: "fact" | "episode" | "procedure";
  createdAt?: string | null;
  source?: string | null;
}

export interface SkillSummary {
  id: string;
  name: string;
  description?: string;
  tier?: string;
  tags?: string[];
  allowedTools?: string[];
  requiresApproval?: string[];
}

export interface ScheduleRule {
  id: string;
  description?: string;
  interval?: number;
  cron?: string;
  events?: string[];
  window?: { start: string; end: string; timezone?: string; days?: string[] };
  prompt: string;
  contextNote?: string;
  autonomous?: boolean;
}

export interface SchedulerStatus {
  running: boolean;
  rules: Array<{ id: string; description?: string }>;
}

export interface HealthStatus {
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

export interface HelixConfig {
  provider: string;
  model: string;
  ollamaBaseUrl?: string;
  apiKey?: string | null;
  systemPrompt?: string;
  maxTurns?: number;
  dashboardToken?: string;
  researchAutonomous?: boolean;
  researchChat?: boolean;
  researchMaxTurns?: number;
}

export interface Session {
  metadata: {
    id: string;
    createdAt: number;
    updatedAt: number;
    title?: string;
    tags?: readonly string[];
    workingDirectory?: string;
    model?: string;
    totalCostUsd?: number;
    totalTokens?: number;
    messageCount: number;
  };
  messages: readonly { role: string; content: unknown }[];
  parentId?: string;
  queuedMessages?: number;
}

export interface SelfRepairEvent {
  action:
    | "aborted_stuck"
    | "released_stuck_tick"
    | "provider_unhealthy"
    | "provider_recovered"
    | "disk_pressure";
  sessionId?: string;
  tickId?: string;
}

export interface LeakEvent {
  id: string;
  toolName: string;
  direction: "input" | "output";
  leakTypes: string[];
  preview: string;
  status: string;
}
