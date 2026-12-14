import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { z } from "zod";

import type { AdvisoryProviderAdapter } from "../../core/advisory/providers/advisory-provider.adapter.js";
import {
  advisoryFailureDiagnostics,
  OwnerStrategyExecutionError,
} from "../../core/advisory/services/owner-strategy-execution.service.js";
import {
  ADVISORY_PROVIDER_TOKEN_BUDGETS,
  estimateAdvisoryProviderInputTokens,
} from "../../core/advisory/services/advisory-provider-token-budget.js";
import { affirmativeActionText } from "../../core/collaboration/affirmative-action-text.js";
import { safeExecutionTrace } from "../../core/collaboration/safe-execution-trace.js";
import { ProviderUsageRecordV1Schema } from "../../core/usage/provider-usage.service.js";
import { BrandDirectionContributionV1Schema } from "../../schemas/advisory/v1/strategy-contribution.schema.js";

test("Revision 11 keeps complete brand guardrails while the dedicated text-only budget clears the measured 28k boundary", () => {
  const estimate = estimateAdvisoryProviderInputTokens({
    type: "BRAND_DIRECTION",
    instructions: `complete-permissions-and-claims-guardrails\n${"安全护栏".repeat(6_200)}`,
    task: { id: "synthetic", taskType: "brand-direction" },
    context: {} as never,
    structuredOutputSchema: { type: "object", required: ["productionPrompts", "assetsGenerated"] },
  });
  assert.equal(ADVISORY_PROVIDER_TOKEN_BUDGETS.BRAND_DIRECTION.target, 32_000);
  assert.equal(ADVISORY_PROVIDER_TOKEN_BUDGETS.BRAND_DIRECTION.hard, 40_000);
  assert.equal(estimate.estimatedInputTokens > 28_000, true);
  assert.equal(estimate.hardLimitExceeded, false);
});

test("brand output remains bounded text-only and can never claim generated media", () => {
  const common = {
    schemaVersion: "1.0.0",
    contributionId: crypto.randomUUID(),
    sessionId: crypto.randomUUID(),
    runId: crypto.randomUUID(),
    workingLanguage: "zh",
    sourceReferences: [{
      sourceType: "COMPANY_BRAIN_VERSION",
      sourceReference: crypto.randomUUID(),
      sourceDigestSha256: "a".repeat(64),
      provenance: "ACTIVE_COMPANY_BRAIN",
      capturedAt: "2026-10-26T00:00:00.000Z",
      metadata: {},
    }],
    generatedAt: "2026-10-26T00:00:00.000Z",
    metadata: {},
    contributionType: "BRAND_DIRECTION",
    agentId: "brand-ambassador",
    audienceInterpretation: [],
    contentPillars: [],
    channelDirections: [],
    creativeGuardrails: ["No unverified promises."],
    productionPrompts: [{ kind: "IMAGE_PROMPT", prompt: "Text-only production prompt." }],
    assumptions: [],
    unknowns: [],
  };
  assert.equal(BrandDirectionContributionV1Schema.safeParse({ ...common, assetsGenerated: false }).success, true);
  assert.equal(BrandDirectionContributionV1Schema.safeParse({ ...common, assetsGenerated: true }).success, false);
  assert.equal(BrandDirectionContributionV1Schema.safeParse({
    ...common,
    productionPrompts: Array.from({ length: 13 }, () => ({ kind: "VIDEO_PROMPT", prompt: "bounded" })),
    assetsGenerated: false,
  }).success, false);
});

test("negative Meta and advertising clauses are removed before deterministic action routing", () => {
  const text = affirmativeActionText(
    "准备正式营销方案草案；不要发布广告、操作 Meta、发送 WhatsApp 或联系客户。",
  );
  assert.match(text, /准备正式营销方案草案/);
  assert.doesNotMatch(text, /发布广告|操作 Meta|发送 WhatsApp|联系客户/);
});

test("post-response validation failure records the real HTTP attempt and status without payload data", () => {
  const usage = ProviderUsageRecordV1Schema.parse({
    schemaVersion: "1.0.0",
    callKey: "revision11:http:1",
    timestamp: "2026-10-26T00:00:00.000Z",
    agentKey: "brand-ambassador",
    provider: "openai",
    model: "gpt-6-luna",
    inputTokens: 100,
    cachedInputTokens: 0,
    outputTokens: 20,
    totalTokens: 120,
    estimatedCostUsd: 0.001,
    actualCostUsd: null,
    billingCurrency: "USD",
    usageCategory: "validation",
    purpose: "owner-strategy:BRAND_DIRECTION",
    taskId: null,
    campaignId: null,
    advisoryRunId: crypto.randomUUID(),
    contributionId: crypto.randomUUID(),
    advisoryPurpose: "BRAND_DIRECTION",
    outcome: "failure",
    providerResponseId: "resp-safe",
    requestDiagnostics: {
      requestedModel: "gpt-6-luna",
      projectRef: null,
      httpAttempted: true,
      httpStatus: 200,
      providerCode: null,
      providerType: null,
      failureCode: null,
      retryCount: 0,
    },
    origin: "runtime",
    source: "revision11-test",
  });
  const provider = {
    providerKey: "openai",
    modelKey: "gpt-6-luna",
    lastResponseMetrics: null,
    lastUsageRecord: usage,
    generateStructured: async () => ({}),
  } satisfies AdvisoryProviderAdapter;
  let invalidOutput: unknown;
  try { z.object({ required: z.string() }).parse({}); }
  catch (error) { invalidOutput = error; }
  const diagnostics = advisoryFailureDiagnostics(invalidOutput, "BRAND_DIRECTION", provider, {
    estimatedInputTokens: 28_323,
    targetTokens: 32_000,
    hardLimitTokens: 40_000,
    targetExceeded: false,
    hardLimitExceeded: false,
  });
  assert.deepEqual(diagnostics, {
    code: "INVALID_STRUCTURED_OUTPUT",
    stage: "BRAND_DIRECTION",
    failureCode: "INVALID_STRUCTURED_OUTPUT",
    failureStage: "POST_RESPONSE_VALIDATION",
    model: "gpt-6-luna",
    estimatedInputTokens: 28_323,
    tokenHardLimitTokens: 40_000,
    httpAttempted: true,
    httpStatus: 200,
    retryAutomatically: false,
  });
});

test("preflight budget rejection is classified before HTTP", () => {
  const diagnostics = advisoryFailureDiagnostics(
    new OwnerStrategyExecutionError("ADVISORY_INPUT_TOKEN_HARD_LIMIT_EXCEEDED"),
    "BRAND_DIRECTION",
    undefined,
    {
      estimatedInputTokens: 40_001,
      targetTokens: 32_000,
      hardLimitTokens: 40_000,
      targetExceeded: true,
      hardLimitExceeded: true,
    },
  );
  assert.equal(diagnostics.failureStage, "REQUEST_VALIDATION");
  assert.equal(diagnostics.httpAttempted, false);
  assert.equal(diagnostics.httpStatus, null);
});

test("fixed diagnostic file persists only bounded stage metadata", async () => {
  const root = await mkdtemp(join(tmpdir(), "nexrep-revision11-diagnostic-"));
  const previous = process.env.NEXREP_DIAGNOSTIC_ROOT;
  process.env.NEXREP_DIAGNOSTIC_ROOT = root;
  try {
    const result = await safeExecutionTrace({
      requestId: crypto.randomUUID(),
      employee: "brand-ambassador",
      workflowState: "OWNER_ADVISORY_FAILED",
      error: new Error("must-not-be-written"),
      failureStage: "POST_RESPONSE_VALIDATION",
      failureCode: "INVALID_STRUCTURED_OUTPUT",
      providerModel: "gpt-6-luna",
      estimatedInputTokens: 28_323,
      tokenHardLimitTokens: 40_000,
      httpAttempted: true,
      providerHttpStatus: 200,
    });
    assert.deepEqual(result, { saved: true, reason: "FIXED_METADATA_ONLY" });
    const event = JSON.parse((await readFile(join(root, "ai-first-errors.jsonl"), "utf8")).trim());
    assert.equal(event.failureStage, "POST_RESPONSE_VALIDATION");
    assert.equal(event.failureCode, "INVALID_STRUCTURED_OUTPUT");
    assert.equal(event.providerModel, "gpt-6-luna");
    assert.equal(event.httpAttempted, true);
    assert.equal(event.providerHttpStatus, 200);
    assert.equal(JSON.stringify(event).includes("must-not-be-written"), false);
  } finally {
    if (previous === undefined) delete process.env.NEXREP_DIAGNOSTIC_ROOT;
    else process.env.NEXREP_DIAGNOSTIC_ROOT = previous;
    await rm(root, { recursive: true, force: true });
  }
});

