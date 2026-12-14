import type { ProviderUsageRecordV1 } from "../../usage/provider-usage.service.js";
import type { OpenAIResponseMetrics } from "../../agent-runtime/providers/openai-responses-provider.adapter.js";
import type { StructuredModelProviderRequest } from "../../agent-runtime/providers/model-provider.adapter.js";

export interface AdvisoryProviderAdapter {
  readonly providerKey: string;
  readonly modelKey: string;
  readonly lastResponseMetrics: OpenAIResponseMetrics | null;
  readonly lastUsageRecord: ProviderUsageRecordV1 | null;
  generateStructured(request: StructuredModelProviderRequest): Promise<unknown>;
}

export interface AdvisoryProviderDefinition {
  agentId: "ads-specialist" | "brand-ambassador" | "marketing-manager";
  contributionType: "ADS_EVIDENCE" | "BRAND_DIRECTION" | "MARKETING_SYNTHESIS";
  structuredOutputName: string;
  structuredOutputSchema: Record<string, unknown>;
  advisoryRunId: string;
  contributionId: string;
}

export interface AdvisoryProviderFactory {
  create(definition: AdvisoryProviderDefinition): AdvisoryProviderAdapter;
}

