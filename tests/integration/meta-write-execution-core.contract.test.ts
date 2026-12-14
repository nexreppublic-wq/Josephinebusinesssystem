import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  AdMetaExecutor,
  AdSetMetaExecutor,
  CampaignMetaExecutor,
  CreativeMetaExecutor,
  FileMetaExecutionJournal,
  GenericMetaWriteExecutionCore,
  MetaExecutionContractError,
  MetaExecutionJournalError,
  MetaWriteExecutionError,
  MetaWriteTransportError,
  PublishActivateMetaExecutor,
  computeMetaExecutionAuthorizationDigest,
  computeMetaExecutionConfigurationDigest,
  createMetaExecutionJournalIdentity,
  evaluateMetaWritePreflight,
  sha256,
  verifyMetaExecutionReadBack,
  type ApprovedFinalAssetReference,
  type JsonObject,
  type MetaExecutionRequest,
  type MetaTransportCommand,
  type MetaTransportResponse,
  type MetaWriteAction,
  type MetaWriteConnectionBinding,
  type MetaWriteTransport,
} from "../../integrations/meta-ads/write-execution/index.js";

const NOW = new Date("2026-10-02T00:05:00.000Z");
const ACCOUNT_ID = "123456789012345";
const CAMPAIGN_ID = "200000000000001";
const ADSET_ID = "300000000000001";
const CREATIVE_ID = "400000000000001";
const CREATED_IDS: Record<Exclude<MetaWriteAction, "PUBLISH_ACTIVATE">, string> = {
  CAMPAIGN_CREATE: CAMPAIGN_ID,
  ADSET_CREATE: ADSET_ID,
  CREATIVE_CREATE: CREATIVE_ID,
  AD_CREATE: "500000000000001",
};

const asset: ApprovedFinalAssetReference = {
  schemaVersion: "1.0.0",
  assetId: "brand-final-asset-01",
  version: "v1",
  checksumSha256: "a".repeat(64),
  providerAssetBinding: {
    provider: "META",
    adAccountId: ACCOUNT_ID,
    imageHash: "f".repeat(32),
  },
  mediaType: "IMAGE",
  dimensions: { width: 1080, height: 1080, aspectRatio: "1:1" },
  approvalEvidence: {
    approvalId: "brand-asset-approval-01",
    approvedBy: "human-production-reviewer",
    approvedAt: "2026-10-01T23:30:00.000Z",
    status: "APPROVED",
  },
  paidUseAuthorization: {
    status: "AUTHORIZED",
    authorizedBy: "rights-owner-01",
    authorizedAt: "2026-10-01T23:31:00.000Z",
    scope: "Paid Meta advertising for this exact Ads Task and asset version only.",
  },
  sourceCreativePackage: {
    outputId: "creative-package-output-01",
    version: "1.0.0",
    digestSha256: "c".repeat(64),
  },
  humanProductionReview: {
    status: "APPROVED",
    reviewedBy: "human-production-reviewer",
    reviewedAt: "2026-10-01T23:32:00.000Z",
  },
};

const readyConnection = (): MetaWriteConnectionBinding => ({
  connectionId: "meta-connection-01",
  adAccountId: ACCOUNT_ID,
  graphVersion: "v26.0",
  status: "CONNECTED",
  scopes: ["ads_read", "ads_management"],
  readCapability: true,
  writeCapability: true,
  credentialReference: "server-vault-reference-01",
  writePermissionVerifiedAt: "2026-10-01T23:55:00.000Z",
});

function configurationFor(action: MetaWriteAction, sequence = 1): Omit<MetaExecutionRequest, "configurationDigestSha256" | "executionAuthorization"> {
  const common = {
    schemaVersion: "1.0.0" as const,
    taskId: `ads-task-${sequence}`,
    adsOutput: { id: `ads-output-${sequence}`, version: "1.0.0" },
    activeBrain: { versionId: "brain-version-active-01", digestSha256: "b".repeat(64) },
    connection: readyConnection(),
    cta: "LEARN_MORE",
    destination: "https://example.test/approved-destination",
    schedule: { startAt: "2026-11-01T00:00:00.000Z", endAt: "2026-11-30T23:59:59.000Z" },
    trackingLimitation: "Offline contract only; no live pixel or conversion event is asserted.",
    planApproval: {
      approvalType: "ADS_PLAN_APPROVAL" as const,
      approvalId: `ads-plan-approval-${sequence}`,
      adsOutputId: `ads-output-${sequence}`,
      adsOutputVersion: "1.0.0",
      approvedBy: "human-ads-plan-reviewer",
      approvedAt: "2026-10-01T23:45:00.000Z",
      status: "APPROVED" as const,
    },
  };
  if (action === "CAMPAIGN_CREATE") return {
    ...common,
    action,
    objectType: "CAMPAIGN",
    parentObjectIds: { campaignId: null, adSetId: null, creativeId: null },
    budgetBoundary: null,
    creativeAsset: null,
    verifiedVideoBinding: null,
    verifiedVideoThumbnailBinding: null,
    pageIdentityId: null,
    copy: null,
    headline: null,
    campaignBinding: {
      schemaVersion: "1.0.0",
      internalCampaignId: `internal-campaign-${sequence}`,
      taskId: common.taskId,
      adsOutput: structuredClone(common.adsOutput),
      activeBrain: structuredClone(common.activeBrain),
      adsPlanApprovalId: common.planApproval.approvalId,
      adAccountId: ACCOUNT_ID,
      campaignName: `Campaign ${sequence}`,
      objective: "OUTCOME_TRAFFIC",
      status: "PAUSED",
      specialAdCategories: [],
      isAdSetBudgetSharingEnabled: false,
      campaignBudgetUsed: false,
      provenance: {
        classification: "HUMAN_APPROVED",
        authority: `human-campaign-approval-${sequence}`,
        approvedBy: "human-ads-plan-reviewer",
        approvedAt: "2026-10-01T23:46:00.000Z",
        sourceEvidence: "tests/fixtures/human-approved-campaign.json",
      },
    },
    payload: { name: `Campaign ${sequence}`, objective: "OUTCOME_TRAFFIC", special_ad_categories: [], status: "PAUSED", is_adset_budget_sharing_enabled: false },
    readBack: {
      fields: ["name", "objective", "special_ad_categories", "status", "is_adset_budget_sharing_enabled"],
      expected: { name: `Campaign ${sequence}`, objective: "OUTCOME_TRAFFIC", special_ad_categories: [], status: "PAUSED", is_adset_budget_sharing_enabled: false },
    },
  };
  if (action === "ADSET_CREATE") return {
    ...common,
    action,
    objectType: "AD_SET",
    parentObjectIds: { campaignId: CAMPAIGN_ID, adSetId: null, creativeId: null },
    budgetBoundary: { currency: "MYR", maximumDailyMinorUnits: 407, maximumLifetimeMinorUnits: null, spendAuthorized: false },
    creativeAsset: null,
    verifiedVideoBinding: null,
    verifiedVideoThumbnailBinding: null,
    pageIdentityId: null,
    copy: null,
    headline: null,
    adSetBinding: {
      schemaVersion: "1.0.0",
      internalAdSetId: `internal-adset-${sequence}`,
      realCampaignId: CAMPAIGN_ID,
      taskId: common.taskId,
      adsOutput: structuredClone(common.adsOutput),
      activeBrain: structuredClone(common.activeBrain),
      adsPlanApprovalId: common.planApproval.approvalId,
      adAccountId: ACCOUNT_ID,
      adSetName: `Ad Set ${sequence}`,
      budgetType: "DAILY",
      budgetMinorUnits: 407,
      optimizationGoal: "LINK_CLICKS",
      billingEvent: "IMPRESSIONS",
      bidStrategy: "LOWEST_COST_WITHOUT_CAP",
      bidAmountMinorUnits: null,
      destinationType: "WEBSITE",
      promotedObject: null,
      promotedObjectOmissionApproved: true,
      attributionSpec: null,
      attributionOmissionApproved: true,
      targeting: {
        geo_locations: { countries: ["MY"] }, age_min: 18, age_max: 65,
        publisher_platforms: ["facebook"], facebook_positions: ["feed"],
        device_platforms: ["mobile"], targeting_automation: { advantage_audience: 0 },
      },
      status: "PAUSED",
      provenance: {
        classification: "HUMAN_APPROVED",
        authority: `human-adset-approval-${sequence}`,
        approvedBy: "human-ads-plan-reviewer",
        approvedAt: "2026-10-01T23:46:00.000Z",
        sourceEvidence: "tests/fixtures/human-approved-adset.json",
      },
    },
    payload: {
      name: `Ad Set ${sequence}`, campaign_id: CAMPAIGN_ID, daily_budget: 407,
      start_time: common.schedule.startAt, end_time: common.schedule.endAt,
      targeting: {
        geo_locations: { countries: ["MY"] }, age_min: 18, age_max: 65,
        publisher_platforms: ["facebook"], facebook_positions: ["feed"],
        device_platforms: ["mobile"], targeting_automation: { advantage_audience: 0 },
      },
      billing_event: "IMPRESSIONS", optimization_goal: "LINK_CLICKS",
      bid_strategy: "LOWEST_COST_WITHOUT_CAP", destination_type: "WEBSITE", status: "PAUSED",
    },
    readBack: {
      fields: ["name", "campaign_id", "daily_budget", "start_time", "end_time", "targeting", "billing_event", "optimization_goal", "bid_strategy", "destination_type", "status"],
      expected: {
        name: `Ad Set ${sequence}`, campaign_id: CAMPAIGN_ID, daily_budget: 407,
        start_time: common.schedule.startAt, end_time: common.schedule.endAt,
        targeting: {
          geo_locations: { countries: ["MY"] }, age_min: 18, age_max: 65,
          publisher_platforms: ["facebook"], facebook_positions: ["feed"],
          device_platforms: ["mobile"], targeting_automation: { advantage_audience: 0 },
        },
        billing_event: "IMPRESSIONS", optimization_goal: "LINK_CLICKS",
        bid_strategy: "LOWEST_COST_WITHOUT_CAP", destination_type: "WEBSITE", status: "PAUSED",
      },
    },
  };
  if (action === "CREATIVE_CREATE") {
    const creativeAsset = structuredClone(asset);
    return {
      ...common,
      action,
      objectType: "CREATIVE",
      parentObjectIds: { campaignId: null, adSetId: null, creativeId: null },
      budgetBoundary: null,
      creativeAsset,
      verifiedVideoBinding: null,
      verifiedVideoThumbnailBinding: null,
      pageIdentityId: "600000000000001",
      copy: "Approved campaign copy.",
      headline: "Approved headline",
      payload: {
        name: `Creative ${sequence}`,
        object_story_spec: {
          page_id: "600000000000001",
          link_data: { image_hash: creativeAsset.providerAssetBinding.imageHash, message: "Approved campaign copy.", name: "Approved headline", link: common.destination, call_to_action: { type: common.cta } },
        },
      },
      readBack: { fields: ["name", "object_story_spec"], expected: {
        name: `Creative ${sequence}`,
        object_story_spec: {
          page_id: "600000000000001",
          link_data: { image_hash: creativeAsset.providerAssetBinding.imageHash, message: "Approved campaign copy.", name: "Approved headline", link: common.destination, call_to_action: { type: common.cta } },
        },
      } },
    };
  }
  if (action === "AD_CREATE") return {
    ...common,
    action,
    objectType: "AD",
    parentObjectIds: { campaignId: CAMPAIGN_ID, adSetId: ADSET_ID, creativeId: CREATIVE_ID },
    budgetBoundary: null,
    creativeAsset: structuredClone(asset),
    verifiedVideoBinding: null,
    verifiedVideoThumbnailBinding: null,
    pageIdentityId: "600000000000001",
    copy: "Approved campaign copy.",
    headline: "Approved headline",
    payload: { name: `Ad ${sequence}`, adset_id: ADSET_ID, creative: { creative_id: CREATIVE_ID }, status: "PAUSED" },
    readBack: { fields: ["name", "creative"], expected: { name: `Ad ${sequence}`, status: "PAUSED" } },
  };
  return {
    ...common,
    action,
    objectType: "CAMPAIGN",
    parentObjectIds: { campaignId: CAMPAIGN_ID, adSetId: null, creativeId: null },
    budgetBoundary: { currency: "MYR", maximumDailyMinorUnits: 407, maximumLifetimeMinorUnits: null, spendAuthorized: false },
    creativeAsset: null,
    verifiedVideoBinding: null,
    verifiedVideoThumbnailBinding: null,
    pageIdentityId: null,
    copy: null,
    headline: null,
    payload: { status: "ACTIVE" },
    readBack: { fields: ["status", "effective_status"], expected: { status: "ACTIVE" } },
  };
}

function bindRequest(action: MetaWriteAction, sequence = 1): MetaExecutionRequest {
  const configuration = configurationFor(action, sequence);
  const configurationDigestSha256 = computeMetaExecutionConfigurationDigest(configuration);
  const authorizationInput = {
    approvalType: "META_EXECUTION_AUTHORIZATION" as const,
    authorizationId: `meta-execution-authorization-${sequence}`,
    purpose: action === "PUBLISH_ACTIVATE" ? "PUBLISH_ACTIVATE" as const : "CREATE_NON_DELIVERING" as const,
    taskId: configuration.taskId,
    adsOutputId: configuration.adsOutput.id,
    adsOutputVersion: configuration.adsOutput.version,
    brainVersionId: configuration.activeBrain.versionId,
    brainDigestSha256: configuration.activeBrain.digestSha256,
    connectionId: configuration.connection.connectionId,
    adAccountId: configuration.connection.adAccountId,
    action,
    configurationDigestSha256,
    parentObjectIds: configuration.parentObjectIds,
    idempotencyKey: `meta-idempotency-${sequence}`,
    authorizedBy: "human-meta-execution-reviewer",
    authorizedAt: "2026-10-02T00:00:00.000Z",
    notBefore: "2026-10-02T00:01:00.000Z",
    expiresAt: "2026-10-02T00:10:00.000Z",
    singleUse: true as const,
    automaticRetryAllowed: false as const,
  };
  return {
    ...configuration,
    configurationDigestSha256,
    executionAuthorization: {
      ...authorizationInput,
      authorizationDigestSha256: computeMetaExecutionAuthorizationDigest(authorizationInput),
    },
  };
}

function bindVideoCreativeRequest(sequence: number): MetaExecutionRequest {
  const request = bindRequest("CREATIVE_CREATE", sequence);
  if (!request.creativeAsset) throw new Error("test fixture missing asset");
  request.creativeAsset.mediaType = "VIDEO";
  request.creativeAsset.providerAssetBinding.imageHash = null;
  request.creativeAsset.dimensions = { width: 1080, height: 1920, aspectRatio: "9:16" };
  request.verifiedVideoBinding = {
    schemaVersion: "1.0.0",
    provider: "META",
    verificationState: "VERIFIED",
    processingState: "READY",
    adAccountId: ACCOUNT_ID,
    videoId: "700000000000001",
    assetId: request.creativeAsset.assetId,
    assetVersion: request.creativeAsset.version,
    assetChecksumSha256: request.creativeAsset.checksumSha256,
    uploadConfigurationDigestSha256: "d".repeat(64),
    uploadAuthorizationId: "video-upload-authorization-01",
    uploadReceiptDigestSha256: "e".repeat(64),
    processingVerificationDigestSha256: "1".repeat(64),
    verifiedAt: "2026-10-01T23:40:00.000Z",
  };
  const thumbnailBase = {
    schemaVersion: "1.0.0" as const,
    provider: "META" as const,
    verificationState: "VERIFIED" as const,
    bindingMode: "IMAGE_HASH" as const,
    adAccountId: ACCOUNT_ID,
    sourceAssetId: request.creativeAsset.assetId,
    sourceAssetVersion: request.creativeAsset.version,
    sourceVideoChecksumSha256: request.creativeAsset.checksumSha256,
    sourceHumanProductionApprovalId: request.creativeAsset.approvalEvidence.approvalId,
    frameTimestampMilliseconds: 3_000,
    thumbnailChecksumSha256: "2".repeat(64),
    thumbnailDimensions: { width: 1080, height: 1920 },
    thumbnailMimeType: "image/png" as const,
    thumbnailHumanApprovalId: "thumbnail-human-approval-01",
    providerImageHash: "3".repeat(32),
    imageUrl: null,
    imageUrlPublicRetrievalVerified: false,
    imageUrlImmutable: false,
    imageUploadConfigurationDigestSha256: "4".repeat(64),
    imageUploadAuthorizationId: "thumbnail-upload-authorization-01",
    imageUploadReceiptDigestSha256: "5".repeat(64),
    verifiedAt: "2026-10-01T23:41:00.000Z",
  };
  request.verifiedVideoThumbnailBinding = {
    ...thumbnailBase,
    verificationDigestSha256: sha256(thumbnailBase),
  };
  request.payload = {
    name: `Creative ${sequence}`,
    object_story_spec: {
      page_id: request.pageIdentityId,
      video_data: {
        video_id: request.verifiedVideoBinding.videoId,
        image_hash: request.verifiedVideoThumbnailBinding.providerImageHash,
        message: request.copy,
        title: request.headline,
        call_to_action: { type: request.cta, value: { link: request.destination } },
      },
    },
  };
  request.readBack = {
    fields: ["name", "object_story_spec"],
    expected: structuredClone(request.payload),
  };
  return rebind(request);
}

function rebind(request: MetaExecutionRequest): MetaExecutionRequest {
  request.configurationDigestSha256 = computeMetaExecutionConfigurationDigest(request);
  request.executionAuthorization.configurationDigestSha256 = request.configurationDigestSha256;
  request.executionAuthorization.parentObjectIds = structuredClone(request.parentObjectIds);
  request.executionAuthorization.authorizationDigestSha256 = computeMetaExecutionAuthorizationDigest(request.executionAuthorization);
  return request;
}

function observedFor(request: MetaExecutionRequest, objectId: string): JsonObject {
  const base: JsonObject = {
    ...request.readBack.expected,
    id: objectId,
    account_id: request.connection.adAccountId,
  };
  if (request.action === "ADSET_CREATE" || request.action === "AD_CREATE") base.campaign_id = request.parentObjectIds.campaignId;
  if (request.action === "AD_CREATE") base.adset_id = request.parentObjectIds.adSetId;
  if (request.action === "AD_CREATE") base.creative = { id: request.parentObjectIds.creativeId };
  if (request.action !== "CREATIVE_CREATE" && request.action !== "PUBLISH_ACTIVATE") {
    base.status = "PAUSED";
    base.effective_status = "PAUSED";
  }
  return base;
}

function observedVideoData(observed: JsonObject): JsonObject {
  const story = observed.object_story_spec;
  if (!story || Array.isArray(story) || typeof story !== "object") throw new Error("test fixture missing story");
  const video = story.video_data;
  if (!video || Array.isArray(video) || typeof video !== "object") throw new Error("test fixture missing video data");
  return video;
}

class OfflineTransport implements MetaWriteTransport {
  readonly commands: MetaTransportCommand[] = [];
  createError: unknown = null;
  readError: unknown = null;
  createStatus = 200;
  readStatus = 200;
  createBody: JsonObject;
  readBody: JsonObject;

  constructor(request: MetaExecutionRequest) {
    const objectId = request.action === "PUBLISH_ACTIVATE" ? CAMPAIGN_ID : CREATED_IDS[request.action];
    this.createBody = { id: objectId };
    this.readBody = observedFor(request, objectId);
  }

  async create(command: MetaTransportCommand): Promise<MetaTransportResponse> {
    this.commands.push(structuredClone(command));
    if (this.createError) throw this.createError;
    return { httpStatus: this.createStatus, body: this.createBody, requestId: "offline-create-request", traceId: "offline-create-trace" };
  }

  async readBack(command: MetaTransportCommand): Promise<MetaTransportResponse> {
    this.commands.push(structuredClone(command));
    if (this.readError) throw this.readError;
    return { httpStatus: this.readStatus, body: this.readBody, requestId: "offline-read-request", traceId: "offline-read-trace" };
  }
}

async function journalFixture(): Promise<{ root: string; journal: FileMetaExecutionJournal; close(): Promise<void> }> {
  const root = await mkdtemp(path.join(tmpdir(), "student-meta-write-journal-"));
  return { root, journal: new FileMetaExecutionJournal(root), close: () => rm(root, { recursive: true, force: true }) };
}

function exactExecutor(action: MetaWriteAction, core: GenericMetaWriteExecutionCore) {
  if (action === "CAMPAIGN_CREATE") return new CampaignMetaExecutor(core);
  if (action === "ADSET_CREATE") return new AdSetMetaExecutor(core);
  if (action === "CREATIVE_CREATE") return new CreativeMetaExecutor(core);
  if (action === "AD_CREATE") return new AdMetaExecutor(core);
  return new PublishActivateMetaExecutor(core);
}

test("Campaign, Ad Set, Creative, and Ad execute once through POST + independent GET and end VERIFIED", async () => {
  for (const [index, action] of (["CAMPAIGN_CREATE", "ADSET_CREATE", "CREATIVE_CREATE", "AD_CREATE"] as const).entries()) {
    const fixture = await journalFixture();
    try {
      const request = bindRequest(action, 10 + index);
      const transport = new OfflineTransport(request);
      const core = new GenericMetaWriteExecutionCore(transport, fixture.journal, () => NOW);
      const receipt = await exactExecutor(action, core).execute(request);
      assert.equal(receipt.executionState, "VERIFIED");
      assert.equal(receipt.readBackResult, "VERIFIED");
      assert.equal(receipt.deliveryAuthorized, false);
      assert.equal(receipt.spendAuthorized, false);
      assert.equal(receipt.automaticRetryAllowed, false);
      assert.equal(transport.commands.length, 2);
      assert.equal(transport.commands[0]?.method, "POST");
      assert.equal(transport.commands[1]?.method, "GET");
      assert.equal(transport.commands[1]?.path, receipt.metaObjectId);
      assert.ok(!JSON.stringify(transport.commands).includes("Bearer"));
      const snapshot = await fixture.journal.inspect(createMetaExecutionJournalIdentity(request));
      assert.deepEqual(snapshot.records.map((record) => record.state), ["PENDING", "VERIFIED"]);
    } finally {
      await fixture.close();
    }
  }
});

test("Creative read-back accepts only exact semantics plus the audited Meta name suffix and image_url", () => {
  const validSuffix = " 2026-10-03-c3c7edc7267437678e1e67bcb21ea6dc";
  const providerImageUrl = "https://www.facebook.com/ads/image/?d=provider-derived-value";
  const cases: Array<{ name: string; mutate(observed: JsonObject): void }> = [
    { name: "exact approved representation", mutate: () => undefined },
    { name: "approved name with audited suffix", mutate: (observed) => { observed.name = `${String(observed.name)}${validSuffix}`; } },
    { name: "exact image_hash with additive image_url", mutate: (observed) => { observedVideoData(observed).image_url = providerImageUrl; } },
    { name: "audited suffix plus additive image_url", mutate: (observed) => {
      observed.name = `${String(observed.name)}${validSuffix}`;
      observedVideoData(observed).image_url = providerImageUrl;
    } },
  ];
  for (const [index, scenario] of cases.entries()) {
    const request = bindVideoCreativeRequest(80 + index);
    const observed = structuredClone(observedFor(request, CREATIVE_ID));
    scenario.mutate(observed);
    assert.equal(verifyMetaExecutionReadBack(request, CREATIVE_ID, observed), true, scenario.name);
  }
});

test("Creative read-back fails closed for every changed invariant and non-allowlisted provider difference", () => {
  const providerImageUrl = "https://www.facebook.com/ads/image/?d=provider-derived-value";
  const cases: Array<{ name: string; mutate(observed: JsonObject): void }> = [
    { name: "wrong Ad Account", mutate: (observed) => { observed.account_id = "999999999999999"; } },
    { name: "wrong Page", mutate: (observed) => { (observed.object_story_spec as JsonObject).page_id = "600000000000099"; } },
    { name: "wrong video_id", mutate: (observed) => { observedVideoData(observed).video_id = "700000000000099"; } },
    { name: "wrong image_hash", mutate: (observed) => { observedVideoData(observed).image_hash = "9".repeat(32); } },
    { name: "missing image_hash with image_url", mutate: (observed) => {
      delete observedVideoData(observed).image_hash;
      observedVideoData(observed).image_url = providerImageUrl;
    } },
    { name: "wrong message", mutate: (observed) => { observedVideoData(observed).message = "Changed message"; } },
    { name: "wrong title", mutate: (observed) => { observedVideoData(observed).title = "Changed title"; } },
    { name: "wrong CTA", mutate: (observed) => { (observedVideoData(observed).call_to_action as JsonObject).type = "SHOP_NOW"; } },
    { name: "wrong destination", mutate: (observed) => {
      const cta = observedVideoData(observed).call_to_action as JsonObject;
      (cta.value as JsonObject).link = "https://example.test/not-approved";
    } },
    { name: "changed Creative name base", mutate: (observed) => { observed.name = "Different Creative 2026-10-03-c3c7edc7267437678e1e67bcb21ea6dc"; } },
    { name: "arbitrary Creative name suffix", mutate: (observed) => { observed.name = `${String(observed.name)} arbitrary-suffix`; } },
    { name: "unknown nested semantic mutation", mutate: (observed) => { observedVideoData(observed).unknown_semantic_mutation = "not-allowlisted"; } },
    { name: "unknown top-level provider field", mutate: (observed) => { observed.unknown_provider_field = "not-allowlisted"; } },
    { name: "non-HTTPS image_url", mutate: (observed) => { observedVideoData(observed).image_url = "http://example.test/not-allowed"; } },
  ];
  for (const [index, scenario] of cases.entries()) {
    const request = bindVideoCreativeRequest(90 + index);
    const observed = structuredClone(observedFor(request, CREATIVE_ID));
    scenario.mutate(observed);
    assert.equal(verifyMetaExecutionReadBack(request, CREATIVE_ID, observed), false, scenario.name);
  }
});

test("parent-child binding is exact and blocks before transport", async () => {
  const fixture = await journalFixture();
  try {
    const request = bindRequest("ADSET_CREATE", 20);
    request.payload.campaign_id = "999999999999999";
    rebind(request);
    const transport = new OfflineTransport(request);
    const core = new GenericMetaWriteExecutionCore(transport, fixture.journal, () => NOW);
    await assert.rejects(() => core.execute(request), (error) => error instanceof MetaExecutionContractError && error.code === "PARENT_BINDING_INVALID");
    assert.equal(transport.commands.length, 0);
  } finally {
    await fixture.close();
  }
});

test("budget, schedule, Page identity, CTA, and destination remain exact authorization bindings", async () => {
  const scenarios: Array<{ request: MetaExecutionRequest; code: string }> = [];
  const overBudget = bindRequest("ADSET_CREATE", 201);
  overBudget.payload.daily_budget = 408;
  scenarios.push({ request: rebind(overBudget), code: "ADSET_CONFIGURATION_BINDING_MISMATCH" });
  const wrongSchedule = bindRequest("ADSET_CREATE", 202);
  wrongSchedule.payload.start_time = "2026-11-02T00:00:00.000Z";
  scenarios.push({ request: rebind(wrongSchedule), code: "ADSET_CONFIGURATION_BINDING_MISMATCH" });
  const wrongPage = bindRequest("CREATIVE_CREATE", 203);
  const story = wrongPage.payload.object_story_spec as JsonObject;
  story.page_id = "600000000000099";
  scenarios.push({ request: rebind(wrongPage), code: "META_PAGE_BINDING_MISMATCH" });
  const wrongDestination = bindRequest("CREATIVE_CREATE", 204);
  const linkData = (wrongDestination.payload.object_story_spec as JsonObject).link_data as JsonObject;
  linkData.link = "https://example.test/not-authorized";
  scenarios.push({ request: rebind(wrongDestination), code: "CREATIVE_CONFIGURATION_BINDING_MISMATCH" });
  for (const scenario of scenarios) {
    const fixture = await journalFixture();
    try {
      const transport = new OfflineTransport(scenario.request);
      await assert.rejects(() => new GenericMetaWriteExecutionCore(transport, fixture.journal, () => NOW).execute(scenario.request),
        (error) => error instanceof MetaExecutionContractError && error.code === scenario.code);
      assert.equal(transport.commands.length, 0);
    } finally {
      await fixture.close();
    }
  }
});

test("approved Meta image hash is distinct from SHA-256 and exactly binds the Creative payload", async () => {
  const fixture = await journalFixture();
  try {
    const request = bindRequest("CREATIVE_CREATE", 205);
    assert.equal(request.creativeAsset?.checksumSha256.length, 64);
    assert.equal(request.creativeAsset?.providerAssetBinding.imageHash?.length, 32);
    assert.notEqual(request.creativeAsset?.checksumSha256, request.creativeAsset?.providerAssetBinding.imageHash);
    const transport = new OfflineTransport(request);
    const receipt = await new GenericMetaWriteExecutionCore(transport, fixture.journal, () => NOW).execute(request);
    assert.equal(receipt.executionState, "VERIFIED");
    assert.equal(transport.commands.length, 2);
    assert.deepEqual(transport.commands[0]?.body, request.payload);
  } finally {
    await fixture.close();
  }
});

test("Meta provider image binding, internal checksum, and Human asset approvals fail closed before transport", async () => {
  const scenarios: Array<{ request: MetaExecutionRequest; code: string }> = [];

  const mismatchedHash = bindRequest("CREATIVE_CREATE", 206);
  const mismatchedLinkData = (mismatchedHash.payload.object_story_spec as JsonObject).link_data as JsonObject;
  mismatchedLinkData.image_hash = "e".repeat(32);
  scenarios.push({ request: rebind(mismatchedHash), code: "META_IMAGE_HASH_BINDING_MISMATCH" });

  const missingProviderHash = bindRequest("CREATIVE_CREATE", 207);
  if (!missingProviderHash.creativeAsset) throw new Error("test fixture missing asset");
  missingProviderHash.creativeAsset.providerAssetBinding.imageHash = null;
  scenarios.push({ request: rebind(missingProviderHash), code: "BRAND_ASSET_PROVIDER_BINDING_INVALID" });

  const metaHashAsChecksum = bindRequest("CREATIVE_CREATE", 208);
  if (!metaHashAsChecksum.creativeAsset) throw new Error("test fixture missing asset");
  metaHashAsChecksum.creativeAsset.checksumSha256 = metaHashAsChecksum.creativeAsset.providerAssetBinding.imageHash ?? "";
  scenarios.push({ request: rebind(metaHashAsChecksum), code: "BRAND_ASSET_CONTRACT_INVALID" });

  const missingPaidUse = bindRequest("CREATIVE_CREATE", 209);
  if (!missingPaidUse.creativeAsset) throw new Error("test fixture missing asset");
  missingPaidUse.creativeAsset.paidUseAuthorization.status = "DENIED" as never;
  scenarios.push({ request: rebind(missingPaidUse), code: "BRAND_ASSET_NOT_APPROVED" });

  const missingProductionReview = bindRequest("CREATIVE_CREATE", 210);
  if (!missingProductionReview.creativeAsset) throw new Error("test fixture missing asset");
  missingProductionReview.creativeAsset.humanProductionReview.status = "PENDING" as never;
  scenarios.push({ request: rebind(missingProductionReview), code: "BRAND_ASSET_NOT_APPROVED" });

  for (const scenario of scenarios) {
    const fixture = await journalFixture();
    try {
      const transport = new OfflineTransport(scenario.request);
      await assert.rejects(
        () => new GenericMetaWriteExecutionCore(transport, fixture.journal, () => NOW).execute(scenario.request),
        (error) => error instanceof MetaExecutionContractError && error.code === scenario.code,
      );
      assert.equal(transport.commands.length, 0);
    } finally {
      await fixture.close();
    }
  }
});

test("authorization binding, expiry, and configuration digest mismatch all fail before WRITE", async () => {
  const cases: Array<{ request: MetaExecutionRequest; now: Date; code: string }> = [];
  const wrongAction = bindRequest("CAMPAIGN_CREATE", 21);
  wrongAction.executionAuthorization.action = "ADSET_CREATE";
  cases.push({ request: wrongAction, now: NOW, code: "META_EXECUTION_AUTHORIZATION_BINDING_MISMATCH" });
  cases.push({ request: bindRequest("CAMPAIGN_CREATE", 22), now: new Date("2026-10-02T00:11:00.000Z"), code: "AUTHORIZATION_EXPIRED" });
  const digestMismatch = bindRequest("CAMPAIGN_CREATE", 23);
  digestMismatch.payload.name = "Tampered after approval";
  cases.push({ request: digestMismatch, now: NOW, code: "CONFIGURATION_DIGEST_MISMATCH" });
  for (const scenario of cases) {
    const fixture = await journalFixture();
    try {
      const transport = new OfflineTransport(scenario.request);
      const core = new GenericMetaWriteExecutionCore(transport, fixture.journal, () => scenario.now);
      await assert.rejects(() => core.execute(scenario.request), (error) => error instanceof MetaExecutionContractError && error.code === scenario.code);
      assert.equal(transport.commands.length, 0);
    } finally {
      await fixture.close();
    }
  }
});

test("idempotency claim prevents duplicate execution and never performs an automatic retry", async () => {
  const fixture = await journalFixture();
  try {
    const request = bindRequest("CAMPAIGN_CREATE", 30);
    const transport = new OfflineTransport(request);
    const core = new GenericMetaWriteExecutionCore(transport, fixture.journal, () => NOW);
    await core.execute(request);
    await assert.rejects(() => core.execute(request), (error) => error instanceof MetaExecutionJournalError && error.code === "IDEMPOTENCY_ALREADY_CLAIMED");
    assert.equal(transport.commands.length, 2);
  } finally {
    await fixture.close();
  }
});

test("an uncertain WRITE consumes the key, is journaled UNCERTAIN, and cannot be retried", async () => {
  const fixture = await journalFixture();
  try {
    const request = bindRequest("ADSET_CREATE", 31);
    const transport = new OfflineTransport(request);
    transport.createError = new Error("unknown transport failure with EAAsecretmaterialthatmustneverpersist");
    const core = new GenericMetaWriteExecutionCore(transport, fixture.journal, () => NOW);
    const receipt = await core.execute(request);
    assert.equal(receipt.executionState, "UNCERTAIN");
    assert.equal(receipt.errorCategory, "TRANSPORT_FAILURE");
    assert.equal(receipt.automaticRetryAllowed, false);
    assert.equal(transport.commands.length, 1);
    await assert.rejects(() => core.execute(request), (error) => error instanceof MetaExecutionJournalError && error.code === "IDEMPOTENCY_ALREADY_CLAIMED");
    assert.equal(transport.commands.length, 1);
    const persisted = await Promise.all((await readdir(path.join(fixture.root, receipt.idempotencyKeyHashSha256))).map((file) => readFile(path.join(fixture.root, receipt.idempotencyKeyHashSha256, file), "utf8")));
    assert.ok(!persisted.join("\n").includes("EAAsecret"));
  } finally {
    await fixture.close();
  }
});

test("authoritative rejection is FAILED; accepted but mismatched GET is UNVERIFIED", async () => {
  const failedFixture = await journalFixture();
  try {
    const request = bindRequest("CAMPAIGN_CREATE", 32);
    const transport = new OfflineTransport(request);
    transport.createError = new MetaWriteTransportError({ code: "META_PERMISSION_DENIED", outcome: "REJECTED", requestId: "safe-request-id" });
    const receipt = await new GenericMetaWriteExecutionCore(transport, failedFixture.journal, () => NOW).execute(request);
    assert.equal(receipt.executionState, "FAILED");
    assert.equal(receipt.requestOutcome, "REJECTED");
    assert.equal(receipt.errorCategory, "META_PERMISSION_DENIED");
  } finally {
    await failedFixture.close();
  }

  const mismatchFixture = await journalFixture();
  try {
    const request = bindRequest("AD_CREATE", 33);
    const transport = new OfflineTransport(request);
    transport.readBody.status = "ACTIVE";
    transport.readBody.effective_status = "ACTIVE";
    const receipt = await new GenericMetaWriteExecutionCore(transport, mismatchFixture.journal, () => NOW).execute(request);
    assert.equal(receipt.executionState, "UNVERIFIED");
    assert.equal(receipt.readBackResult, "MISMATCH");
    assert.equal(receipt.humanReviewRequired, true);
  } finally {
    await mismatchFixture.close();
  }
});

test("Ads Plan Approval is not Meta authority, and Publish/Activate remains disabled even with exact Launch authorization", async () => {
  const noExecutionAuthority = bindRequest("CAMPAIGN_CREATE", 40);
  noExecutionAuthority.executionAuthorization = noExecutionAuthority.planApproval as never;
  const fixture = await journalFixture();
  try {
    const transport = new OfflineTransport(noExecutionAuthority);
    const core = new GenericMetaWriteExecutionCore(transport, fixture.journal, () => NOW);
    await assert.rejects(() => core.execute(noExecutionAuthority), (error) => error instanceof MetaExecutionContractError && error.code === "META_EXECUTION_AUTHORIZATION_MISSING");
    assert.equal(transport.commands.length, 0);
  } finally {
    await fixture.close();
  }

  const publish = bindRequest("PUBLISH_ACTIVATE", 41);
  const publishFixture = await journalFixture();
  try {
    const transport = new OfflineTransport(publish);
    const core = new GenericMetaWriteExecutionCore(transport, publishFixture.journal, () => NOW);
    await assert.rejects(() => new PublishActivateMetaExecutor(core).execute(publish), (error) => error instanceof MetaWriteExecutionError && error.code === "PUBLISH_ACTIVATE_NOT_ENABLED");
    assert.equal(transport.commands.length, 0);
    assert.deepEqual(await readdir(publishFixture.root), []);
  } finally {
    await publishFixture.close();
  }
});

test("missing Brand asset and missing WRITE permission fail closed before provider execution", async () => {
  const missingAsset = bindRequest("CREATIVE_CREATE", 50);
  missingAsset.creativeAsset = null;
  rebind(missingAsset);
  const assetFixture = await journalFixture();
  try {
    const transport = new OfflineTransport(missingAsset);
    await assert.rejects(() => new GenericMetaWriteExecutionCore(transport, assetFixture.journal, () => NOW).execute(missingAsset), (error) => error instanceof MetaExecutionContractError && error.code === "BRAND_ASSET_MISSING");
    assert.equal(transport.commands.length, 0);
  } finally {
    await assetFixture.close();
  }

  const readOnly = bindRequest("CAMPAIGN_CREATE", 51);
  readOnly.connection.writeCapability = false;
  readOnly.connection.scopes = ["ads_read"];
  const permissionFixture = await journalFixture();
  try {
    const transport = new OfflineTransport(readOnly);
    await assert.rejects(() => new GenericMetaWriteExecutionCore(transport, permissionFixture.journal, () => NOW).execute(readOnly), (error) => error instanceof MetaWriteExecutionError && error.preflightState === "READ_ONLY");
    assert.equal(transport.commands.length, 0);
  } finally {
    await permissionFixture.close();
  }
});

test("preflight exposes all deterministic states without exposing credentials", () => {
  assert.equal(evaluateMetaWritePreflight(null, NOW).state, "NOT_CONFIGURED");
  assert.equal(evaluateMetaWritePreflight({ ...readyConnection(), writeCapability: false }, NOW).state, "READ_ONLY");
  assert.equal(evaluateMetaWritePreflight({ ...readyConnection(), writePermissionVerifiedAt: null }, NOW).state, "WRITE_PERMISSION_UNVERIFIED");
  assert.equal(evaluateMetaWritePreflight({ ...readyConnection(), status: "NEEDS_RECONNECT" }, NOW).state, "BLOCKED");
  const ready = evaluateMetaWritePreflight(readyConnection(), NOW);
  assert.equal(ready.state, "WRITE_READY");
  assert.equal(ready.credentialExposed, false);
  assert.ok(!JSON.stringify(ready).includes("server-vault-reference"));
});

test("credential-like input is rejected and journal evidence remains credential-free", async () => {
  const request = bindRequest("CAMPAIGN_CREATE", 60);
  request.payload.access_token = "EAAcredentialmaterialthatmustneverpersist123456789";
  const fixture = await journalFixture();
  try {
    const transport = new OfflineTransport(request);
    await assert.rejects(() => new GenericMetaWriteExecutionCore(transport, fixture.journal, () => NOW).execute(request), (error) => error instanceof MetaExecutionContractError && error.code === "CREDENTIAL_EXPOSURE_ATTEMPT");
    assert.equal(transport.commands.length, 0);
    assert.deepEqual(await readdir(fixture.root), []);
  } finally {
    await fixture.close();
  }
});

test("durable journal is hash chained and detects post-write tampering", async () => {
  const fixture = await journalFixture();
  try {
    const request = bindRequest("CAMPAIGN_CREATE", 70);
    const transport = new OfflineTransport(request);
    await new GenericMetaWriteExecutionCore(transport, fixture.journal, () => NOW).execute(request);
    const identity = createMetaExecutionJournalIdentity(request);
    const snapshot = await fixture.journal.inspect(identity);
    assert.equal(snapshot.records.length, 2);
    assert.equal(snapshot.records[1]?.previousHashSha256, snapshot.records[0]?.recordHashSha256);
    const directory = path.join(fixture.root, identity.idempotencyKeyHashSha256);
    const terminalPath = path.join(directory, "00000001.json");
    const tampered = JSON.parse(await readFile(terminalPath, "utf8"));
    tampered.evidence.readBackResult = "TAMPERED";
    await writeFile(terminalPath, JSON.stringify(tampered));
    await assert.rejects(() => fixture.journal.inspect(identity), (error) => error instanceof MetaExecutionJournalError && error.code === "JOURNAL_CORRUPT");
  } finally {
    await fixture.close();
  }
});

test("canonical Meta READ remains GET-only and unchanged by the WRITE package", async () => {
  const source = await readFile(new URL("../../integrations/meta-ads/read-connector.ts", import.meta.url), "utf8");
  assert.match(source, /class LiveMetaReadConnector/);
  assert.match(source, /method:'GET'/);
  assert.match(source, /campaigns/);
  assert.match(source, /adsets/);
  assert.match(source, /ads/);
  assert.match(source, /insights/);
  assert.doesNotMatch(source, /method:'POST'/);
  assert.doesNotMatch(source, /write-execution/);
});

test("existing Ads Human Approval still stops at the disabled Meta execution boundary", async () => {
  const workflow = await readFile(new URL("../../core/workflow-engine/workflow-engine.ts", import.meta.url), "utf8");
  const capability = await readFile(new URL("../../agents/ads-specialist/tools/capability-manifest.v1.json", import.meta.url), "utf8");
  assert.match(workflow, /META_EXECUTION_NOT_ENABLED_AFTER_HUMAN_APPROVAL/);
  assert.match(workflow, /assertAdsLaunchAllowed/);
  assert.match(capability, /"meta-write"/);
  assert.match(capability, /"meta-launch"/);
  assert.doesNotMatch(capability, /"meta-write"[^\n]+"executable"\s*:\s*true/);
  assert.doesNotMatch(capability, /"meta-launch"[^\n]+"executable"\s*:\s*true/);
});
