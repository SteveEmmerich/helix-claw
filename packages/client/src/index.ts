export type {
  GatewayEvent,
  SessionSummary,
  Session,
  ApprovalRequest,
  MemoryContext,
  MemorySearchResult,
  MemoryType,
  SkillSummary,
  SchedulerStatus,
  ScheduleRule,
  HelixConfig,
  HealthStatus,
  ConnectionStatus,
  ClientEvent,
  SelfRepairEvent,
  LeakEvent,
} from "./types.js";

export {
  HelixClawError,
  type ErrorCode,
  AuthError,
  NotFoundError,
  RateLimitError,
  GatewayError,
  ConnectionError,
  TimeoutError,
  StreamError,
  InvalidResponseError,
} from "./errors.js";

export { HelixClawClient } from "./client.js";
export { WebSocketManager } from "./ws.js";
export { streamNdjson } from "./stream.js";
export type { ChatMessage } from "./react.js";
export { useHelixClaw, useChat, useApprovals } from "./react.js";
