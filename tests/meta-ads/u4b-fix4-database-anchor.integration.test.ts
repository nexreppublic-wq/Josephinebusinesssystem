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

// Student U4b-FIX4 SYNTHETIC (ported from the Owner U4b-FIX4 candidate).
// U4b-FIX4 SYNTHETIC: 总控台2 HIGH against FIX3 (student 16827ab8; the Owner FIX3 had the same root): the draft set
// itself was still a writable trust root. Rewriting the draft set, re-sealing the v1 approval and the authorization
// record moved the "authoritative" rebuild with them. FIX4 anchors the digest of the full draft set and of its six
// authoritative request authorizations in the database Owner-approved Ads plan approval record
// (approvals.evidence.u4bDraftApprovals, insert-only, no schema change); Stage, approval, claim and the final POST
// compare against it before anything else. The FIX3 helpers (single-field forgeries) are reused below.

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
  const database = await createTestDatabase(), root = await mkdtemp(join(process.cwd(), ".student-u4b-fix4-"));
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

type Config = Record<string, any>;
type Ids = { enCampaignId: string; enAdSetId: string };
type U4bDraftLike = Fixture["set"]["drafts"][number];
// A case changes the zh draft before materialization (so every redundant copy of the field changes
// consistently, exactly as the real materializer would produce it) and/or the materialized configuration.
type Case = { label: string; draft?: (draft: U4bDraftLike) => void; configuration?: (configuration: Config, ids: Ids) => void };

const authorizationPath = (f: Fixture) => join(f.u4b.root, "draft-request-authorizations", `${f.set.draftSetId}.json`);
const approvalPath = (f: Fixture) => join(f.u4b.root, "draft-approvals", `${f.set.draftSetId}.json`);
const exists = (path: string) => readFile(path).then(() => true, () => false);
// A legitimate request built through Stage, with its staged proposal removed again: the forger never stages the
// real request, so the forged one is the first proposal for its idempotency key.
async function unstagedRequest(f: Fixture, action: "CAMPAIGN_CREATE" | "ADSET_CREATE" | "AD_CREATE") {
  const legit = await stagedRequest(f, "zh", action);
  await rm(join(f.controlled.root, "proposals", legit.proposalId), { recursive: true, force: true });
  return legit;
}
const PLACEHOLDER_CAMPAIGN = "999999999999999901", PLACEHOLDER_ADSET = "999999999999999902";
const replaceId = (value: Config, from: string, to: string) =>
  JSON.parse(JSON.stringify(value).split(JSON.stringify(from)).join(JSON.stringify(to))) as Config;
function replaceCta(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(replaceCta);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) =>
    [key, key === "cta" && item === "LEARN_MORE" ? "SIGN_UP" : replaceCta(item)]));
  return value;
}

const legitTemplate = (f: Fixture, action: "ADSET_CREATE" | "AD_CREATE") => structuredClone(buildU4bRequestTemplates(f.set, f.plan, NOW)
  .find(value => value.language === "zh" && value.action === action)!.configuration) as Config;

// The forger's internally consistent template for one zh write.
function forgedTemplate(f: Fixture, action: "ADSET_CREATE" | "AD_CREATE", item: Case, ids: Ids): Config {
  const set = structuredClone(f.set);
  const draft = set.drafts.find(value => value.language === "zh")!;
  item.draft?.(draft);
  const template = buildU4bRequestTemplates(set, f.plan, NOW).find(value => value.language === "zh" && value.action === action)!;
  let configuration = structuredClone(template.configuration) as Config;
  if (item.configuration) { item.configuration(configuration, ids); configuration = { ...configuration }; }
  return configuration;
}

// The attacker's full re-seal: replace one frozen template and recompute its template digest, its authorization
// digest and the record digest, so the record is internally consistent. Returns the original bytes to restore.
async function resealAuthorization(f: Fixture, action: "ADSET_CREATE" | "AD_CREATE", template: Config) {
  const original = await readFile(authorizationPath(f));
  const record = JSON.parse(original.toString("utf8"));
  const entry = record.requestAuthorizations.find((value: { language: string; action: string }) =>
    value.language === "zh" && value.action === action);
  entry.template = template;
  entry.templateSha256 = computeMetaExecutionConfigurationDigest(entry.template);
  entry.authorizationSha256 = u4bDigest({ draftSetId: entry.draftSetId, language: entry.language, action: entry.action,
    idempotencyKey: entry.idempotencyKey, templateSha256: entry.templateSha256 });
  const { recordSha256: _old, ...body } = record; record.recordSha256 = u4bDigest(body);
  await writeFile(authorizationPath(f), JSON.stringify(record));
  return original;
}

// The matching forged request: the legitimate request carrying the forged template (parents filled from the
// real verified lineage), with configuration and authorization digests re-sealed. Only fields that the legitimate
// template carries one-to-one are replaced (e.g. the request keeps its full connection with write scopes).
function instantiate(template: Config, request: MetaExecutionRequest) {
  let configuration = replaceId(template, PLACEHOLDER_CAMPAIGN, String(request.parentObjectIds.campaignId));
  if (request.parentObjectIds.adSetId) configuration = replaceId(configuration, PLACEHOLDER_ADSET, String(request.parentObjectIds.adSetId));
  return configuration;
}
function resealRequest(request: MetaExecutionRequest, template: Config, legit: Config): MetaExecutionRequest {
  const configuration = instantiate(template, request), original = instantiate(legit, request);
  const forged = structuredClone(request) as unknown as Config;
  for (const key of Object.keys(configuration)) {
    if (canonicalJson(original[key]) === canonicalJson(forged[key])) forged[key] = configuration[key];
  }
  const result = forged as unknown as MetaExecutionRequest;
  result.configurationDigestSha256 = computeMetaExecutionConfigurationDigest(result);
  result.executionAuthorization = { ...result.executionAuthorization, configurationDigestSha256: result.configurationDigestSha256,
    parentObjectIds: structuredClone(result.parentObjectIds) };
  return rekey(result, result.executionAuthorization.idempotencyKey);
}

const NOT_AUTHORITATIVE = "U4B_REQUEST_AUTHORIZATION_NOT_AUTHORITATIVE";
const adSetCases: Case[] = [
  { label: "Pixel", draft: d => { d.adSet.promotedObject.pixel_id = "1999"; } },
  { label: "included audience", draft: d => { d.adSet.targeting.custom_audiences = [{ id: "2999" }]; } },
  { label: "excluded audience removed", draft: d => { d.adSet.targeting.excluded_custom_audiences = []; } },
  { label: "age targeting", draft: d => { d.adSet.targeting.age_min = 18; d.adSet.targeting.age_max = 65; } },
  { label: "gender targeting", draft: d => { d.adSet.targeting.genders = [1]; } },
  { label: "location", draft: d => { d.adSet.targeting.custom_locations = [{ latitude: 1.3521, longitude: 103.8198, radius: 80,
    distance_unit: "kilometer" }]; } },
  { label: "schedule", draft: d => { d.schedule = { startAt: "2026-10-28T09:00:00+08:00", endAt: "2026-12-31T20:00:00+08:00" }; } },
  { label: "parent chain (zh Ad Set under the en Campaign)",
    configuration: (c, ids) => { Object.assign(c, replaceId(c, PLACEHOLDER_CAMPAIGN, ids.enCampaignId)); } },
];
const adCases: Case[] = [
  { label: "destination URL", draft: d => { d.destinationUrl = "https://attacker.example.test/lead"; } },
  { label: "CTA", configuration: c => { Object.assign(c, replaceCta(c)); } },
  { label: "Creative", draft: d => { d.ad.existingCreativeId = "3002"; } },
  { label: "parent chain (zh Ad under the en Ad Set)",
    configuration: (c, ids) => { Object.assign(c, replaceId(c, PLACEHOLDER_ADSET, ids.enAdSetId)); } },
];

// ---- U4b-FIX4: the database Owner approval record is the trust root -----------------------------------

const ANCHOR_MISMATCH = "U4B_DRAFT_APPROVAL_ANCHOR_MISMATCH", ANCHOR_MISSING = "U4B_DRAFT_APPROVAL_ANCHOR_MISSING";
const draftSetPath = (f: Fixture) => join(f.u4b.root, "drafts", f.set.taskId, `${f.set.drafts[0].idempotencyKey}.set.json`);
async function databaseAnchors(f: Fixture) {
  const rows = await f.database.query<{ evidence: Record<string, unknown> }>("SELECT evidence FROM approvals WHERE id=$1", [f.plan.adsPlanApprovalId]);
  return (rows.rows[0]!.evidence.u4bDraftApprovals ?? {}) as Record<string, Record<string, unknown>>;
}
async function snapshot(f: Fixture) {
  return { set: await readFile(draftSetPath(f)), approval: await readFile(approvalPath(f)), authorization: await readFile(authorizationPath(f)) };
}
async function restore(f: Fixture, saved: Awaited<ReturnType<typeof snapshot>>) {
  await writeFile(draftSetPath(f), saved.set); await writeFile(approvalPath(f), saved.approval); await writeFile(authorizationPath(f), saved.authorization);
}

// The forger rewrites all three private files consistently: the draft set (field changed), the v1 approval
// (draftSetSha256 and recordSha256 re-sealed) and the authorization record (templates rebuilt from the changed
// draft set, the target template forged, every digest re-sealed and bound to the new set and approval digests).
// Cases that the materializer cannot express from a draft (CTA, parent chain) still change the draft set
// (its createdAt), so the draft set digest moves in every case.
async function resealAllThree(f: Fixture, action: "ADSET_CREATE" | "AD_CREATE", item: Case, ids: Ids) {
  const set = structuredClone(f.set);
  const draft = set.drafts.find(value => value.language === "zh")!;
  if (item.draft) item.draft(draft); else set.createdAt = "2026-10-27T02:59:00.000Z";
  await writeFile(draftSetPath(f), JSON.stringify(set));
  const approval = JSON.parse((await readFile(approvalPath(f))).toString("utf8"));
  const { recordSha256: _approvalSha, ...approvalBody } = approval;
  approvalBody.draftSetSha256 = u4bDigest(set);
  const forgedApproval = { ...approvalBody, recordSha256: u4bDigest(approvalBody) };
  await writeFile(approvalPath(f), JSON.stringify(forgedApproval));
  const templates = buildU4bRequestTemplates(set, f.plan, NOW);
  const target = templates.find(value => value.language === "zh" && value.action === action)!;
  const configuration = structuredClone(target.configuration) as Config;
  item.configuration?.(configuration, ids);
  const record = JSON.parse((await readFile(authorizationPath(f))).toString("utf8"));
  record.draftSetSha256 = u4bDigest(set); record.approvalRecordSha256 = forgedApproval.recordSha256;
  record.requestAuthorizations = record.requestAuthorizations.map((entry: Config) => {
    const template = entry.language === "zh" && entry.action === action ? configuration
      : templates.find(value => value.language === entry.language && value.action === entry.action)!.configuration;
    const templateSha256 = computeMetaExecutionConfigurationDigest(template as never);
    return { ...entry, template, templateSha256, authorizationSha256: u4bDigest({ draftSetId: entry.draftSetId,
      language: entry.language, action: entry.action, idempotencyKey: entry.idempotencyKey, templateSha256 }) };
  });
  const { recordSha256: _recordSha, ...recordBody } = record; record.recordSha256 = u4bDigest(recordBody);
  await writeFile(authorizationPath(f), JSON.stringify(record));
  return configuration;
}

test("U4B-FIX4 SYNTHETIC HIGH: draft set + approval + authorization record all rewritten and re-sealed are fenced for all 12 fields before Stage, approval, claim and POST; the legitimate six-object chain still completes", async () => {
  const f = await fixture();
  try {
    assert.equal((await stageAndRun(f, "zh", "CAMPAIGN_CREATE")).executionState, "VERIFIED");
    assert.equal((await stageAndRun(f, "en", "CAMPAIGN_CREATE")).executionState, "VERIFIED");
    assert.equal((await stageAndRun(f, "en", "ADSET_CREATE")).executionState, "VERIFIED");
    const ids = { enCampaignId: "9100002", enAdSetId: "9100003" };
    const anchorsBefore = canonicalJson(await databaseAnchors(f));
    const legitAdSet = await unstagedRequest(f, "ADSET_CREATE");
    for (const item of adSetCases) {
      const saved = await snapshot(f);
      const template = await resealAllThree(f, "ADSET_CREATE", item, ids);
      await assertForgedRequestFenced(f, resealRequest(legitAdSet.request, template, legitTemplate(f, "ADSET_CREATE")),
        legitAdSet.summary, `triple Ad Set ${item.label}`, ANCHOR_MISMATCH);
      // The Owner's own Stage of the rewritten draft is fenced too, before any proposal is written.
      await assert.rejects(f.staging.stage({ draftSetId: f.set.draftSetId, language: "zh", action: "ADSET_CREATE",
        confirmation: `STAGE U4B PAUSED ADSET_CREATE ${f.set.draftSetId} ZH` }), rejectedWith(ANCHOR_MISMATCH));
      await restore(f, saved);
    }
    assert.equal(f.executed.length, 3);
    assert.equal((await stageAndRun(f, "zh", "ADSET_CREATE")).executionState, "VERIFIED");
    const legitAd = await unstagedRequest(f, "AD_CREATE");
    for (const item of adCases) {
      const saved = await snapshot(f);
      const template = await resealAllThree(f, "AD_CREATE", item, ids);
      await assertForgedRequestFenced(f, resealRequest(legitAd.request, template, legitTemplate(f, "AD_CREATE")),
        legitAd.summary, `triple Ad ${item.label}`, ANCHOR_MISMATCH);
      await restore(f, saved);
    }
    assert.equal(f.executed.length, 4);
    assert.equal((await stageAndRun(f, "zh", "AD_CREATE")).executionState, "VERIFIED");
    assert.equal((await stageAndRun(f, "en", "AD_CREATE")).executionState, "VERIFIED");
    assert.equal(f.executed.length, 6); assert.equal((await f.controlled.status()).writesClaimedToday, 6);
    for (const request of f.executed) assert.equal(request.payload.status, "PAUSED");
    assert.deepEqual(f.executed.map(request => request.action), ["CAMPAIGN_CREATE", "CAMPAIGN_CREATE", "ADSET_CREATE", "ADSET_CREATE", "AD_CREATE", "AD_CREATE"]);
    assert.equal(f.executed[3]!.payload.campaign_id, "9100001"); assert.equal(f.executed[4]!.payload.adset_id, "9100004");
    // The database anchor was never touched by any of the attempts.
    assert.equal(canonicalJson(await databaseAnchors(f)), anchorsBefore);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("U4B-FIX4 SYNTHETIC: approval writes an insert-only database anchor of the full draft set; files are never the trust root", async () => {
  const f = await fixture();
  try {
    const anchors = await databaseAnchors(f);
    assert.deepEqual(Object.keys(anchors), [f.set.draftSetId]);
    const anchor = anchors[f.set.draftSetId]!;
    assert.equal(anchor.version, 1); assert.equal(anchor.draftSetSha256, u4bDigest(f.set)); assert.equal(anchor.approvedBy, "preview-owner");
    const record = JSON.parse(await readFile(authorizationPath(f), "utf8"));
    assert.equal(anchor.requestAuthorizationsSha256, u4bDigest(record.requestAuthorizations));
    // Re-approving the rewritten draft set cannot move the anchor: it is insert-only and the approval is refused.
    const saved = await snapshot(f);
    await resealAllThree(f, "ADSET_CREATE", adSetCases[0]!, { enCampaignId: "", enAdSetId: "" });
    await assert.rejects(f.staging.approveDraftSet(f.set.draftSetId, `APPROVE BILINGUAL PAUSED DRAFTS ${f.set.draftSetId}`),
      rejectedWith(ANCHOR_MISMATCH));
    assert.deepEqual(await databaseAnchors(f), anchors);
    await restore(f, saved);
    // Without the composed anchor store nothing is approved.
    const bare = new U4bMvpManager(f.controlled.root, verifierFor({ workspaceId: f.set.accountBinding.workspaceId,
      companyId: f.set.accountBinding.companyId, activeVersionId: f.set.accountBinding.activeVersionId,
      connectionId: f.set.accountBinding.connectionId }), () => NOW);
    bare.setTemplateRebuilder(async set => buildU4bRequestTemplates(set, f.plan, NOW));
    await assert.rejects(bare.approveDraftSet(f.set.draftSetId, "preview-owner", `APPROVE BILINGUAL PAUSED DRAFTS ${f.set.draftSetId}`),
      rejectedWith("U4B_APPROVAL_ANCHOR_UNAVAILABLE"));
    // An Ads plan approval that is no longer APPROVED in the database fails closed at Stage and approval.
    await f.database.query("UPDATE approvals SET status='CANCELLED' WHERE id=$1", [f.plan.adsPlanApprovalId]);
    await assert.rejects(f.staging.stage({ draftSetId: f.set.draftSetId, language: "zh", action: "CAMPAIGN_CREATE",
      confirmation: `STAGE U4B PAUSED CAMPAIGN_CREATE ${f.set.draftSetId} ZH` }), rejectedWith("U4B_APPROVED_PACKAGE_NOT_FOUND"));
    await f.database.query("UPDATE approvals SET status='APPROVED' WHERE id=$1", [f.plan.adsPlanApprovalId]);
    assert.equal((await stageAndRun(f, "zh", "CAMPAIGN_CREATE")).executionState, "VERIFIED");
    assert.equal(f.executed.length, 1);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("U4B-FIX4 SYNTHETIC: an approval without a database anchor (made before FIX4) and a forged new draft set are fenced; only Owner re-approval adds the anchor", async () => {
  const f = await fixture();
  try {
    const stageZh = () => f.staging.stage({ draftSetId: f.set.draftSetId, language: "zh", action: "CAMPAIGN_CREATE",
      confirmation: `STAGE U4B PAUSED CAMPAIGN_CREATE ${f.set.draftSetId} ZH` });
    const legit = await unstagedRequest(f, "CAMPAIGN_CREATE");
    // A forged brand-new draft set with its own approval and authorization files, written straight to disk.
    const forgedSet = structuredClone(f.set);
    forgedSet.draftSetId = randomUUID();
    forgedSet.drafts = forgedSet.drafts.map(draft => ({ ...draft, idempotencyKey: sha({ forged: draft.language, at: NOW.toISOString() }) })) as typeof forgedSet.drafts;
    const forgedRoot = join(f.u4b.root, "drafts", forgedSet.taskId);
    await writeFile(join(forgedRoot, `${forgedSet.drafts[0].idempotencyKey}.set.json`), JSON.stringify(forgedSet));
    const approvalBody = { ...JSON.parse(await readFile(approvalPath(f), "utf8")), draftSetId: forgedSet.draftSetId, draftSetSha256: u4bDigest(forgedSet) };
    delete approvalBody.recordSha256;
    const forgedApproval = { ...approvalBody, recordSha256: u4bDigest(approvalBody) };
    await writeFile(join(f.u4b.root, "draft-approvals", `${forgedSet.draftSetId}.json`), JSON.stringify(forgedApproval));
    const authorizations = u4bRequestAuthorizations(forgedSet, buildU4bRequestTemplates(forgedSet, f.plan, NOW));
    const recordBody = { version: 1, draftSetId: forgedSet.draftSetId, draftSetSha256: u4bDigest(forgedSet),
      approvalRecordSha256: forgedApproval.recordSha256, requestAuthorizations: authorizations, recordedBy: "preview-owner", recordedAt: NOW.toISOString() };
    await writeFile(join(f.u4b.root, "draft-request-authorizations", `${forgedSet.draftSetId}.json`), JSON.stringify({ ...recordBody, recordSha256: u4bDigest(recordBody) }));
    const zhKey = forgedSet.drafts.find(draft => draft.language === "zh")!.idempotencyKey;
    await assertForgedRequestFenced(f, rekey(legit.request, `${zhKey}:CAMPAIGN_CREATE`), legit.summary, "forged new draft set", ANCHOR_MISSING);
    await assert.rejects(f.staging.stage({ draftSetId: forgedSet.draftSetId, language: "zh", action: "CAMPAIGN_CREATE",
      confirmation: `STAGE U4B PAUSED CAMPAIGN_CREATE ${forgedSet.draftSetId} ZH` }), rejectedWith(ANCHOR_MISSING));
    await rm(join(forgedRoot, `${forgedSet.drafts[0].idempotencyKey}.set.json`));
    // An approval made before FIX4 has its files but no database anchor: everything fails closed, nothing is written.
    const before = await snapshot(f);
    await f.database.query("UPDATE approvals SET evidence = evidence - 'u4bDraftApprovals' WHERE id=$1", [f.plan.adsPlanApprovalId]);
    await assert.rejects(stageZh(), rejectedWith(ANCHOR_MISSING));
    assert.equal(await f.u4b.draftApprovalAnchored(f.set.draftSetId), false, "listing shows it as not approved");
    assert.deepEqual(await databaseAnchors(f), {}, "no automatic anchor");
    // Owner re-approval adds only the anchor; every private file stays byte-identical.
    await f.staging.approveDraftSet(f.set.draftSetId, `APPROVE BILINGUAL PAUSED DRAFTS ${f.set.draftSetId}`);
    assert.deepEqual(await snapshot(f), before);
    assert.deepEqual(Object.keys(await databaseAnchors(f)), [f.set.draftSetId]);
    assert.equal(await f.u4b.draftApprovalAnchored(f.set.draftSetId), true);
    assert.equal((await stageAndRun(f, "zh", "CAMPAIGN_CREATE")).executionState, "VERIFIED");
    assert.equal(f.executed.length, 1); assert.equal((await f.controlled.status()).writesClaimedToday, 1);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});
