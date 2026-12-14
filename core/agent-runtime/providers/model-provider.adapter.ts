import type { LoadedAgentPackageV1 } from "../../agent-packages/agent-package.schema.js";
import type { ComposedAgentInstructions } from "../../agent-packages/instruction-composer.js";
import type { AgentRuntimeContextV1 } from "../../context-builder/context.schema.js";
import type { SafeProviderFailureEvidence } from "../../collaboration/formal-workflow-failure.js";

export interface ProviderUsageIdentity {
  agentId: string;
  taskId: string | null;
  campaignId: string | null;
  conversationId?: string | null;
  advisoryRunId?: string | null;
  contributionId?: string | null;
  advisoryPurpose?: string | null;
}

export interface StructuredModelProviderRequest {
  agentPackage: LoadedAgentPackageV1;
  instructions: ComposedAgentInstructions;
  task: { id: string; title: string; taskType: string };
  context: unknown;
  usageIdentity?: ProviderUsageIdentity;
}

export interface ModelProviderRequest extends StructuredModelProviderRequest {
  context: AgentRuntimeContextV1;
}

export interface ModelProviderAdapter {
  readonly providerKey: string;
  readonly modelKey: string;
  generateStructured(request: ModelProviderRequest): Promise<unknown>;
  safeFailureEvidence?(): SafeProviderFailureEvidence | null;
}
