import type { JsonValue } from "../../../schemas/common/v1/common.schema.js";

export interface RuntimeTaskSource {
  agentId: string | null;
  taskId: string;
  taskTitle: string;
  taskInput: JsonValue;
  campaignId: string;
  campaignName: string;
  campaignObjective: string;
  companyBrainId: string;
  campaignMetadata: Record<string, unknown>;
  taskMetadata: Record<string, unknown>;
}

export interface RuntimeOutputSource {
  id: string;
  outputType: string;
  payload: JsonValue;
}

export interface RevisionSource {
  output: RuntimeOutputSource;
  approvalId: string;
  decisionNote: string | null;
}

export interface ContextBuilderRepository {
  getTaskSource(taskId: string): Promise<RuntimeTaskSource | null>;
  listApprovedUpstreamOutputs(taskId: string): Promise<RuntimeOutputSource[]>;
  getLatestRejectedRevision(taskId: string): Promise<RevisionSource | null>;
}
