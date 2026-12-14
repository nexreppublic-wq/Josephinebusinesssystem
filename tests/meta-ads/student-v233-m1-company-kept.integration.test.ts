import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import test from "node:test";

import type { AdsSetupPackagePayloadV1 } from "../../agents/ads-specialist/output-schema/v1/ads-setup-package.schema.js";
import { metaAdsAccountSettingsHttp } from "../../apps/dashboard/meta-ads-account-settings-http.js";
import { OwnerMetaAdsControlledWriteManager } from "../../integrations/meta-ads/owner-controlled-write.js";
import { OwnerMetaAdsReadManager } from "../../integrations/meta-ads/owner-meta-ads-manager.js";
import { OwnerMetaAdsVault } from "../../integrations/meta-ads/owner-meta-ads-vault.js";
import { U4bApprovedPlanResolver, u4bApprovedPlansFromRows, type U4bApprovedPlanRow } from "../../integrations/meta-ads/u4b-approved-plan.js";
import { U4bMvpManager, type MetaAdAccountAssetVerifier } from "../../integrations/meta-ads/u4b-mvp.js";
import { U4bStagingAdapter } from "../../integrations/meta-ads/u4b-staging.js";
import { composeU4bControlledWrite } from "../../integrations/meta-ads/u4b-write-composition.js";
import { canonicalJson, type MetaExecutionRequest } from "../../integrations/meta-ads/write-execution/contracts.js";
import type { MetaExecutionReceipt } from "../../integrations/meta-ads/write-execution/executor.js";
import { createBaseWorkflow, createTestDatabase } from "../helpers/workflow-test-context.js";

// v2.3.3 M1 SYNTHETIC (Owner decision 2026-11-07): a Student's write partition belongs to the Workspace and Company.
// When the same Company changes its Brain version, earlier proposals, drafts, approvals, write settings, budget and
// Enable all stay valid with no reconfirmation. Another Company inherits nothing. The locks are unchanged: PAUSED only,
// per-object approval, budget cap, daily count, Emergency OFF.
// Local PGlite and private temp files only. No network, no real Meta account, no real token.

const NOW = new Date("2026-11-07T03:00:00.000Z");
const ORIGIN = "https://student-m1.example.test";
const ACCOUNT = "30001";
const GRAPH = "v26.0";
const sha = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
const codeOf = (expected: string) => (error: unknown) => {
  const value = error as { code?: unknown; message?: unknown };
  return String(value.code ?? "") === expected || String(value.message ?? "").includes(expected);
};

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

type Brain = { versionId: string; digestSha256: string; status: "ACTIVE" | "SUPERSEDED" };
type SyntheticRow = U4bApprovedPlanRow & { brain: Brain };

/** Stand-in for the database only: returns the approved-plan rows the production SQL returns, applying the query's
 * Brain status filter `($1::boolean OR brain.status='ACTIVE')`. list() and every row check are the production code. */
function rowsDatabase(state: { rows: SyntheticRow[] }, seen: unknown[][]) {
  return { async query(_sql: string, params: unknown[] = []) {
    seen.push(params);
    return { rows: state.rows.filter(row => params[0] === true || row.brain.status === "ACTIVE") };
  } } as never;
}
function planRow(input: { taskId: string; adsOutputId: string; adsPlanApprovalId: string; brain: Brain; workspaceId: string; companyId: string }): SyntheticRow {
  return { taskId: input.taskId, campaignName: "M1 synthetic campaign", adsOutputId: input.adsOutputId, payload: adsPackage,
    adsPlanApprovalId: input.adsPlanApprovalId, approvedBy: { type: "HUMAN", id: "owner-reviewer" }, approvedAt: "2026-11-06T02:00:00.000Z",
    traceBrainVersionId: input.brain.versionId, activeBrainVersionId: input.brain.versionId, activeBrainDigestSha256: input.brain.digestSha256,
    workspaceId: input.workspaceId, companyId: input.companyId, brain: input.brain };
}

async function seedApprovedPlanRecord(database: Awaited<ReturnType<typeof createTestDatabase>>, approvalId: string) {
  const { campaign } = await createBaseWorkflow(database);
  await database.query(`INSERT INTO approvals(id,schema_version,campaign_id,subject_type,subject_id,status,requested_by,requested_at,decided_by,decided_at,evidence)
    VALUES($1,'1.0.0',$2,'AGENT_OUTPUT',$3,'APPROVED',$4::jsonb,CURRENT_TIMESTAMP,$4::jsonb,CURRENT_TIMESTAMP,'{}'::jsonb)`,
    [approvalId, campaign.campaignId, randomUUID(), JSON.stringify({ type: "HUMAN", id: "owner-reviewer" })]);
}

async function fixture(companyPartition = true) {
  const database = await createTestDatabase(), root = await mkdtemp(join(process.cwd(), ".student-v233-m1-"));
  const workspaceId = (await database.query<{ id: string }>("SELECT id FROM meta_workspaces WHERE deployment_default=true")).rows[0]!.id;
  const first: Brain = { versionId: randomUUID(), digestSha256: "d".repeat(64), status: "ACTIVE" };
  const binding = { workspaceId, companyId: randomUUID(), activeVersionId: first.versionId };
  const vault = new OwnerMetaAdsVault(join(root, "private", "vault.key"), join(root, "private", "vault.json"), ORIGIN, binding, () => NOW);
  const read = new OwnerMetaAdsReadManager(database, vault);
  await read.saveCredentials({ metaAdsAppId: "10001", businessId: "20001", adAccountId: ACCOUNT,
    graphApiVersion: GRAPH, expectedCurrency: "MYR", expectedTimezone: "Asia/Kuala_Lumpur",
    metaAdsAppSecret: "synthetic-meta-ads-app-secret-only", systemUserAccessToken: "synthetic-meta-ads-system-user-token-only" });
  await read.enableReadOnly(); const saved = await read.status();
  await read.repository.markConnected(workspaceId, saved.connectionId!, NOW.toISOString());
  const executed: MetaExecutionRequest[] = [];
  let nextObjectId = 9_300_001;
  const permissionFetch: typeof fetch = async (_url, init) => {
    assert.equal(init?.method, "GET");
    return Response.json({ data: [{ permission: "ads_read", status: "granted" }, { permission: "ads_management", status: "granted" }] });
  };
  const controlled = new OwnerMetaAdsControlledWriteManager(database, vault, join(root, "control"), "U4B_ONLY", () => NOW,
    permissionFetch, async request => { executed.push(structuredClone(request)); return receipt(request, String(nextObjectId++)); });
  await controlled.initialize(); await controlled.verifyAdsManagementPermission();
  await controlled.configure({ maximumDailyMyr: "100.00", maximumWritesPerDay: 6 }, "CONFIGURE META ADS CONTROLLED WRITE");
  await controlled.enable("ENABLE PAUSED META ADS WRITE");
  const u4b = new U4bMvpManager(controlled.root, verifierFor({ ...binding, connectionId: saved.connectionId! }), () => NOW);
  await u4b.initialize(); await u4b.saveSettings(settings());
  const ids = { taskId: randomUUID(), adsOutputId: randomUUID(), adsPlanApprovalId: randomUUID() };
  await seedApprovedPlanRecord(database, ids.adsPlanApprovalId);
  const state = { rows: [planRow({ ...ids, brain: first, workspaceId, companyId: binding.companyId })] };
  const queries: unknown[][] = [];
  const plans = new U4bApprovedPlanResolver(rowsDatabase(state, queries), vault, { companyPartition });
  composeU4bControlledWrite(controlled, u4b, plans);
  const staging = new U4bStagingAdapter(u4b, controlled, "preview-owner", () => NOW, plans);
  const control = await controlled.status();
  const set = await u4b.generateDrafts({ ...ids, package: adsPackage, controlMaximumDailyMinorUnits: control.maximumDailyMinorUnits,
    approvedRunMaximumDailyMinorUnits: 10_000, startAt: "2026-11-10T09:00:00+08:00", endAt: "2026-11-17T20:00:00+08:00" });
  await staging.approveDraftSet(set.draftSetId, `APPROVE BILINGUAL PAUSED DRAFTS ${set.draftSetId}`);
  /** The same Company activates a new Brain version: the earlier one becomes SUPERSEDED. */
  const changeBrain = (): Brain => {
    first.status = "SUPERSEDED";
    return { versionId: randomUUID(), digestSha256: "e".repeat(64), status: "ACTIVE" };
  };
  return { database, root, binding, workspaceId, controlled, u4b, staging, plans, state, queries, ids, set, first, executed, changeBrain };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

function stage(f: Fixture, language: "zh" | "en", action: "CAMPAIGN_CREATE" | "ADSET_CREATE" | "AD_CREATE") {
  return f.staging.stage({ draftSetId: f.set.draftSetId, language, action,
    confirmation: `STAGE U4B PAUSED ${action} ${f.set.draftSetId} ${language.toUpperCase()}` });
}
async function stageAndRun(f: Fixture, language: "zh" | "en", action: "CAMPAIGN_CREATE" | "ADSET_CREATE" | "AD_CREATE") {
  const staged = await stage(f, language, action);
  return f.controlled.approveAndExecute(staged.proposalId, staged.confirmation, "preview-owner");
}

test("M1 same Company, new Brain: old proposal, drafts, approval, staged object, settings, budget and Enable stay valid with no reconfirmation", async () => {
  const f = await fixture();
  try {
    assert.equal((await stageAndRun(f, "zh", "CAMPAIGN_CREATE")).executionState, "VERIFIED");
    const pending = await stage(f, "en", "CAMPAIGN_CREATE");
    assert.equal(f.executed.length, 1, "stage alone never writes");
    const second = f.changeBrain();
    // A new proposal approved under the new Brain is listed next to the old one.
    const newer = { taskId: randomUUID(), adsOutputId: randomUUID(), adsPlanApprovalId: randomUUID() };
    f.state.rows.unshift(planRow({ ...newer, brain: second, workspaceId: f.workspaceId, companyId: f.binding.companyId }));
    const listed = await f.plans.list();
    assert.deepEqual(listed.map(plan => plan.taskId).sort(), [f.ids.taskId, newer.taskId].sort(), "old and new proposals are both valid");
    assert.equal(listed.find(plan => plan.taskId === f.ids.taskId)!.activeBrainVersionId, f.first.versionId, "a plan keeps its own Brain");
    assert.ok(f.queries.length > 0 && f.queries.every(params => params[0] === true),
      "the Student resolver asks for every Brain version of this Company");
    // Settings, budget, Enable and the draft approval are kept.
    const status = await f.controlled.status();
    assert.equal(status.writeCapability, true); assert.equal(status.maximumDailyMyr, "100.00");
    assert.equal((await f.u4b.status()).state, "CONFIGURED");
    // The object staged under the earlier Brain executes after its own approval; more objects stage and execute.
    assert.equal((await f.controlled.approveAndExecute(pending.proposalId, pending.confirmation, "preview-owner")).executionState, "VERIFIED");
    assert.equal((await stageAndRun(f, "zh", "ADSET_CREATE")).executionState, "VERIFIED");
    assert.equal(f.executed.length, 3);
    for (const request of f.executed) {
      assert.equal(request.payload.status, "PAUSED");
      assert.ok(canonicalJson(request).includes(f.first.versionId), "the exact approved content of the earlier Brain");
      assert.ok(!canonicalJson(request).includes(second.versionId));
    }
    assert.equal((await f.controlled.status()).writesClaimedToday, 3);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("M1 another Company never sees this Company's plans; the Owner-site rule (one Brain version) is unchanged", async () => {
  const workspaceId = randomUUID(), companyId = randomUUID(), otherCompanyId = randomUUID();
  const older: Brain = { versionId: randomUUID(), digestSha256: "d".repeat(64), status: "SUPERSEDED" };
  const current: Brain = { versionId: randomUUID(), digestSha256: "e".repeat(64), status: "ACTIVE" };
  const row = (brain: Brain, company: string, workspace = workspaceId) => planRow({ taskId: randomUUID(), adsOutputId: randomUUID(),
    adsPlanApprovalId: randomUUID(), brain, workspaceId: workspace, companyId: company });
  const rows = [row(current, companyId), row(older, companyId), row(current, otherCompanyId), row(older, otherCompanyId),
    row(current, companyId, randomUUID())];
  const tasks = (plans: { taskId: string }[]) => plans.map(plan => plan.taskId).sort();
  // Student company partition: every Brain version of this Workspace+Company, nothing of another Company or Workspace.
  const anchor = { workspaceId, companyId, activeVersionId: older.versionId };
  assert.deepEqual(tasks(u4bApprovedPlansFromRows(rows, anchor, true)), [rows[0]!.taskId, rows[1]!.taskId].sort());
  assert.deepEqual(tasks(u4bApprovedPlansFromRows(rows, { ...anchor, companyId: otherCompanyId }, true)),
    [rows[2]!.taskId, rows[3]!.taskId].sort(), "the other Company only gets its own plans");
  assert.deepEqual(u4bApprovedPlansFromRows(rows, { ...anchor, companyId: randomUUID() }, true), []);
  // Owner site (default): only the vault's own Brain version, as in v2.3.2.
  assert.deepEqual(tasks(u4bApprovedPlansFromRows(rows, { workspaceId, companyId, activeVersionId: current.versionId }, false)), [rows[0]!.taskId]);
  // The production SQL runs on PGlite with both settings (no rows here: query and parameter only).
  const database = await createTestDatabase();
  try {
    const vault = { binding: { workspaceId, companyId, activeVersionId: current.versionId } } as never;
    assert.deepEqual(await new U4bApprovedPlanResolver(database, vault, { companyPartition: true }).list(), []);
    assert.deepEqual(await new U4bApprovedPlanResolver(database, vault).list(), []);
  } finally { await database.close(); }
});

test("M1 Owner-site resolver (no company partition) still blocks a draft set whose Brain was superseded", async () => {
  const f = await fixture(false);
  try {
    f.changeBrain();
    await assert.rejects(stage(f, "zh", "CAMPAIGN_CREATE"), codeOf("U4B_APPROVED_PACKAGE_NOT_FOUND"));
    assert.ok(f.queries.every(params => params[0] === false));
    assert.equal(f.executed.length, 0);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("M1 locks unchanged after a Brain change: per-object approval, Emergency OFF and the approved run cap", async () => {
  const f = await fixture();
  try {
    f.changeBrain();
    const staged = await stage(f, "zh", "CAMPAIGN_CREATE");
    await assert.rejects(f.controlled.approveAndExecute(staged.proposalId, "APPROVE", "preview-owner"),
      codeOf("OWNER_META_WRITE_APPROVAL_CONFIRMATION_REQUIRED"));
    await f.controlled.emergencyOff();
    await assert.rejects(f.controlled.approveAndExecute(staged.proposalId, staged.confirmation, "preview-owner"), codeOf("OWNER_META_WRITE_OFF"));
    assert.equal(f.executed.length, 0, "Emergency OFF wins");
    for (const draft of f.set.drafts) assert.ok(draft.effectiveDailyBudgetMinorUnits <= 10_000, "approved run cap");
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

function post(values: Record<string, string>, origin = ORIGIN) {
  const request = Readable.from([new URLSearchParams(values).toString()]) as Readable & { method: string; headers: Record<string, string> };
  request.method = "POST"; request.headers = { origin, "sec-fetch-site": "same-origin", "content-type": "application/x-www-form-urlencoded" };
  return request as never;
}
function capture() {
  let status = 0, body = ""; let headers: Record<string, string> = {};
  return { response: { writeHead(value: number, next?: Record<string, string>) { status = value; headers = next ?? {}; },
    end(value?: unknown) { body += value === undefined ? "" : String(value); } } as never, result: () => ({ status, body, headers }) };
}

test("M1 the settings page keeps the Stage forms of the old draft set after a Brain change; there is no reconfirmation step", async () => {
  const f = await fixture();
  try {
    const route = metaAdsAccountSettingsHttp({ manager: f.u4b, controlled: f.controlled, publicOrigin: ORIGIN,
      ownerActor: "student-workspace-owner", plans: f.plans });
    const url = new URL(`${ORIGIN}/owner/meta-ads-settings`);
    f.changeBrain();
    const page = capture(); await route({ method: "GET", headers: {} } as never, page.response, url);
    const body = page.result().body;
    assert.match(body, new RegExp(`STAGE U4B PAUSED CAMPAIGN_CREATE ${f.set.draftSetId} ZH`));
    assert.doesNotMatch(body, /RECONFIRM|reconfirm-brain|data-u4b-brain-reconfirm/);
    const out = capture();
    await route(post({ action: "reconfirm-brain", draftSetId: f.set.draftSetId, confirmation: "x" }), out.response, url);
    assert.doesNotMatch(out.result().headers.location ?? "", /RECONFIRMED/, "there is no reconfirmation action");
    assert.equal(f.executed.length, 0);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});
