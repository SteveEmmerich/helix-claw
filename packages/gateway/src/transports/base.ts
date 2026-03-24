import type { AgentBridge } from "../types.js";

export interface Transport {
  readonly id: string;
  start(bridge: AgentBridge): Promise<void>;
  stop(): Promise<void>;
}
