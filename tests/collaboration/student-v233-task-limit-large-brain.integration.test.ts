import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { FakeBrandAgent } from "../../core/agent-runtime/adapters/fake-brand-agent.js";
import type { ProviderFetch } from "../../core/agent-runtime/providers/openai-responses-provider.adapter.js";
import { PortableCompanyBrainActivationService } from "../../core/company-brain/activation/portable-company-brain-activation.service.js";
import { PortableCompanyBrainImportService } from "../../core/company-brain/import/portable-company-brain-import.service.js";
import { PortableCompanyBrainReviewService } from "../../core/company-brain/review/portable-company-brain-review.service.js";
import type { AuthorizedCompanyBrainReviewer, CompanyBrainReviewerAuthorizationPort } from "../../core/company-brain/review/portable-company-brain-reviewer-authorization.js";
import { ConfiguredAgentExecutor, FORMAL_WORKFLOW_MAX_INPUT_TOKENS } from "../../core/orchestrator/services/configured-agent-executor.js";
import { installProviderUsageOutboxScope } from "../../core/usage/provider-usage.service.js";
import { assertTaskCostWithinLimit, conservativeRequestTokens } from "../../core/usage/task-cost-guard.js";
import { WorkflowEngineV1 } from "../../core/workflow-engine/workflow-engine.js";
import { PortableCompanyBrainPackageV1Schema } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { campaignBrief } from "../fixtures/phase-04.js";
import { createTestDatabase, markTestOpenAIConnected } from "../helpers/workflow-test-context.js";

// The Owner's NexRep Company Brain (178 answers). It is private business data:
// it is read from outside the repository and is never committed or exported.
const expectedLargeBrainSha256 = "b0081932642b9287e4b0b04d06a860467799734b6dc26a046a1130c244ef883b";
const NOW = "2026-11-06T12:00:00+08:00";
const REVIEWER = "student-v233-task-limit-offline-owner";

class OfflineOwnerAuthorization implements CompanyBrainReviewerAuthorizationPort {
  constructor(readonly workspaceId: string) {}
  async authorize(value: unknown): Promise<AuthorizedCompanyBrainReviewer | null> {
    return value === REVIEWER ? { workspaceId: this.workspaceId, reviewerId: REVIEWER, authority: "WORKSPACE_OWNER" } : null;
  }
}

type StubCall = { schemaName: string; model: string; upperBound: number };

// Same contract-valid shape as tests/agent-contracts/ads-specialist-package-migration.test.ts.
function validAdsOutput(briefOutputId: string, creativeOutputId: string) {
  const recommendation = { recommendation: "Prepare the approved setup.", rationale: "Uses approved evidence.", requiresHumanDecision: true };
  return {
    contractVersion: "1.0.0",
    sourceChecks: { companyBrain: "checked", approvedCampaignBrief: "checked", approvedCampaignBriefOutputId: briefOutputId, approvedCreativePackage: "checked", approvedCreativePackageOutputId: creativeOutputId, agentPackageVersion: "1.0.0" },
    adsSetup: { campaignObjective: "Approved objective", proposedStructure: ["One campaign"], destinationRecommendation: recommendation, trackingAndMeasurementPlan: ["Verify tracking"], namingConvention: "Campaign | Audience | Creative" },
    audienceAndTargeting: { approvedAudienceTranslation: "Approved audience only", segments: [recommendation], exclusions: [], strategicChangesEscalated: true },
    budget: { currency: "USD", recommendedDailyMinimum: 10, recommendedDailyMaximum: 20, durationDays: 7, allocationRationale: "Recommendation only", spendAuthorized: false },
    placements: { recommendations: [recommendation], finalSelectionRequiresHumanApproval: true },
    biddingAndOptimization: { deliveryObjective: "Approved KPI", biddingRecommendation: recommendation, optimizationLogic: ["Review evidence"], automaticChangesAuthorized: false },
    launchPreparation: { readiness: "READY_FOR_HUMAN_REVIEW", checklist: [{ item: "Inputs", status: "READY", note: "Approved", fieldKey: null, reasonCode: null, evidenceReference: null }], metaWrite: "NOT_EXECUTED", realAdsCreated: false, realBudgetSpent: false },
    monitoringAndKpi: { approvedBusinessKpiPreserved: true, primaryKpi: "Approved KPI", diagnosticMetrics: ["Delivery"], reportingCadence: "Daily", measurementLimitations: [] },
    optimizationRecommendations: [recommendation],
    capabilityBoundary: { dashboardAgentRuntime: "LIVE", metaRead: "NOT_REQUESTED", metaWrite: "NOT_ENABLED", metaLaunch: "NOT_ENABLED" },
    approvalGate: { type: "HUMAN_ADS_LAUNCH_APPROVAL", status: "REQUIRED", stopBeforeExecution: true },
  };
}

test("v2.3.3 TASK_LIMIT: the NexRep Brain runs Marketing -> Brand -> Ads on GPT-6 Luna without TASK_LIMIT (Stub Provider)", async (t) => {
  const brainPath = process.env.NEXREP_E2E02_LARGE_BRAIN_PATH?.trim();
  if (!brainPath) {
    t.skip("NOT RUN: NEXREP_E2E02_LARGE_BRAIN_PATH is not set (private Owner Brain is not in the repository)");
    return;
  }
  const bytes = await readFile(brainPath);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), expectedLargeBrainSha256);
  const portableBrain = PortableCompanyBrainPackageV1Schema.parse(JSON.parse(bytes.toString("utf8")));
  assert.equal(portableBrain.modules.reduce((count, module) => count + module.answers.length, 0), 178);

  const outbox = await mkdtemp(join(tmpdir(), "nexrep-v233-task-limit-"));
  installProviderUsageOutboxScope({ directory: outbox, closed: false, run: (work) => work() });
  const database = await createTestDatabase();
  const nativeFetch = globalThis.fetch;
  const calls: StubCall[] = [];
  let stubFailure: unknown = null;
  try {
    await markTestOpenAIConnected(database);
    const workspaceId = (await database.query<{ id: string }>(
      "SELECT id FROM meta_workspaces WHERE deployment_default=true",
    )).rows[0]!.id;
    const authorization = new OfflineOwnerAuthorization(workspaceId);
    const draft = await new PortableCompanyBrainImportService(database, { now: () => NOW }).stage(portableBrain);
    const reviews = new PortableCompanyBrainReviewService(database, authorization, { now: () => NOW });
    const review = await reviews.openReview(draft.companyBrainVersionId, REVIEWER);
    await reviews.recordDecision({ reviewTargetId: review.id, expectedDraftDigest: review.draftDigest, decision: "APPROVED" }, REVIEWER);
    await new PortableCompanyBrainActivationService(database, authorization, { now: () => NOW }).activate({
      reviewTargetId: review.id, companyId: review.companyId, packageId: review.packageId, packageDigest: review.packageDigest,
      companyBrainVersionId: review.companyBrainVersionId, draftDigest: review.draftDigest, findingsDigest: review.findingsDigest,
    }, REVIEWER);

    // Stub Provider: records the exact pre-HTTP upper bound the adapter computes, then answers
    // with a contract-valid payload for the requested schema. Nothing leaves the machine.
    const stub: ProviderFetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body)) as {
        model: string; instructions: string; input: string;
        text: { format: { name: string; schema: Record<string, unknown> } };
      };
      const input = JSON.parse(body.input) as { task: unknown; context: { approvedUpstreamOutputs?: Array<{ id: string; outputType: string }> } };
      const upperBound = conservativeRequestTokens(JSON.stringify({
        instructions: body.instructions, task: input.task, context: input.context, schema: body.text.format.schema,
      }));
      calls.push({ schemaName: body.text.format.name, model: body.model, upperBound });
      let payload: Record<string, any>;
      try {
        const upstream = input.context.approvedUpstreamOutputs ?? [];
        if (body.text.format.name === "marketing_campaign_brief_v1") payload = campaignBrief("NexRep");
        else if (body.text.format.name === "brand_creative_package_v1") {
          payload = (await new FakeBrandAgent().run({ campaignName: "NexRep" } as never)).payload as Record<string, any>;
          payload.sourceChecks.approvedCampaignBriefOutputId = upstream.find((item) => item.outputType === "campaign-brief")!.id;
          // FIX6 formal boundary: text-only production prompts, no generated assets.
          payload.productionPrompts = [{ kind: "IMAGE_PROMPT", prompt: "Text-only image prompt for the NexRep campaign." }];
          payload.assetsGenerated = false;
        } else if (body.text.format.name === "ads_setup_package_v1") {
          payload = validAdsOutput(
            upstream.find((item) => item.outputType === "campaign-brief")!.id,
            upstream.find((item) => item.outputType === "creative-package")!.id,
          );
          // Answer in the deployment's Ads currency, exactly as the instructions state it.
          payload.budget.currency = /Ads recommendation budget currency: ([A-Z]{3})/.exec(body.instructions)![1];
        } else throw new Error(`unexpected schema ${body.text.format.name}`);
      } catch (error) { stubFailure ??= error; throw error; }
      return new Response(JSON.stringify({
        id: `resp_v233_task_limit_stub_${calls.length}`, status: "completed", model: body.model, service_tier: "default",
        usage: { input_tokens: 1_000, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 }, output_tokens: 24, total_tokens: 1_024 },
        output_text: JSON.stringify(payload),
      }), { status: 200, headers: { "content-type": "application/json" } });
    };
    globalThis.fetch = stub as typeof fetch;

    const engine = new WorkflowEngineV1(database, { now: () => NOW });
    const campaign = await engine.createCampaign({
      companyBrainId: portableBrain.companyId,
      name: "NexRep 30 天招生活动",
      objective: "为 NexRep AI Business System 准备一个 30 天的内部营销方案草案，只做文字方案，不发布、不花钱。",
    });
    const marketingTaskId = await engine.createMarketingTask(campaign.campaignId);
    const executor = new ConfiguredAgentExecutor(database, { OPENAI_API_KEY: "offline-placeholder" });

    const marketing = await executor.execute("marketing-manager", marketingTaskId);
    const brandTask = (await engine.decideApproval(marketing.approvalId, "APPROVED", REVIEWER)).nextTaskId!;
    const brand = await executor.execute("brand-ambassador", brandTask);
    const adsTask = (await engine.decideApproval(brand.approvalId, "APPROVED", REVIEWER)).nextTaskId!;
    await executor.execute("ads-specialist", adsTask);
    assert.equal(stubFailure, null);

    // Every step reached the Provider (no local TASK_LIMIT stop) on GPT-6 Luna.
    assert.deepEqual(calls.map((call) => call.schemaName), ["marketing_campaign_brief_v1", "brand_creative_package_v1", "ads_setup_package_v1"]);
    for (const call of calls) {
      assert.equal(call.model, "gpt-6-luna");
      assert.ok(call.upperBound <= FORMAL_WORKFLOW_MAX_INPUT_TOKENS, `${call.schemaName} ${call.upperBound}`);
      const worstCase = assertTaskCostWithinLimit({ model: call.model, inputTokens: call.upperBound,
        maxOutputTokens: call.schemaName === "ads_setup_package_v1" ? 16_384 : 8_192, maxCostUsd: 0.25 });
      assert.ok(worstCase < 0.25);
    }
    // This Brain's Brand step is above the old 128,000 formal bound, so the test fails if the bound regresses.
    assert.ok(calls[1]!.upperBound > 128_000, `brand upper bound ${calls[1]!.upperBound}`);
    // The ledger records the same pre-HTTP upper bound the adapter enforced.
    const ledger = await Promise.all((await readdir(outbox)).filter((name) => name.endsWith(".json"))
      .map(async (name) => JSON.parse(await readFile(join(outbox, name), "utf8")) as { requestInputUpperBoundTokens: number | null; outcome: string }));
    assert.deepEqual(ledger.map((row) => row.requestInputUpperBoundTokens).sort((a, b) => a! - b!), calls.map((call) => call.upperBound).sort((a, b) => a - b));
    t.diagnostic(`upper bounds: ${calls.map((call) => `${call.schemaName}=${call.upperBound}`).join(", ")}`);
  } finally {
    globalThis.fetch = nativeFetch;
    await database.close();
    await rm(outbox, { recursive: true, force: true });
  }
});
