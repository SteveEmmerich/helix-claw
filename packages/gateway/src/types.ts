import type { Provider, ToolDefinition } from "@helix/ai";
import type { SessionStorage, SkillLoader } from "@helix/core";
import type { MemoryManager } from "@helix/memory";
import type { AllowlistManager, CredentialVault, DLP, LeakApprovalRequest } from "@helix/security";
import type { SkillSummary } from "@helix/skills";
import type { ApprovalRequest, SafetyLayer } from "@helixclaw/safety";
import type { Scheduler } from "@helixclaw/scheduler";
import type { HelixAgentBridge } from "./bridge.js";
import type { HelixConfig } from "./config.js";
import type { Transport } from "./transports/base.js";

export interface SessionSummary {
  readonly id: string;
  readonly title?: string;
  readonly updatedAt: number;
  readonly messageCount: number;
  readonly totalCostUsd?: number;
  readonly totalTokens?: number;
}

export type GatewayEvent =
  | { type: "text_delta"; delta: string; sessionId?: string }
  | { type: "tool_call"; name: string; input: unknown; sessionId?: string }
  | { type: "tool_result"; name: string; output: string; isError: boolean; sessionId?: string }
  | { type: "message_queued"; sessionId: string; position: number }
  | { type: "queue_processing"; sessionId: string; remaining: number }
  | {
      type: "done";
      finalMessage: string;
      costUsd: number;
      turns: number;
      totalTokens: number;
      durationMs: number;
      sessionId?: string;
    }
  | { type: "error"; message: string; sessionId?: string }
  | { type: "config_reloaded"; provider: string; model: string }
  | { type: "approval_request"; request: ApprovalRequest }
  | { type: "approval_resolved"; id: string; status: "approved" | "denied" | "timeout" }
  | { type: "leak_detected"; request: LeakApprovalRequest }
  | {
      type: "leak_resolved";
      id: string;
      status:
        | "approved_redacted"
        | "approved_original"
        | "added_to_allowlist"
        | "denied"
        | "timeout";
    }
  | {
      type: "self_repair";
      action:
        | "aborted_stuck"
        | "released_stuck_tick"
        | "provider_unhealthy"
        | "provider_recovered"
        | "disk_pressure";
      sessionId?: string;
      tickId?: string;
    };

export interface AgentBridge {
  send(
    message: string,
    sessionId?: string,
    options?: {
      autonomous?: boolean;
      channel?: string;
      source?: "websocket" | "rest" | "telegram" | "discord";
    }
  ): AsyncIterable<GatewayEvent>;
  abort(sessionId: string): void;
  sessions(): SessionSummary[];
  queuedCount?(sessionId: string): number;
  approve?(requestId: string, resolvedBy?: string): Promise<void>;
  deny?(requestId: string, resolvedBy?: string): Promise<void>;
}

export interface GatewayConfig {
  readonly provider: Provider;
  readonly model: string;
  readonly tools?: readonly ToolDefinition[];
  readonly systemPrompt?: string;
  readonly researchAutonomous?: boolean;
  readonly researchChat?: boolean;
  readonly researchMaxTurns?: number;
  readonly sessionDbPath?: string;
  readonly cors?: boolean;
  readonly authToken?: string;
  readonly port?: number;
  readonly bridge?: HelixAgentBridge;
  readonly skillLoader?: SkillLoader;
  readonly configManager?: {
    load(): Promise<HelixConfig>;
    save(config: HelixConfig): Promise<void>;
    watch?(cb: () => void): void;
  };
  readonly sessionStorage?: SessionStorage;
  readonly scheduler?: Scheduler;
  readonly safety?: SafetyLayer;
  readonly memory?: MemoryManager;
  readonly security?: { vault: CredentialVault; dlp: DLP; allowlist: AllowlistManager };
  readonly skillService?: {
    discover(): Promise<SkillSummary[]>;
    audit(): Promise<SkillSummary[]>;
    install(
      source: string,
      opts: { tier?: string; force?: boolean }
    ): Promise<{
      ok: boolean;
      result?: unknown;
      error?: string | null;
    }>;
    remove(id: string): Promise<void>;
  };
  readonly listModels?: (config: HelixConfig) => Promise<Array<Record<string, unknown>>>;
  readonly ollamaStatus?: (config: HelixConfig) => Promise<"connected" | "disconnected">;
  readonly pullModel?: (model: string, config: HelixConfig) => Promise<ReadableStream<Uint8Array>>;
}

export type { Transport };
