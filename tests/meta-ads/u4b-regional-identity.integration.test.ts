import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { mock } from "node:test";

import type { AdsSetupPackagePayloadV1 } from "../../agents/ads-specialist/output-schema/v1/ads-setup-package.schema.js";
import { createBaseWorkflow, createTestDatabase } from "../helpers/workflow-test-context.js";
import { ScopedEnvironmentMetaSecretStore } from "../../integrations/meta-ads/credentials.js";
import { OwnerMetaAdsReadManager } from "../../integrations/meta-ads/owner-meta-ads-manager.js";
import { OwnerMetaAdsVault } from "../../integrations/meta-ads/owner-meta-ads-vault.js";
import { controlledWriteResultCode, OwnerMetaAdsControlledWriteManager } from "../../integrations/meta-ads/owner-controlled-write.js";
import { ownerMetaAdsWriteHttp } from "../../apps/dashboard/owner-meta-ads-write-http.js";
import { metaAdsAccountSettingsHttp } from "../../apps/dashboard/meta-ads-account-settings-http.js";
import { createLiveAdExecutor } from "../../integrations/meta-ads/write-execution/ad-execution.js";
import { createLiveAdSetExecutor } from "../../integrations/meta-ads/write-execution/adset-execution.js";
import { createLiveCampaignExecutor } from "../../integrations/meta-ads/write-execution/campaign-execution.js";
import { FileMetaExecutionJournal } from "../../integrations/meta-ads/write-execution/journal.js";
import { adSetConfigurationMatches, adSetConfigurationMismatchFields, adSetPromotedObjectMatches, adSetTargetingMatches,
  META_NON_DELIVERING_EFFECTIVE_STATUSES, META_READBACK_RETRY_DELAYS_MS, metaEffectiveStatusNonDelivering,
} from "../../integrations/meta-ads/write-execution/executor.js";
import { OwnerVaultMetaAssetVerifier } from "../../integrations/meta-ads/u4b-meta-asset-verifier.js";
import { U4bMvpManager, u4bDigest, u4bLocationInMalaysia, type MetaAdAccountAssetVerifier,
  type U4bRegionalIdentitySuggestion } from "../../integrations/meta-ads/u4b-mvp.js";
import { U4bStagingAdapter } from "../../integrations/meta-ads/u4b-staging.js";
import { composeU4bControlledWrite } from "../../integrations/meta-ads/u4b-write-composition.js";
import type { U4bApprovedPlan } from "../../integrations/meta-ads/u4b-approved-plan.js";
import { assertAdSetCreatePayload, canonicalJson, type JsonObject, type JsonValue,
  type MetaExecutionRequest } from "../../integrations/meta-ads/write-execution/contracts.js";

// REGIONAL-ID SYNTHETIC (zero network). Owner new site 04ab370, 2026-11-09: the ZH CBO Campaign 52583414699009 was
// VERIFIED (the CBO-BID fix worked), then Meta rejected the ZH Ad Set: HTTP 400, code 100, subcode 3858634,
// "缺少广告主" (no verified advertiser for the selected region). The Owner's own Ad Sets (Graph GET) all carry
//   regional_regulated_categories: ["MALAYSIA_UNIVERSAL", "VOLUNTARY_VERIFICATION"]
//   regional_regulation_identities: { universal_beneficiary: <id>, universal_payer: <id> }
// Fix: the settings carry the advertiser and payer identity IDs; every U4b Ad Set sends both fields and reads them
// back; drafts and settings made before the fix cannot be used. The simulator rejects an Ad Set without them.

const NOW = new Date("2026-10-27T03:00:00.000Z");
let tick = NOW.getTime();
const clock = () => new Date(++tick);
const ORIGIN = "https://owner-u4b-regional-id.example.test";
const ACCOUNT = "30001";
const GRAPH = "v26.0";
const TOKEN = "synthetic-meta-ads-system-user-token-only";
const SECRET = "synthetic-meta-ads-app-secret-only";
const SIM_TOKEN = "SYNTHETIC_SIMULATOR_TOKEN_ZERO_NETWORK";
const ADVERTISER = "910000000000001";
const PAYER = "910000000000002";
const MY_CATEGORIES = ["MALAYSIA_UNIVERSAL", "VOLUNTARY_VERIFICATION"];
/** PAGE-CHECK: the page of the round-4 1885499 rejection (synthetic here). */
const PAGE_ID = "109122765795978";
/** PAGE-CHECK: the simulated read-only page GET. Creatives in `missing` lack ADVERTISE; `fail` makes the GET fail. */
type PageAccessSim = { missing: Set<string>; fail: boolean; calls: string[][];
  /** TOKEN-SCOPE: granted page scopes, who the Token belongs to (null: me GET failed), me/permissions failing. */
  scopes: Set<string>; identity: { id: string; name: string } | null; scopeFail: boolean };
const sha = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");

// The Meta HTTP 400 the Owner received for ZH ADSET_CREATE on 04ab370 (text as shown by the new site).
const META_ADVERTISER_REQUIRED = { error: {
  message: "Invalid parameter", type: "OAuthException", code: 100, error_subcode: 3858634, is_transient: false,
  error_user_title: "缺少广告主",
  error_user_msg: "请提供已验证的广告主，以便这个广告组中的广告能够向选定地区的受众投放。",
  fbtrace_id: "SyntheticTrace3858634" } };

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

function settings(): Record<string, unknown> {
  return { adAccountId: ACCOUNT, currency: "MYR" as const, conversionLocation: "WEBSITE_PIXEL_LEAD" as const,
    destinationUrl: "https://example.test/lead", pixel: { id: "1001", name: "Lead Pixel" },
    locations: [{ key: "jb", label: "JB", latitude: 1.4927, longitude: 103.7414, radiusKm: 10 }],
    ageMin: 25, ageMax: 55, genders: ["ALL" as const],
    includedAudiences: [{ id: "2001", name: "Existing learners" }],
    excludedAudiences: [{ id: "2002", name: "Existing buyers" }],
    creativeZh: { id: "3001", name: "Chinese Creative" }, creativeEn: { id: "3002", name: "English Creative" },
    namingTemplate: "{date}_{location}_{language}_{conversion}_{object}", forbiddenCopyTerms: ["不劳而获"],
    formalDailyBudgetMyr: 100, accountHardCapMyr: 150, advertiserIdentityId: ADVERTISER, payerIdentityId: PAYER };
}

function verifierFor(binding: { workspaceId: string; companyId: string; activeVersionId: string; connectionId: string },
  suggestions: U4bRegionalIdentitySuggestion[], page: PageAccessSim): MetaAdAccountAssetVerifier {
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
    async regionalIdentitySuggestions({ adAccountId }) {
      if (adAccountId !== ACCOUNT) throw new Error("U4B_META_ACCOUNT_CURRENCY_MISMATCH");
      return structuredClone(suggestions);
    },
    async tokenOwner() {
      if (!page.identity) throw Object.assign(new Error("U4B_TOKEN_CHECK_GET_FAILED"), { detail: "GRAPH_HTTP_500" });
      return { ...page.identity };
    },
    async tokenPageAccess() {
      if (page.scopeFail) throw Object.assign(new Error("U4B_TOKEN_CHECK_GET_FAILED"), { detail: "GRAPH_HTTP_400_META_190" });
      return { id: page.identity?.id ?? null, name: page.identity?.name ?? null,
        missingScopes: ["pages_show_list", "pages_read_engagement", "pages_manage_ads"].filter(scope => !page.scopes.has(scope)) };
    },
    async pageAdvertiseAccess({ creativeIds }) {
      page.calls.push([...creativeIds]);
      if (page.fail) throw Object.assign(new Error("U4B_PAGE_CHECK_GET_FAILED"), { detail: "GRAPH_HTTP_400_META_190" });
      return creativeIds.map(creativeId => ({ creativeId, pageId: PAGE_ID, advertise: !page.missing.has(creativeId) }));
    },
  };
}

type Posted = { action: string; path: string; body: URLSearchParams };
type Simulator = { posts: Posted[]; gets: Array<{ action: string; path: string; fields: string[] }>;
  forceAdSetRejection: boolean; adSetReadBackIdentities: JsonObject | null;
  /** READBACK-TARGETING: how Meta returns the Ad Set on GET (default: exactly what was sent). */
  adSetReadBack?: (sent: JsonObject) => JsonObject;
  /** READBACK-RETRY: changes the Nth Ad Set GET (1-based), e.g. Meta still processing right after the create. */
  adSetGetOverride?: (full: Record<string, any>, getNumber: number) => void;
  /** EFFECTIVE-STATUS: changes the Nth GET (1-based) of any action, e.g. an Ad still in Meta's review. */
  getOverride?: (action: string, full: Record<string, any>, getNumber: number) => void;
  /** READBACK-RETRY: waits the executor asked for (not slept in tests) and its Deploy Logs lines. */
  sleeps: number[]; logs: string[] };

/** Meta's read-back time format: "+0800" without a colon (Owner GET, 2026-11-09). */
function metaTime(value: JsonValue | undefined): JsonValue | undefined {
  if (typeof value !== "string") return value;
  const local = new Date(Date.parse(value) + 8 * 3_600_000).toISOString().slice(0, 19);
  return `${local}+0800`;
}

/**
 * READBACK-REAL: the shape Meta returned for the Owner's own LEAD Ad Sets (Graph API Explorer, read-only
 * GET act_1572457260537667/adsets, 2026-11-09; see OWNER_LEAD_ADSET_GET below). Meta adds age_range and rewrites
 * age_max to 65, adds location_types ["frequently_in","home","recent"], per-location country / region / region_id
 * (string), locales, brand_safety_content_filter_levels ["FACEBOOK_RELAXED"], user_age_unknown, positions we did not
 * send, targeting_automation.individual_setting, genders [0] when none was sent, promoted_object.smart_pse_enabled
 * false, destination_type "UNDEFINED" when none was sent, and times as "+0800".
 */
function metaShapedAdSet(sent: JsonObject): JsonObject {
  const targeting = structuredClone(sent.targeting) as Record<string, any>;
  const geo = targeting.geo_locations as Record<string, any>;
  return { ...structuredClone(sent), start_time: metaTime(sent.start_time)!, end_time: metaTime(sent.end_time)!,
    ...(sent.destination_type === undefined ? { destination_type: "UNDEFINED" } : {}),
    promoted_object: { ...(sent.promoted_object as JsonObject), smart_pse_enabled: false },
    targeting: {
    ...targeting,
    age_min: targeting.age_min, age_max: 65, age_range: [targeting.age_min, targeting.age_max],
    geo_locations: { ...geo, location_types: ["frequently_in", "home", "recent"],
      custom_locations: (geo.custom_locations as Array<Record<string, unknown>>).map(location => ({ ...location,
        latitude: String(location.latitude), longitude: String(location.longitude), name: "Johor Bahru, Johor",
        country: "MY", region: "Johor", region_id: "2548", primary_city_id: 1234567, address_string: "Johor Bahru, Johor, Malaysia" })) },
    custom_audiences: (targeting.custom_audiences ?? []).map((item: { id: string }) => ({ ...item, name: "Existing learners" })),
    excluded_custom_audiences: (targeting.excluded_custom_audiences ?? []).map((item: { id: string }) => ({ ...item, name: "Existing buyers" })),
    ...(targeting.instagram_positions ? {} : { instagram_positions: ["stream", "story", "reels", "explore_home", "profile_feed"] }),
    ...(targeting.genders ? {} : { genders: [0] }),
    targeting_automation: { ...targeting.targeting_automation, individual_setting: { geo: 0 } },
    brand_safety_content_filter_levels: ["FACEBOOK_RELAXED"], user_age_unknown: false, locales: [20, 21, 22],
  } };
}

/**
 * READBACK-REAL: the Owner's manual LEAD Ad Set "test EN clean2" exactly as the Owner's read-only GET returned it
 * (2026-11-09). The flexible_spec interests reached us shortened ("12 items"); the two shown are kept. The regional
 * fields come from the same GET batch.
 */
const OWNER_LEAD_ADSET_GET = {
  name: "test EN clean2",
  targeting: {
    age_max: 65, age_min: 25, age_range: [25, 50],
    flexible_spec: [{ interests: [{ id: "6003056656985", name: "AI" }, { id: "6015636111201", name: "Canva" }] }],
    geo_locations: {
      cities: [
        { country: "MY", distance_unit: "kilometer", key: "1573608", name: "Kuala Lumpur", radius: 40, region: "Kuala Lumpur", region_id: "2549" },
        { country: "MY", distance_unit: "kilometer", key: "1575180", name: "Puchong", radius: 41, region: "Selangor", region_id: "2547" },
      ],
      location_types: ["frequently_in", "home", "recent"],
    },
    locales: [20, 21, 22], brand_safety_content_filter_levels: ["FACEBOOK_RELAXED"],
    targeting_automation: { advantage_audience: 1 }, user_age_unknown: false,
  },
  promoted_object: { pixel_id: "949621548090508", custom_event_type: "LEAD", smart_pse_enabled: false },
  destination_type: "UNDEFINED", optimization_goal: "OFFSITE_CONVERSIONS", billing_event: "IMPRESSIONS",
  start_time: "2026-11-01T15:27:02+0800", id: "52579851499809",
  regional_regulated_categories: ["MALAYSIA_UNIVERSAL", "VOLUNTARY_VERIFICATION"],
  regional_regulation_identities: { universal_beneficiary: "4317109551873585", universal_payer: "4317109551873585" },
};

/** Meta as observed on 2026-11-09: an Ad Set for a Malaysian audience without a verified advertiser / payer gets 3858634. */
function metaSimulator(sim: Simulator, request: MetaExecutionRequest, ids: { next: number }): typeof fetch {
  return async (input, init) => {
    const url = new URL(String(input)), method = String(init?.method ?? "GET");
    const path = url.pathname.replace(`/${GRAPH}/`, "");
    if (method === "POST") {
      const body = new URLSearchParams(String(init?.body ?? ""));
      sim.posts.push({ action: request.action, path, body });
      if (path.endsWith("/adsets")) {
        const identities = JSON.parse(body.get("regional_regulation_identities") ?? "null") as Record<string, unknown> | null;
        const advertiserPresent = body.get("regional_regulated_categories") === JSON.stringify(MY_CATEGORIES)
          && /^\d+$/.test(String(identities?.universal_beneficiary ?? "")) && /^\d+$/.test(String(identities?.universal_payer ?? ""));
        if (sim.forceAdSetRejection || !advertiserPresent) return Response.json(META_ADVERTISER_REQUIRED, { status: 400 });
      }
      return Response.json({ id: String(ids.next++) });
    }
    const fields = (url.searchParams.get("fields") ?? "").split(",").filter(Boolean);
    sim.gets.push({ action: request.action, path, fields });
    const sent = request.action === "ADSET_CREATE" && sim.adSetReadBack ? sim.adSetReadBack(request.readBack.expected) : request.readBack.expected;
    const full: Record<string, any> = { ...sent, id: path, account_id: `act_${ACCOUNT}`, effective_status: "PAUSED",
      ...(request.action === "ADSET_CREATE" ? { campaign_id: request.parentObjectIds.campaignId,
        ...(sim.adSetReadBackIdentities ? { regional_regulation_identities: sim.adSetReadBackIdentities } : {}) } : {}),
      ...(request.action === "AD_CREATE" ? { campaign_id: request.parentObjectIds.campaignId,
        adset_id: request.parentObjectIds.adSetId, creative: { id: request.parentObjectIds.creativeId } } : {}) };
    if (request.action === "ADSET_CREATE" && sim.adSetGetOverride) {
      sim.adSetGetOverride(full, sim.gets.filter(get => get.action === "ADSET_CREATE").length);
    }
    sim.getOverride?.(request.action, full, sim.gets.filter(get => get.action === request.action).length);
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
async function fixture(options: { approve?: boolean; generate?: boolean; suggestions?: U4bRegionalIdentitySuggestion[] } = {}) {
  const database = await createTestDatabase(), root = await mkdtemp(join(process.cwd(), ".student-u4b-regional-id-"));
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
  const sim: Simulator = { posts: [], gets: [], forceAdSetRejection: false, adSetReadBackIdentities: null, sleeps: [], logs: [] };
  const ids = { next: 52_583_414_699_100 };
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
        fetchImpl: metaSimulator(sim, request, ids), now: clock,
        coreOptions: { sleep: async (milliseconds: number) => { sim.sleeps.push(milliseconds); }, log: (line: string) => { sim.logs.push(line); } } };
      if (request.action === "CAMPAIGN_CREATE") return createLiveCampaignExecutor({ transport, ...common }).execute(request);
      if (request.action === "ADSET_CREATE") {
        return createLiveAdSetExecutor({ transport: { ...transport, executionPrincipalId: "20001" }, ...common }).execute(request);
      }
      return createLiveAdExecutor({ transport, ...common }).execute(request);
    });
  await controlled.initialize(); await controlled.verifyAdsManagementPermission();
  await controlled.configure({ maximumDailyMyr: "100.00", maximumWritesPerDay: 6 }, "CONFIGURE META ADS CONTROLLED WRITE");
  await controlled.enable("ENABLE PAUSED META ADS WRITE");
  const pageAccess: PageAccessSim = { missing: new Set(), fail: false, calls: [],
    scopes: new Set(["pages_show_list", "pages_read_engagement", "pages_manage_ads"]),
    identity: { id: "61550000000001", name: "plan-d-test-write" }, scopeFail: false };
  const u4b = new U4bMvpManager(controlled.root, verifierFor({ ...brain, connectionId: saved.connectionId! },
    options.suggestions ?? [], pageAccess), clock);
  await u4b.initialize(); await u4b.saveSettings(settings());
  const plan: U4bApprovedPlan = { taskId: randomUUID(), campaignName: "REGIONAL-ID synthetic campaign", adsOutputId: randomUUID(),
    adsOutputVersion: "1", adsPlanApprovalId: randomUUID(), approvedBy: "owner-reviewer", approvedAt: "2026-10-27T02:00:00.000Z",
    activeBrainVersionId: brain.activeVersionId, activeBrainDigestSha256: "d".repeat(64), package: adsPackage };
  await seedApprovedPlanRecord(database, plan.adsPlanApprovalId);
  const planSource = { list: async () => [plan] };
  composeU4bControlledWrite(controlled, u4b, planSource);
  const staging = new U4bStagingAdapter(u4b, controlled, "preview-owner", clock);
  (staging as unknown as { plans: { list(): Promise<U4bApprovedPlan[]> } }).plans = planSource;
  const control = await controlled.status();
  const generate = () => u4b.generateDrafts({ taskId: plan.taskId, adsOutputId: plan.adsOutputId, adsPlanApprovalId: plan.adsPlanApprovalId,
    package: adsPackage, controlMaximumDailyMinorUnits: control.maximumDailyMinorUnits, approvedRunMaximumDailyMinorUnits: 10_000,
    startAt: "2026-11-01T09:00:00+08:00", endAt: "2026-11-07T20:00:00+08:00" });
  const set = options.generate === false ? null : await generate();
  if (set && options.approve !== false) await staging.approveDraftSet(set.draftSetId, `APPROVE BILINGUAL PAUSED DRAFTS ${set.draftSetId}`);
  return { database, root, controlled, u4b, staging, set: set!, executed, sim, plan, planSource, generate, pageAccess };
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

/** POSTs one settings-page form (same origin) and returns the HTTP status and HTML. */
async function postSettingsForm(f: Fixture, values: Record<string, string>) {
  const handler = metaAdsAccountSettingsHttp({ manager: f.u4b, controlled: f.controlled, publicOrigin: ORIGIN,
    ownerActor: "preview-owner", plans: f.planSource as never, log: () => undefined });
  const payload = Buffer.from(new URLSearchParams(values).toString(), "utf8");
  const request = { method: "POST", headers: { origin: ORIGIN },
    async *[Symbol.asyncIterator]() { yield payload; } };
  let status = 0, body = "";
  const response = { writeHead(code: number) { status = code; return response; }, end(chunk?: string) { body = String(chunk ?? ""); } };
  assert.equal(await handler(request as never, response as never, new URL(`${ORIGIN}/owner/meta-ads-settings`)), true);
  return { status, body };
}

function formValues(overrides: Record<string, string> = {}): Record<string, string> {
  return { action: "save-settings", confirmation: "SAVE ACCOUNT AD SETTINGS", adAccountId: ACCOUNT,
    destinationUrl: "https://example.test/lead", pixelId: "1001", pixelName: "Lead Pixel", creativeZhId: "3001",
    creativeZhName: "Chinese Creative", creativeEnId: "3002", creativeEnName: "English Creative", ageMin: "25", ageMax: "55",
    gender: "ALL", formalDailyBudgetMyr: "100", accountHardCapMyr: "150",
    namingTemplate: "{date}_{location}_{language}_{conversion}_{object}", locations: "jb|JB|1.4927|103.7414|10",
    includedAudiences: "2001|Existing learners", excludedAudiences: "2002|Existing buyers", forbiddenCopyTerms: "不劳而获",
    advertiserIdentityId: ADVERTISER, payerIdentityId: PAYER, ...overrides };
}

test("REGIONAL-ID 1: every Ad Set sends the Malaysia advertiser and payer; the six-object chain is VERIFIED", async () => {
  const f = await fixture();
  try {
    for (const draft of f.set.drafts) {
      assert.deepEqual(draft.adSet.regionalRegulation, { categories: MY_CATEGORIES,
        identities: { universal_beneficiary: ADVERTISER, universal_payer: PAYER } });
    }
    for (const language of ["zh", "en"] as const) {
      for (const action of ["CAMPAIGN_CREATE", "ADSET_CREATE", "AD_CREATE"] as const) {
        assert.equal((await stageAndRun(f, language, action)).executionState, "VERIFIED", `${language} ${action}`);
      }
    }
    assert.equal(f.sim.posts.length, 6);
    const adSetPosts = f.sim.posts.filter(post => post.path.endsWith("/adsets"));
    assert.equal(adSetPosts.length, 2);
    for (const post of adSetPosts) {
      // The exact wire format of the Owner's own Ad Sets.
      assert.equal(post.body.get("regional_regulated_categories"), '["MALAYSIA_UNIVERSAL","VOLUNTARY_VERIFICATION"]');
      assert.deepEqual(JSON.parse(post.body.get("regional_regulation_identities")!),
        { universal_beneficiary: ADVERTISER, universal_payer: PAYER });
      // The CBO-BID fix still holds: no bid field on the CBO Ad Set.
      assert.equal(post.body.has("bid_strategy"), false);
      assert.equal(post.body.has("bid_amount"), false);
      // NO-DEST: like the Owner's manual LEAD Ad Sets, destination_type is never sent.
      assert.equal(post.body.has("destination_type"), false);
    }
    for (const draft of f.set.drafts) assert.equal("destinationType" in draft.adSet, false);
    // Campaign and Ad payloads never carry the regional fields.
    for (const post of f.sim.posts.filter(item => !item.path.endsWith("/adsets"))) {
      assert.equal(post.body.has("regional_regulated_categories"), false);
      assert.equal(post.body.has("regional_regulation_identities"), false);
    }
    for (const request of f.executed.filter(item => item.action === "ADSET_CREATE")) {
      assert.deepEqual(request.adSetBinding?.regionalRegulation, { categories: MY_CATEGORIES,
        identities: { universal_beneficiary: ADVERTISER, universal_payer: PAYER } });
      assert.ok(request.readBack.fields.includes("regional_regulated_categories"));
      assert.ok(request.readBack.fields.includes("regional_regulation_identities"));
      assert.equal(request.adSetBinding?.destinationType, null);
      assert.equal("destination_type" in request.payload, false);
      assert.equal(request.readBack.fields.includes("destination_type"), false);
    }
    // The Ad Set read-back asks Meta for both fields.
    const adSetGets = f.sim.gets.filter(get => get.action === "ADSET_CREATE");
    assert.equal(adSetGets.length, 2);
    for (const get of adSetGets) {
      assert.ok(get.fields.includes("regional_regulated_categories"), get.fields.join(","));
      assert.ok(get.fields.includes("regional_regulation_identities"), get.fields.join(","));
      assert.equal(get.fields.includes("destination_type"), false);
    }
    assert.equal((( await writePage(f)).match(/data-write-outcome="VERIFIED"/g) ?? []).length, 6);
  } finally { await closeFixture(f); }
});

test("REGIONAL-ID 2: Meta's real 400 (code 100, subcode 3858634, 缺少广告主) on ADSET_CREATE is FAILED with Meta's text and blocks the Ad", async () => {
  const f = await fixture();
  try {
    assert.equal((await stageAndRun(f, "zh", "CAMPAIGN_CREATE")).executionState, "VERIFIED");
    f.sim.forceAdSetRejection = true;
    const result = await stageAndRun(f, "zh", "ADSET_CREATE");
    assert.equal(result.executionState, "FAILED");
    assert.equal(result.errorCategory, "PLATFORM_WRITE_REJECTED");
    assert.equal(controlledWriteResultCode(result), "OWNER_META_WRITE_FAILED_REJECTED_BY_META");
    assert.deepEqual(result.platformError, { httpStatus: 400, code: 100, errorSubcode: 3858634, type: "OAuthException",
      message: "Invalid parameter", userTitle: "缺少广告主", userMessage: META_ADVERTISER_REQUIRED.error.error_user_msg });
    const page = await writePage(f);
    assert.match(page, /data-write-outcome="FAILED"/);
    assert.match(page, /subcode 3858634/);
    assert.match(page, /缺少广告主/);
    assert.match(page, /请提供已验证的广告主/);
    assert.match(page, /Rejected by Meta: nothing was created\./);
    // One rejected write still used one daily slot (2 of 6); nothing is retried automatically.
    assert.equal((await f.controlled.status()).writesClaimedToday, 2);
    assert.equal(f.sim.posts.filter(post => post.path.endsWith("/adsets")).length, 1);
    await assert.rejects(f.staging.stage({ draftSetId: f.set.draftSetId, language: "zh", action: "AD_CREATE",
      confirmation: `STAGE U4B PAUSED AD_CREATE ${f.set.draftSetId} ZH` }), rejectedWith("U4B_VERIFIED_ADSET_REQUIRED"));
  } finally { await closeFixture(f); }
});

test("REGIONAL-ID 3: an Ad Set that Meta reads back with another payer is UNVERIFIED, never VERIFIED, and gets no Ad", async () => {
  const f = await fixture();
  try {
    assert.equal((await stageAndRun(f, "zh", "CAMPAIGN_CREATE")).executionState, "VERIFIED");
    f.sim.adSetReadBackIdentities = { universal_beneficiary: ADVERTISER, universal_payer: "910000000000999" };
    const result = await stageAndRun(f, "zh", "ADSET_CREATE");
    assert.equal(result.executionState, "UNVERIFIED");
    assert.equal(result.readBackResult, "MISMATCH");
    // READBACK-RETRY: one POST, then 1 + 3 GETs about 30 seconds apart; the Deploy Logs name the field, never a value.
    assert.equal(f.sim.posts.filter(post => post.path.endsWith("/adsets")).length, 1);
    assert.equal(f.sim.gets.filter(get => get.action === "ADSET_CREATE").length, 4);
    assert.deepEqual(f.sim.sleeps, [...META_READBACK_RETRY_DELAYS_MS]);
    assert.equal(META_READBACK_RETRY_DELAYS_MS.reduce((total, value) => total + value, 0), 30_000);
    assert.deepEqual(f.sim.logs, [1, 2, 3, 4].map(attempt =>
      `META_READBACK_MISMATCH ACTION=ADSET_CREATE ATTEMPT=${attempt}/4 FIELDS=regional_regulation_identities`));
    await assert.rejects(f.staging.stage({ draftSetId: f.set.draftSetId, language: "zh", action: "AD_CREATE",
      confirmation: `STAGE U4B PAUSED AD_CREATE ${f.set.draftSetId} ZH` }), rejectedWith("U4B_VERIFIED_ADSET_REQUIRED"));
    assert.equal(f.sim.posts.filter(post => post.path.endsWith("/ads")).length, 0);
  } finally { await closeFixture(f); }
});

test("REGIONAL-ID 4: a draft or settings revision made before the fix cannot be approved, staged or used for new drafts", async () => {
  const f = await fixture({ approve: false });
  try {
    const path = join(f.u4b.root, "drafts", f.set.taskId, `${f.set.drafts[0]!.idempotencyKey}.set.json`);
    const old = JSON.parse(await readFile(path, "utf8"));
    for (const draft of old.drafts) delete draft.adSet.regionalRegulation;
    await writeFile(path, JSON.stringify(old));
    await assert.rejects(f.u4b.approveDraftSet(f.set.draftSetId, "preview-owner", `APPROVE BILINGUAL PAUSED DRAFTS ${f.set.draftSetId}`),
      rejectedWith("U4B_DRAFT_REGENERATE_REQUIRED_REGIONAL_ID"));
    await assert.rejects(f.staging.stage({ draftSetId: f.set.draftSetId, language: "zh", action: "CAMPAIGN_CREATE",
      confirmation: `STAGE U4B PAUSED CAMPAIGN_CREATE ${f.set.draftSetId} ZH` }));
    assert.equal(f.executed.length, 0);
    assert.equal(f.sim.posts.length, 0);

    // A settings revision saved before the fix (no advertiser / payer) still reads, but makes no new draft.
    const active = JSON.parse(await readFile(join(f.u4b.root, "settings", "active.json"), "utf8"));
    const revisionPath = join(f.u4b.root, "settings", "revisions", `${String(active.revision).padStart(8, "0")}.json`);
    const record = JSON.parse(await readFile(revisionPath, "utf8"));
    delete record.settings.advertiserIdentityId; delete record.settings.payerIdentityId;
    const { settingsSha256: _old, ...body } = record;
    record.settingsSha256 = u4bDigest(body);
    await writeFile(revisionPath, `${canonicalJson(record)}\n`);
    await writeFile(join(f.u4b.root, "settings", "active.json"), `${canonicalJson({ ...active, settingsSha256: record.settingsSha256 })}\n`);
    assert.equal((await f.u4b.currentSettings()).settings.advertiserIdentityId, undefined);
    await assert.rejects(f.generate(), rejectedWith("U4B_SETTINGS_REGIONAL_IDENTITY_REQUIRED"));
  } finally { await closeFixture(f); }
});

test("REGIONAL-ID 5: the settings page blocks a missing advertiser / payer or a location outside Malaysia", async () => {
  const f = await fixture({ generate: false });
  try {
    const before = (await f.u4b.status()).currentRevision;
    const code = (value: string) => (error: unknown) => (error as { code?: string }).code === value;
    for (const field of ["advertiserIdentityId", "payerIdentityId"] as const) {
      const value = settings(); delete value[field];
      await assert.rejects(f.u4b.saveSettings(value), (error: unknown) => code("U4B_SETTINGS_FIELD_INVALID")(error)
        && canonicalJson((error as { issues: unknown }).issues) === canonicalJson([{ field, reason: "REGIONAL_IDENTITY_REQUIRED" }]));
    }
    // A name instead of the numeric identity ID is a form error too.
    await assert.rejects(f.u4b.saveSettings({ ...settings(), advertiserIdentityId: "GEO LEE BOON" }), code("U4B_SETTINGS_FIELD_INVALID"));
    await assert.rejects(f.u4b.saveSettings({ ...settings(), locations: [{ key: "taipei", label: "Taipei", latitude: 25.033,
      longitude: 121.5654, radiusKm: 10 }] }), (error: unknown) => canonicalJson((error as { issues: unknown }).issues)
      === canonicalJson([{ field: "locations.0", reason: "LOCATION_NOT_MALAYSIA" }]));

    // The page: empty identity fields are named, nothing is saved, and the typed values stay in the form.
    const missing = await postSettingsForm(f, formValues({ advertiserIdentityId: "", payerIdentityId: "" }));
    assert.equal(missing.status, 422);
    assert.match(missing.body, /保存失败：U4B_SETTINGS_FIELD_INVALID/);
    assert.match(missing.body, /广告主身份 ID：必须填写/);
    assert.match(missing.body, /付款方身份 ID：必须填写/);
    const abroad = await postSettingsForm(f, formValues({ locations: "taipei|Taipei|25.033|121.5654|10" }));
    assert.equal(abroad.status, 422);
    assert.match(abroad.body, /地点第1行：地点不在马来西亚/);
    assert.equal((await f.u4b.status()).currentRevision, before);
    // The form explains where the IDs come from.
    assert.match(missing.body, /name="advertiserIdentityId"/);
    assert.match(missing.body, /name="payerIdentityId"/);
    assert.match(missing.body, /universal_beneficiary/);

    // A complete form saves the next revision with both IDs.
    const ok = await postSettingsForm(f, formValues());
    assert.equal(ok.status, 303);
    const current = await f.u4b.currentSettings();
    assert.equal(current.revision, (before ?? 0) + 1);
    assert.equal(current.settings.advertiserIdentityId, ADVERTISER);
    assert.equal(current.settings.payerIdentityId, PAYER);
  } finally { await closeFixture(f); }
});

test("REGIONAL-ID 6: 'read suggestions' fills only the empty identity fields from a read-only GET and saves nothing", async () => {
  const suggestions = [{ beneficiaryId: "910000000000005", payerId: "910000000000006", adSetCount: 3 },
    { beneficiaryId: "910000000000007", payerId: "910000000000007", adSetCount: 1 }];
  const f = await fixture({ generate: false, suggestions });
  try {
    const before = (await f.u4b.status()).currentRevision;
    const page = await postSettingsForm(f, formValues({ intent: "suggest-identity", advertiserIdentityId: "", payerIdentityId: "",
      confirmation: "" }));
    assert.equal(page.status, 200);
    assert.match(page.body, /name="advertiserIdentityId" value="910000000000005"/);
    assert.match(page.body, /name="payerIdentityId" value="910000000000006"/);
    assert.match(page.body, /3 个广告组在用/);
    assert.match(page.body, /请核对后再保存/);
    assert.equal((await f.u4b.status()).currentRevision, before);
    // A value the Owner already typed is kept, not replaced.
    const kept = await postSettingsForm(f, formValues({ intent: "suggest-identity", advertiserIdentityId: "910000000000042",
      payerIdentityId: "" }));
    assert.match(kept.body, /name="advertiserIdentityId" value="910000000000042"/);
    assert.match(kept.body, /name="payerIdentityId" value="910000000000006"/);
    assert.equal((await f.u4b.status()).currentRevision, before);
  } finally { await closeFixture(f); }
  // No Ad Set in the account uses a Malaysia identity: the page says so and asks for manual entry.
  const empty = await fixture({ generate: false, suggestions: [] });
  try {
    const page = await postSettingsForm(empty, formValues({ intent: "suggest-identity", advertiserIdentityId: "", payerIdentityId: "" }));
    assert.equal(page.status, 422);
    assert.match(page.body, /读取建议值失败：U4B_IDENTITY_SUGGESTION_NONE/);
    assert.match(page.body, /找不到马来西亚广告主身份，请手动填写/);
  } finally { await closeFixture(empty); }
});

test("REGIONAL-ID 7: the live suggestion reader only GETs the account's Ad Sets and keeps only Malaysia identity pairs", async () => {
  const calls: Array<{ method: string; url: URL; authorization: string | null }> = [];
  const graph: typeof fetch = async (input, init) => {
    const url = new URL(String(input)), method = String(init?.method ?? "GET");
    calls.push({ method, url, authorization: new Headers(init?.headers).get("authorization") });
    if (url.pathname.endsWith(`/act_${ACCOUNT}`)) return Response.json({ id: `act_${ACCOUNT}`, currency: "MYR" });
    // The format of the Owner's own Ad Sets (Graph GET, 2026-11-09), plus entries that must be ignored.
    return Response.json({ data: [
      { id: "1", regional_regulated_categories: MY_CATEGORIES, regional_regulation_identities: { universal_beneficiary: ADVERTISER, universal_payer: ADVERTISER } },
      { id: "2", regional_regulated_categories: MY_CATEGORIES, regional_regulation_identities: { universal_beneficiary: ADVERTISER, universal_payer: ADVERTISER } },
      { id: "3", regional_regulated_categories: ["TAIWAN_UNIVERSAL"], regional_regulation_identities: { universal_beneficiary: "77", universal_payer: "77" } },
      { id: "4", regional_regulated_categories: MY_CATEGORIES, regional_regulation_identities: { universal_beneficiary: "GEO LEE BOON", universal_payer: "1" } },
      { id: "5" },
    ] });
  };
  const vault = { binding: { workspaceId: "w", companyId: "c", activeVersionId: "v" },
    async readConfiguration() { return { state: "READ_ONLY" as const, connectionId: "conn", referenceId: "ref", adAccountId: ACCOUNT,
      graphApiVersion: GRAPH, expectedCurrency: "MYR" }; },
    async withToken<T>(_scope: unknown, use: (token: string) => Promise<T>) { return use(SIM_TOKEN); } };
  const verifier = new OwnerVaultMetaAssetVerifier(vault, () => NOW, graph);
  assert.deepEqual(await verifier.regionalIdentitySuggestions({ adAccountId: ACCOUNT }),
    [{ beneficiaryId: ADVERTISER, payerId: ADVERTISER, adSetCount: 2 }]);
  assert.ok(calls.length >= 2);
  for (const call of calls) assert.equal(call.method, "GET");
  const adSets = calls.find(call => call.url.pathname.endsWith(`/act_${ACCOUNT}/adsets`))!;
  assert.equal(adSets.url.searchParams.get("fields"), "regional_regulated_categories,regional_regulation_identities");
  assert.equal(adSets.url.searchParams.has("access_token"), false);
});

test("REGIONAL-ID 8: contracts, read-back and the Malaysia location check", () => {
  const code = (value: string) => (error: unknown) => (error as { code?: string }).code === value;
  const adSet: JsonObject = { name: "S", campaign_id: "1", start_time: "2026-11-01T01:00:00.000Z", end_time: "2026-11-07T12:00:00.000Z",
    targeting: { geo_locations: { custom_locations: [{ latitude: 3.139, longitude: 101.6869, radius: 40, distance_unit: "kilometer" }] },
      age_min: 25, age_max: 55, publisher_platforms: ["facebook"], facebook_positions: ["feed"], device_platforms: ["mobile"],
      targeting_automation: { advantage_audience: 0 } },
    optimization_goal: "OFFSITE_CONVERSIONS", billing_event: "IMPRESSIONS",
    promoted_object: { pixel_id: "1001", custom_event_type: "LEAD" }, status: "PAUSED",
    regional_regulated_categories: MY_CATEGORIES,
    regional_regulation_identities: { universal_beneficiary: ADVERTISER, universal_payer: PAYER } };
  assert.doesNotThrow(() => assertAdSetCreatePayload(adSet));
  const { regional_regulated_categories: _c, regional_regulation_identities: _i, ...without } = adSet;
  // 04ab370 sent exactly this (no regional fields); the contract still allows it for non-U4b callers, U4b never builds it.
  assert.doesNotThrow(() => assertAdSetCreatePayload(without));
  assert.throws(() => assertAdSetCreatePayload({ ...without, regional_regulated_categories: MY_CATEGORIES }), code("ADSET_REGIONAL_REGULATION_INVALID"));
  assert.throws(() => assertAdSetCreatePayload({ ...without, regional_regulation_identities: adSet.regional_regulation_identities! }),
    code("ADSET_REGIONAL_REGULATION_INVALID"));
  for (const categories of [["TAIWAN_UNIVERSAL"], ["MALAYSIA_UNIVERSAL"], ["VOLUNTARY_VERIFICATION", "MALAYSIA_UNIVERSAL"]]) {
    assert.throws(() => assertAdSetCreatePayload({ ...adSet, regional_regulated_categories: categories }), code("ADSET_REGIONAL_REGULATION_INVALID"));
  }
  for (const identities of [{ universal_beneficiary: "GEO LEE BOON", universal_payer: PAYER },
    { universal_beneficiary: ADVERTISER }, { universal_beneficiary: ADVERTISER, universal_payer: PAYER, taiwan_universal_payer: PAYER }]) {
    assert.throws(() => assertAdSetCreatePayload({ ...adSet, regional_regulation_identities: identities }), code("ADSET_REGIONAL_REGULATION_INVALID"));
  }

  // Read-back: VERIFIED only when Meta shows the same categories and identities.
  const observed: JsonObject = { ...adSet, id: "9", account_id: ACCOUNT, effective_status: "PAUSED" };
  assert.equal(adSetConfigurationMatches(adSet, observed), true);
  assert.equal(adSetConfigurationMatches(adSet, { ...observed, regional_regulation_identities: { universal_beneficiary: ADVERTISER,
    universal_payer: ADVERTISER } }), false);
  assert.equal(adSetConfigurationMatches(adSet, { ...observed, regional_regulated_categories: ["MALAYSIA_UNIVERSAL"] }), false);
  const { regional_regulation_identities: _missing, ...noIdentities } = observed;
  assert.equal(adSetConfigurationMatches(adSet, noIdentities), false);

  // Location check: Malaysian cities pass; clearly foreign locations are blocked.
  for (const [latitude, longitude] of [[3.139, 101.6869], [5.4141, 100.3288], [1.4927, 103.7414], [5.9804, 116.0735], [1.5535, 110.3593]] as const) {
    assert.equal(u4bLocationInMalaysia({ latitude, longitude }), true, `${latitude},${longitude}`);
  }
  for (const [latitude, longitude] of [[25.033, 121.5654], [-33.8688, 151.2093], [13.7563, 100.5018], [-6.2088, 106.8456]] as const) {
    assert.equal(u4bLocationInMalaysia({ latitude, longitude }), false, `${latitude},${longitude}`);
  }
});

test("READBACK-TARGETING 9: an Ad Set that Meta reads back in its own shape is VERIFIED; a changed sent value is not", async () => {
  const f = await fixture();
  try {
    f.sim.adSetReadBack = metaShapedAdSet;
    for (const language of ["zh", "en"] as const) {
      for (const action of ["CAMPAIGN_CREATE", "ADSET_CREATE", "AD_CREATE"] as const) {
        assert.equal((await stageAndRun(f, language, action)).executionState, "VERIFIED", `${language} ${action}`);
      }
    }
    assert.equal(f.sim.posts.length, 6);
  } finally { await closeFixture(f); }
  // Meta moved the location: the Ad Set exists but is UNVERIFIED and the Ad cannot be staged.
  const moved = await fixture();
  try {
    moved.sim.adSetReadBack = sent => {
      const shaped = metaShapedAdSet(sent) as Record<string, any>;
      shaped.targeting.geo_locations.custom_locations[0].latitude = "3.139";
      return shaped;
    };
    assert.equal((await stageAndRun(moved, "zh", "CAMPAIGN_CREATE")).executionState, "VERIFIED");
    const result = await stageAndRun(moved, "zh", "ADSET_CREATE");
    assert.equal(result.executionState, "UNVERIFIED");
    assert.equal(result.readBackResult, "MISMATCH");
    await assert.rejects(moved.staging.stage({ draftSetId: moved.set.draftSetId, language: "zh", action: "AD_CREATE",
      confirmation: `STAGE U4B PAUSED AD_CREATE ${moved.set.draftSetId} ZH` }), rejectedWith("U4B_VERIFIED_ADSET_REQUIRED"));
  } finally { await closeFixture(moved); }
});

test("READBACK-TARGETING 10: Meta-added keys pass; every sent value, the age range and the strict fields still bind", () => {
  const sent: JsonObject = { name: "S", campaign_id: "52583414699009", start_time: "2026-11-11T09:00:00+08:00",
    end_time: "2026-11-17T20:00:00+08:00",
    targeting: { geo_locations: { custom_locations: [{ latitude: 1.4927, longitude: 103.7414, radius: 10, distance_unit: "kilometer" }] },
      age_min: 25, age_max: 50, custom_audiences: [{ id: "2001" }], excluded_custom_audiences: [{ id: "2002" }],
      publisher_platforms: ["facebook", "instagram"], facebook_positions: ["feed"], device_platforms: ["mobile", "desktop"],
      targeting_automation: { advantage_audience: 0 } },
    optimization_goal: "OFFSITE_CONVERSIONS", billing_event: "IMPRESSIONS",
    // Same as the Owner's manual LEAD Ad Sets (test EN clean2 / TEST 素材 勿投放).
    promoted_object: { pixel_id: "949621548090508", custom_event_type: "LEAD" }, status: "PAUSED",
    regional_regulated_categories: MY_CATEGORIES,
    regional_regulation_identities: { universal_beneficiary: ADVERTISER, universal_payer: PAYER } };
  const read = (change?: (value: Record<string, any>) => void): JsonObject => {
    const value = { ...metaShapedAdSet(sent), id: "9", account_id: `act_${ACCOUNT}`, effective_status: "PAUSED" } as Record<string, any>;
    change?.(value);
    return value as JsonObject;
  };
  // Meta's shape: age_max 65 with the real range [25, 50] in age_range, added keys, string coordinates, +0800 times,
  // promoted_object.smart_pse_enabled false and destination_type UNDEFINED (not sent, not compared).
  assert.equal(read().targeting && (read().targeting as Record<string, unknown>).age_max, 65);
  assert.equal(read().start_time, "2026-11-11T09:00:00+0800");
  assert.equal(read().destination_type, "UNDEFINED");
  assert.deepEqual(read().promoted_object, { pixel_id: "949621548090508", custom_event_type: "LEAD", smart_pse_enabled: false });
  assert.equal(adSetConfigurationMatches(sent, read()), true);
  // Without age_range, age_min / age_max are compared directly.
  assert.equal(adSetConfigurationMatches(sent, read(value => { delete value.targeting.age_range; value.targeting.age_max = 50; })), true);
  assert.equal(adSetConfigurationMatches(sent, read(value => { delete value.targeting.age_range; })), false);

  const drifts: Array<[string, (value: Record<string, any>) => void]> = [
    ["age range", value => { value.targeting.age_range = [25, 55]; }],
    ["location latitude", value => { value.targeting.geo_locations.custom_locations[0].latitude = 3.139; }],
    ["location radius", value => { value.targeting.geo_locations.custom_locations[0].radius = 40; }],
    ["extra location", value => { value.targeting.geo_locations.custom_locations.push({ latitude: 3.139, longitude: 101.6869,
      radius: 10, distance_unit: "kilometer" }); }],
    ["country added to geo", value => { value.targeting.geo_locations.countries = ["MY"]; }],
    ["advantage audience on", value => { value.targeting.targeting_automation.advantage_audience = 1; }],
    ["placement added", value => { value.targeting.facebook_positions = ["feed", "marketplace"]; }],
    ["platform removed", value => { value.targeting.publisher_platforms = ["facebook"]; }],
    ["audience changed", value => { value.targeting.custom_audiences = [{ id: "2999", name: "Other" }]; }],
    ["excluded audience dropped", value => { delete value.targeting.excluded_custom_audiences; }],
    ["status ACTIVE", value => { value.status = "ACTIVE"; }],
    ["budget on the CBO Ad Set", value => { value.daily_budget = "1000"; }],
    ["bid amount added", value => { value.bid_amount = 100; }],
    ["campaign changed", value => { value.campaign_id = "52583318497209"; }],
    ["pixel changed", value => { value.promoted_object = { pixel_id: "1001", custom_event_type: "LEAD" }; }],
    ["promoted object extra key", value => { value.promoted_object = { ...value.promoted_object, custom_conversion_id: "5" }; }],
    ["smart PSE switched on", value => { value.promoted_object.smart_pse_enabled = true; }],
    ["smart PSE not a boolean", value => { value.promoted_object.smart_pse_enabled = "false"; }],
    ["pixel missing beside smart PSE", value => { value.promoted_object = { custom_event_type: "LEAD", smart_pse_enabled: false }; }],
    ["optimization goal", value => { value.optimization_goal = "LINK_CLICKS"; }],
    ["billing event", value => { value.billing_event = "LINK_CLICKS"; }],
    ["start time", value => { value.start_time = "2026-11-11T10:00:00+0800"; }],
    ["payer", value => { value.regional_regulation_identities = { universal_beneficiary: ADVERTISER, universal_payer: ADVERTISER }; }],
    ["categories", value => { value.regional_regulated_categories = ["MALAYSIA_UNIVERSAL"]; }],
    ["targeting missing", value => { delete value.targeting; }],
  ];
  for (const [label, change] of drifts) assert.equal(adSetConfigurationMatches(sent, read(change)), false, label);

  // The targeting comparison itself never accepts a missing or non-object read-back.
  assert.equal(adSetTargetingMatches(sent.targeting!, undefined), false);
  assert.equal(adSetTargetingMatches(sent.targeting!, []), false);
});

test("READBACK-REAL 11: the Owner's real LEAD Ad Set GET passes the comparison; only smart_pse_enabled false is tolerated", () => {
  // What we would send for the Owner's own Ad Set "test EN clean2". That GET did not ask for name / status / campaign_id,
  // so those (and account_id) are added to both sides as test scaffolding.
  const scaffold = { name: "test EN clean2", status: "PAUSED", campaign_id: "52579851499001" };
  const sent: JsonObject = { ...scaffold,
    targeting: { age_min: 25, age_max: 50,
      geo_locations: { cities: [{ key: "1573608", radius: 40, distance_unit: "kilometer" }, { key: "1575180", radius: 41, distance_unit: "kilometer" }] },
      targeting_automation: { advantage_audience: 1 } },
    promoted_object: { pixel_id: "949621548090508", custom_event_type: "LEAD" },
    optimization_goal: "OFFSITE_CONVERSIONS", billing_event: "IMPRESSIONS", start_time: "2026-11-01T15:27:02+08:00",
    regional_regulated_categories: MY_CATEGORIES,
    regional_regulation_identities: { universal_beneficiary: "4317109551873585", universal_payer: "4317109551873585" } };
  const observed = (change?: (value: Record<string, any>) => void): JsonObject => {
    const value = { ...structuredClone(OWNER_LEAD_ADSET_GET) as Record<string, any>, ...scaffold, account_id: "act_1572457260537667" };
    change?.(value);
    return value as JsonObject;
  };
  assert.equal(adSetConfigurationMatches(sent, observed()), true);
  // The second Owner Ad Set (TEST 素材 勿投放) also returns four placement lists; when sent, they must match exactly.
  const placements = { publisher_platforms: ["facebook", "instagram"],
    facebook_positions: ["feed", "story", "biz_disco_feed", "facebook_reels", "profile_feed", "notification"],
    instagram_positions: ["stream", "story", "reels", "explore_home", "profile_feed"], device_platforms: ["mobile", "desktop"] };
  const sentPlaced: JsonObject = { ...sent, targeting: { ...(sent.targeting as JsonObject), ...placements } };
  assert.equal(adSetConfigurationMatches(sentPlaced, observed(value => { Object.assign(value.targeting, placements); })), true);
  assert.equal(adSetConfigurationMatches(sentPlaced, observed(value => { Object.assign(value.targeting, placements);
    value.targeting.facebook_positions = placements.facebook_positions.slice(1); })), false);
  // Meta also adds individual_setting, genders [0] and other locales on some Ad Sets: not drift.
  assert.equal(adSetConfigurationMatches(sent, observed(value => { value.targeting.targeting_automation.individual_setting = { geo: 1 };
    value.targeting.genders = [0]; value.targeting.locales = [6, 24]; })), true);
  // "+0800" without a colon is the same instant as "+08:00"; a different instant is not.
  assert.equal(adSetConfigurationMatches(sent, observed(value => { value.start_time = "2026-11-01T15:27:03+0800"; })), false);

  // d5c7c5f compared promoted_object exactly, so this real read-back was a MISMATCH. Only smart_pse_enabled:false is
  // tolerated, and only when we did not send it.
  assert.equal(adSetPromotedObjectMatches(sent.promoted_object!, OWNER_LEAD_ADSET_GET.promoted_object), true);
  assert.equal(adSetPromotedObjectMatches(sent.promoted_object!, { pixel_id: "949621548090508", custom_event_type: "LEAD" }), true);
  const promotedDrifts: Array<[string, JsonObject | undefined]> = [
    ["smart PSE on", { pixel_id: "949621548090508", custom_event_type: "LEAD", smart_pse_enabled: true }],
    ["other pixel", { pixel_id: "1001", custom_event_type: "LEAD", smart_pse_enabled: false }],
    ["other event", { pixel_id: "949621548090508", custom_event_type: "PURCHASE", smart_pse_enabled: false }],
    ["extra key besides smart PSE", { pixel_id: "949621548090508", custom_event_type: "LEAD", smart_pse_enabled: false, page_id: "109122765795978" }],
    ["missing", undefined],
  ];
  for (const [label, value] of promotedDrifts) assert.equal(adSetPromotedObjectMatches(sent.promoted_object!, value), false, label);
  // If we ever send smart_pse_enabled ourselves, it is compared exactly like any sent key.
  assert.equal(adSetPromotedObjectMatches({ pixel_id: "1", custom_event_type: "LEAD", smart_pse_enabled: true },
    { pixel_id: "1", custom_event_type: "LEAD", smart_pse_enabled: false }), false);

  // destination_type: not sent, so Meta's UNDEFINED is not compared; a sent value would still be compared exactly.
  assert.equal("destination_type" in sent, false);
  assert.equal(adSetConfigurationMatches({ ...sent, destination_type: "WEBSITE" }, observed()), false);
  // The other rules still hold on the real shape.
  assert.equal(adSetConfigurationMatches(sent, observed(value => { value.targeting.geo_locations.countries = ["MY"]; })), false);
  assert.equal(adSetConfigurationMatches(sent, observed(value => { value.targeting.geo_locations.cities[1].radius = 50; })), false);
  assert.equal(adSetConfigurationMatches(sent, observed(value => { value.targeting.age_range = [25, 65]; })), false);
  assert.equal(adSetConfigurationMatches(sent, observed(value => { value.targeting.targeting_automation.advantage_audience = 0; })), false);
});

/**
 * READBACK-RETRY: the Owner's read-only GET of the ZH Ad Set 52583466206209 (0d149c5, Revision 3, draft 7294e61e,
 * 2026-11-09), exactly as returned. Meta created it; the system's immediate read-back said UNVERIFIED; this later GET
 * matches what we sent.
 */
const ROUND3_ADSET_GET = {
  name: "20261109_Kuala Lumpur_ZH_WEBSITE_AdSet",
  status: "PAUSED",
  effective_status: "PAUSED",
  campaign_id: "52583465712809",
  targeting: {
    age_max: 55,
    age_min: 25,
    geo_locations: {
      custom_locations: [
        { distance_unit: "kilometer", latitude: 3.139, longitude: 101.6869, radius: 40, primary_city_id: 1573608, region_id: 2549, country: "MY" },
      ],
      location_types: ["frequently_in", "home", "recent"],
    },
    targeting_automation: { advantage_audience: 0 },
    publisher_platforms: ["facebook", "instagram"],
    facebook_positions: ["feed"],
    device_platforms: ["mobile", "desktop"],
  },
  promoted_object: { pixel_id: "949621548090508", custom_event_type: "LEAD", smart_pse_enabled: false },
  optimization_goal: "OFFSITE_CONVERSIONS",
  billing_event: "IMPRESSIONS",
  destination_type: "UNDEFINED",
  start_time: "2026-11-12T09:00:00+0800",
  end_time: "2026-11-19T20:00:00+0800",
  regional_regulated_categories: ["MALAYSIA_UNIVERSAL", "VOLUNTARY_VERIFICATION"],
  regional_regulation_identities: { universal_beneficiary: "4317109551873585", universal_payer: "4317109551873585" },
  id: "52583466206209",
};

test("READBACK-RETRY 12: a first read-back effective_status outside the non-delivering list -> GET again -> VERIFIED", async () => {
  const f = await fixture();
  try {
    assert.equal((await stageAndRun(f, "zh", "CAMPAIGN_CREATE")).executionState, "VERIFIED");
    f.sim.adSetReadBack = metaShapedAdSet;
    // EFFECTIVE-STATUS: IN_PROCESS / PENDING_REVIEW pass on the first GET now (test 20); WITH_ISSUES does not.
    f.sim.adSetGetOverride = (full, getNumber) => { if (getNumber === 1) full.effective_status = "WITH_ISSUES"; };
    const result = await stageAndRun(f, "zh", "ADSET_CREATE");
    assert.equal(result.executionState, "VERIFIED");
    assert.equal(f.sim.posts.filter(post => post.path.endsWith("/adsets")).length, 1);
    assert.equal(f.sim.gets.filter(get => get.action === "ADSET_CREATE").length, 2);
    assert.deepEqual(f.sim.sleeps, [META_READBACK_RETRY_DELAYS_MS[0]]);
    assert.deepEqual(f.sim.logs, ["META_READBACK_MISMATCH ACTION=ADSET_CREATE ATTEMPT=1/4 FIELDS=effective_status"]);
    // The Ad can be staged next, as on a first-time VERIFIED.
    assert.equal((await stageAndRun(f, "zh", "AD_CREATE")).executionState, "VERIFIED");
    assert.equal(f.sim.posts.length, 3);
  } finally { await closeFixture(f); }
});

test("READBACK-RETRY 13: regional fields not filled in yet on the first two read-backs -> VERIFIED on the third; status ACTIVE never passes", async () => {
  const f = await fixture();
  try {
    assert.equal((await stageAndRun(f, "zh", "CAMPAIGN_CREATE")).executionState, "VERIFIED");
    f.sim.adSetReadBack = metaShapedAdSet;
    f.sim.adSetGetOverride = (full, getNumber) => {
      if (getNumber <= 2) { delete full.regional_regulated_categories; delete full.regional_regulation_identities; }
    };
    assert.equal((await stageAndRun(f, "zh", "ADSET_CREATE")).executionState, "VERIFIED");
    assert.equal(f.sim.posts.filter(post => post.path.endsWith("/adsets")).length, 1);
    assert.equal(f.sim.gets.filter(get => get.action === "ADSET_CREATE").length, 3);
    assert.deepEqual(f.sim.sleeps, META_READBACK_RETRY_DELAYS_MS.slice(0, 2));
    assert.deepEqual(f.sim.logs, [1, 2].map(attempt =>
      `META_READBACK_MISMATCH ACTION=ADSET_CREATE ATTEMPT=${attempt}/4 FIELDS=regional_regulated_categories,regional_regulation_identities`));
    // No identity, coordinate or other value ever reaches the log.
    for (const line of f.sim.logs) assert.doesNotMatch(line, /\d{6,}|3\.139|101\.6869|LEAD/);
  } finally { await closeFixture(f); }

  // An Ad Set read back ACTIVE stays UNVERIFIED after every retry: one POST, four GETs, no Ad.
  const active = await fixture();
  try {
    assert.equal((await stageAndRun(active, "zh", "CAMPAIGN_CREATE")).executionState, "VERIFIED");
    active.sim.adSetGetOverride = full => { full.status = "ACTIVE"; full.effective_status = "ACTIVE"; };
    const result = await stageAndRun(active, "zh", "ADSET_CREATE");
    assert.equal(result.executionState, "UNVERIFIED");
    assert.equal(active.sim.posts.filter(post => post.path.endsWith("/adsets")).length, 1);
    assert.equal(active.sim.gets.filter(get => get.action === "ADSET_CREATE").length, 4);
    assert.equal(active.sim.logs.at(-1), "META_READBACK_MISMATCH ACTION=ADSET_CREATE ATTEMPT=4/4 FIELDS=status,effective_status");
    await assert.rejects(active.staging.stage({ draftSetId: active.set.draftSetId, language: "zh", action: "AD_CREATE",
      confirmation: `STAGE U4B PAUSED AD_CREATE ${active.set.draftSetId} ZH` }), rejectedWith("U4B_VERIFIED_ADSET_REQUIRED"));
  } finally { await closeFixture(active); }

  // A failed extra GET is handled like a failed first read-back: UNCERTAIN, never VERIFIED, no second POST.
  const lost = await fixture();
  try {
    assert.equal((await stageAndRun(lost, "zh", "CAMPAIGN_CREATE")).executionState, "VERIFIED");
    lost.sim.adSetGetOverride = (full, getNumber) => {
      if (getNumber === 1) { delete full.regional_regulated_categories; delete full.regional_regulation_identities; }
      else throw new Error("simulated network loss");
    };
    const result = await stageAndRun(lost, "zh", "ADSET_CREATE");
    assert.equal(result.executionState, "UNCERTAIN");
    assert.equal(lost.sim.posts.filter(post => post.path.endsWith("/adsets")).length, 1);
  } finally { await closeFixture(lost); }
});

test("READBACK-RETRY 14: the real round-3 GET of 52583466206209 matches what 0d149c5 sends; changed values never do", () => {
  // What 0d149c5 sends for this draft: CBO (no budget / bid), all genders (no genders), no audiences, no destination_type.
  const sent: JsonObject = { name: "20261109_Kuala Lumpur_ZH_WEBSITE_AdSet", campaign_id: "52583465712809",
    start_time: "2026-11-12T09:00:00+08:00", end_time: "2026-11-19T20:00:00+08:00",
    targeting: { geo_locations: { custom_locations: [{ latitude: 3.139, longitude: 101.6869, radius: 40, distance_unit: "kilometer" }] },
      age_min: 25, age_max: 55, publisher_platforms: ["facebook", "instagram"], facebook_positions: ["feed"],
      device_platforms: ["mobile", "desktop"], targeting_automation: { advantage_audience: 0 } },
    optimization_goal: "OFFSITE_CONVERSIONS", billing_event: "IMPRESSIONS",
    promoted_object: { pixel_id: "949621548090508", custom_event_type: "LEAD" },
    regional_regulated_categories: MY_CATEGORIES,
    regional_regulation_identities: { universal_beneficiary: "4317109551873585", universal_payer: "4317109551873585" },
    status: "PAUSED" };
  // The system's GET asks only for the sent fields plus id / account_id / effective_status / campaign_id / status.
  const observed = (change?: (value: Record<string, any>) => void): JsonObject => {
    const value = structuredClone(ROUND3_ADSET_GET) as Record<string, any>;
    change?.(value);
    const asked = new Set([...Object.keys(sent), "id", "account_id", "effective_status"]);
    return Object.fromEntries(Object.entries({ ...value, account_id: "1572457260537667" }).filter(([key]) => asked.has(key))) as JsonObject;
  };
  assert.equal(adSetConfigurationMatches(sent, observed()), true);
  assert.deepEqual(adSetConfigurationMismatchFields(sent, observed()), []);
  // As the Owner listed: Meta's own keys in custom_locations, number coordinates, no genders / locales / budget / bid.
  assert.equal(adSetTargetingMatches(sent.targeting!, ROUND3_ADSET_GET.targeting), true);
  for (const key of ["daily_budget", "bid_strategy", "genders", "locales"]) {
    assert.equal(key in ROUND3_ADSET_GET || key in ROUND3_ADSET_GET.targeting, false, key);
  }

  const drifts: Array<[string, string[], (value: Record<string, any>) => void]> = [
    ["latitude", ["targeting"], value => { value.targeting.geo_locations.custom_locations[0].latitude = 3.149; }],
    ["longitude", ["targeting"], value => { value.targeting.geo_locations.custom_locations[0].longitude = 101.7; }],
    ["radius", ["targeting"], value => { value.targeting.geo_locations.custom_locations[0].radius = 41; }],
    ["distance unit", ["targeting"], value => { value.targeting.geo_locations.custom_locations[0].distance_unit = "mile"; }],
    ["payer", ["regional_regulation_identities"], value => { value.regional_regulation_identities.universal_payer = "4317109551873586"; }],
    ["advertiser missing", ["regional_regulation_identities"], value => { delete value.regional_regulation_identities; }],
    ["categories", ["regional_regulated_categories"], value => { value.regional_regulated_categories = ["MALAYSIA_UNIVERSAL"]; }],
    ["status ACTIVE", ["status"], value => { value.status = "ACTIVE"; }],
    ["campaign budget on the Ad Set", ["daily_budget"], value => { value.daily_budget = "1000"; }],
    ["pixel", ["promoted_object"], value => { value.promoted_object.pixel_id = "1001"; }],
    ["start time", ["start_time"], value => { value.start_time = "2026-11-12T10:00:00+0800"; }],
  ];
  for (const [label, fields, change] of drifts) {
    const value = observed(change);
    // daily_budget is not a sent field, so the system's GET would only see it if Meta returned it unasked.
    const seen = label.startsWith("campaign budget") ? { ...value, daily_budget: "1000" } : value;
    assert.equal(adSetConfigurationMatches(sent, seen), false, label);
    assert.deepEqual(adSetConfigurationMismatchFields(sent, seen), fields, label);
  }
});

/** STAGE-DONE / PAGE-CHECK helpers: one settings-page POST or GET, keeping the redirect target. */
async function settingsRequest(f: Fixture, method: "GET" | "POST", values: Record<string, string> = {}, result = "") {
  const lines: string[] = [];
  const handler = metaAdsAccountSettingsHttp({ manager: f.u4b, controlled: f.controlled, publicOrigin: ORIGIN,
    ownerActor: "preview-owner", plans: f.planSource as never, log: line => { lines.push(line); } });
  const payload = Buffer.from(new URLSearchParams(values).toString(), "utf8");
  const request = { method, headers: { origin: ORIGIN }, async *[Symbol.asyncIterator]() { yield payload; } };
  let status = 0, body = "", location = "";
  const response = { writeHead(code: number, headers?: Record<string, string>) { status = code; location = headers?.location ?? ""; return response; },
    end(chunk?: string) { body = String(chunk ?? ""); } };
  const url = new URL(`${ORIGIN}/owner/meta-ads-settings${result ? `?result=${result}` : ""}`);
  // The page builds its own staging adapter on the real clock; a stage POST runs at the fixture's time instead.
  if (values.action === "stage") mock.timers.enable({ apis: ["Date"], now: ++tick });
  try { assert.equal(await handler(request as never, response as never, url), true); } finally { mock.timers.reset(); }
  return { status, body, location, lines };
}
const stageForm = (f: Fixture, language: "zh" | "en", action: "CAMPAIGN_CREATE" | "ADSET_CREATE" | "AD_CREATE") => ({
  action: "stage", draftSetId: f.set.draftSetId, language, stageAction: action,
  confirmation: `STAGE U4B PAUSED ${action} ${f.set.draftSetId} ${language.toUpperCase()}` });
const stageInput = (f: Fixture, language: "zh" | "en", action: "CAMPAIGN_CREATE" | "ADSET_CREATE" | "AD_CREATE") => ({
  draftSetId: f.set.draftSetId, language, action, confirmation: `STAGE U4B PAUSED ${action} ${f.set.draftSetId} ${language.toUpperCase()}` });
async function proposalCount(f: Fixture) { return (await readdir(join(f.controlled.root, "proposals"))).length; }

test("STAGE-DONE 15: staging a finished object again never reports success; each state gets its own Chinese message", async () => {
  const f = await fixture();
  try {
    // Still waiting for approval: staging again returns the same request, as before.
    const first = await f.staging.stage(stageInput(f, "en", "CAMPAIGN_CREATE"));
    assert.equal((await f.staging.stage(stageInput(f, "en", "CAMPAIGN_CREATE"))).proposalId, first.proposalId);

    // VERIFIED: nothing to send again.
    assert.equal((await stageAndRun(f, "zh", "CAMPAIGN_CREATE")).executionState, "VERIFIED");
    await assert.rejects(f.staging.stage(stageInput(f, "zh", "CAMPAIGN_CREATE")), rejectedWith("OWNER_META_WRITE_OBJECT_ALREADY_VERIFIED"));

    // FAILED (Meta created nothing): the same draft cannot be sent again; no write slot, no POST.
    f.sim.forceAdSetRejection = true;
    assert.equal((await stageAndRun(f, "zh", "ADSET_CREATE")).executionState, "FAILED");
    const claimed = (await f.controlled.status()).writesClaimedToday, posts = f.sim.posts.length, proposals = await proposalCount(f);
    await assert.rejects(f.staging.stage(stageInput(f, "zh", "ADSET_CREATE")), rejectedWith("OWNER_META_WRITE_OBJECT_ALREADY_FAILED"));
    const failed = await settingsRequest(f, "POST", stageForm(f, "zh", "ADSET_CREATE"));
    assert.equal(failed.status, 303);
    assert.equal(failed.location, "/owner/meta-ads-settings?result=OWNER_META_WRITE_OBJECT_ALREADY_FAILED");
    assert.doesNotMatch(failed.location, /STAGED/);
    assert.deepEqual(failed.lines, ["[meta-ads-settings] rejected action=stage code=OWNER_META_WRITE_OBJECT_ALREADY_FAILED"]);
    const page = await settingsRequest(f, "GET", {}, "OWNER_META_WRITE_OBJECT_ALREADY_FAILED");
    assert.match(page.body, /此对象上次已失败（Meta 没有建立任何东西），同一份草稿不能再送。请存新 Revision 并重新生成草稿。/);
    assert.match(page.body, /<div class="warn" role="alert">/);
    assert.doesNotMatch(page.body, /Result: OWNER_META_WRITE_OBJECT_ALREADY_FAILED/);
    assert.equal((await f.controlled.status()).writesClaimedToday, claimed);
    assert.equal(f.sim.posts.length, posts);
    assert.equal(await proposalCount(f), proposals);

    for (const [code, text] of [["OWNER_META_WRITE_OBJECT_ALREADY_VERIFIED", /此对象已建立并核实，不需要再送。/],
      ["OWNER_META_WRITE_OBJECT_ALREADY_SENT_UNVERIFIED", /Meta 上可能已经建立。同一份草稿不能再送：请先到 Ads Manager 核对/],
      ["OWNER_META_WRITE_OBJECT_IN_PROGRESS", /此对象已在审批或执行中，不要重送。/]] as const) {
      assert.match((await settingsRequest(f, "GET", {}, code)).body, text, code);
    }
    // An ordinary success code still shows as before.
    assert.match((await settingsRequest(f, "GET", {}, "U4B_OBJECT_STAGED_FOR_SINGLE_USE_APPROVAL")).body,
      /<p class="ok">Result: U4B_OBJECT_STAGED_FOR_SINGLE_USE_APPROVAL<\/p>/);
  } finally { await closeFixture(f); }

  // UNVERIFIED (Meta may have created it): never re-sent from the same draft.
  const unverified = await fixture();
  try {
    assert.equal((await stageAndRun(unverified, "zh", "CAMPAIGN_CREATE")).executionState, "VERIFIED");
    unverified.sim.adSetReadBackIdentities = { universal_beneficiary: ADVERTISER, universal_payer: "910000000000099" };
    assert.equal((await stageAndRun(unverified, "zh", "ADSET_CREATE")).executionState, "UNVERIFIED");
    await assert.rejects(unverified.staging.stage(stageInput(unverified, "zh", "ADSET_CREATE")),
      rejectedWith("OWNER_META_WRITE_OBJECT_ALREADY_SENT_UNVERIFIED"));
    assert.equal(unverified.sim.posts.filter(post => post.path.endsWith("/adsets")).length, 1);
  } finally { await closeFixture(unverified); }

  // Approved and claimed but no result yet (for example a restart mid-execution): not sent again either.
  const running = await fixture();
  try {
    const staged = await running.staging.stage(stageInput(running, "zh", "CAMPAIGN_CREATE"));
    await writeFile(join(running.controlled.root, "proposals", staged.proposalId, "approval.lock.json"), "{}", { flag: "wx" });
    await assert.rejects(running.staging.stage(stageInput(running, "zh", "CAMPAIGN_CREATE")), rejectedWith("OWNER_META_WRITE_OBJECT_IN_PROGRESS"));
    assert.equal(running.sim.posts.length, 0);
  } finally { await closeFixture(running); }
});

test("PAGE-CHECK 16: a Creative page without ADVERTISE blocks the settings save and the Ad stage; a failed GET only warns", async () => {
  const f = await fixture();
  try {
    // Settings: the English Creative's page lacks ADVERTISE -> nothing saved, the page names the field and the fix.
    const before = (await f.u4b.currentSettings()).revision;
    f.pageAccess.missing.add("3002");
    const blocked = await settingsRequest(f, "POST", formValues());
    assert.equal(blocked.status, 422);
    assert.match(blocked.body, /保存失败：U4B_PAGE_ADVERTISE_PERMISSION_REQUIRED/);
    assert.match(blocked.body, /专页「广告」权限（只读 GET me\/accounts）/);
    assert.match(blocked.body, /英文Creative ID：这个 Creative 的专页没有「广告」权限：请在 Business Manager 把专页分给系统用户，并开「广告」权限/);
    assert.match(blocked.body, new RegExp(`Meta 上现在是：<code>${PAGE_ID}</code>`));
    assert.deepEqual(blocked.lines, ["[meta-ads-settings] rejected action=save-settings code=U4B_PAGE_ADVERTISE_PERMISSION_REQUIRED step=PAGE_ADVERTISE fields=creativeEn.id:PAGE_ADVERTISE_MISSING reason=PAGE_ADVERTISE_MISSING"]);
    assert.equal((await f.u4b.currentSettings()).revision, before);
    assert.deepEqual(f.pageAccess.calls.at(-1), ["3001", "3002"]);

    // The GET failing never blocks: saved, with a warning on the page and one Deploy Logs line.
    f.pageAccess.missing.clear(); f.pageAccess.fail = true;
    const warned = await settingsRequest(f, "POST", formValues());
    assert.equal(warned.location, "/owner/meta-ads-settings?result=U4B_ACCOUNT_SETTINGS_SAVED_PAGE_CHECK_UNAVAILABLE");
    assert.deepEqual(warned.lines, ["[meta-ads-settings] page-check unavailable action=save-settings reason=GRAPH_HTTP_400_META_190"]);
    assert.equal((await f.u4b.currentSettings()).revision, before + 1);
    assert.match((await settingsRequest(f, "GET", {}, "U4B_ACCOUNT_SETTINGS_SAVED_PAGE_CHECK_UNAVAILABLE")).body,
      /设定已保存，但 Token 和专页的「广告」权限没检查到（只读 GET 失败）/);
    f.pageAccess.fail = false;
    assert.equal((await settingsRequest(f, "POST", formValues())).location, "/owner/meta-ads-settings?result=U4B_ACCOUNT_SETTINGS_SAVED_VERIFIED");
  } finally { await closeFixture(f); }

  const ad = await fixture();
  try {
    assert.equal((await stageAndRun(ad, "zh", "CAMPAIGN_CREATE")).executionState, "VERIFIED");
    assert.equal((await stageAndRun(ad, "zh", "ADSET_CREATE")).executionState, "VERIFIED");
    // Campaign and Ad Set stages never call the page check; only the Ad does.
    const settingsCalls = ad.pageAccess.calls.length;
    assert.equal(settingsCalls, 1);

    // ZH Creative page lacks ADVERTISE: no request staged, no write slot, no POST.
    ad.pageAccess.missing.add("3001");
    const claimed = (await ad.controlled.status()).writesClaimedToday, posts = ad.sim.posts.length, proposals = await proposalCount(ad);
    await assert.rejects(ad.staging.stage(stageInput(ad, "zh", "AD_CREATE")), rejectedWith("U4B_PAGE_ADVERTISE_PERMISSION_REQUIRED"));
    const blocked = await settingsRequest(ad, "POST", stageForm(ad, "zh", "AD_CREATE"));
    assert.equal(blocked.location, "/owner/meta-ads-settings?result=U4B_PAGE_ADVERTISE_PERMISSION_REQUIRED");
    assert.match((await settingsRequest(ad, "GET", {}, "U4B_PAGE_ADVERTISE_PERMISSION_REQUIRED")).body,
      /请在 Business Manager 把专页分给系统用户，并开「广告」权限。这次没有送出，也没有花写入次数。/);
    assert.deepEqual(ad.pageAccess.calls.slice(settingsCalls), [["3001"], ["3001"]]);
    assert.equal((await ad.controlled.status()).writesClaimedToday, claimed);
    assert.equal(ad.sim.posts.length, posts);
    assert.equal(await proposalCount(ad), proposals);

    // The GET failing: the Ad is still staged, with a warning; the Owner fixed nothing yet but Meta decides.
    ad.pageAccess.missing.clear(); ad.pageAccess.fail = true;
    const warned = await settingsRequest(ad, "POST", stageForm(ad, "zh", "AD_CREATE"));
    assert.equal(warned.location, "/owner/meta-ads-settings?result=U4B_OBJECT_STAGED_PAGE_CHECK_UNAVAILABLE");
    assert.deepEqual(warned.lines, ["[meta-ads-settings] page-check unavailable action=stage reason=GRAPH_HTTP_400_META_190"]);
    assert.equal(await proposalCount(ad), proposals + 1);
    assert.match((await settingsRequest(ad, "GET", {}, "U4B_OBJECT_STAGED_PAGE_CHECK_UNAVAILABLE")).body, /已送审，但 Token 和专页的「广告」权限没检查到/);

    // Permission in place: the same staged request is returned and runs once (3 of 6 writes).
    ad.pageAccess.fail = false;
    assert.equal((await stageAndRun(ad, "zh", "AD_CREATE")).executionState, "VERIFIED");
    assert.equal((await ad.controlled.status()).writesClaimedToday, claimed + 1);
    assert.equal(await proposalCount(ad), proposals + 1);
  } finally { await closeFixture(ad); }
});

test("PAGE-CHECK 17: the live page check only GETs, sends the token as a header, and needs ADVERTISE on the Creative's page", async () => {
  const calls: Array<{ method: string; url: URL; authorization: string | null }> = [];
  let accountsStatus = 200, endlessPages = false;
  const graph: typeof fetch = async (input, init) => {
    const url = new URL(String(input)), method = String(init?.method ?? "GET");
    calls.push({ method, url, authorization: new Headers(init?.headers).get("authorization") });
    if (url.pathname === `/${GRAPH}/3001`) return Response.json({ id: "3001", object_story_spec: { page_id: PAGE_ID, link_data: {} } });
    if (url.pathname === `/${GRAPH}/3002`) return Response.json({ id: "3002", object_story_spec: { page_id: "109122765795979" } });
    if (url.pathname === `/${GRAPH}/3003`) return Response.json({ id: "3003", object_story_spec: {} });
    if (url.pathname === `/${GRAPH}/me/accounts`) {
      if (accountsStatus !== 200) return Response.json({ error: { code: 190, message: "secret detail" } }, { status: accountsStatus });
      const after = url.searchParams.get("after");
      if (endlessPages) return Response.json({ data: [{ id: `9${after ?? 0}`, tasks: ["ADVERTISE"] }],
        paging: { cursors: { after: `${Number(after ?? 0) + 1}` }, next: "https://graph.facebook.com/next" } });
      // Two pages, as Graph returns them: the first has `next`, the last only a cursor.
      if (!after) return Response.json({ data: [{ id: "109122765795979", tasks: ["ANALYZE"] }],
        paging: { cursors: { after: "c1" }, next: "https://graph.facebook.com/next" } });
      return Response.json({ data: [{ id: PAGE_ID, tasks: ["ADVERTISE", "ANALYZE"] }], paging: { cursors: { after: "c2" } } });
    }
    return Response.json({ error: { code: 1 } }, { status: 404 });
  };
  const vault = { binding: { workspaceId: "w", companyId: "c", activeVersionId: "v" },
    async readConfiguration() { return { state: "READ_ONLY" as const, connectionId: "conn", referenceId: "ref", adAccountId: ACCOUNT,
      graphApiVersion: GRAPH, expectedCurrency: "MYR" }; },
    async withToken<T>(_scope: unknown, use: (token: string) => Promise<T>) { return use(SIM_TOKEN); } };
  const verifier = new OwnerVaultMetaAssetVerifier(vault, () => NOW, graph);
  assert.deepEqual(await verifier.pageAdvertiseAccess({ creativeIds: ["3001", "3002"] }), [
    { creativeId: "3001", pageId: PAGE_ID, advertise: true }, { creativeId: "3002", pageId: "109122765795979", advertise: false }]);
  for (const call of calls) {
    assert.equal(call.method, "GET");
    assert.equal(call.authorization, `Bearer ${SIM_TOKEN}`);
    assert.equal(call.url.searchParams.has("access_token"), false);
  }
  const accounts = calls.filter(call => call.url.pathname.endsWith("/me/accounts"));
  assert.equal(accounts.length, 2);
  assert.equal(accounts[0]!.url.searchParams.get("fields"), "id,tasks");
  assert.equal(calls.find(call => call.url.pathname.endsWith("/3001"))!.url.searchParams.get("fields"), "id,object_story_spec");

  // A page that is not in the finished list at all is missing, not unknown.
  calls.length = 0;
  assert.deepEqual(await verifier.pageAdvertiseAccess({ creativeIds: ["3002"] }), [{ creativeId: "3002", pageId: "109122765795979", advertise: false }]);
  // Cannot tell -> throws a fixed code (the manager turns it into a warning); never the Graph message.
  const cannotTell = async (creativeIds: string[], detail: string) => {
    await assert.rejects(verifier.pageAdvertiseAccess({ creativeIds }), (error: unknown) => {
      assert.equal((error as Error).message, "U4B_PAGE_CHECK_GET_FAILED");
      assert.equal((error as { detail?: unknown }).detail, detail);
      assert.doesNotMatch(JSON.stringify(error), /secret detail/);
      return true;
    });
  };
  await cannotTell(["3003"], "CREATIVE_PAGE_ID_MISSING");
  accountsStatus = 400; await cannotTell(["3001"], "GRAPH_HTTP_400_META_190"); accountsStatus = 200;
  endlessPages = true; calls.length = 0;
  await cannotTell(["3002"], "PAGE_LIST_INCOMPLETE");
  assert.equal(calls.filter(call => call.url.pathname.endsWith("/me/accounts")).length, 5);
});

test("TOKEN-SCOPE 18: a Token without the page scopes blocks the save and the Ad stage, before the page list is read", async () => {
  const f = await fixture();
  try {
    // pages_manage_ads not granted: nothing saved; the page names who the Token belongs to and what is missing.
    const before = (await f.u4b.currentSettings()).revision, pageCalls = f.pageAccess.calls.length;
    f.pageAccess.scopes.delete("pages_manage_ads");
    const blocked = await settingsRequest(f, "POST", formValues());
    assert.equal(blocked.status, 422);
    assert.match(blocked.body, /保存失败：U4B_TOKEN_PAGE_SCOPE_REQUIRED/);
    assert.match(blocked.body, /Token 专页权限（只读 GET me\/permissions）/);
    assert.match(blocked.body, /pages_manage_ads：Token 没有这个权限/);
    assert.match(blocked.body, /请重新生成 Token 并勾选 pages_manage_ads/);
    assert.match(blocked.body, /Token 属于：<code>plan-d-test-write（ID 61550000000001）<\/code>/);
    assert.deepEqual(blocked.lines, ["[meta-ads-settings] rejected action=save-settings code=U4B_TOKEN_PAGE_SCOPE_REQUIRED step=TOKEN_SCOPE fields=pages_manage_ads:SCOPE_NOT_GRANTED reason=TOKEN_PAGE_SCOPE_MISSING"]);
    assert.equal((await f.u4b.currentSettings()).revision, before);
    assert.equal(f.pageAccess.calls.length, pageCalls, "me/accounts is not read when a scope is missing");

    // Without pages_show_list me/accounts lists no page: the message is the Token scope, not "assign the page".
    f.pageAccess.scopes = new Set(["pages_read_engagement", "pages_manage_ads"]); f.pageAccess.missing.add("3001");
    const listScope = await settingsRequest(f, "POST", formValues());
    assert.match(listScope.body, /U4B_TOKEN_PAGE_SCOPE_REQUIRED/);
    assert.match(listScope.body, /pages_show_list：Token 没有这个权限/);
    assert.doesNotMatch(listScope.body, /U4B_PAGE_ADVERTISE_PERMISSION_REQUIRED|把专页分给系统用户/);

    // Who the Token belongs to unknown (me GET failed): still blocked, no "Token 属于" line.
    f.pageAccess.identity = null;
    const unknown = await settingsRequest(f, "POST", formValues());
    assert.doesNotMatch(unknown.body, /Token 属于：<code>/);
    assert.match(unknown.body, /<p class="warn">Token 属于：读不到（只读 GET me 失败，或还没有连接 Meta READ）<\/p>/);
    f.pageAccess.identity = { id: "61550000000001", name: "plan-d-test-write" };

    // me/permissions failing never blocks: saved with a warning.
    f.pageAccess.scopeFail = true;
    const warned = await settingsRequest(f, "POST", formValues());
    assert.equal(warned.location, "/owner/meta-ads-settings?result=U4B_ACCOUNT_SETTINGS_SAVED_PAGE_CHECK_UNAVAILABLE");
    assert.deepEqual(warned.lines, ["[meta-ads-settings] page-check unavailable action=save-settings reason=GRAPH_HTTP_400_META_190"]);
    assert.equal((await f.u4b.currentSettings()).revision, before + 1);
  } finally { await closeFixture(f); }

  const ad = await fixture();
  try {
    assert.equal((await stageAndRun(ad, "zh", "CAMPAIGN_CREATE")).executionState, "VERIFIED");
    assert.equal((await stageAndRun(ad, "zh", "ADSET_CREATE")).executionState, "VERIFIED");
    ad.pageAccess.scopes.delete("pages_manage_ads");
    const claimed = (await ad.controlled.status()).writesClaimedToday, posts = ad.sim.posts.length, proposals = await proposalCount(ad);
    await assert.rejects(ad.staging.stage(stageInput(ad, "zh", "AD_CREATE")), rejectedWith("U4B_TOKEN_PAGE_SCOPE_REQUIRED"));
    const blocked = await settingsRequest(ad, "POST", stageForm(ad, "zh", "AD_CREATE"));
    assert.equal(blocked.location, "/owner/meta-ads-settings?result=U4B_TOKEN_PAGE_SCOPE_REQUIRED");
    assert.match((await settingsRequest(ad, "GET", {}, "U4B_TOKEN_PAGE_SCOPE_REQUIRED")).body,
      /请重新生成 Token 并勾选 pages_manage_ads（同时勾选 pages_read_engagement、pages_show_list），再贴回网站。这次没有送出，也没有花写入次数。/);
    assert.equal((await ad.controlled.status()).writesClaimedToday, claimed);
    assert.equal(ad.sim.posts.length, posts);
    assert.equal(await proposalCount(ad), proposals);
    // New Token with the scope: the Ad is staged and runs once.
    ad.pageAccess.scopes.add("pages_manage_ads");
    assert.equal((await stageAndRun(ad, "zh", "AD_CREATE")).executionState, "VERIFIED");
    assert.equal((await ad.controlled.status()).writesClaimedToday, claimed + 1);
  } finally { await closeFixture(ad); }

  // The read-only "check Token" button: who the Token belongs to and each scope; nothing saved.
  const button = await fixture();
  try {
    const before = (await button.u4b.currentSettings()).revision;
    const ok = await settingsRequest(button, "POST", { action: "token-check" });
    assert.equal(ok.status, 200);
    assert.match(ok.body, /<div class="ok" role="status"><p><strong>Token 属于：plan-d-test-write（ID 61550000000001）<\/strong>（只读 GET，没有保存任何东西）/);
    for (const scope of ["pages_show_list", "pages_read_engagement", "pages_manage_ads"]) assert.match(ok.body, new RegExp(`<code>${scope}</code>：有`));
    button.pageAccess.scopes.delete("pages_manage_ads");
    const missing = await settingsRequest(button, "POST", { action: "token-check" });
    assert.match(missing.body, /<code>pages_manage_ads<\/code>：没有/);
    assert.match(missing.body, /<div class="warn" role="status">/);
    assert.match(missing.body, /请重新生成 Token 并勾选 pages_manage_ads/);
    button.pageAccess.scopeFail = true;
    const failed = await settingsRequest(button, "POST", { action: "token-check" });
    assert.equal(failed.location, "/owner/meta-ads-settings?result=U4B_TOKEN_CHECK_GET_FAILED");
    assert.match((await settingsRequest(button, "GET", {}, "U4B_TOKEN_CHECK_GET_FAILED")).body, /读取 Token 身份和权限失败（只读 GET），没有改变任何设定。/);
    assert.equal((await button.u4b.currentSettings()).revision, before);
    assert.equal(button.sim.posts.length, 0);
    // The button is on the page, as its own POST form, and every view says who the Token belongs to.
    const view = (await settingsRequest(button, "GET")).body;
    assert.match(view, /name="action" value="token-check"/);
    assert.match(view, /<p class="ok">Token 属于：plan-d-test-write（ID 61550000000001）（只读 GET me）<\/p>/);
  } finally { await closeFixture(button); }
});

test("TOKEN-SCOPE 19: the live scope check only GETs me/permissions and me with the Token as a header; granted means granted", async () => {
  const calls: Array<{ method: string; url: URL; authorization: string | null }> = [];
  let permissions: unknown = { data: [
    { permission: "ads_management", status: "granted" }, { permission: "pages_show_list", status: "granted" },
    { permission: "pages_read_engagement", status: "granted" }, { permission: "pages_manage_ads", status: "declined" } ] };
  let permissionsStatus = 200, meStatus = 200;
  const graph: typeof fetch = async (input, init) => {
    const url = new URL(String(input)), method = String(init?.method ?? "GET");
    calls.push({ method, url, authorization: new Headers(init?.headers).get("authorization") });
    if (url.pathname === `/${GRAPH}/me/permissions`) {
      return permissionsStatus === 200 ? Response.json(permissions) : Response.json({ error: { code: 190, message: "secret detail" } }, { status: permissionsStatus });
    }
    if (url.pathname === `/${GRAPH}/me`) {
      return meStatus === 200 ? Response.json({ id: "61550000000001", name: "plan-d-test-write" }) : Response.json({ error: { code: 1 } }, { status: meStatus });
    }
    return Response.json({ error: { code: 1 } }, { status: 404 });
  };
  const vault = { binding: { workspaceId: "w", companyId: "c", activeVersionId: "v" },
    async readConfiguration() { return { state: "READ_ONLY" as const, connectionId: "conn", referenceId: "ref", adAccountId: ACCOUNT,
      graphApiVersion: GRAPH, expectedCurrency: "MYR" }; },
    async withToken<T>(_scope: unknown, use: (token: string) => Promise<T>) { return use(SIM_TOKEN); } };
  const verifier = new OwnerVaultMetaAssetVerifier(vault, () => NOW, graph);
  // "declined" is not granted.
  assert.deepEqual(await verifier.tokenPageAccess(), { id: "61550000000001", name: "plan-d-test-write", missingScopes: ["pages_manage_ads"] });
  assert.deepEqual(calls.map(call => call.url.pathname), [`/${GRAPH}/me/permissions`, `/${GRAPH}/me`]);
  assert.equal(calls[0]!.url.searchParams.get("fields"), "permission,status");
  assert.equal(calls[1]!.url.searchParams.get("fields"), "id,name");
  for (const call of calls) {
    assert.equal(call.method, "GET");
    assert.equal(call.authorization, `Bearer ${SIM_TOKEN}`);
    assert.equal(call.url.searchParams.has("access_token"), false);
    assert.equal(call.url.pathname.includes("debug_token"), false);
  }
  // Only ads_management (the round-4 shape suspected): all three page scopes missing.
  permissions = { data: [{ permission: "ads_management", status: "granted" }, { permission: "ads_read", status: "granted" }] };
  assert.deepEqual((await verifier.tokenPageAccess()).missingScopes, ["pages_show_list", "pages_read_engagement", "pages_manage_ads"]);
  // me failing: scopes still checked, owner unknown.
  meStatus = 500;
  assert.deepEqual(await verifier.tokenPageAccess(), { id: null, name: null,
    missingScopes: ["pages_show_list", "pages_read_engagement", "pages_manage_ads"] });
  // me/permissions failing or malformed: a fixed code, never Meta's message.
  for (const [status, body, detail] of [[400, null, "GRAPH_HTTP_400_META_190"], [200, { nodata: true }, "GRAPH_DATA_MISSING"]] as const) {
    permissionsStatus = status; permissions = body;
    await assert.rejects(verifier.tokenPageAccess(), (error: unknown) => {
      assert.equal((error as Error).message, "U4B_TOKEN_CHECK_GET_FAILED");
      assert.equal((error as { detail?: unknown }).detail, detail);
      assert.doesNotMatch(JSON.stringify(error), /secret detail/);
      return true;
    });
  }
});

/**
 * EFFECTIVE-STATUS: the Owner's read-only GET of the ZH Ad 52583761476609 (7926a2d, new Token, Revision 6, 2026-11-10),
 * as reported: PAUSED but still in Meta's review. tracking_specs is what Meta adds by itself (shape as reported; the
 * system's GET does not ask for it). Meta created the Ad; the system said UNVERIFIED (FIELDS=effective_status, 4 times).
 */
const ROUND5_AD_GET = {
  id: "52583761476609",
  name: "20261110_Kuala Lumpur_ZH_WEBSITE_Ad",
  status: "PAUSED",
  effective_status: "PENDING_REVIEW",
  adset_id: "52583761057009",
  campaign_id: "52583760892809",
  creative: { id: "1613465430556150" },
  tracking_specs: [
    { "action.type": ["offsite_conversion"], fb_pixel: ["949621548090508"] },
    { "action.type": ["onsite_conversion"], page: ["109122765795978"] },
    { "action.type": ["link_click"], post: ["0"], "post.wall": ["109122765795978"] },
  ],
};

test("EFFECTIVE-STATUS 20: PENDING_REVIEW / IN_PROCESS read-backs are VERIFIED on the first GET; ACTIVE, WITH_ISSUES or status not PAUSED never", async () => {
  const f = await fixture();
  try {
    // Campaign and Ad Set still processing, Ad in review (the real round-5 GET): one POST and one GET each, no retry.
    f.sim.getOverride = (action, full) => {
      if (action === "CAMPAIGN_CREATE" || action === "ADSET_CREATE") full.effective_status = "IN_PROCESS";
      if (action === "AD_CREATE") {
        Object.assign(full, { status: ROUND5_AD_GET.status, effective_status: ROUND5_AD_GET.effective_status,
          tracking_specs: structuredClone(ROUND5_AD_GET.tracking_specs) });
      }
    };
    for (const action of ["CAMPAIGN_CREATE", "ADSET_CREATE", "AD_CREATE"] as const) {
      const result = await stageAndRun(f, "zh", action);
      assert.equal(result.executionState, "VERIFIED", action);
      assert.equal(f.sim.gets.filter(get => get.action === action).length, 1, action);
    }
    assert.equal(f.sim.posts.length, 3);
    assert.deepEqual(f.sim.sleeps, []);
    assert.deepEqual(f.sim.logs, []);
    // tracking_specs is not asked for, so it never reaches the comparison.
    assert.equal(f.sim.gets.some(get => get.fields.includes("tracking_specs")), false);
  } finally { await closeFixture(f); }

  // Delivering or unknown states never pass, at any level: one POST, four GETs, UNVERIFIED, field named in the log.
  const cases: Array<[string, "CAMPAIGN_CREATE" | "ADSET_CREATE" | "AD_CREATE", (full: Record<string, any>) => void, string]> = [
    ["Ad ACTIVE", "AD_CREATE", full => { full.effective_status = "ACTIVE"; }, "effective_status"],
    ["Ad status ACTIVE while in review", "AD_CREATE", full => { full.status = "ACTIVE"; full.effective_status = "PENDING_REVIEW"; }, "status,configuration"],
    ["Ad Set ACTIVE", "ADSET_CREATE", full => { full.effective_status = "ACTIVE"; }, "effective_status"],
    ["Campaign WITH_ISSUES", "CAMPAIGN_CREATE", full => { full.effective_status = "WITH_ISSUES"; }, "effective_status"],
    ["Campaign effective_status missing", "CAMPAIGN_CREATE", full => { delete full.effective_status; }, "effective_status"],
    // Owner 2026-11-10: not delivering, but the Owner must see these as UNVERIFIED.
    ["Ad DISAPPROVED", "AD_CREATE", full => { full.effective_status = "DISAPPROVED"; }, "effective_status"],
    ["Ad Set PENDING_BILLING_INFO", "ADSET_CREATE", full => { full.effective_status = "PENDING_BILLING_INFO"; }, "effective_status"],
  ];
  for (const [label, target, change, field] of cases) {
    const run = await fixture();
    try {
      run.sim.getOverride = (action, full) => { if (action === target) change(full); };
      let result;
      for (const action of ["CAMPAIGN_CREATE", "ADSET_CREATE", "AD_CREATE"] as const) {
        result = await stageAndRun(run, "zh", action);
        if (action === target) break;
        assert.equal(result.executionState, "VERIFIED", `${label}: ${action}`);
      }
      assert.equal(result!.executionState, "UNVERIFIED", label);
      assert.equal(run.sim.gets.filter(get => get.action === target).length, 4, label);
      assert.equal(run.sim.posts.length, ["CAMPAIGN_CREATE", "ADSET_CREATE", "AD_CREATE"].indexOf(target) + 1, label);
      assert.equal(run.sim.logs.at(-1), `META_READBACK_MISMATCH ACTION=${target} ATTEMPT=4/4 FIELDS=${field}`, label);
    } finally { await closeFixture(run); }
  }
});

test("EFFECTIVE-STATUS 21: the list is exactly the Owner's six; ACTIVE, DISAPPROVED and PENDING_BILLING_INFO never pass", () => {
  assert.deepEqual([...META_NON_DELIVERING_EFFECTIVE_STATUSES], ["PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED", "PENDING_REVIEW",
    "IN_PROCESS", "PREAPPROVED"]);
  assert.equal(Object.isFrozen(META_NON_DELIVERING_EFFECTIVE_STATUSES), true);
  for (const value of META_NON_DELIVERING_EFFECTIVE_STATUSES) assert.equal(metaEffectiveStatusNonDelivering(value), true, value);
  for (const value of ["ACTIVE", "WITH_ISSUES", "DISAPPROVED", "PENDING_BILLING_INFO", "DELETED", "ARCHIVED", "active", "paused", "PENDING_REVIEW ", " PAUSED", "",
    null, undefined, 1, ["PAUSED"], { value: "PAUSED" }]) {
    assert.equal(metaEffectiveStatusNonDelivering(value), false, String(value));
  }
  assert.equal(metaEffectiveStatusNonDelivering(ROUND5_AD_GET.effective_status), true);
});
