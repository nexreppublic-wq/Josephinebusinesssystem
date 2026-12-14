import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import type { ApplicationDatabase, SqlResult } from "../../database/database.js";
import type { OwnerMetaAdsControlledWriteManager } from "../../integrations/meta-ads/owner-controlled-write.js";
import { OwnerMetaAdsStagingAdapter, OwnerMetaAdsStagingError } from "../../integrations/meta-ads/owner-meta-ads-staging.js";
import type { MetaExecutionRequest, MetaWriteConnectionBinding } from "../../integrations/meta-ads/write-execution/contracts.js";

const NOW = new Date("2026-10-28T02:00:00.000Z");
const TASK = "10000000-0000-4000-8000-000000000001";
const CAMPAIGN = "10000000-0000-4000-8000-000000000002";
const OUTPUT = "10000000-0000-4000-8000-000000000003";
const APPROVAL = "10000000-0000-4000-8000-000000000004";
const BRAIN = "10000000-0000-4000-8000-000000000005";
const WORKSPACE = "10000000-0000-4000-8000-000000000006";
const COMPANY = "10000000-0000-4000-8000-000000000007";
const CONNECTION: MetaWriteConnectionBinding = { connectionId: "owner-meta-ads-read", adAccountId: "30001",
  graphVersion: "v26.0", status: "CONNECTED", scopes: ["ads_read", "ads_management"], readCapability: true,
  writeCapability: true, credentialReference: "owner-meta-ads-vault", writePermissionVerifiedAt: NOW.toISOString() };

const output = {
  contractVersion: "1.0.0",
  sourceChecks: { companyBrain: "checked", approvedCampaignBrief: "checked",
    approvedCampaignBriefOutputId: "20000000-0000-4000-8000-000000000001",
    approvedCreativePackage: "checked", approvedCreativePackageOutputId: "20000000-0000-4000-8000-000000000002",
    agentPackageVersion: "1.0.0" },
  adsSetup: { campaignObjective: "Qualified enquiries", proposedStructure: ["One controlled PAUSED chain"],
    destinationRecommendation: { recommendation: "Owner-approved HTTPS destination", rationale: "Approved campaign intent", requiresHumanDecision: true },
    trackingAndMeasurementPlan: ["Read-only verification"], namingConvention: "Campaign | Audience | Creative" },
  audienceAndTargeting: { approvedAudienceTranslation: "Approved audience only",
    segments: [{ recommendation: "Approved audience", rationale: "No expansion", requiresHumanDecision: true }],
    exclusions: [], strategicChangesEscalated: true },
  budget: { currency: "MYR", recommendedDailyMinimum: 10, recommendedDailyMaximum: 10, durationDays: 1,
    allocationRationale: "Owner safety cap", spendAuthorized: false },
  placements: { recommendations: [{ recommendation: "Facebook feed", rationale: "Bounded UAT", requiresHumanDecision: true }],
    finalSelectionRequiresHumanApproval: true },
  biddingAndOptimization: { deliveryObjective: "LINK_CLICKS",
    biddingRecommendation: { recommendation: "LOWEST_COST_WITHOUT_CAP", rationale: "Bounded UAT", requiresHumanDecision: true },
    optimizationLogic: ["No automatic changes"], automaticChangesAuthorized: false },
  launchPreparation: { readiness: "READY_FOR_HUMAN_REVIEW", checklist: [{ item: "Approved inputs", status: "READY",
    note: "Campaign Brief and Creative Package are approved", fieldKey: null, reasonCode: null, evidenceReference: null }],
    metaWrite: "NOT_EXECUTED", realAdsCreated: false, realBudgetSpent: false },
  monitoringAndKpi: { approvedBusinessKpiPreserved: true, primaryKpi: "Qualified enquiries",
    diagnosticMetrics: ["CTR"], reportingCadence: "Owner review", measurementLimitations: [] },
  optimizationRecommendations: [{ recommendation: "Wait for evidence", rationale: "No premature changes", requiresHumanDecision: true }],
  capabilityBoundary: { dashboardAgentRuntime: "LIVE", metaRead: "AVAILABLE_READ_ONLY", metaWrite: "NOT_ENABLED", metaLaunch: "NOT_ENABLED" },
  approvalGate: { type: "HUMAN_ADS_LAUNCH_APPROVAL", status: "REQUIRED", stopBeforeExecution: true },
};

function row(overrides: Record<string, unknown> = {}) {
  return { taskId: TASK, campaignId: CAMPAIGN, campaignName: "SYNTHETIC approved campaign", taskStatus: "COMPLETED",
    adsOutputId: OUTPUT, payload: output, adsPlanApprovalId: APPROVAL,
    approvedBy: { type: "HUMAN", id: "dashboard-owner" }, approvedAt: "2026-10-28T01:00:00.000Z",
    traceBrainVersionId: BRAIN, activeBrainVersionId: BRAIN, activeBrainDigestSha256: "b".repeat(64),
    workspaceId: WORKSPACE, companyId: COMPANY, ...overrides };
}

function database(value = row()): ApplicationDatabase {
  return { query: async <Row>() => ({ rows: [value] as Row[], rowCount: 1 }), exec: async () => undefined,
    transaction: async <Result>(work: (transaction: ApplicationDatabase) => Promise<Result>) => work(database(value)),
    close: async () => undefined };
}

function fixture(value = row()) {
  const requests: MetaExecutionRequest[] = [];
  let lineage = { campaignId: null as string | null, adSetId: null as string | null, adId: null as string | null };
  const controlled = { database: database(value), vault: { binding: { workspaceId: WORKSPACE, companyId: COMPANY, activeVersionId: BRAIN } },
    proposals: async () => [], writeConnection: async () => structuredClone(CONNECTION),
    verifiedLineage: async () => structuredClone(lineage),
    stage: async (request: MetaExecutionRequest) => { requests.push(structuredClone(request)); return { proposalId: "proposal", confirmation: "confirmation" }; },
  } as unknown as OwnerMetaAdsControlledWriteManager;
  return { adapter: new OwnerMetaAdsStagingAdapter(database(value), controlled, "preview-owner", () => NOW), requests,
    lineage: (value: { campaignId: string | null; adSetId: string | null; adId: string | null }) => { lineage = value; } };
}

function base(action: "CAMPAIGN_CREATE" | "ADSET_CREATE" | "AD_CREATE") {
  return { action, taskId: TASK, confirmation: `STAGE PAUSED META ${action} ${TASK}`,
    name: `SYNTHETIC ${action}`, destination: "https://example.test/workshop", cta: "LEARN_MORE",
    startAt: "2026-10-29T09:00:00+08:00", endAt: "2026-10-30T09:00:00+08:00",
    objective: "OUTCOME_TRAFFIC", dailyBudgetMyr: "10.00", country: "MY", ageMin: 18, ageMax: 65,
    optimizationGoal: "LINK_CLICKS", billingEvent: "IMPRESSIONS", bidStrategy: "LOWEST_COST_WITHOUT_CAP",
    realCreativeId: "90003" };
}

test("P27 SYNTHETIC: approved Task, Ads Output, ACTIVE Brain and Meta connection stage a PAUSED Campaign", async () => {
  const f = fixture(); const plans = await f.adapter.eligiblePlans(); assert.equal(plans.length, 1);
  await f.adapter.stage(base("CAMPAIGN_CREATE")); const request = f.requests[0]!;
  assert.equal(request.action, "CAMPAIGN_CREATE"); assert.equal(request.payload.status, "PAUSED");
  assert.equal(request.taskId, TASK); assert.equal(request.adsOutput.id, OUTPUT); assert.equal(request.activeBrain.versionId, BRAIN);
  assert.equal(request.connection.connectionId, CONNECTION.connectionId); assert.equal(request.planApproval.approvalId, APPROVAL);
  assert.equal(request.executionAuthorization.singleUse, true); assert.equal(request.executionAuthorization.automaticRetryAllowed, false);
});

test("P27 SYNTHETIC: Ad Set and Ad require verified real parent IDs and stay PAUSED at MYR 10", async () => {
  const f = fixture();
  await assert.rejects(f.adapter.stage(base("ADSET_CREATE")), (error: unknown) => error instanceof OwnerMetaAdsStagingError
    && error.code === "OWNER_META_STAGE_VERIFIED_CAMPAIGN_REQUIRED");
  f.lineage({ campaignId: "90001", adSetId: null, adId: null });
  await f.adapter.stage(base("ADSET_CREATE")); const adSet = f.requests.at(-1)!;
  assert.equal(adSet.parentObjectIds.campaignId, "90001"); assert.equal(adSet.payload.daily_budget, 1_000);
  assert.equal(adSet.payload.status, "PAUSED");
  await assert.rejects(f.adapter.stage(base("AD_CREATE")), (error: unknown) => error instanceof OwnerMetaAdsStagingError
    && error.code === "OWNER_META_STAGE_VERIFIED_ADSET_REQUIRED");
  f.lineage({ campaignId: "90001", adSetId: "90002", adId: null });
  await f.adapter.stage(base("AD_CREATE")); const ad = f.requests.at(-1)!;
  assert.deepEqual(ad.parentObjectIds, { campaignId: "90001", adSetId: "90002", creativeId: "90003" });
  assert.equal(ad.payload.status, "PAUSED");
});

test("P27 SYNTHETIC: missing approval, Brain drift and over-budget input fail closed before a proposal", async () => {
  assert.equal((await fixture(row({ activeBrainVersionId: "30000000-0000-4000-8000-000000000001" })).adapter.eligiblePlans()).length, 0);
  assert.equal((await fixture(row({ payload: { ...output, launchPreparation: { ...output.launchPreparation, readiness: "BLOCKED_MISSING_INPUT" } } })).adapter.eligiblePlans()).length, 0);
  const f = fixture(); await assert.rejects(f.adapter.stage({ ...base("CAMPAIGN_CREATE"), confirmation: "APPROVE" }),
    (error: unknown) => error instanceof OwnerMetaAdsStagingError && error.code === "OWNER_META_STAGE_CONFIRMATION_REQUIRED");
  f.lineage({ campaignId: "90001", adSetId: null, adId: null });
  await assert.rejects(f.adapter.stage({ ...base("ADSET_CREATE"), dailyBudgetMyr: "10.01" }),
    (error: unknown) => error instanceof OwnerMetaAdsStagingError && error.code === "OWNER_META_STAGE_BUDGET_INVALID");
  assert.equal(f.requests.length, 0);
});

test("P27 SYNTHETIC: Dashboard entry accepts structured fields only and never embeds a direct Meta request", async () => {
  const http = await readFile(new URL("../../apps/dashboard/owner-meta-ads-write-http.ts", import.meta.url), "utf8");
  const adapter = await readFile(new URL("../../integrations/meta-ads/owner-meta-ads-staging.ts", import.meta.url), "utf8");
  const app = await readFile(new URL("../../apps/dashboard/public/app.js", import.meta.url), "utf8");
  assert.match(http, /Stage from approved Ads Specialist work/); assert.match(http, /No handwritten JSON is accepted/);
  assert.match(http, /STAGE PAUSED META/); assert.doesNotMatch(http, /JSON\.parse\(values|get\("json/);
  assert.doesNotMatch(adapter, /graph\.facebook\.com|fetch\s*\(/); assert.match(adapter, /controlled\.stage\(request\)/);
  const en = JSON.parse(await readFile(new URL("../../apps/dashboard/public/locales/en.json", import.meta.url), "utf8")) as Record<string, string>;
  assert.match(app, /t\("ads\.metaBoundary\.prepare"\)/);
  assert.equal(en["ads.metaBoundary.prepare"], "Prepare controlled PAUSED proposal");
});
