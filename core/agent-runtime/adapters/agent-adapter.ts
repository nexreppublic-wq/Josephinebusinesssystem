export interface AgentExecutionContext {
  agentRunId: string;
  campaignId: string;
  campaignName: string;
  campaignObjective: string;
  taskId: string;
  taskTitle: string;
  attempt: number;
}

export interface AgentAdapterResult {
  outputType: string;
  payload: unknown;
  summary: string;
}

export interface AgentAdapter {
  readonly agentId: string;
  run(context: AgentExecutionContext): Promise<AgentAdapterResult>;
  safeFailureEvidence?(): SafeProviderFailureEvidence | null;
}
import type { SafeProviderFailureEvidence } from "../../collaboration/formal-workflow-failure.js";

