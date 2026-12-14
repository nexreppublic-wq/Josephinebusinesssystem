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
import { U4bMvpManager, type MetaAdAccountAssetVerifier } from "../../integrations/meta-ads/u4b-mvp.js";
import { U4bStagingAdapter } from "../../integrations/meta-ads/u4b-staging.js";
import { composeU4bControlledWrite } from "../../integrations/meta-ads/u4b-write-composition.js";
import type { U4bApprovedPlan } from "../../integrations/meta-ads/u4b-approved-plan.js";
import { canonicalJson, computeMetaExecutionAuthorizationDigest, computeMetaExecutionConfigurationDigest,
  type MetaExecutionRequest } from "../../integrations/meta-ads/write-execution/contracts.js";
import type { MetaExecutionReceipt } from "../../integrations/meta-ads/write-execution/executor.js";

// Student U4b-FIX2 + U4B_ONLY SYNTHETIC (ported from the Owner U4b-FIX2 candidate).
// U4b-FIX2: two reviewer HIGH findings, also present in the student engine.
//  HIGH1 action-suffix forgery: a real Campaign request re-keyed as `<draft>:AD_CREATE`.
//  HIGH2 language swap: the English draft prefix carrying the Chinese Campaign request.
// Every forged path must be rejected with zero claim, zero approval file and zero POST,
// while the legitimate bilingual six-object PAUSED chain still completes.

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
  const database = await createTestDatabase(), root = await mkdtemp(join(process.cwd(), ".owner-u4b-fix2-"));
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
  await wire(controlled, u4b, { list: async () => [plan] });
  const staging = new U4bStagingAdapter(u4b, controlled, "preview-owner", () => NOW);
  (staging as unknown as { plans: { list(): Promise<U4bApprovedPlan[]> } }).plans = { list: async () => [plan] };
  const control = await controlled.status();
  const set = await u4b.generateDrafts({ taskId: plan.taskId, adsOutputId: plan.adsOutputId, adsPlanApprovalId: plan.adsPlanApprovalId,
    package: adsPackage, controlMaximumDailyMinorUnits: control.maximumDailyMinorUnits, approvedRunMaximumDailyMinorUnits: 10_000,
    startAt: "2026-11-01T09:00:00+08:00", endAt: "2026-11-07T20:00:00+08:00" });
  const confirmation = `APPROVE BILINGUAL PAUSED DRAFTS ${set.draftSetId}`;
  await staging.approveDraftSet(set.draftSetId, confirmation);
  return { database, root, vault, controlled, u4b, staging, plan, set, executed };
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

test("U4B-FIX2 SYNTHETIC: approved bilingual six-object PAUSED chain still completes exactly once per object", async () => {
  const f = await fixture();
  try {
    for (const language of ["zh", "en"] as const) {
      for (const action of ["CAMPAIGN_CREATE", "ADSET_CREATE", "AD_CREATE"] as const) {
        const result = await stageAndRun(f, language, action);
        assert.equal(result.executionState, "VERIFIED");
      }
    }
    assert.equal(f.executed.length, 6); assert.equal((await f.controlled.status()).writesClaimedToday, 6);
    assert.deepEqual(f.executed.map(request => `${request.action}:${request.executionAuthorization.idempotencyKey.endsWith(`:${request.action}`)}`),
      ["CAMPAIGN_CREATE:true", "ADSET_CREATE:true", "AD_CREATE:true", "CAMPAIGN_CREATE:true", "ADSET_CREATE:true", "AD_CREATE:true"]);
    for (const request of f.executed) assert.equal(request.payload.status, "PAUSED");
    const zh = f.set.drafts.find(draft => draft.language === "zh")!, en = f.set.drafts.find(draft => draft.language === "en")!;
    assert.equal(f.executed[0]!.payload.name, zh.campaign.name); assert.equal(f.executed[3]!.payload.name, en.campaign.name);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("U4B-FIX2 SYNTHETIC HIGH1: Campaign request re-keyed with an AD_CREATE suffix gets zero claim and zero POST", async () => {
  const f = await fixture();
  try {
    const zh = f.set.drafts.find(draft => draft.language === "zh")!;
    const legit = await stagedRequest(f, "zh", "CAMPAIGN_CREATE");
    for (const suffix of ["AD_CREATE", "ADSET_CREATE"] as const) {
      const forged = rekey(legit.request, `${zh.idempotencyKey}:${suffix}`);
      assert.equal(forged.action, "CAMPAIGN_CREATE");
      await assertForgedRequestFenced(f, forged, legit.summary, `HIGH1 ${suffix}`, "U4B_EXECUTION_ACTION_SUFFIX_MISMATCH");
    }
    // After the real Campaign is verified, the forged replay must still be fenced, and a second Campaign
    // can never be created for the same draft (the real key is single-use).
    await f.controlled.approveAndExecute(legit.proposalId, `APPROVE PAUSED META WRITE ${legit.proposalId}`, "preview-owner");
    assert.equal(f.executed.length, 1);
    await assertForgedRequestFenced(f, rekey(legit.request, `${zh.idempotencyKey}:AD_CREATE`), legit.summary, "HIGH1 replay after VERIFIED", "U4B_EXECUTION_ACTION_SUFFIX_MISMATCH");
    // Forged suffix leaves the verified lineage intact: the real Ad Set can still attach to the one real Campaign.
    assert.equal((await stageAndRun(f, "zh", "ADSET_CREATE")).executionState, "VERIFIED");
    assert.equal(f.executed.length, 2);
    assert.equal((await f.controlled.status()).writesClaimedToday, 2);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("U4B-FIX2 SYNTHETIC HIGH2: English draft prefix carrying the Chinese Campaign request gets zero claim and zero POST", async () => {
  const f = await fixture();
  try {
    const en = f.set.drafts.find(draft => draft.language === "en")!, zh = f.set.drafts.find(draft => draft.language === "zh")!;
    const zhCampaign = await stagedRequest(f, "zh", "CAMPAIGN_CREATE");
    await assertForgedRequestFenced(f, rekey(zhCampaign.request, `${en.idempotencyKey}:CAMPAIGN_CREATE`), zhCampaign.summary, "HIGH2 zh→en key", "U4B_REQUEST_TEMPLATE_MISMATCH");
    // Reverse direction: the English request under the Chinese prefix.
    const enCampaign = await stagedRequest(f, "en", "CAMPAIGN_CREATE");
    await assertForgedRequestFenced(f, rekey(enCampaign.request, `${zh.idempotencyKey}:CAMPAIGN_CREATE`), enCampaign.summary, "HIGH2 en→zh key", "U4B_REQUEST_TEMPLATE_MISMATCH");
    // A same-language request whose payload drifts from the approved template is also fenced (exact digest, not
    // prefix/budget/URL). The forger re-seals every digest so the request is internally self-consistent.
    const drifted = structuredClone(zhCampaign.request); drifted.payload.name = `${String(drifted.payload.name)} edited`;
    drifted.configurationDigestSha256 = computeMetaExecutionConfigurationDigest(drifted);
    drifted.executionAuthorization = { ...drifted.executionAuthorization, configurationDigestSha256: drifted.configurationDigestSha256 };
    const resealed = rekey(drifted, drifted.executionAuthorization.idempotencyKey);
    assert.notEqual(proposalIdFor(resealed), zhCampaign.proposalId);
    await assertForgedRequestFenced(f, resealed, zhCampaign.summary, "HIGH2 payload drift", "U4B_REQUEST_TEMPLATE_MISMATCH");
    assert.equal(f.executed.length, 0); assert.equal((await f.controlled.status()).writesClaimedToday, 0);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("U4B-FIX2 SYNTHETIC HIGH2: Ad Set key swapped across languages cannot attach to the other chain's Campaign", async () => {
  const f = await fixture();
  try {
    const en = f.set.drafts.find(draft => draft.language === "en")!;
    assert.equal((await stageAndRun(f, "zh", "CAMPAIGN_CREATE")).executionState, "VERIFIED");
    assert.equal((await stageAndRun(f, "en", "CAMPAIGN_CREATE")).executionState, "VERIFIED");
    const zhAdSet = await stagedRequest(f, "zh", "ADSET_CREATE");
    await assertForgedRequestFenced(f, rekey(zhAdSet.request, `${en.idempotencyKey}:ADSET_CREATE`), zhAdSet.summary, "HIGH2 adset swap", "U4B_REQUEST_TEMPLATE_MISMATCH");
    assert.equal(f.executed.length, 2); assert.equal((await f.controlled.status()).writesClaimedToday, 2);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("U4B-FIX2 SYNTHETIC: approval freezes one authorization per {draftSetId, language, action}; tampering fails closed and an older approval is only completed additively", async () => {
  const f = await fixture();
  try {
    const { u4bDigest } = await import("../../integrations/meta-ads/u4b-mvp.js");
    const approvalPath = join(f.u4b.root, "draft-approvals", `${f.set.draftSetId}.json`);
    const authorizationPath = join(f.u4b.root, "draft-request-authorizations", `${f.set.draftSetId}.json`);
    const approvalBytes = await readFile(approvalPath);
    const approval = JSON.parse(approvalBytes.toString("utf8"));
    // The existing approval record keeps its exact version-1, 13-field format.
    assert.equal(approval.version, 1); assert.equal(Object.keys(approval).length, 13); assert.equal("requestAuthorizations" in approval, false);
    const record = JSON.parse(await readFile(authorizationPath, "utf8"));
    assert.equal(record.version, 1); assert.equal(record.approvalRecordSha256, approval.recordSha256);
    assert.equal(record.requestAuthorizations.length, 6);
    const triples = record.requestAuthorizations.map((entry: { draftSetId: string; language: string; action: string; idempotencyKey: string }) => {
      assert.equal(entry.draftSetId, f.set.draftSetId);
      assert.ok(entry.idempotencyKey.endsWith(`:${entry.action}`));
      return `${entry.draftSetId}:${entry.language}:${entry.action}`;
    });
    assert.equal(new Set(triples).size, 6);
    // Tamper with the frozen zh Campaign template and re-seal the record digest: recomputation still fails closed.
    const tampered = structuredClone(record);
    const zhCampaign = tampered.requestAuthorizations.find((entry: { language: string; action: string }) => entry.language === "zh" && entry.action === "CAMPAIGN_CREATE");
    zhCampaign.template.payload.name = `${zhCampaign.template.payload.name} tampered`;
    const { recordSha256: _old, ...body } = tampered; tampered.recordSha256 = u4bDigest(body);
    await writeFile(authorizationPath, JSON.stringify(tampered));
    const stageZh = () => f.staging.stage({ draftSetId: f.set.draftSetId, language: "zh", action: "CAMPAIGN_CREATE",
      confirmation: `STAGE U4B PAUSED CAMPAIGN_CREATE ${f.set.draftSetId} ZH` });
    await assert.rejects(stageZh(), (error: unknown) => ["U4B_REQUEST_AUTHORIZATION_INVALID", "U4B_REQUEST_TEMPLATE_DRAFT_MISMATCH",
      "U4B_REQUEST_AUTHORIZATION_NOT_AUTHORITATIVE"]
      .includes(String((error as { code?: unknown }).code)));
    // An approval written before FIX2 (no template record) cannot execute ...
    await rm(authorizationPath);
    await assert.rejects(stageZh(), (error: unknown) => String((error as { code?: unknown }).code) === "U4B_REQUEST_AUTHORIZATION_MISSING");
    assert.equal(f.executed.length, 0); assert.equal((await f.controlled.status()).writesClaimedToday, 0);
    // ... until the Owner approves again, which only adds the template record; the approval file is byte-identical.
    await f.staging.approveDraftSet(f.set.draftSetId, `APPROVE BILINGUAL PAUSED DRAFTS ${f.set.draftSetId}`);
    assert.deepEqual(await readFile(approvalPath), approvalBytes);
    const staged = await stageZh();
    assert.equal((await f.controlled.approveAndExecute(staged.proposalId, staged.confirmation, "preview-owner")).executionState, "VERIFIED");
    assert.equal(f.executed.length, 1);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("U4B-FIX2 SYNTHETIC: a manager without the composed exact U4b validator rejects U4b requests instead of skipping the check", async () => {
  const f = await fixture();
  try {
    const legit = await stagedRequest(f, "zh", "CAMPAIGN_CREATE");
    const bare = new OwnerMetaAdsControlledWriteManager(f.database, f.vault, join(f.root, "control-bare"), "U4B_ONLY", () => NOW,
      async () => { throw new Error("NO_NETWORK_EXPECTED"); }, async () => { throw new Error("NO_EXECUTION_EXPECTED"); });
    await bare.initialize(); bare.setU4bControlAvailable(true);
    await assert.rejects(bare.stage(legit.request, legit.summary), (error: unknown) =>
      String((error as { code?: unknown }).code) === "OWNER_META_U4B_CONTROL_UNAVAILABLE");
    assert.deepEqual(await readdir(join(f.root, "control-bare", "proposals")), []);
    assert.equal(f.executed.length, 0);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

// ---- U4B_ONLY (Console 2 MEDIUM): the manager itself, not only HTTP, rejects every non-U4b request. ----

const legacyCode = (error: unknown) => String((error as { code?: unknown }).code) === "OWNER_META_U4B_LEGACY_PROPOSAL_PROHIBITED";

test("U4B_ONLY SYNTHETIC: the write policy is mandatory and immutable; composition refuses a LEGACY_ALLOWED manager", async () => {
  const f = await fixture();
  try {
    assert.throws(() => new OwnerMetaAdsControlledWriteManager(f.database, f.vault, join(f.root, "control-x"), "ANYTHING" as never),
      (error: unknown) => String((error as { code?: unknown }).code) === "OWNER_META_WRITE_POLICY_REQUIRED");
    assert.throws(() => new OwnerMetaAdsControlledWriteManager(f.database, f.vault, join(f.root, "control-y"), undefined as never),
      (error: unknown) => String((error as { code?: unknown }).code) === "OWNER_META_WRITE_POLICY_REQUIRED");
    assert.equal(f.controlled.writePolicy, "U4B_ONLY");
    const legacyAllowed = new OwnerMetaAdsControlledWriteManager(f.database, f.vault, join(f.root, "control-z"), "LEGACY_ALLOWED");
    assert.throws(() => composeU4bControlledWrite(legacyAllowed, f.u4b),
      (error: unknown) => String((error as { code?: unknown }).code) === "OWNER_META_WRITE_POLICY_U4B_ONLY_REQUIRED");
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("U4B_ONLY SYNTHETIC: a non-U4b request cannot be staged, approved, executed or POSTed; zero claim, approval file and POST", async () => {
  const f = await fixture();
  try {
    const legit = await stagedRequest(f, "zh", "CAMPAIGN_CREATE");
    const legacy = rekey(legit.request, `legacy-random-uuid-${randomUUID()}`);
    // Layer 1: stage()
    await assert.rejects(f.controlled.stage(legacy, legit.summary), legacyCode);
    assert.equal((await readdir(join(f.controlled.root, "proposals"))).includes(proposalIdFor(legacy)), false);
    // Layer 2: a historical legacy record already on disk cannot be approved; rejection precedes every claim file.
    const injected = await injectProposal(f, legacy, legit.summary);
    await assert.rejects(f.controlled.approveAndExecute(injected.proposalId, `APPROVE PAUSED META WRITE ${injected.proposalId}`, "preview-owner"), legacyCode);
    assert.deepEqual(await claimEvidence(f, injected.directory), { claimed: 0, posts: 0, approvalLock: false, approval: false, result: false });
    assert.equal((await f.controlled.proposals()).some(view => view.proposalId === injected.proposalId), false, "U4B_ONLY lists U4b proposals only");
    // Layer 3: the transport boundary right before POST rejects it on its own.
    const internals = f.controlled as unknown as { control(): Promise<unknown>; execute(request: MetaExecutionRequest, control: unknown): Promise<unknown> };
    await assert.rejects(internals.execute(legacy, await internals.control()), legacyCode);
    // The U4b validators no longer treat a non-U4b key as "not applicable".
    await assert.rejects(f.u4b.revalidateBeforePost(legacy, 10_000), legacyCode);
    await assert.rejects(f.u4b.acquireFinalPostAdmission(legacy, 10_000), legacyCode);
    assert.equal(f.executed.length, 0); assert.equal((await f.controlled.status()).writesClaimedToday, 0);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});
