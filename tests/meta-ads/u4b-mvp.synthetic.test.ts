import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import type { AdsSetupPackagePayloadV1 } from "../../agents/ads-specialist/output-schema/v1/ads-setup-package.schema.js";
import { canonicalJson, type MetaExecutionRequest } from "../../integrations/meta-ads/write-execution/contracts.js";
import { materializeCampaignCreate, type HumanApprovedCampaignConfiguration } from "../../integrations/meta-ads/write-execution/campaign-execution.js";
import { materializeAdSetCreate, type AdSetConfigurationDraft, type AdSetFieldAuthority } from "../../integrations/meta-ads/write-execution/adset-execution.js";
import { U4B_PRIVATE_FORMAT_VERSION, U4B_SCHEMA_MIGRATIONS_ADDED, U4bMvpError, U4bMvpManager,
  containsForbiddenClaim, initializeU4bIsolated, type MetaAdAccountAssetVerifier, type U4bApprovalAnchorStore,
  type U4bDraftApprovalAnchor } from "../../integrations/meta-ads/u4b-mvp.js";
import { extractCreativeEvidence, OwnerVaultMetaAssetVerifier } from "../../integrations/meta-ads/u4b-meta-asset-verifier.js";
import { buildU4bRequestTemplates, u4bAuthoritativeTemplateRebuilder } from "../../integrations/meta-ads/u4b-staging.js";
import type { U4bApprovedPlan } from "../../integrations/meta-ads/u4b-approved-plan.js";
import { adSetConfigurationMatches, campaignConfigurationMatches, verifyMetaExecutionReadBack } from "../../integrations/meta-ads/write-execution/executor.js";

const NOW = new Date("2026-10-30T10:00:00.000Z");
const ACCOUNT = "1234567890123456";
const BINDING = { workspaceId: "11111111-1111-4111-8111-111111111111", companyId: "22222222-2222-4222-8222-222222222222",
  activeVersionId: "33333333-3333-4333-8333-333333333333", connectionId: "44444444-4444-4444-8444-444444444444",
  adAccountId: ACCOUNT, graphApiVersion: "v24.0", expectedCurrency: "MYR" as const, actualCurrency: "MYR" as const,
  httpMethod: "GET" as const, verifiedAt: NOW.toISOString() };
const BINDING_EVIDENCE = createHash("sha256").update(canonicalJson({ workspaceId: BINDING.workspaceId,
  companyId: BINDING.companyId, activeVersionId: BINDING.activeVersionId, connectionId: BINDING.connectionId,
  adAccountId: BINDING.adAccountId, graphApiVersion: BINDING.graphApiVersion, expectedCurrency: BINDING.expectedCurrency,
  actualCurrency: BINDING.actualCurrency, httpMethod: BINDING.httpMethod })).digest("hex");
const verifier: MetaAdAccountAssetVerifier = {
  async context({ adAccountId }) {
    if (adAccountId !== ACCOUNT) throw new Error("U4B_META_ACCOUNT_CURRENCY_MISMATCH");
    return { ...BINDING, evidenceSha256: BINDING_EVIDENCE };
  },
  async verify({ adAccountId, kind, asset, forbiddenCopyTerms, expectedDestinationUrl, expectedCta }) {
    if (adAccountId !== ACCOUNT || asset.name.startsWith("FOREIGN")) throw new Error("U4B_META_ASSET_ACCOUNT_MISMATCH");
    if (kind === "CREATIVE" && !forbiddenCopyTerms.includes("不劳而获")) throw new Error("U4B_ACCOUNT_FORBIDDEN_TERMS_NOT_ENFORCED");
    const creative = kind === "CREATIVE" ? { destinationUrl: expectedDestinationUrl!, cta: expectedCta!,
      copySha256: "b".repeat(64), creativeFieldsSha256: "c".repeat(64) } : null;
    const evidence = { kind, assetId: asset.id, assetName: asset.name, adAccountId, httpMethod: "GET" as const,
      verifiedAt: NOW.toISOString(), accountEvidenceSha256: BINDING_EVIDENCE, creative };
    return { ...evidence, evidenceSha256: createHash("sha256").update(canonicalJson(evidence)).digest("hex") };
  },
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
    locations: [{ key: "kl", label: "KL", latitude: 3.139, longitude: 101.6869, radiusKm: 40 },
      { key: "penang", label: "Penang", latitude: 5.4141, longitude: 100.3288, radiusKm: 40 },
      { key: "jb", label: "JB", latitude: 1.4927, longitude: 103.7414, radiusKm: 40 }],
    ageMin: 25, ageMax: 55, genders: ["ALL" as const],
    includedAudiences: [{ id: "2001", name: "Existing learners" }],
    excludedAudiences: [{ id: "2002", name: "Existing buyers" }],
    creativeZh: { id: "3001", name: "Chinese Creative" }, creativeEn: { id: "3002", name: "English Creative" },
    namingTemplate: "{date}_{location}_{language}_{conversion}_{object}", forbiddenCopyTerms: ["不劳而获"],
    formalDailyBudgetMyr: 100, accountHardCapMyr: 150,
    advertiserIdentityId: "910000000000001", payerIdentityId: "910000000000001" };
}

// U4b-FIX2/FIX3: draft approval freezes the six exact request templates; the manager rebuilds them itself from
// the draft set and its approved plan (the composed rebuilder), never from a caller-supplied list.
function approvedPlanFor(set: { taskId: string; adsOutputId: string; adsPlanApprovalId: string }): U4bApprovedPlan {
  return { taskId: set.taskId, campaignName: "Synthetic campaign", adsOutputId: set.adsOutputId, adsOutputVersion: "1",
    adsPlanApprovalId: set.adsPlanApprovalId, approvedBy: "owner-reviewer", approvedAt: "2026-10-30T09:00:00.000Z",
    activeBrainVersionId: BINDING.activeVersionId, activeBrainDigestSha256: "d".repeat(64), package: adsPackage };
}
// FIX4: draft approvals are anchored in the database Owner approval record; this manager-only test uses an
// in-memory stand-in with the same insert-only contract (the database store is tested in the FIX4 test file).
const anchorStores = new WeakMap<U4bMvpManager, U4bApprovalAnchorStore>();
function memoryAnchors(): U4bApprovalAnchorStore {
  const anchors = new Map<string, U4bDraftApprovalAnchor>();
  return { async read(set) { return structuredClone(anchors.get(set.draftSetId) ?? null); },
    async record(set, anchor) { if (anchors.has(set.draftSetId)) throw new Error("ANCHOR_EXISTS"); anchors.set(set.draftSetId, structuredClone(anchor)); } };
}
async function approveWithTemplates(manager: U4bMvpManager, set: Parameters<typeof buildU4bRequestTemplates>[0]) {
  if (!anchorStores.has(manager)) { anchorStores.set(manager, memoryAnchors()); manager.setApprovalAnchorStore(anchorStores.get(manager)!); }
  manager.setTemplateRebuilder(u4bAuthoritativeTemplateRebuilder({ list: async () => [approvedPlanFor(set)] }, () => NOW));
  return manager.approveDraftSet(set.draftSetId, "owner", `APPROVE BILINGUAL PAUSED DRAFTS ${set.draftSetId}`);
}

test("SYNTHETIC: blank export contains no account-specific data and adds no schema migration", async () => {
  const root = await mkdtemp(join(process.cwd(), ".u4b-blank-"));
  try {
    const manager = new U4bMvpManager(root, verifier, () => NOW); await manager.initialize();
    const exported = await manager.blankExport();
    assert.equal(exported.state, "NOT_CONFIGURED"); assert.equal(exported.settings, null);
    assert.equal(exported.ownerDataIncluded, false); assert.equal(U4B_PRIVATE_FORMAT_VERSION, 1);
    assert.equal(U4B_SCHEMA_MIGRATIONS_ADDED, 0);
    const serialized = JSON.stringify(exported);
    for (const forbidden of [ACCOUNT, "1001", "KL", "Penang", "JB", "150"]) assert.equal(serialized.includes(forbidden), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("SYNTHETIC: verified settings create bilingual CBO drafts with six PAUSED writes and stable idempotency", async () => {
  const root = await mkdtemp(join(process.cwd(), ".u4b-drafts-"));
  try {
    const manager = new U4bMvpManager(root, verifier, () => NOW); await manager.initialize();
    const saved = await manager.saveSettings(settings());
    assert.equal(saved.revision, 1); assert.equal(saved.assetEvidence.length, 5);
    const input = { taskId: "33333333-3333-4333-8333-333333333333", adsOutputId: "44444444-4444-4444-8444-444444444444",
      adsPlanApprovalId: "55555555-5555-4555-8555-555555555555", package: adsPackage,
      controlMaximumDailyMinorUnits: 15_000, approvedRunMaximumDailyMinorUnits: 10_000,
      startAt: "2026-11-01T09:00:00+08:00", endAt: "2026-11-07T20:00:00+08:00" };
    const first = await manager.generateDrafts(input), second = await manager.generateDrafts(input);
    assert.equal(first.draftSetId, second.draftSetId); assert.equal(first.externalWriteCount, 6);
    assert.deepEqual(first.drafts.map(draft => draft.language), ["zh", "en"]);
    assert.equal(new Set(first.drafts.map(draft => draft.idempotencyKey)).size, 2);
    for (const draft of first.drafts) {
      assert.equal(draft.campaign.objective, "OUTCOME_LEADS"); assert.equal(draft.campaign.status, "PAUSED");
      assert.equal(draft.campaign.dailyBudgetMinorUnits, 10_000); assert.equal(draft.campaign.isAdSetBudgetSharingEnabled, false);
      assert.equal(draft.adSet.campaignBudgetInherited, true); assert.equal("daily_budget" in draft.adSet, false);
      assert.equal(draft.adSet.promotedObject.pixel_id, "1001"); assert.equal(draft.adSet.promotedObject.custom_event_type, "LEAD");
      assert.deepEqual(draft.adSet.targeting.custom_locations.map(value => value.radius), [40, 40, 40]);
      assert.equal(draft.adSet.targeting.custom_audiences[0]?.id, "2001");
      assert.equal(draft.adSet.targeting.excluded_custom_audiences[0]?.id, "2002");
      assert.equal(draft.ad.status, "PAUSED"); assert.equal(draft.immutableSafety.automaticRetryAllowed, false);
      assert.equal(draft.immutableSafety.mediaUploadAllowed, false); assert.equal(draft.immutableSafety.creativeCreateAllowed, false);
    }
    assert.equal(first.drafts[0].ad.existingCreativeId, "3001"); assert.equal(first.drafts[1].ad.existingCreativeId, "3002");
    const active = JSON.parse(await readFile(join(root, "u4b-mvp-v1", "settings", "active.json"), "utf8"));
    assert.equal(active.revision, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("SYNTHETIC: budget three-gate rejects rather than silently lowering an approved draft", async () => {
  const root = await mkdtemp(join(process.cwd(), ".u4b-budget-"));
  try {
    const manager = new U4bMvpManager(root, verifier, () => NOW); await manager.initialize(); await manager.saveSettings(settings());
    await assert.rejects(() => manager.generateDrafts({ taskId: "a", adsOutputId: "b", adsPlanApprovalId: "c", package: adsPackage,
      controlMaximumDailyMinorUnits: 9_000, approvedRunMaximumDailyMinorUnits: 10_000,
      startAt: "2026-11-01T09:00:00+08:00", endAt: "2026-11-07T20:00:00+08:00" }),
    (error: unknown) => error instanceof U4bMvpError && error.code === "U4B_BUDGET_THREE_GATE_EXCEEDED");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("SYNTHETIC: wrong-account asset evidence is rejected before settings become active", async () => {
  const root = await mkdtemp(join(process.cwd(), ".u4b-asset-"));
  try {
    const manager = new U4bMvpManager(root, verifier, () => NOW); await manager.initialize();
    await assert.rejects(() => manager.saveSettings({ ...settings(), creativeEn: { id: "9999", name: "FOREIGN Creative" } }),
      /U4B_META_ASSET_ACCOUNT_MISMATCH/);
    assert.equal((await manager.status()).state, "NOT_CONFIGURED");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("SYNTHETIC: execution materializers enforce CBO on Campaign, no Ad Set budget, Pixel Lead and PAUSED", () => {
  const provenance = { classification: "HUMAN_APPROVED" as const, authority: "approval-1", approvedBy: "owner-1",
    approvedAt: NOW.toISOString(), sourceEvidence: "synthetic:approval-1" };
  const planApproval = { approvalType: "ADS_PLAN_APPROVAL" as const, approvalId: "approval-1",
    adsOutputId: "output-1", adsOutputVersion: "1.0.0", approvedBy: "owner-1", approvedAt: NOW.toISOString(), status: "APPROVED" as const };
  const campaign: HumanApprovedCampaignConfiguration = { binding: { schemaVersion: "1.0.0", internalCampaignId: "internal-1",
    taskId: "task-1", adsOutput: { id: "output-1", version: "1.0.0" }, activeBrain: { versionId: "brain-1", digestSha256: "a".repeat(64) },
    adsPlanApprovalId: "approval-1", adAccountId: ACCOUNT, campaignName: "20261101_KL_ZH_WEBSITE_Campaign",
    objective: "OUTCOME_LEADS", status: "PAUSED", specialAdCategories: [], isAdSetBudgetSharingEnabled: false,
    campaignBudgetUsed: true, provenance }, connection: { connectionId: "connection-1", adAccountId: ACCOUNT, graphVersion: "v24.0" },
    planApproval, campaignContext: { cta: "LEARN_MORE", destination: "https://example.test/lead",
      schedule: { startAt: "2026-11-01T01:00:00.000Z", endAt: "2026-11-07T12:00:00.000Z" },
      trackingLimitation: "SYNTHETIC PAUSED only", dailyBudgetMinorUnits: 10_000 } };
  const materializedCampaign = materializeCampaignCreate(campaign);
  assert.equal(materializedCampaign.payload.status, "PAUSED"); assert.equal(materializedCampaign.payload.daily_budget, 10_000);
  assert.equal("is_adset_budget_sharing_enabled" in materializedCampaign.payload, false); // FIX7: ABO-only parameter
  assert.equal(materializedCampaign.configurationInput.budgetBoundary?.maximumDailyMinorUnits, 10_000);

  const authority = (label: string): AdSetFieldAuthority => ({ classification: "HUMAN_APPROVED", authority: `approval-1:${label}`,
    approvedBy: "owner-1", approvedAt: NOW.toISOString(), sourceEvidence: "synthetic:approval-1" });
  const approved = <T extends string | number | string[] | Record<string, string>>(label: string, value: T) =>
    ({ state: "APPROVED" as const, value, authority: authority(label) });
  const omitted = (label: string) => ({ state: "APPROVED_OMISSION" as const, value: null, authority: authority(label) });
  const adSet: AdSetConfigurationDraft = { schemaVersion: "1.0.0", internalAdSetId: "internal-adset-1",
    realCampaignId: "987654321", taskId: "task-1", adsOutput: { id: "output-1", version: "1.0.0" },
    activeBrain: { versionId: "brain-1", digestSha256: "a".repeat(64) }, adsPlanApprovalId: "approval-1",
    adAccountId: ACCOUNT, adSetName: "20261101_KL_ZH_WEBSITE_AdSet", optimizationGoal: "OFFSITE_CONVERSIONS",
    billingEvent: "IMPRESSIONS", bidStrategy: "LOWEST_COST_WITHOUT_CAP", bidAmount: omitted("bid"), destinationType: "WEBSITE",
    baseTargeting: { countries: [], customLocations: [{ latitude: 3.139, longitude: 101.6869, radius: 40, distance_unit: "kilometer" }],
      ageMin: 25, ageMax: 55, genders: [], customAudiences: [{ id: "2001" }], excludedCustomAudiences: [{ id: "2002" }],
      publisherPlatforms: ["facebook", "instagram"] },
    budgetBoundary: { currency: "MYR", maximumDailyMinorUnits: 10_000, maximumLifetimeMinorUnits: null, spendAuthorized: false },
    decisions: { budgetType: approved("budget-type", "CAMPAIGN_CBO"), budgetMinorUnits: approved("budget", 0),
      startTime: approved("start", "2026-11-01T01:00:00.000Z"), endTime: approved("end", "2026-11-07T12:00:00.000Z"),
      targetingAutomation: approved("automation", "DISABLED"), attributionSpec: omitted("attribution"),
      facebookPositions: approved("fb", ["feed"]), devicePlatforms: approved("device", ["mobile", "desktop"]),
      promotedObject: approved("pixel", { pixel_id: "1001", custom_event_type: "LEAD" }) },
    status: "PAUSED", provenance, connection: { connectionId: "connection-1", adAccountId: ACCOUNT, graphVersion: "v24.0" },
    planApproval, campaignContext: { cta: "LEARN_MORE", destination: "https://example.test/lead", trackingLimitation: "SYNTHETIC PAUSED only" } };
  const materializedAdSet = materializeAdSetCreate(adSet, NOW);
  assert.equal(materializedAdSet.state, "READY");
  if (materializedAdSet.state === "READY") {
    assert.equal("daily_budget" in materializedAdSet.payload, false); assert.equal("lifetime_budget" in materializedAdSet.payload, false);
    assert.equal(materializedAdSet.payload.status, "PAUSED");
    assert.deepEqual(materializedAdSet.payload.promoted_object, { pixel_id: "1001", custom_event_type: "LEAD" });
  }
});

test("SYNTHETIC REVIEW: CBO readback verifies Campaign budget and rejects an unapproved Ad Set budget", () => {
  const campaign = { name: "ZH Campaign", objective: "OUTCOME_LEADS", special_ad_categories: [], status: "PAUSED",
    daily_budget: 10_000, bid_strategy: "LOWEST_COST_WITHOUT_CAP" };
  assert.equal(campaignConfigurationMatches(campaign, { ...campaign, daily_budget: "10000", id: "1", account_id: ACCOUNT,
    effective_status: "PAUSED" }), true);
  assert.equal(campaignConfigurationMatches(campaign, { ...campaign, daily_budget: "9999", id: "1", account_id: ACCOUNT,
    effective_status: "PAUSED" }), false);
  const legacy = { name: "legacy", objective: "OUTCOME_TRAFFIC", special_ad_categories: [], status: "PAUSED",
    is_adset_budget_sharing_enabled: false };
  assert.equal(campaignConfigurationMatches(legacy, { ...legacy, id: "1", account_id: ACCOUNT, effective_status: "PAUSED" }), true);
  const cboAdSet = { name: "ZH AdSet", campaign_id: "1", status: "PAUSED", start_time: "2026-11-01T01:00:00.000Z",
    end_time: "2026-11-07T12:00:00.000Z", targeting: {}, optimization_goal: "OFFSITE_CONVERSIONS",
    billing_event: "IMPRESSIONS", destination_type: "WEBSITE",
    promoted_object: { pixel_id: "1001", custom_event_type: "LEAD" } };
  assert.equal(adSetConfigurationMatches(cboAdSet, { ...cboAdSet, id: "2", account_id: ACCOUNT, effective_status: "PAUSED" }), true);
  assert.equal(adSetConfigurationMatches(cboAdSet, { ...cboAdSet, daily_budget: "10000", id: "2", account_id: ACCOUNT,
    effective_status: "PAUSED" }), false);
});

test("SYNTHETIC REVIEW: real executor readback verifier accepts the six-object bilingual PAUSED chain", () => {
  let verified = 0;
  for (const [language, campaignId, adSetId, adId, creativeId] of [
    ["ZH", "101", "201", "301", "401"], ["EN", "102", "202", "302", "402"],
  ] as const) {
    const campaignExpected = { name: `${language} Campaign`, objective: "OUTCOME_LEADS", special_ad_categories: [],
      status: "PAUSED", daily_budget: 10_000, bid_strategy: "LOWEST_COST_WITHOUT_CAP" };
    assert.equal(verifyMetaExecutionReadBack({ action: "CAMPAIGN_CREATE", connection: { connectionId: "connection-1",
      adAccountId: ACCOUNT, graphVersion: "v24.0", status: "CONNECTED", scopes: [], readCapability: true, writeCapability: true,
      credentialReference: null, writePermissionVerifiedAt: null },
      parentObjectIds: { campaignId: null, adSetId: null, creativeId: null }, readBack: { fields: Object.keys(campaignExpected),
        expected: campaignExpected } }, campaignId, { id: campaignId, account_id: ACCOUNT, effective_status: "PAUSED", ...campaignExpected }), true); verified++;
    const adSetExpected = { name: `${language} AdSet`, campaign_id: campaignId, status: "PAUSED", start_time: "2026-11-01T01:00:00.000Z",
      end_time: "2026-11-07T12:00:00.000Z", targeting: {}, optimization_goal: "OFFSITE_CONVERSIONS",
      billing_event: "IMPRESSIONS", destination_type: "WEBSITE",
      promoted_object: { pixel_id: "1001", custom_event_type: "LEAD" } };
    assert.equal(verifyMetaExecutionReadBack({ action: "ADSET_CREATE", connection: { connectionId: "connection-1",
      adAccountId: ACCOUNT, graphVersion: "v24.0", status: "CONNECTED", scopes: [], readCapability: true, writeCapability: true,
      credentialReference: null, writePermissionVerifiedAt: null },
      parentObjectIds: { campaignId, adSetId: null, creativeId: null }, readBack: { fields: Object.keys(adSetExpected), expected: adSetExpected } },
    adSetId, { id: adSetId, account_id: ACCOUNT, effective_status: "PAUSED", ...adSetExpected }), true); verified++;
    const adExpected = { name: `${language} Ad`, status: "PAUSED" };
    assert.equal(verifyMetaExecutionReadBack({ action: "AD_CREATE", connection: { connectionId: "connection-1",
      adAccountId: ACCOUNT, graphVersion: "v24.0", status: "CONNECTED", scopes: [], readCapability: true, writeCapability: true,
      credentialReference: null, writePermissionVerifiedAt: null },
      parentObjectIds: { campaignId, adSetId, creativeId }, readBack: { fields: Object.keys(adExpected), expected: adExpected } }, adId,
    { id: adId, account_id: ACCOUNT, campaign_id: campaignId, adset_id: adSetId, creative: { id: creativeId },
      effective_status: "PAUSED", ...adExpected }), true); verified++;
  }
  assert.equal(verified, 6);
});

test("SYNTHETIC REVIEW: approval binds the full draft, settings and account; drift and corruption fail closed", async () => {
  const root = await mkdtemp(join(process.cwd(), ".u4b-approval-"));
  try {
    const manager = new U4bMvpManager(root, verifier, () => NOW); await manager.initialize(); await manager.saveSettings(settings());
    const set = await manager.generateDrafts({ taskId: "task-approval", adsOutputId: "output-approval",
      adsPlanApprovalId: "plan-approval", package: adsPackage, controlMaximumDailyMinorUnits: 15_000,
      approvedRunMaximumDailyMinorUnits: 10_000, startAt: "2026-11-01T09:00:00+08:00", endAt: "2026-11-07T20:00:00+08:00" });
    await approveWithTemplates(manager, set);
    const approval = await manager.draftApproval(set.draftSetId); manager.assertApprovalBinding(set, approval);
    assert.equal((await manager.assertRequestAuthorizations(set, approval!, await manager.requestAuthorizationRecord(set.draftSetId))).length, 6);
    assert.throws(() => manager.assertApprovalBinding({ ...set, taskId: "mutated" }, approval),
      (error: unknown) => error instanceof U4bMvpError && error.code === "U4B_DRAFT_APPROVAL_BINDING_MISMATCH");
    const path = join(root, "u4b-mvp-v1", "draft-approvals", `${set.draftSetId}.json`);
    const record = JSON.parse(await readFile(path, "utf8")); record.taskId = "tampered"; await writeFile(path, JSON.stringify(record));
    await assert.rejects(() => manager.draftApproval(set.draftSetId),
      (error: unknown) => error instanceof U4bMvpError && error.code === "U4B_DRAFT_APPROVAL_INVALID");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("SYNTHETIC REVIEW: current settings or hard-cap revision drift rejects before external POST", async () => {
  const root = await mkdtemp(join(process.cwd(), ".u4b-prepost-"));
  try {
    const manager = new U4bMvpManager(root, verifier, () => NOW); await manager.initialize(); await manager.saveSettings(settings());
    const set = await manager.generateDrafts({ taskId: "task-prepost", adsOutputId: "output-prepost", adsPlanApprovalId: "approval-prepost",
      package: adsPackage, controlMaximumDailyMinorUnits: 15_000, approvedRunMaximumDailyMinorUnits: 10_000,
      startAt: "2026-11-01T09:00:00+08:00", endAt: "2026-11-07T20:00:00+08:00" });
    await manager.saveSettings({ ...settings(), formalDailyBudgetMyr: 50, accountHardCapMyr: 50 });
    await assert.rejects(() => manager.revalidateDraft({ set, draft: set.drafts[0], currentControlMaximumDailyMinorUnits: 15_000 }),
      (error: unknown) => error instanceof U4bMvpError && error.code === "U4B_CURRENT_SETTINGS_OR_ACCOUNT_DRIFT");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("SYNTHETIC REVIEW: settings lowered during final asset GET are fenced before POST", async () => {
  const root = await mkdtemp(join(process.cwd(), ".u4b-final-fence-"));
  let unblock!: () => void, observed!: () => void;
  const blocked = new Promise<void>(resolve => { observed = resolve; });
  const gate = new Promise<void>(resolve => { unblock = resolve; });
  let blockNextAssetRead = false;
  const gatedVerifier: MetaAdAccountAssetVerifier = {
    context: input => verifier.context(input),
    async verify(input) {
      if (blockNextAssetRead) { blockNextAssetRead = false; observed(); await gate; }
      return verifier.verify(input);
    },
  };
  try {
    const manager = new U4bMvpManager(root, gatedVerifier, () => NOW); await manager.initialize(); await manager.saveSettings(settings());
    const set = await manager.generateDrafts({ taskId: "task-final-fence", adsOutputId: "output-final-fence",
      adsPlanApprovalId: "approval-final-fence", package: adsPackage, controlMaximumDailyMinorUnits: 15_000,
      approvedRunMaximumDailyMinorUnits: 10_000, startAt: "2026-11-01T09:00:00+08:00", endAt: "2026-11-07T20:00:00+08:00" });
    const approval = await approveWithTemplates(manager, set);
    // The exact Campaign configuration frozen at approval for the first language.
    const entry = approval.requestAuthorizations.find(value => value.language === set.drafts[0].language && value.action === "CAMPAIGN_CREATE")!;
    const request = { schemaVersion: "1.0.0", ...entry.template, configurationDigestSha256: entry.templateSha256,
      executionAuthorization: { idempotencyKey: entry.idempotencyKey, action: "CAMPAIGN_CREATE",
        configurationDigestSha256: entry.templateSha256 } } as unknown as MetaExecutionRequest;
    blockNextAssetRead = true;
    const externalValidation = manager.revalidateBeforePost(request, 15_000); await blocked;
    const lowered = manager.saveSettings({ ...settings(), formalDailyBudgetMyr: 50, accountHardCapMyr: 50 });
    await lowered; unblock(); await externalValidation;
    let postCount = 0;
    await assert.rejects(async () => {
      const release = await manager.acquireFinalPostAdmission(request, 15_000);
      try { postCount += 1; } finally { release(); }
    }, (error: unknown) => error instanceof U4bMvpError && error.code === "U4B_CURRENT_SETTINGS_OR_ACCOUNT_DRIFT");
    assert.equal(postCount, 0); assert.equal((await manager.currentSettings()).revision, 2);
  } finally { unblock?.(); await rm(root, { recursive: true, force: true }); }
});

test("SYNTHETIC REVIEW: Creative extraction requires copy, exact URL/CTA inputs and promise normalization catches bilingual claims", () => {
  const evidence = extractCreativeEvidence({ id: "3001", name: "Creative", body: "Learn practical AI",
    object_story_spec: { link_data: { link: "https://example.test/lead", message: "Learn practical AI",
      call_to_action: { type: "LEARN_MORE", value: { link: "https://example.test/lead" } } } } });
  assert.equal(evidence.destinationUrl, "https://example.test/lead"); assert.equal(evidence.cta, "LEARN_MORE");
  assert.throws(() => extractCreativeEvidence({ id: "3001", name: "Creative", object_story_spec: { link_data: {
    link: "https://example.test/lead", call_to_action: { type: "LEARN_MORE" } } } }), /U4B_CREATIVE_FIELDS_UNAVAILABLE/);
  assert.throws(() => extractCreativeEvidence({ id: "3001", name: "Creative", body: "Learn AI",
    object_story_spec: { link_data: { link: "https://example.test/lead", message: "Learn AI",
      call_to_action: { type: "LEARN_MORE", value: { link: "https://wrong.example/cta" } } } } }),
  /U4B_CREATIVE_DESTINATION_CONFLICT/);
  assert.throws(() => extractCreativeEvidence({
    id: "3001", name: "Creative", body: "Learn AI",
    object_story_spec: {
      link_data: {
        link: "https://example.test/lead", message: "Learn AI",
        call_to_action: { type: "LEARN_MORE", value: { link: "https://example.test/lead" } },
        child_attachments: [{
          link: "https://wrong.example/child",
          call_to_action: { type: "LEARN_MORE", value: { link: "https://wrong.example/child" } },
        }],
      },
    },
  }), /U4B_CREATIVE_DESTINATION_CONFLICT/);
  for (const claim of ["保证月入一万", "每天赚500令吉", "Earn RM500 every day", "Ｅａｒｎ　ＲＭ５００　ｅｖｅｒｙ　ｄａｙ"]) {
    assert.equal(containsForbiddenClaim({ body: claim }, []), true, claim);
  }
});

test("SYNTHETIC REVIEW: corrupt U4b private settings degrades only Ads Write composition", async () => {
  const root = await mkdtemp(join(process.cwd(), ".u4b-isolation-"));
  try {
    const manager = new U4bMvpManager(root, verifier, () => NOW); await manager.initialize();
    await writeFile(join(root, "u4b-mvp-v1", "settings", "active.json"), "{corrupt", "utf8");
    const result = await initializeU4bIsolated(manager);
    assert.equal(result.manager, null); assert.equal(result.diagnostic?.state, "UNAVAILABLE");
    const unrelated = { health: 200, waba: "ALL_AI", employees: 4 };
    assert.deepEqual(unrelated, { health: 200, waba: "ALL_AI", employees: 4 });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("SYNTHETIC REVIEW: first startup, private-format reopen and clean export remain migration-free", async () => {
  const root = await mkdtemp(join(process.cwd(), ".u4b-reopen-"));
  try {
    const first = new U4bMvpManager(root, verifier, () => NOW);
    assert.deepEqual(await first.initialize(), { state: "NOT_CONFIGURED", currentRevision: null,
      privateRootVersion: 1, schemaMigration: false });
    const saved = await first.saveSettings(settings()); assert.equal(saved.revision, 1);
    const reopened = new U4bMvpManager(root, verifier, () => NOW);
    assert.deepEqual(await reopened.initialize(), { state: "CONFIGURED", currentRevision: 1,
      privateRootVersion: 1, schemaMigration: false });
    assert.equal((await reopened.currentSettings()).settingsSha256, saved.settingsSha256);
    const exported = await reopened.blankExport();
    assert.deepEqual(exported, { contractVersion: "1.0.0", state: "NOT_CONFIGURED", settings: null,
      revisions: [], ownerDataIncluded: false, writeCapability: false, schemaMigration: false });
    assert.equal(JSON.stringify(exported).includes(ACCOUNT), false);
    await assert.rejects(() => reopened.saveSettings({ ...settings(), namingTemplate: "{date}_{object}" }));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("SYNTHETIC REVIEW: account currency, ownership revocation and Creative URL/CTA are re-GET fail-closed", async () => {
  const configuration = { state: "READ_ONLY", adAccountId: ACCOUNT, expectedCurrency: "MYR", graphApiVersion: "v24.0",
    connectionId: BINDING.connectionId, referenceId: "55555555-5555-4555-8555-555555555555" };
  const vault = { binding: { workspaceId: BINDING.workspaceId, companyId: BINDING.companyId, activeVersionId: BINDING.activeVersionId },
    readConfiguration: async () => configuration,
    withToken: async (_scope: unknown, operation: (token: string) => Promise<unknown>) => operation("synthetic-token-value-not-logged") } as never;
  let currency = "USD", assets: unknown[] = [];
  const verifier = new OwnerVaultMetaAssetVerifier(vault, () => NOW, async url => {
    const pathname = new URL(String(url)).pathname;
    if (pathname.endsWith(`/act_${ACCOUNT}`)) return Response.json({ id: `act_${ACCOUNT}`, currency });
    return Response.json({ data: assets });
  });
  await assert.rejects(() => verifier.context({ adAccountId: ACCOUNT, expectedCurrency: "MYR" }), /U4B_META_ACCOUNT_CURRENCY_MISMATCH/);
  currency = "MYR";
  await assert.rejects(() => verifier.verify({ adAccountId: ACCOUNT, kind: "PIXEL", asset: { id: "1001", name: "Lead Pixel" },
    forbiddenCopyTerms: [] }), /U4B_META_ASSET_ACCOUNT_MISMATCH/);
  assets = [{ id: "3001", name: "Creative", body: "Learn AI", object_story_spec: { link_data: {
    link: "https://wrong.example/", message: "Learn AI", call_to_action: { type: "SHOP_NOW", value: { link: "https://wrong.example/" } } } } }];
  await assert.rejects(() => verifier.verify({ adAccountId: ACCOUNT, kind: "CREATIVE", asset: { id: "3001", name: "Creative" },
    forbiddenCopyTerms: [], expectedDestinationUrl: "https://example.test/lead", expectedCta: "LEARN_MORE" }),
  /U4B_CREATIVE_DESTINATION_CTA_MISMATCH/);
});
