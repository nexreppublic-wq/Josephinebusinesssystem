import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import type { AdsSetupPackagePayloadV1 } from "../../agents/ads-specialist/output-schema/v1/ads-setup-package.schema.js";
import { createBaseWorkflow, createTestDatabase } from "../helpers/workflow-test-context.js";
import { OwnerMetaAdsReadManager } from "../../integrations/meta-ads/owner-meta-ads-manager.js";
import { OwnerMetaAdsVault } from "../../integrations/meta-ads/owner-meta-ads-vault.js";
import { OwnerMetaAdsControlledWriteManager } from "../../integrations/meta-ads/owner-controlled-write.js";
import { U4bMvpManager, type MetaAdAccountAssetVerifier } from "../../integrations/meta-ads/u4b-mvp.js";
import { U4bStagingAdapter } from "../../integrations/meta-ads/u4b-staging.js";
import { composeU4bControlledWrite } from "../../integrations/meta-ads/u4b-write-composition.js";
import type { U4bApprovedPlan } from "../../integrations/meta-ads/u4b-approved-plan.js";
import { canonicalJson,
  type MetaExecutionRequest } from "../../integrations/meta-ads/write-execution/contracts.js";
import type { MetaExecutionReceipt } from "../../integrations/meta-ads/write-execution/executor.js";

// U4b-FIX6 SYNTHETIC: the Owner UAT (2026-11-05 23:29 SGT) stopped at the first Stage with AUTHORIZATION_EXPIRED.
// U4bStagingAdapter.build() read the clock once for the request check and again for the authorization notBefore,
// so any real clock that moved between the two reads made the request look not-yet-valid. Every earlier test used a
// frozen clock (() => NOW). Here every component shares a clock that moves 1 ms on each read.

const NOW = new Date("2026-10-27T03:00:00.000Z");
let tick = NOW.getTime();
const clock = () => new Date(++tick);
const ORIGIN = "https://owner-u4b-fix2.example.test";
const ACCOUNT = "30001";
const GRAPH = "v26.0";
const TOKEN = "synthetic-meta-ads-system-user-token-only";
const SECRET = "synthetic-meta-ads-app-secret-only";
const sha = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
function proposalIdFor(request: MetaExecutionRequest) {
  const value = sha({ idempotencyKey: request.executionAuthorization.idempotencyKey, action: request.action,
    taskId: request.taskId, configurationDigestSha256: request.configurationDigestSha256 });
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-4${value.slice(13, 16)}-8${value.slice(17, 20)}-${value.slice(20, 32)}`;
}

const adsPackage: AdsSetupPackagePayloadV1 = {
  contractVersion: "1.0.0",
  sourceChecks: { companyBrain: "checked", approvedCampaignBrief: "checked",
    approvedCampaignBriefOutputId: "11111111-1111-4111-8111-111111111111", approvedCreativePackage: "checked",
    approvedCreativePackageOutputId: "22222222-2222-4222-8222-222222222222", agentPackageVersion: "1.0.0" },
  adsSetup: { campaignObjective: "Lead generation", proposedStructure: ["Campaign", "Ad Set", "Ad"],
    destinationRecommendation: { recommendation: "Website", rationale: "Pixel Lead", requiresHumanDecision: false },
    trackingAndMeasurementPlan: ["Pixel Lead"], namingConvention: "date_location_language" },
  audienceAndTargeting: { approvedAudienceTranslation: "Approved audience", segments: [{ recommendation: "Adults",
    rationale: "Approved brief", requiresHumanDecision: false }], exclusions: [], strategicChangesEscalated: true },
  budget: { currency: "MYR", recommendedDailyMinimum: 100, recommendedDailyMaximum: 150, durationDays: 7,
    allocationRationale: "Owner approval required", spendAuthorized: false },
  placements: { recommendations: [{ recommendation: "Feeds", rationale: "MVP", requiresHumanDecision: false }],
    finalSelectionRequiresHumanApproval: true },
  biddingAndOptimization: { deliveryObjective: "LEAD", biddingRecommendation: { recommendation: "Lowest cost",
    rationale: "MVP", requiresHumanDecision: false }, optimizationLogic: ["Lead"], automaticChangesAuthorized: false },
  launchPreparation: { readiness: "READY_FOR_HUMAN_REVIEW", checklist: [{ item: "Package approved", note: "Ready",
    status: "READY", fieldKey: null, reasonCode: null, evidenceReference: null }], metaWrite: "NOT_EXECUTED",
    realAdsCreated: false, realBudgetSpent: false },
  monitoringAndKpi: { approvedBusinessKpiPreserved: true, primaryKpi: "Leads", diagnosticMetrics: ["CPL"],
    reportingCadence: "Daily", measurementLimitations: [] },
  optimizationRecommendations: [{ recommendation: "Review", rationale: "Human approval", requiresHumanDecision: true }],
  capabilityBoundary: { dashboardAgentRuntime: "LIVE", metaRead: "AVAILABLE_READ_ONLY", metaWrite: "NOT_ENABLED", metaLaunch: "NOT_ENABLED" },
  approvalGate: { type: "HUMAN_ADS_LAUNCH_APPROVAL", status: "REQUIRED", stopBeforeExecution: true },
};

function settings() {
  return { adAccountId: ACCOUNT, currency: "MYR" as const, conversionLocation: "WEBSITE_PIXEL_LEAD" as const,
    destinationUrl: "https://example.test/lead", pixel: { id: "1001", name: "Lead Pixel" },
    locations: [{ key: "kl", label: "KL", latitude: 3.139, longitude: 101.6869, radiusKm: 40 }],
    ageMin: 25, ageMax: 55, genders: ["ALL" as const],
    includedAudiences: [{ id: "2001", name: "Existing learners" }],
    excludedAudiences: [{ id: "2002", name: "Existing buyers" }],
    creativeZh: { id: "3001", name: "Chinese Creative" }, creativeEn: { id: "3002", name: "English Creative" },
    namingTemplate: "{date}_{location}_{language}_{conversion}_{object}", forbiddenCopyTerms: ["不劳而获"],
    formalDailyBudgetMyr: 100, accountHardCapMyr: 150,
    advertiserIdentityId: "910000000000001", payerIdentityId: "910000000000001" };
}

function verifierFor(binding: { workspaceId: string; companyId: string; activeVersionId: string; connectionId: string }): MetaAdAccountAssetVerifier {
  const context = { ...binding, adAccountId: ACCOUNT, graphApiVersion: GRAPH, expectedCurrency: "MYR" as const,
    actualCurrency: "MYR" as const, httpMethod: "GET" as const, verifiedAt: NOW.toISOString() };
  const evidenceSha256 = sha({ workspaceId: context.workspaceId, companyId: context.companyId,
    activeVersionId: context.activeVersionId, connectionId: context.connectionId, adAccountId: context.adAccountId,
    graphApiVersion: context.graphApiVersion, expectedCurrency: context.expectedCurrency,
    actualCurrency: context.actualCurrency, httpMethod: context.httpMethod });
  return {
    async context({ adAccountId }) {
      if (adAccountId !== ACCOUNT) throw new Error("U4B_META_ACCOUNT_CURRENCY_MISMATCH");
      return { ...context, evidenceSha256 };
    },
    async verify({ adAccountId, kind, asset, expectedDestinationUrl, expectedCta }) {
      const creative = kind === "CREATIVE" ? { destinationUrl: expectedDestinationUrl!, cta: expectedCta!,
        copySha256: "b".repeat(64), creativeFieldsSha256: "c".repeat(64) } : null;
      const evidence = { kind, assetId: asset.id, assetName: asset.name, adAccountId, httpMethod: "GET" as const,
        verifiedAt: NOW.toISOString(), accountEvidenceSha256: evidenceSha256, creative };
      return { ...evidence, evidenceSha256: sha(evidence) };
    },
  };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
// The Owner-approved Ads plan approval record in the database; FIX4 anchors every draft approval in it.
async function seedApprovedPlanRecord(database: Awaited<ReturnType<typeof createTestDatabase>>, approvalId: string) {
  const { campaign } = await createBaseWorkflow(database);
  await database.query(`INSERT INTO approvals(id,schema_version,campaign_id,subject_type,subject_id,status,requested_by,requested_at,decided_by,decided_at,evidence)
    VALUES($1,'1.0.0',$2,'AGENT_OUTPUT',$3,'APPROVED',$4::jsonb,CURRENT_TIMESTAMP,$4::jsonb,CURRENT_TIMESTAMP,'{}'::jsonb)`,
    [approvalId, campaign.campaignId, randomUUID(), JSON.stringify({ type: "HUMAN", id: "owner-reviewer" })]);
}
async function fixture() {
  const database = await createTestDatabase(), root = await mkdtemp(join(process.cwd(), ".student-u4b-fix6-"));
  const workspaceId = (await database.query<{ id: string }>("SELECT id FROM meta_workspaces WHERE deployment_default=true")).rows[0]!.id;
  const brain = { workspaceId, companyId: randomUUID(), activeVersionId: randomUUID() };
  const vault = new OwnerMetaAdsVault(join(root, "private", "vault.key"), join(root, "private", "vault.json"), ORIGIN, brain, () => NOW);
  const read = new OwnerMetaAdsReadManager(database, vault);
  await read.saveCredentials({ metaAdsAppId: "10001", businessId: "20001", adAccountId: ACCOUNT,
    graphApiVersion: GRAPH, expectedCurrency: "MYR", expectedTimezone: "Asia/Kuala_Lumpur",
    metaAdsAppSecret: SECRET, systemUserAccessToken: TOKEN });
  await read.enableReadOnly(); const saved = await read.status();
  await read.repository.markConnected(workspaceId, saved.connectionId!, NOW.toISOString());
  const executed: MetaExecutionRequest[] = [];
  let nextObjectId = 9_100_001;
  const permissionFetch: typeof fetch = async (_url, init) => {
    assert.equal(init?.method, "GET");
    return Response.json({ data: [{ permission: "ads_read", status: "granted" }, { permission: "ads_management", status: "granted" }] });
  };
  const controlled = new OwnerMetaAdsControlledWriteManager(database, vault, join(root, "control"), "U4B_ONLY", clock,
    permissionFetch, async request => { executed.push(structuredClone(request)); return receipt(request, String(nextObjectId++)); });
  await controlled.initialize(); await controlled.verifyAdsManagementPermission();
  await controlled.configure({ maximumDailyMyr: "100.00", maximumWritesPerDay: 6 }, "CONFIGURE META ADS CONTROLLED WRITE");
  await controlled.enable("ENABLE PAUSED META ADS WRITE");
  const u4b = new U4bMvpManager(controlled.root, verifierFor({ ...brain, connectionId: saved.connectionId! }), clock);
  await u4b.initialize(); await u4b.saveSettings(settings());
  const plan: U4bApprovedPlan = { taskId: randomUUID(), campaignName: "FIX2 synthetic campaign", adsOutputId: randomUUID(),
    adsOutputVersion: "1", adsPlanApprovalId: randomUUID(), approvedBy: "owner-reviewer", approvedAt: "2026-10-27T02:00:00.000Z",
    activeBrainVersionId: brain.activeVersionId, activeBrainDigestSha256: "d".repeat(64), package: adsPackage };
  await seedApprovedPlanRecord(database, plan.adsPlanApprovalId);
  // The synthetic database has no approved Ads plan rows; the plan source stands in for the database approval.
  const plans = { current: [plan] as U4bApprovedPlan[] }, planSource = { list: async () => plans.current };
  await wire(controlled, u4b, planSource);
  const staging = new U4bStagingAdapter(u4b, controlled, "preview-owner", clock);
  (staging as unknown as { plans: { list(): Promise<U4bApprovedPlan[]> } }).plans = planSource;
  const control = await controlled.status();
  const set = await u4b.generateDrafts({ taskId: plan.taskId, adsOutputId: plan.adsOutputId, adsPlanApprovalId: plan.adsPlanApprovalId,
    package: adsPackage, controlMaximumDailyMinorUnits: control.maximumDailyMinorUnits, approvedRunMaximumDailyMinorUnits: 10_000,
    startAt: "2026-11-01T09:00:00+08:00", endAt: "2026-11-07T20:00:00+08:00" });
  const confirmation = `APPROVE BILINGUAL PAUSED DRAFTS ${set.draftSetId}`;
  await staging.approveDraftSet(set.draftSetId, confirmation);
  return { database, root, vault, controlled, u4b, staging, plan, plans, set, executed };
}

// Uses the single production composition (same as apps/dashboard/student-meta-ads-write-http.ts).
async function wire(controlled: OwnerMetaAdsControlledWriteManager, u4b: U4bMvpManager,
  plans: { list(): Promise<U4bApprovedPlan[]> }) {
  composeU4bControlledWrite(controlled, u4b, plans);
}

function receipt(request: MetaExecutionRequest, metaObjectId: string): MetaExecutionReceipt {
  return { schemaVersion: "1.0.0", executionReference: "e".repeat(64), taskId: request.taskId,
    action: request.action as MetaExecutionReceipt["action"], objectType: request.objectType, accountId: request.connection.adAccountId,
    parentObjectId: request.parentObjectIds.creativeId ?? request.parentObjectIds.adSetId ?? request.parentObjectIds.campaignId,
    metaObjectId, configurationDigestSha256: request.configurationDigestSha256,
    authorizationId: request.executionAuthorization.authorizationId,
    authorizationDigestSha256: request.executionAuthorization.authorizationDigestSha256,
    idempotencyKeyHashSha256: createHash("sha256").update(request.executionAuthorization.idempotencyKey).digest("hex"),
    startedAt: NOW.toISOString(), completedAt: NOW.toISOString(), executionState: "VERIFIED",
    requestOutcome: "ACCEPTED", readBackResult: "VERIFIED", errorCategory: null,
    platformRequestId: "synthetic-request", platformTraceId: null, deliveryAuthorized: false,
    spendAuthorized: false, automaticRetryAllowed: false, humanReviewRequired: false, credentialIncluded: false };
}

async function stageAndRun(f: Fixture, language: "zh" | "en", action: "CAMPAIGN_CREATE" | "ADSET_CREATE" | "AD_CREATE") {
  const staged = await f.staging.stage({ draftSetId: f.set.draftSetId, language, action,
    confirmation: `STAGE U4B PAUSED ${action} ${f.set.draftSetId} ${language.toUpperCase()}` });
  return f.controlled.approveAndExecute(staged.proposalId, staged.confirmation, "preview-owner");
}

const rejectedWith = (code: string) => (error: unknown) => String((error as { code?: unknown }).code) === code;

test("U4B-FIX6 SYNTHETIC 1: Stage under a moving clock creates the proposal; the authorization starts at the request's own clock reading", async () => {
  const f = await fixture();
  try {
    const staged = await f.staging.stage({ draftSetId: f.set.draftSetId, language: "zh", action: "CAMPAIGN_CREATE",
      confirmation: `STAGE U4B PAUSED CAMPAIGN_CREATE ${f.set.draftSetId} ZH` });
    const record = JSON.parse(await readFile(join(f.controlled.root, "proposals", staged.proposalId, "proposal.json"), "utf8"));
    const auth = (record.request as MetaExecutionRequest).executionAuthorization;
    assert.equal(auth.notBefore, auth.authorizedAt);
    assert.equal(Date.parse(auth.expiresAt) - Date.parse(auth.notBefore), 14 * 60_000);
    assert.equal(f.executed.length, 0); // Stage alone never writes.
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("U4B-FIX6 SYNTHETIC 2: under a moving clock the bilingual chain still completes all six PAUSED objects", async () => {
  const f = await fixture();
  try {
    for (const language of ["zh", "en"] as const) {
      for (const action of ["CAMPAIGN_CREATE", "ADSET_CREATE", "AD_CREATE"] as const) await stageAndRun(f, language, action);
    }
    assert.equal(f.executed.length, 6); assert.equal((await f.controlled.status()).writesClaimedToday, 6);
    for (const request of f.executed) assert.equal(request.payload.status, "PAUSED");
    assert.equal(f.executed[1]!.payload.campaign_id, "9100001"); assert.equal(f.executed[2]!.payload.adset_id, "9100002");
    assert.equal(f.executed[4]!.payload.campaign_id, "9100004"); assert.equal(f.executed[5]!.payload.adset_id, "9100005");
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("U4B-FIX6 SYNTHETIC 3: an authorization past its 14-minute window is still rejected", async () => {
  const f = await fixture();
  try {
    const staged = await f.staging.stage({ draftSetId: f.set.draftSetId, language: "zh", action: "CAMPAIGN_CREATE",
      confirmation: `STAGE U4B PAUSED CAMPAIGN_CREATE ${f.set.draftSetId} ZH` });
    tick += 15 * 60_000;
    await assert.rejects(f.controlled.approveAndExecute(staged.proposalId, staged.confirmation, "preview-owner"),
      rejectedWith("AUTHORIZATION_EXPIRED"));
    assert.equal(f.executed.length, 0);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});
