import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import type { AdsSetupPackagePayloadV1 } from "../../agents/ads-specialist/output-schema/v1/ads-setup-package.schema.js";
import { createBaseWorkflow, createTestDatabase } from "../helpers/workflow-test-context.js";
import { ScopedEnvironmentMetaSecretStore } from "../../integrations/meta-ads/credentials.js";
import { OwnerMetaAdsReadManager } from "../../integrations/meta-ads/owner-meta-ads-manager.js";
import { OwnerMetaAdsVault } from "../../integrations/meta-ads/owner-meta-ads-vault.js";
import { controlledWriteResultCode, OwnerMetaAdsControlledWriteManager } from "../../integrations/meta-ads/owner-controlled-write.js";
import { ownerMetaAdsWriteHttp } from "../../apps/dashboard/owner-meta-ads-write-http.js";
import { createLiveAdExecutor } from "../../integrations/meta-ads/write-execution/ad-execution.js";
import { createLiveAdSetExecutor } from "../../integrations/meta-ads/write-execution/adset-execution.js";
import { createLiveCampaignExecutor } from "../../integrations/meta-ads/write-execution/campaign-execution.js";
import { FileMetaExecutionJournal } from "../../integrations/meta-ads/write-execution/journal.js";
import { campaignConfigurationMatches } from "../../integrations/meta-ads/write-execution/executor.js";
import { U4bMvpManager, type MetaAdAccountAssetVerifier } from "../../integrations/meta-ads/u4b-mvp.js";
import { U4bStagingAdapter } from "../../integrations/meta-ads/u4b-staging.js";
import { composeU4bControlledWrite } from "../../integrations/meta-ads/u4b-write-composition.js";
import type { U4bApprovedPlan } from "../../integrations/meta-ads/u4b-approved-plan.js";
import { assertAdSetCreatePayload, assertCampaignCreatePayload, canonicalJson, type JsonObject,
  type MetaExecutionRequest } from "../../integrations/meta-ads/write-execution/contracts.js";

// CBO-BID SYNTHETIC (zero network). Owner new site bc31e72, 2026-11-09: the ZH CBO Campaign 52583318497209 was
// created without bid_strategy and Meta stored it as LOWEST_COST_WITH_BID_CAP (Owner checked Ads Manager). The ZH
// Ad Set (bid_strategy LOWEST_COST_WITHOUT_CAP, no bid_amount) was then rejected: HTTP 400, code 100, subcode 1815857.
// Fix: the CBO Campaign sends bid_strategy=LOWEST_COST_WITHOUT_CAP (and must read it back); a CBO Ad Set sends neither
// bid_strategy nor bid_amount; ABO is unchanged; drafts made before the fix are neither approved nor staged.
// The Meta simulator below copies the behaviour Meta showed: an unset CBO bid strategy becomes a bid cap, and an
// Ad Set under a capped Campaign without bid_amount gets that exact 400.

const NOW = new Date("2026-10-27T03:00:00.000Z");
let tick = NOW.getTime();
const clock = () => new Date(++tick);
const ORIGIN = "https://owner-u4b-cbo-bid.example.test";
const ACCOUNT = "30001";
const GRAPH = "v26.0";
const TOKEN = "synthetic-meta-ads-system-user-token-only";
const SECRET = "synthetic-meta-ads-app-secret-only";
const SIM_TOKEN = "SYNTHETIC_SIMULATOR_TOKEN_ZERO_NETWORK";
const sha = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");

// The Meta HTTP 400 the Owner received for ZH ADSET_CREATE (text as shown by the new site).
const META_BID_AMOUNT_REQUIRED = { error: {
  message: "Invalid parameter", type: "OAuthException", code: 100, error_subcode: 1815857, is_transient: false,
  error_user_title: "使用竞价策略时必须提供竞价金额",
  error_user_msg: "缺少竞价金额：须在 bid_amount 提供竞价上限或目标费用（LOWEST_COST_WITH_BID_CAP / TARGET_COST 需要 bid_amount）。",
  fbtrace_id: "SyntheticTrace1815857" } };
const CAPPED = new Set(["LOWEST_COST_WITH_BID_CAP", "COST_CAP", "TARGET_COST", "LOWEST_COST_WITH_MIN_ROAS"]);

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

type Posted = { action: string; path: string; body: URLSearchParams };
type Simulator = { posts: Posted[]; gets: Array<{ action: string; path: string; fields: string[] }>;
  forceAdSetRejection: boolean; campaignReadBackBidStrategy: string | null };

/** Meta as observed on 2026-11-09, behind the real live executors (only fetch is simulated). */
function metaSimulator(sim: Simulator, request: MetaExecutionRequest, ids: { next: number },
  campaigns: Map<string, { cbo: boolean; bidStrategy: string | null }>): typeof fetch {
  let createdId: string | null = null;
  return async (input, init) => {
    const url = new URL(String(input)), method = String(init?.method ?? "GET");
    const path = url.pathname.replace(`/${GRAPH}/`, "");
    if (method === "POST") {
      const body = new URLSearchParams(String(init?.body ?? ""));
      sim.posts.push({ action: request.action, path, body });
      if (path.endsWith("/campaigns")) {
        const cbo = body.has("daily_budget");
        createdId = String(ids.next++);
        // An unset CBO bid strategy is stored as a bid cap (Campaign 52583318497209).
        campaigns.set(createdId, { cbo, bidStrategy: body.get("bid_strategy") ?? (cbo ? "LOWEST_COST_WITH_BID_CAP" : null) });
        return Response.json({ id: createdId });
      }
      if (path.endsWith("/adsets")) {
        const parent = campaigns.get(body.get("campaign_id") ?? "");
        const strategy = parent?.cbo ? parent.bidStrategy : body.get("bid_strategy");
        if (sim.forceAdSetRejection || (CAPPED.has(strategy ?? "") && !body.has("bid_amount"))) {
          return Response.json(META_BID_AMOUNT_REQUIRED, { status: 400 });
        }
        createdId = String(ids.next++);
        return Response.json({ id: createdId });
      }
      createdId = String(ids.next++);
      return Response.json({ id: createdId });
    }
    const fields = (url.searchParams.get("fields") ?? "").split(",").filter(Boolean);
    sim.gets.push({ action: request.action, path, fields });
    const stored = campaigns.get(path);
    const full: JsonObject = { ...request.readBack.expected, id: path, account_id: `act_${ACCOUNT}`, effective_status: "PAUSED",
      ...(request.action === "CAMPAIGN_CREATE" && stored?.cbo
        ? { bid_strategy: sim.campaignReadBackBidStrategy ?? stored.bidStrategy } : {}),
      ...(request.action === "ADSET_CREATE" ? { campaign_id: request.parentObjectIds.campaignId } : {}),
      ...(request.action === "AD_CREATE" ? { campaign_id: request.parentObjectIds.campaignId,
        adset_id: request.parentObjectIds.adSetId, creative: { id: request.parentObjectIds.creativeId } } : {}) };
    return Response.json(Object.fromEntries(Object.entries(full).filter(([key]) => key === "id" || fields.includes(key))));
  };
}

async function seedApprovedPlanRecord(database: Awaited<ReturnType<typeof createTestDatabase>>, approvalId: string) {
  const { campaign } = await createBaseWorkflow(database);
  await database.query(`INSERT INTO approvals(id,schema_version,campaign_id,subject_type,subject_id,status,requested_by,requested_at,decided_by,decided_at,evidence)
    VALUES($1,'1.0.0',$2,'AGENT_OUTPUT',$3,'APPROVED',$4::jsonb,CURRENT_TIMESTAMP,$4::jsonb,CURRENT_TIMESTAMP,'{}'::jsonb)`,
    [approvalId, campaign.campaignId, randomUUID(), JSON.stringify({ type: "HUMAN", id: "owner-reviewer" })]);
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
async function fixture(options: { approve?: boolean } = {}) {
  const database = await createTestDatabase(), root = await mkdtemp(join(process.cwd(), ".student-u4b-cbo-bid-"));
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
  const sim: Simulator = { posts: [], gets: [], forceAdSetRejection: false, campaignReadBackBidStrategy: null };
  const ids = { next: 52_583_318_497_300 }, campaigns = new Map<string, { cbo: boolean; bidStrategy: string | null }>();
  const permissionFetch: typeof fetch = async (_url, init) => {
    assert.equal(init?.method, "GET");
    return Response.json({ data: [{ permission: "ads_read", status: "granted" }, { permission: "ads_management", status: "granted" }] });
  };
  // Each approved write runs through the real live executor of its action; only fetch is the Meta simulator.
  const controlled = new OwnerMetaAdsControlledWriteManager(database, vault, join(root, "control"), "U4B_ONLY", clock,
    permissionFetch, async request => {
      executed.push(structuredClone(request));
      const reference = request.connection.credentialReference!;
      const secrets = new ScopedEnvironmentMetaSecretStore(new Map([[reference, { workspaceId: "workspace-sim",
        connectionId: request.connection.connectionId, environmentName: "SIM_TOKEN" }]]), { SIM_TOKEN });
      const transport = { workspaceId: "workspace-sim", connectionId: request.connection.connectionId, credentialReference: reference,
        graphVersion: request.connection.graphVersion, adAccountId: request.connection.adAccountId };
      const common = { secrets, journal: new FileMetaExecutionJournal(join(root, "sim-journal")),
        fetchImpl: metaSimulator(sim, request, ids, campaigns), now: clock };
      if (request.action === "CAMPAIGN_CREATE") return createLiveCampaignExecutor({ transport, ...common }).execute(request);
      if (request.action === "ADSET_CREATE") {
        return createLiveAdSetExecutor({ transport: { ...transport, executionPrincipalId: "20001" }, ...common }).execute(request);
      }
      return createLiveAdExecutor({ transport, ...common }).execute(request);
    });
  await controlled.initialize(); await controlled.verifyAdsManagementPermission();
  await controlled.configure({ maximumDailyMyr: "100.00", maximumWritesPerDay: 6 }, "CONFIGURE META ADS CONTROLLED WRITE");
  await controlled.enable("ENABLE PAUSED META ADS WRITE");
  const u4b = new U4bMvpManager(controlled.root, verifierFor({ ...brain, connectionId: saved.connectionId! }), clock);
  await u4b.initialize(); await u4b.saveSettings(settings());
  const plan: U4bApprovedPlan = { taskId: randomUUID(), campaignName: "CBO-BID synthetic campaign", adsOutputId: randomUUID(),
    adsOutputVersion: "1", adsPlanApprovalId: randomUUID(), approvedBy: "owner-reviewer", approvedAt: "2026-10-27T02:00:00.000Z",
    activeBrainVersionId: brain.activeVersionId, activeBrainDigestSha256: "d".repeat(64), package: adsPackage };
  await seedApprovedPlanRecord(database, plan.adsPlanApprovalId);
  const planSource = { list: async () => [plan] };
  composeU4bControlledWrite(controlled, u4b, planSource);
  const staging = new U4bStagingAdapter(u4b, controlled, "preview-owner", clock);
  (staging as unknown as { plans: { list(): Promise<U4bApprovedPlan[]> } }).plans = planSource;
  const control = await controlled.status();
  const set = await u4b.generateDrafts({ taskId: plan.taskId, adsOutputId: plan.adsOutputId, adsPlanApprovalId: plan.adsPlanApprovalId,
    package: adsPackage, controlMaximumDailyMinorUnits: control.maximumDailyMinorUnits, approvedRunMaximumDailyMinorUnits: 10_000,
    startAt: "2026-11-01T09:00:00+08:00", endAt: "2026-11-07T20:00:00+08:00" });
  if (options.approve !== false) await staging.approveDraftSet(set.draftSetId, `APPROVE BILINGUAL PAUSED DRAFTS ${set.draftSetId}`);
  return { database, root, controlled, u4b, staging, set, executed, sim };
}

async function closeFixture(f: Fixture) { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }

async function stageAndRun(f: Fixture, language: "zh" | "en", action: "CAMPAIGN_CREATE" | "ADSET_CREATE" | "AD_CREATE") {
  const staged = await f.staging.stage({ draftSetId: f.set.draftSetId, language, action,
    confirmation: `STAGE U4B PAUSED ${action} ${f.set.draftSetId} ${language.toUpperCase()}` });
  return f.controlled.approveAndExecute(staged.proposalId, staged.confirmation, "preview-owner");
}

const rejectedWith = (code: string) => (error: unknown) => String((error as { code?: unknown }).code) === code;

async function writePage(f: Fixture): Promise<string> {
  const handler = ownerMetaAdsWriteHttp({ manager: f.controlled, publicOrigin: ORIGIN, ownerActor: "preview-owner",
    allowLegacyStage: false, requireU4bProposal: true });
  let body = "";
  const response = { writeHead() { return response; }, end(chunk?: string) { body = String(chunk ?? ""); } };
  assert.equal(await handler({ method: "GET" } as never, response as never, new URL(`${ORIGIN}/owner/meta-ads-write`)), true);
  return body;
}

/** No sent payload may carry a bid strategy that needs bid_amount without one, and a CBO Ad Set carries no bid field. */
function assertNoBidAmountTrigger(posts: Posted[]) {
  for (const post of posts) {
    const strategy = post.body.get("bid_strategy");
    if (post.path.endsWith("/campaigns")) {
      if (post.body.has("daily_budget")) assert.equal(strategy, "LOWEST_COST_WITHOUT_CAP", post.body.toString());
      else assert.equal(strategy, null, post.body.toString());
    }
    if (post.path.endsWith("/adsets") && !post.body.has("daily_budget") && !post.body.has("lifetime_budget")) {
      assert.equal(strategy, null, post.body.toString());
      assert.equal(post.body.has("bid_amount"), false, post.body.toString());
    }
    if (CAPPED.has(strategy ?? "")) assert.ok(post.body.has("bid_amount"), post.body.toString());
  }
}

test("CBO-BID 1: the six-object chain completes PAUSED and VERIFIED against Meta's bid-cap default", async () => {
  const f = await fixture();
  try {
    for (const language of ["zh", "en"] as const) {
      for (const action of ["CAMPAIGN_CREATE", "ADSET_CREATE", "AD_CREATE"] as const) {
        assert.equal((await stageAndRun(f, language, action)).executionState, "VERIFIED", `${language} ${action}`);
      }
    }
    assert.equal(f.executed.length, 6);
    assert.equal(f.sim.posts.length, 6);
    assertNoBidAmountTrigger(f.sim.posts);
    for (const request of f.executed.filter(item => item.action === "CAMPAIGN_CREATE")) {
      assert.equal(request.payload.bid_strategy, "LOWEST_COST_WITHOUT_CAP");
      assert.equal(request.payload.daily_budget, 10_000);
      assert.ok(request.readBack.fields.includes("bid_strategy"));
    }
    for (const request of f.executed.filter(item => item.action === "ADSET_CREATE")) {
      assert.equal("bid_strategy" in request.payload, false);
      assert.equal("bid_amount" in request.payload, false);
      assert.equal(request.adSetBinding?.budgetType, "CAMPAIGN_CBO");
    }
    // The Campaign read-back asks Meta for bid_strategy.
    const campaignGets = f.sim.gets.filter(get => get.action === "CAMPAIGN_CREATE");
    assert.equal(campaignGets.length, 2);
    for (const get of campaignGets) assert.ok(get.fields.includes("bid_strategy"), get.fields.join(","));
    for (const draft of f.set.drafts) assert.equal(draft.campaign.bidStrategy, "LOWEST_COST_WITHOUT_CAP");
    const page = await writePage(f);
    assert.equal((page.match(/data-write-outcome="VERIFIED"/g) ?? []).length, 6);
  } finally { await closeFixture(f); }
});

test("CBO-BID 2: Meta's real 400 (code 100, subcode 1815857) on ADSET_CREATE is FAILED with Meta's text and blocks the Ad", async () => {
  const f = await fixture();
  try {
    assert.equal((await stageAndRun(f, "zh", "CAMPAIGN_CREATE")).executionState, "VERIFIED");
    f.sim.forceAdSetRejection = true;
    const result = await stageAndRun(f, "zh", "ADSET_CREATE");
    assert.equal(result.executionState, "FAILED");
    assert.equal(result.errorCategory, "PLATFORM_WRITE_REJECTED");
    assert.equal(controlledWriteResultCode(result), "OWNER_META_WRITE_FAILED_REJECTED_BY_META");
    assert.deepEqual(result.platformError, { httpStatus: 400, code: 100, errorSubcode: 1815857, type: "OAuthException",
      message: "Invalid parameter", userTitle: META_BID_AMOUNT_REQUIRED.error.error_user_title,
      userMessage: META_BID_AMOUNT_REQUIRED.error.error_user_msg });
    const page = await writePage(f);
    assert.match(page, /data-write-outcome="FAILED"/);
    assert.match(page, /subcode 1815857/);
    assert.match(page, /使用竞价策略时必须提供竞价金额/);
    assert.match(page, /缺少竞价金额/);
    assert.match(page, /Rejected by Meta: nothing was created\./);
    // A rejected write still used one daily slot (2 of 6), and nothing is retried automatically.
    assert.equal((await f.controlled.status()).writesClaimedToday, 2);
    assert.equal(f.sim.posts.filter(post => post.path.endsWith("/adsets")).length, 1);
    await assert.rejects(f.staging.stage({ draftSetId: f.set.draftSetId, language: "zh", action: "AD_CREATE",
      confirmation: `STAGE U4B PAUSED AD_CREATE ${f.set.draftSetId} ZH` }), rejectedWith("U4B_VERIFIED_ADSET_REQUIRED"));
  } finally { await closeFixture(f); }
});

test("CBO-BID 3: a Campaign that Meta stores with a bid cap is UNVERIFIED, never VERIFIED, and gets no Ad Set", async () => {
  const f = await fixture();
  try {
    f.sim.campaignReadBackBidStrategy = "LOWEST_COST_WITH_BID_CAP";
    const result = await stageAndRun(f, "zh", "CAMPAIGN_CREATE");
    assert.equal(result.executionState, "UNVERIFIED");
    assert.equal(result.readBackResult, "MISMATCH");
    await assert.rejects(f.staging.stage({ draftSetId: f.set.draftSetId, language: "zh", action: "ADSET_CREATE",
      confirmation: `STAGE U4B PAUSED ADSET_CREATE ${f.set.draftSetId} ZH` }), rejectedWith("U4B_VERIFIED_CAMPAIGN_REQUIRED"));
    assert.equal(f.sim.posts.filter(post => post.path.endsWith("/adsets")).length, 0);
  } finally { await closeFixture(f); }
});

test("CBO-BID 4: a draft made before the fix (no Campaign bid strategy) can be neither approved nor staged", async () => {
  const f = await fixture({ approve: false });
  try {
    const path = join(f.u4b.root, "drafts", f.set.taskId, `${f.set.drafts[0]!.idempotencyKey}.set.json`);
    const old = JSON.parse(await readFile(path, "utf8"));
    for (const draft of old.drafts) delete draft.campaign.bidStrategy;
    await writeFile(path, JSON.stringify(old));
    await assert.rejects(f.u4b.approveDraftSet(f.set.draftSetId, "preview-owner", `APPROVE BILINGUAL PAUSED DRAFTS ${f.set.draftSetId}`),
      rejectedWith("U4B_DRAFT_REGENERATE_REQUIRED_CBO_BID"));
    await assert.rejects(f.staging.stage({ draftSetId: f.set.draftSetId, language: "zh", action: "CAMPAIGN_CREATE",
      confirmation: `STAGE U4B PAUSED CAMPAIGN_CREATE ${f.set.draftSetId} ZH` }));
    assert.equal(f.executed.length, 0);
    assert.equal(f.sim.posts.length, 0);
  } finally { await closeFixture(f); }
});

test("CBO-BID 5: the contracts require the uncapped CBO strategy on the Campaign and forbid bid fields on a CBO Ad Set", () => {
  const cbo: JsonObject = { name: "C", objective: "OUTCOME_LEADS", special_ad_categories: [], status: "PAUSED", daily_budget: 1_000,
    bid_strategy: "LOWEST_COST_WITHOUT_CAP" };
  const code = (value: string) => (error: unknown) => (error as { code?: string }).code === value;
  assert.doesNotThrow(() => assertCampaignCreatePayload(cbo));
  const { bid_strategy: _unset, ...unset } = cbo;
  // bc31e72 sent exactly this payload (Campaign 52583318497209).
  assert.throws(() => assertCampaignCreatePayload(unset), code("CAMPAIGN_CBO_BID_STRATEGY_REQUIRED"));
  for (const strategy of ["LOWEST_COST_WITH_BID_CAP", "COST_CAP", "TARGET_COST"]) {
    assert.throws(() => assertCampaignCreatePayload({ ...cbo, bid_strategy: strategy }), code("CAMPAIGN_CBO_BID_STRATEGY_REQUIRED"));
  }
  const abo: JsonObject = { name: "A", objective: "OUTCOME_TRAFFIC", special_ad_categories: [], status: "PAUSED", is_adset_budget_sharing_enabled: false };
  assert.doesNotThrow(() => assertCampaignCreatePayload(abo));
  assert.throws(() => assertCampaignCreatePayload({ ...abo, bid_strategy: "LOWEST_COST_WITHOUT_CAP" }), code("CAMPAIGN_PAYLOAD_FIELD_NOT_APPROVED"));

  // Read-back: the CBO Campaign is VERIFIED only when Meta shows the uncapped strategy.
  const observed: JsonObject = { ...cbo, id: "1", account_id: ACCOUNT, effective_status: "PAUSED", daily_budget: "1000" };
  assert.equal(campaignConfigurationMatches(cbo, observed), true);
  assert.equal(campaignConfigurationMatches(cbo, { ...observed, bid_strategy: "LOWEST_COST_WITH_BID_CAP" }), false);
  const { bid_strategy: _missing, ...withoutStrategy } = observed;
  assert.equal(campaignConfigurationMatches(cbo, withoutStrategy), false);
  assert.equal(campaignConfigurationMatches(unset, { ...observed }), false);
  assert.equal(campaignConfigurationMatches({ ...cbo, bid_strategy: "LOWEST_COST_WITH_BID_CAP" },
    { ...observed, bid_strategy: "LOWEST_COST_WITH_BID_CAP" }), false);

  const cboAdSet: JsonObject = { name: "S", campaign_id: "1", start_time: "2026-11-01T01:00:00.000Z", end_time: "2026-11-07T12:00:00.000Z",
    targeting: { geo_locations: { custom_locations: [{ latitude: 3.139, longitude: 101.6869, radius: 40, distance_unit: "kilometer" }] },
      age_min: 25, age_max: 55, publisher_platforms: ["facebook"], facebook_positions: ["feed"], device_platforms: ["mobile"],
      targeting_automation: { advantage_audience: 0 } },
    optimization_goal: "OFFSITE_CONVERSIONS", billing_event: "IMPRESSIONS", destination_type: "WEBSITE",
    promoted_object: { pixel_id: "1001", custom_event_type: "LEAD" }, status: "PAUSED" };
  assert.doesNotThrow(() => assertAdSetCreatePayload(cboAdSet));
  // bc31e72 sent bid_strategy on the CBO Ad Set.
  assert.throws(() => assertAdSetCreatePayload({ ...cboAdSet, bid_strategy: "LOWEST_COST_WITHOUT_CAP" }), code("ADSET_CBO_BID_PARAMETER_FORBIDDEN"));
  assert.throws(() => assertAdSetCreatePayload({ ...cboAdSet, bid_amount: 100 }), code("ADSET_CBO_BID_PARAMETER_FORBIDDEN"));
  assert.throws(() => assertAdSetCreatePayload({ ...cboAdSet, bid_strategy: "LOWEST_COST_WITH_BID_CAP", bid_amount: 100 }),
    code("ADSET_CBO_BID_PARAMETER_FORBIDDEN"));
  // ABO Ad Sets keep their own bid rules.
  const aboAdSet = { ...cboAdSet, daily_budget: 1_000 };
  assert.doesNotThrow(() => assertAdSetCreatePayload({ ...aboAdSet, bid_strategy: "LOWEST_COST_WITHOUT_CAP" }));
  assert.throws(() => assertAdSetCreatePayload(aboAdSet), code("ADSET_DELIVERY_CONFIGURATION_INVALID"));
  assert.throws(() => assertAdSetCreatePayload({ ...aboAdSet, bid_strategy: "LOWEST_COST_WITH_BID_CAP" }), code("ADSET_BID_CONFIGURATION_INVALID"));
  assert.doesNotThrow(() => assertAdSetCreatePayload({ ...aboAdSet, bid_strategy: "LOWEST_COST_WITH_BID_CAP", bid_amount: 100 }));
});
