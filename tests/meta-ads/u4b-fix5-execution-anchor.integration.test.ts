import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import type { AdsSetupPackagePayloadV1 } from "../../agents/ads-specialist/output-schema/v1/ads-setup-package.schema.js";
import { createBaseWorkflow, createTestDatabase } from "../helpers/workflow-test-context.js";
import { OwnerMetaAdsReadManager } from "../../integrations/meta-ads/owner-meta-ads-manager.js";
import { OwnerMetaAdsVault } from "../../integrations/meta-ads/owner-meta-ads-vault.js";
import { OwnerMetaAdsControlledWriteManager } from "../../integrations/meta-ads/owner-controlled-write.js";
import { U4bMvpManager, u4bDigest, u4bRequestAuthorizations, type MetaAdAccountAssetVerifier } from "../../integrations/meta-ads/u4b-mvp.js";
import { buildU4bRequestTemplates, U4bStagingAdapter } from "../../integrations/meta-ads/u4b-staging.js";
import { composeU4bControlledWrite } from "../../integrations/meta-ads/u4b-write-composition.js";
import type { U4bApprovedPlan } from "../../integrations/meta-ads/u4b-approved-plan.js";
import { canonicalJson, computeMetaExecutionAuthorizationDigest, computeMetaExecutionConfigurationDigest,
  type MetaExecutionRequest } from "../../integrations/meta-ads/write-execution/contracts.js";
import type { MetaExecutionReceipt } from "../../integrations/meta-ads/write-execution/executor.js";

// U4b-FIX5 SYNTHETIC: 审查员2 HIGH against U4B_FIX4_SYNC (4db6b11a): verifiedLineageFor() trusted receipt.metaObjectId in
// the private result.json. Re-pointing the zh Campaign receipt at the en Campaign left the database draft / template
// anchors unchanged, so all four checks accepted the substituted parent. FIX5 writes every verified write's actual Meta
// object ID + language + action + approval anchor insert-only into the database Owner approval record
// (approvals.evidence.u4bExecutionReceipts, no schema change); the parent chain is resolved from the database only and
// the private receipt must exist and match it exactly.

const NOW = new Date("2026-10-27T03:00:00.000Z");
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
  const database = await createTestDatabase(), root = await mkdtemp(join(process.cwd(), ".student-u4b-fix5-"));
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
  const controlled = new OwnerMetaAdsControlledWriteManager(database, vault, join(root, "control"), "U4B_ONLY", () => NOW,
    permissionFetch, async request => { executed.push(structuredClone(request)); return receipt(request, String(nextObjectId++)); });
  await controlled.initialize(); await controlled.verifyAdsManagementPermission();
  await controlled.configure({ maximumDailyMyr: "100.00", maximumWritesPerDay: 6 }, "CONFIGURE META ADS CONTROLLED WRITE");
  await controlled.enable("ENABLE PAUSED META ADS WRITE");
  const u4b = new U4bMvpManager(controlled.root, verifierFor({ ...brain, connectionId: saved.connectionId! }), () => NOW);
  await u4b.initialize(); await u4b.saveSettings(settings());
  const plan: U4bApprovedPlan = { taskId: randomUUID(), campaignName: "FIX2 synthetic campaign", adsOutputId: randomUUID(),
    adsOutputVersion: "1", adsPlanApprovalId: randomUUID(), approvedBy: "owner-reviewer", approvedAt: "2026-10-27T02:00:00.000Z",
    activeBrainVersionId: brain.activeVersionId, activeBrainDigestSha256: "d".repeat(64), package: adsPackage };
  await seedApprovedPlanRecord(database, plan.adsPlanApprovalId);
  // The synthetic database has no approved Ads plan rows; the plan source stands in for the database approval.
  const plans = { current: [plan] as U4bApprovedPlan[] }, planSource = { list: async () => plans.current };
  await wire(controlled, u4b, planSource);
  const staging = new U4bStagingAdapter(u4b, controlled, "preview-owner", () => NOW);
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

async function stagedRequest(f: Fixture, language: "zh" | "en", action: "CAMPAIGN_CREATE" | "ADSET_CREATE" | "AD_CREATE") {
  const staged = await f.staging.stage({ draftSetId: f.set.draftSetId, language, action,
    confirmation: `STAGE U4B PAUSED ${action} ${f.set.draftSetId} ${language.toUpperCase()}` });
  const record = JSON.parse(await readFile(join(f.controlled.root, "proposals", staged.proposalId, "proposal.json"), "utf8"));
  return { proposalId: staged.proposalId, request: record.request as MetaExecutionRequest, summary: record.immutableSummary };
}

function rekey(request: MetaExecutionRequest, idempotencyKey: string): MetaExecutionRequest {
  const forged = structuredClone(request);
  const { authorizationDigestSha256: _old, ...body } = forged.executionAuthorization;
  const next = { ...body, idempotencyKey, authorizationId: randomUUID() };
  forged.executionAuthorization = { ...next, authorizationDigestSha256: computeMetaExecutionAuthorizationDigest(next) };
  return forged;
}

// Writes a proposal record directly, as if it bypassed stage(), so the approval/execution layers are tested on their own.
async function injectProposal(f: Fixture, request: MetaExecutionRequest, summary: unknown) {
  const proposalId = proposalIdFor(request), directory = join(f.controlled.root, "proposals", proposalId);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await writeFile(join(directory, "proposal.json"), JSON.stringify({ version: 1, proposalId, requestSha256: sha(request),
    request, immutableSummary: summary, stagedAt: NOW.toISOString() }), { mode: 0o600 });
  return { proposalId, directory };
}

async function claimEvidence(f: Fixture, directory?: string) {
  const files = directory ? await readdir(directory) : [];
  return { claimed: (await f.controlled.status()).writesClaimedToday, posts: f.executed.length,
    approvalLock: files.includes("approval.lock.json"), approval: files.includes("approval.json"), result: files.includes("result.json") };
}

const rejectedWith = (code: string) => (error: unknown) => String((error as { code?: unknown }).code) === code;
async function assertForgedRequestFenced(f: Fixture, forged: MetaExecutionRequest, summary: unknown, label: string, code: string) {
  const before = await claimEvidence(f);
  const existedBefore = (await readdir(join(f.controlled.root, "proposals"))).includes(proposalIdFor(forged));
  // Layer 1: stage()
  await assert.rejects(f.controlled.stage(forged, summary as Record<string, unknown>), rejectedWith(code), `${label}: stage must reject`);
  if (!existedBefore) {
    assert.equal((await readdir(join(f.controlled.root, "proposals"))).includes(proposalIdFor(forged)), false, `${label}: no staged record`);
  }
  // Layer 2: approval / pre-execution on a record that bypassed stage()
  const injected = existedBefore
    ? { proposalId: proposalIdFor(forged), directory: join(f.controlled.root, "proposals", proposalIdFor(forged)) }
    : await injectProposal(f, forged, summary);
  await assert.rejects(f.controlled.approveAndExecute(injected.proposalId, `APPROVE PAUSED META WRITE ${injected.proposalId}`, "preview-owner"),
    rejectedWith(code), `${label}: approval must reject`);
  assert.deepEqual(await claimEvidence(f, injected.directory), { ...before, approvalLock: false, approval: false, result: false },
    `${label}: zero claim / zero approval file / zero POST`);
  // The injected record is test scaffolding; remove it so it cannot shadow a later legitimate stage of the same key.
  if (!existedBefore) await rm(injected.directory, { recursive: true, force: true });
  // Layer 3: final POST fence, called directly
  let posts = 0;
  await assert.rejects(async () => {
    const release = await f.u4b.acquireFinalPostAdmission(forged, 10_000);
    try { posts += 1; } finally { release(); }
  }, rejectedWith(code), `${label}: final POST fence must reject`);
  assert.equal(posts, 0, `${label}: final fence admitted no POST`);
  assert.equal(f.executed.length, before.posts, `${label}: executor never reached`);
}

// ---- U4b-FIX5: the database execution anchor is the only source of the parent chain ---------------------

const RECEIPT_MISMATCH = "OWNER_META_U4B_EXECUTION_RECEIPT_MISMATCH";
const RECEIPT_MISSING = "OWNER_META_U4B_EXECUTION_RECEIPT_MISSING";
const ANCHOR_MISSING = "OWNER_META_U4B_EXECUTION_ANCHOR_MISSING";

async function run(f: Fixture, language: "zh" | "en", action: "CAMPAIGN_CREATE" | "ADSET_CREATE" | "AD_CREATE") {
  const staged = await f.staging.stage({ draftSetId: f.set.draftSetId, language, action,
    confirmation: `STAGE U4B PAUSED ${action} ${f.set.draftSetId} ${language.toUpperCase()}` });
  const receipt = await f.controlled.approveAndExecute(staged.proposalId, staged.confirmation, "preview-owner");
  return { proposalId: staged.proposalId, receipt };
}
// A legitimate request built through Stage, with its staged proposal removed again (as in FIX4).
async function unstagedRequest(f: Fixture, action: "CAMPAIGN_CREATE" | "ADSET_CREATE" | "AD_CREATE") {
  const legit = await stagedRequest(f, "zh", action);
  await rm(join(f.controlled.root, "proposals", legit.proposalId), { recursive: true, force: true });
  return legit;
}
const resultPath = (f: Fixture, proposalId: string) => join(f.controlled.root, "proposals", proposalId, "result.json");
async function executionAnchors(f: Fixture) {
  const rows = await f.database.query<{ evidence: Record<string, any> }>("SELECT evidence FROM approvals WHERE id=$1", [f.plan.adsPlanApprovalId]);
  return (rows.rows[0]!.evidence.u4bExecutionReceipts?.[f.set.draftSetId] ?? {}) as Record<string, Record<string, any>>;
}
// The forger's request under the substituted parent: the legitimate request with one parent ID replaced
// everywhere and every digest re-sealed, so it is internally consistent.
function reparent(request: MetaExecutionRequest, from: string, to: string): MetaExecutionRequest {
  const result = JSON.parse(JSON.stringify(request).split(JSON.stringify(from)).join(JSON.stringify(to))) as MetaExecutionRequest;
  result.configurationDigestSha256 = computeMetaExecutionConfigurationDigest(result);
  result.executionAuthorization = { ...result.executionAuthorization, configurationDigestSha256: result.configurationDigestSha256,
    parentObjectIds: structuredClone(result.parentObjectIds) };
  return rekey(result, result.executionAuthorization.idempotencyKey);
}
async function rejectStage(f: Fixture, language: "zh" | "en", action: "ADSET_CREATE" | "AD_CREATE", code: string, label: string) {
  const before = await claimEvidence(f);
  await assert.rejects(f.staging.stage({ draftSetId: f.set.draftSetId, language, action,
    confirmation: `STAGE U4B PAUSED ${action} ${f.set.draftSetId} ${language.toUpperCase()}` }), rejectedWith(code), `${label}: Stage must reject`);
  assert.deepEqual(await claimEvidence(f), before, `${label}: zero claim, zero POST`);
}

test("U4B-FIX5 SYNTHETIC HIGH 1: a zh Campaign receipt re-pointed at the en Campaign is rejected at Stage, approval, claim and POST", async () => {
  const f = await fixture();
  try {
    const zhCampaign = await run(f, "zh", "CAMPAIGN_CREATE");
    const enCampaign = await run(f, "en", "CAMPAIGN_CREATE");
    assert.deepEqual([zhCampaign.receipt.metaObjectId, enCampaign.receipt.metaObjectId], ["9100001", "9100002"]);
    const legitZhAdSet = await unstagedRequest(f, "ADSET_CREATE");
    assert.equal(legitZhAdSet.request.parentObjectIds.campaignId, "9100001");
    const anchorsBefore = canonicalJson(await executionAnchors(f));
    // The attack: the private zh receipt now names the en Campaign (the database anchors are untouched).
    const original = await readFile(resultPath(f, zhCampaign.proposalId));
    const tampered = JSON.parse(original.toString("utf8")); tampered.receipt.metaObjectId = "9100002";
    await writeFile(resultPath(f, zhCampaign.proposalId), JSON.stringify(tampered));
    // The zh Ad Set the forger wants: under the en Campaign, every digest re-sealed.
    await assertForgedRequestFenced(f, reparent(legitZhAdSet.request, "9100001", "9100002"), legitZhAdSet.summary,
      "zh Ad Set under the re-pointed (en) Campaign", RECEIPT_MISMATCH);
    // Even the honest request and the Owner Stage fail closed while the receipt disagrees with the database.
    await assertForgedRequestFenced(f, legitZhAdSet.request, legitZhAdSet.summary, "honest zh Ad Set, tampered receipt", RECEIPT_MISMATCH);
    await rejectStage(f, "zh", "ADSET_CREATE", RECEIPT_MISMATCH, "Owner Stage, tampered receipt");
    assert.equal(f.executed.length, 2);
    assert.equal(canonicalJson(await executionAnchors(f)), anchorsBefore, "the database anchors were never moved");
    // Restoring the true receipt lets the legitimate chain continue under its own Campaign.
    await writeFile(resultPath(f, zhCampaign.proposalId), original);
    assert.equal((await run(f, "zh", "ADSET_CREATE")).receipt.executionState, "VERIFIED");
    assert.equal(f.executed[2]!.payload.campaign_id, "9100001");
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("U4B-FIX5 SYNTHETIC HIGH 2: a deleted receipt is rejected; a receipt without its database anchor is rejected too", async () => {
  const f = await fixture();
  try {
    const zhCampaign = await run(f, "zh", "CAMPAIGN_CREATE");
    const legitZhAdSet = await unstagedRequest(f, "ADSET_CREATE");
    const original = await readFile(resultPath(f, zhCampaign.proposalId));
    // Receipt deleted: the database still knows the Campaign, but the reference is gone, so it fails closed.
    await rm(resultPath(f, zhCampaign.proposalId));
    await assertForgedRequestFenced(f, legitZhAdSet.request, legitZhAdSet.summary, "receipt deleted", RECEIPT_MISSING);
    await rejectStage(f, "zh", "ADSET_CREATE", RECEIPT_MISSING, "Owner Stage, receipt deleted");
    // A receipt degraded to a non-verified state counts as missing.
    const degraded = JSON.parse(original.toString("utf8")); degraded.receipt.readBackResult = "UNCERTAIN";
    await writeFile(resultPath(f, zhCampaign.proposalId), JSON.stringify(degraded));
    await rejectStage(f, "zh", "ADSET_CREATE", RECEIPT_MISSING, "Owner Stage, receipt degraded");
    await writeFile(resultPath(f, zhCampaign.proposalId), original);
    // Database anchor removed: a valid private receipt alone never counts as a parent.
    const evidence = (await f.database.query<{ evidence: Record<string, unknown> }>(
      "SELECT evidence FROM approvals WHERE id=$1", [f.plan.adsPlanApprovalId])).rows[0]!.evidence;
    await f.database.query("UPDATE approvals SET evidence = evidence - 'u4bExecutionReceipts' WHERE id=$1", [f.plan.adsPlanApprovalId]);
    await assertForgedRequestFenced(f, legitZhAdSet.request, legitZhAdSet.summary, "database anchor missing", ANCHOR_MISSING);
    await rejectStage(f, "zh", "ADSET_CREATE", ANCHOR_MISSING, "Owner Stage, anchor missing");
    assert.equal(f.executed.length, 1);
    await f.database.query("UPDATE approvals SET evidence=$2::jsonb WHERE id=$1", [f.plan.adsPlanApprovalId, JSON.stringify(evidence)]);
    assert.equal((await run(f, "zh", "ADSET_CREATE")).receipt.executionState, "VERIFIED");
    assert.equal(f.executed.length, 2);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("U4B-FIX5 SYNTHETIC 3: the legitimate bilingual chain completes all six PAUSED objects; each is anchored once, insert-only, with its own language and parents", async () => {
  const f = await fixture();
  try {
    const order = [["zh", "CAMPAIGN_CREATE"], ["en", "CAMPAIGN_CREATE"], ["zh", "ADSET_CREATE"], ["en", "ADSET_CREATE"],
      ["zh", "AD_CREATE"], ["en", "AD_CREATE"]] as const;
    const runs: Array<{ proposalId: string; receipt: MetaExecutionReceipt }> = [];
    for (const [language, action] of order) runs.push(await run(f, language, action));
    assert.equal(f.executed.length, 6); assert.equal((await f.controlled.status()).writesClaimedToday, 6);
    for (const request of f.executed) assert.equal(request.payload.status, "PAUSED");
    assert.equal(f.executed[2]!.payload.campaign_id, "9100001"); assert.equal(f.executed[3]!.payload.campaign_id, "9100002");
    assert.equal(f.executed[4]!.payload.adset_id, "9100003"); assert.equal(f.executed[5]!.payload.adset_id, "9100004");
    const anchors = await executionAnchors(f);
    assert.deepEqual(Object.keys(anchors).sort(), ["en:ADSET_CREATE", "en:AD_CREATE", "en:CAMPAIGN_CREATE",
      "zh:ADSET_CREATE", "zh:AD_CREATE", "zh:CAMPAIGN_CREATE"]);
    const approvalAnchor = (await f.database.query<{ evidence: Record<string, any> }>("SELECT evidence FROM approvals WHERE id=$1",
      [f.plan.adsPlanApprovalId])).rows[0]!.evidence.u4bDraftApprovals[f.set.draftSetId];
    order.forEach(([language, action], index) => {
      const anchor = anchors[`${language}:${action}`]!;
      const draft = f.set.drafts.find(value => value.language === language)!;
      assert.equal(anchor.metaObjectId, runs[index]!.receipt.metaObjectId);
      assert.equal(anchor.proposalId, runs[index]!.proposalId);
      assert.equal(anchor.idempotencyKey, `${draft.idempotencyKey}:${action}`);
      assert.equal(anchor.approvalAnchorSha256, u4bDigest(approvalAnchor));
    });
    assert.deepEqual(anchors["zh:ADSET_CREATE"]!.parentObjectIds, { campaignId: "9100001", adSetId: null });
    assert.deepEqual(anchors["en:AD_CREATE"]!.parentObjectIds, { campaignId: "9100002", adSetId: "9100004" });
    // Insert-only: an anchor can never be replaced, not even through the store itself.
    const store = (await import("../../integrations/meta-ads/u4b-approval-anchor.js")).u4bDatabaseExecutionAnchorStore(f.database);
    await assert.rejects(store.record(f.set, { ...anchors["zh:CAMPAIGN_CREATE"], metaObjectId: "9100002" } as never),
      rejectedWith("U4B_EXECUTION_ANCHOR_CONFLICT"));
    await store.record(f.set, anchors["zh:CAMPAIGN_CREATE"] as never); // byte-identical re-confirmation is a no-op
    assert.deepEqual(await executionAnchors(f), anchors);
    // The private result.json format is unchanged: version 1, proposalId, state, receipt, completedAt.
    assert.deepEqual(Object.keys(JSON.parse(await readFile(resultPath(f, runs[0]!.proposalId), "utf8"))).sort(),
      ["completedAt", "proposalId", "receipt", "state", "version"]);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});
