import { randomUUID } from "node:crypto";

import type { StructuredModelProviderRequest } from "../../agent-runtime/providers/model-provider.adapter.js";
import type { OpenAIResponseMetrics } from "../../agent-runtime/providers/openai-responses-provider.adapter.js";
import {
  ProviderUsageRecordV1Schema,
  type ProviderUsageRecordV1,
} from "../../usage/provider-usage.service.js";
import type {
  AdvisoryProviderAdapter,
  AdvisoryProviderDefinition,
  AdvisoryProviderFactory,
} from "./advisory-provider.adapter.js";

export class ControlledAdvisoryProviderAdapter implements AdvisoryProviderAdapter {
  readonly providerKey = "controlled-test";
  readonly modelKey = "deterministic-advisory-fixture";
  lastResponseMetrics: OpenAIResponseMetrics | null = null;
  lastUsageRecord: ProviderUsageRecordV1 | null = null;
  calls = 0;

  constructor(
    readonly definition: AdvisoryProviderDefinition,
    readonly responseFactory: (request: StructuredModelProviderRequest) => unknown | Promise<unknown>,
    readonly now: () => string = () => new Date().toISOString(),
  ) {}

  async generateStructured(request: StructuredModelProviderRequest): Promise<unknown> {
    this.calls += 1;
    const responseId = `controlled-${randomUUID()}`;
    this.lastResponseMetrics = {
      responseId,
      model: this.modelKey,
      serviceTier: "default",
      inputTokens: 120,
      cachedInputTokens: 20,
      outputTokens: 80,
      totalTokens: 200,
    };
    let outcome: "success" | "failure" = "failure";
    try {
      const output = await this.responseFactory(request);
      outcome = "success";
      return output;
    } finally {
      const identity = request.usageIdentity;
      if (!identity) throw new Error("Advisory provider usage identity is required.");
      this.lastUsageRecord = ProviderUsageRecordV1Schema.parse({
        schemaVersion: "1.0.0",
        callKey: `controlled:${this.definition.contributionId}`,
        timestamp: this.now(),
        agentKey: identity.agentId,
        provider: this.providerKey,
        model: this.modelKey,
        inputTokens: this.lastResponseMetrics.inputTokens,
        cachedInputTokens: this.lastResponseMetrics.cachedInputTokens,
        outputTokens: this.lastResponseMetrics.outputTokens,
        totalTokens: this.lastResponseMetrics.totalTokens,
        estimatedCostUsd: 0,
        actualCostUsd: null,
        billingCurrency: "USD",
        usageCategory: "validation",
        purpose: `owner-strategy:${this.definition.contributionType}`,
        taskId: null,
        campaignId: null,
        advisoryRunId: identity.advisoryRunId ?? null,
        contributionId: identity.contributionId ?? null,
        advisoryPurpose: identity.advisoryPurpose ?? null,
        outcome,
        providerResponseId: responseId,
        origin: "runtime",
        source: "controlled-advisory-provider",
      });
    }
  }
}

export class ControlledAdvisoryProviderFactory implements AdvisoryProviderFactory {
  readonly providers: ControlledAdvisoryProviderAdapter[] = [];

  constructor(
    readonly responseFactory: (
      definition: AdvisoryProviderDefinition,
      request: StructuredModelProviderRequest,
    ) => unknown | Promise<unknown>,
    readonly now: () => string = () => new Date().toISOString(),
  ) {}

  create(definition: AdvisoryProviderDefinition): ControlledAdvisoryProviderAdapter {
    const provider = new ControlledAdvisoryProviderAdapter(
      definition,
      (request) => this.responseFactory(definition, request),
      this.now,
    );
    this.providers.push(provider);
    return provider;
  }
}
