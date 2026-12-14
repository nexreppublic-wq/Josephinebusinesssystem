import { createHash } from "node:crypto";

export const META_WRITE_ACTIONS = [
  "CAMPAIGN_CREATE",
  "ADSET_CREATE",
  "CREATIVE_CREATE",
  "AD_CREATE",
  "PUBLISH_ACTIVATE",
] as const;

export type MetaWriteAction = (typeof META_WRITE_ACTIONS)[number];
export type MetaCreateAction = Exclude<MetaWriteAction, "PUBLISH_ACTIVATE">;
export type MetaObjectType = "CAMPAIGN" | "AD_SET" | "CREATIVE" | "AD";
export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };

export interface ApprovedFinalAssetReference {
  schemaVersion: "1.0.0";
  assetId: string;
  version: string;
  checksumSha256: string;
  providerAssetBinding: {
    provider: "META";
    adAccountId: string;
    imageHash: string | null;
  };
  mediaType: "IMAGE" | "VIDEO";
  dimensions: { width: number; height: number; aspectRatio: string };
  approvalEvidence: {
    approvalId: string;
    approvedBy: string;
    approvedAt: string;
    status: "APPROVED";
  };
  paidUseAuthorization: {
    status: "AUTHORIZED";
    authorizedBy: string;
    authorizedAt: string;
    scope: string;
  };
  sourceCreativePackage: {
    outputId: string;
    version: string;
    digestSha256: string;
  };
  humanProductionReview: {
    status: "APPROVED";
    reviewedBy: string;
    reviewedAt: string;
  };
}

export interface VerifiedMetaVideoBinding {
  schemaVersion: "1.0.0";
  provider: "META";
  verificationState: "VERIFIED";
  processingState: "READY";
  adAccountId: string;
  videoId: string;
  assetId: string;
  assetVersion: string;
  assetChecksumSha256: string;
  uploadConfigurationDigestSha256: string;
  uploadAuthorizationId: string;
  uploadReceiptDigestSha256: string;
  processingVerificationDigestSha256: string;
  verifiedAt: string;
}

export interface VerifiedMetaVideoThumbnailBinding {
  schemaVersion: "1.0.0";
  provider: "META";
  verificationState: "VERIFIED";
  bindingMode: "IMAGE_HASH" | "IMAGE_URL";
  adAccountId: string;
  sourceAssetId: string;
  sourceAssetVersion: string;
  sourceVideoChecksumSha256: string;
  sourceHumanProductionApprovalId: string;
  frameTimestampMilliseconds: number;
  thumbnailChecksumSha256: string;
  thumbnailDimensions: { width: number; height: number };
  thumbnailMimeType: "image/png" | "image/jpeg";
  thumbnailHumanApprovalId: string;
  providerImageHash: string | null;
  imageUrl: string | null;
  imageUrlPublicRetrievalVerified: boolean;
  imageUrlImmutable: boolean;
  imageUploadConfigurationDigestSha256: string | null;
  imageUploadAuthorizationId: string | null;
  imageUploadReceiptDigestSha256: string | null;
  verificationDigestSha256: string;
  verifiedAt: string;
}

export interface AdsPlanApprovalBinding {
  approvalType: "ADS_PLAN_APPROVAL";
  approvalId: string;
  adsOutputId: string;
  adsOutputVersion: string;
  approvedBy: string;
  approvedAt: string;
  status: "APPROVED";
}

export interface MetaExecutionAuthorization {
  approvalType: "META_EXECUTION_AUTHORIZATION";
  authorizationId: string;
  authorizationDigestSha256: string;
  purpose: "CREATE_NON_DELIVERING" | "PUBLISH_ACTIVATE";
  taskId: string;
  adsOutputId: string;
  adsOutputVersion: string;
  brainVersionId: string;
  brainDigestSha256: string;
  connectionId: string;
  adAccountId: string;
  action: MetaWriteAction;
  configurationDigestSha256: string;
  parentObjectIds: MetaParentObjectIds;
  idempotencyKey: string;
  authorizedBy: string;
  authorizedAt: string;
  notBefore: string;
  expiresAt: string;
  singleUse: true;
  automaticRetryAllowed: false;
}

export interface MetaWriteConnectionBinding {
  connectionId: string;
  adAccountId: string;
  graphVersion: string;
  status: "CONNECTED" | "NOT_CONNECTED" | "NEEDS_RECONNECT" | "PERMISSION_LIMITED" | "BLOCKED";
  scopes: string[];
  readCapability: boolean;
  writeCapability: boolean;
  credentialReference: string | null;
  writePermissionVerifiedAt: string | null;
}

export interface MetaParentObjectIds {
  campaignId: string | null;
  adSetId: string | null;
  creativeId: string | null;
}

export interface MetaBudgetBoundary {
  currency: string;
  maximumDailyMinorUnits: number | null;
  maximumLifetimeMinorUnits: number | null;
  spendAuthorized: false;
}

export interface MetaScheduleBinding {
  startAt: string;
  endAt: string;
}

export interface MetaReadBackContract {
  fields: string[];
  expected: JsonObject;
}

export interface CampaignExecutionBinding {
  schemaVersion: "1.0.0";
  internalCampaignId: string;
  taskId: string;
  adsOutput: { id: string; version: string };
  activeBrain: { versionId: string; digestSha256: string };
  adsPlanApprovalId: string;
  adAccountId: string;
  campaignName: string;
  objective: string;
  status: "PAUSED";
  specialAdCategories: string[];
  isAdSetBudgetSharingEnabled: boolean;
  campaignBudgetUsed: boolean;
  provenance: {
    classification: "HUMAN_APPROVED";
    authority: string;
    approvedBy: string;
    approvedAt: string;
    sourceEvidence: string;
  };
}

export interface AdSetExecutionBinding {
  schemaVersion: "1.0.0";
  internalAdSetId: string;
  realCampaignId: string;
  taskId: string;
  adsOutput: { id: string; version: string };
  activeBrain: { versionId: string; digestSha256: string };
  adsPlanApprovalId: string;
  adAccountId: string;
  adSetName: string;
  budgetType: "DAILY" | "LIFETIME" | "CAMPAIGN_CBO";
  budgetMinorUnits: number;
  optimizationGoal: string;
  billingEvent: string;
  bidStrategy: string;
  bidAmountMinorUnits: number | null;
  destinationType: string | null;
  promotedObject: JsonObject | null;
  promotedObjectOmissionApproved: boolean;
  attributionSpec: JsonValue[] | null;
  attributionOmissionApproved: boolean;
  targeting: JsonObject;
  status: "PAUSED";
  provenance: {
    classification: "HUMAN_APPROVED";
    authority: string;
    approvedBy: string;
    approvedAt: string;
    sourceEvidence: string;
  };
  /** REGIONAL-ID: present means the Ad Set sends the Malaysia advertiser and payer (U4b always sends it). */
  regionalRegulation?: AdSetRegionalRegulation;
}

export interface MetaExecutionRequest {
  schemaVersion: "1.0.0";
  taskId: string;
  adsOutput: { id: string; version: string };
  activeBrain: { versionId: string; digestSha256: string };
  connection: MetaWriteConnectionBinding;
  action: MetaWriteAction;
  objectType: MetaObjectType;
  configurationDigestSha256: string;
  parentObjectIds: MetaParentObjectIds;
  budgetBoundary: MetaBudgetBoundary | null;
  creativeAsset: ApprovedFinalAssetReference | null;
  verifiedVideoBinding: VerifiedMetaVideoBinding | null;
  verifiedVideoThumbnailBinding: VerifiedMetaVideoThumbnailBinding | null;
  pageIdentityId: string | null;
  copy: string | null;
  headline: string | null;
  cta: string;
  destination: string;
  schedule: MetaScheduleBinding;
  trackingLimitation: string;
  campaignBinding?: CampaignExecutionBinding;
  adSetBinding?: AdSetExecutionBinding;
  payload: JsonObject;
  readBack: MetaReadBackContract;
  planApproval: AdsPlanApprovalBinding;
  executionAuthorization: MetaExecutionAuthorization;
}

export interface MetaExecutionConfigurationInput {
  taskId: string;
  adsOutput: MetaExecutionRequest["adsOutput"];
  activeBrain: MetaExecutionRequest["activeBrain"];
  connection: Pick<MetaWriteConnectionBinding, "connectionId" | "adAccountId" | "graphVersion">;
  action: MetaWriteAction;
  objectType: MetaObjectType;
  parentObjectIds: MetaParentObjectIds;
  budgetBoundary: MetaBudgetBoundary | null;
  creativeAsset: ApprovedFinalAssetReference | null;
  verifiedVideoBinding: VerifiedMetaVideoBinding | null;
  verifiedVideoThumbnailBinding: VerifiedMetaVideoThumbnailBinding | null;
  pageIdentityId: string | null;
  copy: string | null;
  headline: string | null;
  cta: string;
  destination: string;
  schedule: MetaScheduleBinding;
  trackingLimitation: string;
  campaignBinding?: CampaignExecutionBinding;
  adSetBinding?: AdSetExecutionBinding;
  payload: JsonObject;
  readBack: MetaReadBackContract;
}

const FORBIDDEN_KEY = /(?:access.?token|authorization.?header|client.?secret|app.?secret|credential.?value|raw.?header)/i;
const FORBIDDEN_VALUE = /(?:\bBearer\s+\S+|access_token=)/i;
// Meta access tokens use the uppercase EAA prefix. Do not classify an ordinary
// lowercase 64-character SHA-like identifier as a credential.
const FORBIDDEN_META_TOKEN_VALUE = /\bEAA[A-Za-z0-9_-]{16,}\b/;
const SHA256 = /^[a-f0-9]{64}$/;
const META_IMAGE_HASH = /^[a-f0-9]{32}$/i;
const META_ID = /^\d{1,40}$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;
const FIELD = /^[A-Za-z][A-Za-z0-9_.]{0,99}$/;

export class MetaExecutionContractError extends Error {
  constructor(readonly code: string) {
    super("Meta execution request was rejected by a safety contract.");
    this.name = "MetaExecutionContractError";
  }
}

function fail(code: string): never {
  throw new MetaExecutionContractError(code);
}

function requireSafeId(value: string, code: string): void {
  if (!SAFE_ID.test(value)) fail(code);
}

function requireMetaId(value: string | null, code: string): void {
  if (value === null || !META_ID.test(value)) fail(code);
}

function requireSha(value: string, code: string): void {
  if (!SHA256.test(value)) fail(code);
}

function parseTime(value: string, code: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) fail(code);
  return parsed;
}

function assertExactKeys(value: object, allowed: readonly string[], code: string): void {
  if (Object.keys(value).some((key) => !allowed.includes(key))) fail(code);
}

export function assertCredentialFree(value: unknown, code = "CREDENTIAL_EXPOSURE_ATTEMPT"): void {
  const visit = (candidate: unknown, depth: number): void => {
    if (depth > 24) fail("EXECUTION_INPUT_TOO_DEEP");
    if (typeof candidate === "string") {
      if (FORBIDDEN_VALUE.test(candidate) || FORBIDDEN_META_TOKEN_VALUE.test(candidate)) fail(code);
      return;
    }
    if (candidate === null || typeof candidate === "number" || typeof candidate === "boolean") return;
    if (Array.isArray(candidate)) {
      for (const item of candidate) visit(item, depth + 1);
      return;
    }
    if (typeof candidate !== "object") fail("EXECUTION_INPUT_NOT_JSON");
    for (const [key, item] of Object.entries(candidate)) {
      if (FORBIDDEN_KEY.test(key)) fail(code);
      visit(item, depth + 1);
    }
  };
  visit(value, 0);
}

export function canonicalJson(value: unknown): string {
  assertCredentialFree(value);
  const encode = (candidate: unknown): string => {
    if (candidate === null || typeof candidate === "boolean" || typeof candidate === "string") return JSON.stringify(candidate);
    if (typeof candidate === "number") {
      if (!Number.isFinite(candidate)) fail("EXECUTION_INPUT_NOT_JSON");
      return JSON.stringify(candidate);
    }
    if (Array.isArray(candidate)) return `[${candidate.map(encode).join(",")}]`;
    if (typeof candidate !== "object") fail("EXECUTION_INPUT_NOT_JSON");
    return `{${Object.entries(candidate).sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([key, item]) => `${JSON.stringify(key)}:${encode(item)}`).join(",")}}`;
  };
  return encode(value);
}

export function sha256(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}

export function executionConfiguration(request: MetaExecutionRequest | MetaExecutionConfigurationInput): MetaExecutionConfigurationInput {
  const configuration: MetaExecutionConfigurationInput = {
    taskId: request.taskId,
    adsOutput: request.adsOutput,
    activeBrain: request.activeBrain,
    connection: {
      connectionId: request.connection.connectionId,
      adAccountId: request.connection.adAccountId,
      graphVersion: request.connection.graphVersion,
    },
    action: request.action,
    objectType: request.objectType,
    parentObjectIds: request.parentObjectIds,
    budgetBoundary: request.budgetBoundary,
    creativeAsset: request.creativeAsset,
    verifiedVideoBinding: request.verifiedVideoBinding,
    verifiedVideoThumbnailBinding: request.verifiedVideoThumbnailBinding,
    pageIdentityId: request.pageIdentityId,
    copy: request.copy,
    headline: request.headline,
    cta: request.cta,
    destination: request.destination,
    schedule: request.schedule,
    trackingLimitation: request.trackingLimitation,
    payload: request.payload,
    readBack: request.readBack,
  };
  if (request.campaignBinding !== undefined) configuration.campaignBinding = request.campaignBinding;
  if (request.adSetBinding !== undefined) configuration.adSetBinding = request.adSetBinding;
  return configuration;
}

export function computeMetaExecutionConfigurationDigest(input: MetaExecutionRequest | MetaExecutionConfigurationInput): string {
  return sha256(executionConfiguration(input));
}

export function authorizationDigestInput(authorization: Omit<MetaExecutionAuthorization, "authorizationDigestSha256"> | MetaExecutionAuthorization): Omit<MetaExecutionAuthorization, "authorizationDigestSha256"> {
  const { authorizationDigestSha256: _digest, ...input } = authorization as MetaExecutionAuthorization;
  return input;
}

export function computeMetaExecutionAuthorizationDigest(authorization: Omit<MetaExecutionAuthorization, "authorizationDigestSha256"> | MetaExecutionAuthorization): string {
  return sha256(authorizationDigestInput(authorization));
}

export function assertApprovedFinalAssetReference(value: ApprovedFinalAssetReference): void {
  assertExactKeys(value, ["schemaVersion", "assetId", "version", "checksumSha256", "providerAssetBinding", "mediaType", "dimensions", "approvalEvidence", "paidUseAuthorization", "sourceCreativePackage", "humanProductionReview"], "BRAND_ASSET_CONTRACT_INVALID");
  if (value.schemaVersion !== "1.0.0" || !["IMAGE", "VIDEO"].includes(value.mediaType)) fail("BRAND_ASSET_CONTRACT_INVALID");
  requireSafeId(value.assetId, "BRAND_ASSET_CONTRACT_INVALID");
  requireSafeId(value.version, "BRAND_ASSET_CONTRACT_INVALID");
  requireSha(value.checksumSha256, "BRAND_ASSET_CONTRACT_INVALID");
  const provider = value.providerAssetBinding;
  if (!provider || provider.provider !== "META") fail("BRAND_ASSET_PROVIDER_BINDING_INVALID");
  assertExactKeys(provider, ["provider", "adAccountId", "imageHash"], "BRAND_ASSET_PROVIDER_BINDING_INVALID");
  requireMetaId(provider.adAccountId, "BRAND_ASSET_PROVIDER_BINDING_INVALID");
  if (value.mediaType === "IMAGE" && (provider.imageHash === null || !META_IMAGE_HASH.test(provider.imageHash))) fail("BRAND_ASSET_PROVIDER_BINDING_INVALID");
  if (value.mediaType === "VIDEO" && provider.imageHash !== null) fail("BRAND_ASSET_PROVIDER_BINDING_INVALID");
  if (!Number.isSafeInteger(value.dimensions.width) || value.dimensions.width <= 0 || !Number.isSafeInteger(value.dimensions.height) || value.dimensions.height <= 0 || !value.dimensions.aspectRatio.trim()) fail("BRAND_ASSET_CONTRACT_INVALID");
  if (value.approvalEvidence.status !== "APPROVED" || value.paidUseAuthorization.status !== "AUTHORIZED" || value.humanProductionReview.status !== "APPROVED") fail("BRAND_ASSET_NOT_APPROVED");
  for (const id of [value.approvalEvidence.approvalId, value.approvalEvidence.approvedBy, value.paidUseAuthorization.authorizedBy, value.sourceCreativePackage.outputId, value.sourceCreativePackage.version, value.humanProductionReview.reviewedBy]) requireSafeId(id, "BRAND_ASSET_CONTRACT_INVALID");
  requireSha(value.sourceCreativePackage.digestSha256, "BRAND_ASSET_CONTRACT_INVALID");
  for (const time of [value.approvalEvidence.approvedAt, value.paidUseAuthorization.authorizedAt, value.humanProductionReview.reviewedAt]) parseTime(time, "BRAND_ASSET_CONTRACT_INVALID");
  if (!value.paidUseAuthorization.scope.trim()) fail("BRAND_ASSET_PAID_USE_MISSING");
}

export function assertVerifiedMetaVideoBinding(value: VerifiedMetaVideoBinding, asset: ApprovedFinalAssetReference, adAccountId: string): void {
  assertExactKeys(value, ["schemaVersion", "provider", "verificationState", "processingState", "adAccountId", "videoId", "assetId", "assetVersion", "assetChecksumSha256", "uploadConfigurationDigestSha256", "uploadAuthorizationId", "uploadReceiptDigestSha256", "processingVerificationDigestSha256", "verifiedAt"], "META_VIDEO_BINDING_INVALID");
  if (value.schemaVersion !== "1.0.0" || value.provider !== "META" || value.verificationState !== "VERIFIED" || value.processingState !== "READY") fail("META_VIDEO_NOT_READY");
  requireMetaId(value.adAccountId, "META_VIDEO_BINDING_INVALID");
  requireMetaId(value.videoId, "META_VIDEO_BINDING_INVALID");
  requireSafeId(value.uploadAuthorizationId, "META_VIDEO_BINDING_INVALID");
  for (const digest of [value.assetChecksumSha256, value.uploadConfigurationDigestSha256, value.uploadReceiptDigestSha256, value.processingVerificationDigestSha256]) requireSha(digest, "META_VIDEO_BINDING_INVALID");
  parseTime(value.verifiedAt, "META_VIDEO_BINDING_INVALID");
  if (asset.mediaType !== "VIDEO"
    || value.adAccountId !== adAccountId
    || value.assetId !== asset.assetId
    || value.assetVersion !== asset.version
    || value.assetChecksumSha256 !== asset.checksumSha256) fail("META_VIDEO_ASSET_BINDING_MISMATCH");
}

export function assertVerifiedMetaVideoThumbnailBinding(
  value: VerifiedMetaVideoThumbnailBinding,
  asset: ApprovedFinalAssetReference,
  adAccountId: string,
): void {
  assertExactKeys(value, [
    "schemaVersion", "provider", "verificationState", "bindingMode", "adAccountId",
    "sourceAssetId", "sourceAssetVersion", "sourceVideoChecksumSha256",
    "sourceHumanProductionApprovalId", "frameTimestampMilliseconds", "thumbnailChecksumSha256",
    "thumbnailDimensions", "thumbnailMimeType", "thumbnailHumanApprovalId", "providerImageHash",
    "imageUrl", "imageUrlPublicRetrievalVerified", "imageUrlImmutable",
    "imageUploadConfigurationDigestSha256", "imageUploadAuthorizationId",
    "imageUploadReceiptDigestSha256", "verificationDigestSha256", "verifiedAt",
  ], "META_VIDEO_THUMBNAIL_BINDING_INVALID");
  if (value.schemaVersion !== "1.0.0" || value.provider !== "META" || value.verificationState !== "VERIFIED") {
    fail("META_VIDEO_THUMBNAIL_NOT_VERIFIED");
  }
  requireMetaId(value.adAccountId, "META_VIDEO_THUMBNAIL_BINDING_INVALID");
  requireSafeId(value.sourceAssetId, "META_VIDEO_THUMBNAIL_BINDING_INVALID");
  requireSafeId(value.sourceAssetVersion, "META_VIDEO_THUMBNAIL_BINDING_INVALID");
  requireSafeId(value.sourceHumanProductionApprovalId, "META_VIDEO_THUMBNAIL_BINDING_INVALID");
  requireSafeId(value.thumbnailHumanApprovalId, "META_VIDEO_THUMBNAIL_BINDING_INVALID");
  requireSha(value.sourceVideoChecksumSha256, "META_VIDEO_THUMBNAIL_BINDING_INVALID");
  requireSha(value.thumbnailChecksumSha256, "META_VIDEO_THUMBNAIL_BINDING_INVALID");
  requireSha(value.verificationDigestSha256, "META_VIDEO_THUMBNAIL_BINDING_INVALID");
  const { verificationDigestSha256: _verificationDigest, ...verificationInput } = value;
  if (sha256(verificationInput) !== value.verificationDigestSha256) fail("META_VIDEO_THUMBNAIL_VERIFICATION_DIGEST_MISMATCH");
  if (!Number.isSafeInteger(value.frameTimestampMilliseconds) || value.frameTimestampMilliseconds < 0) {
    fail("META_VIDEO_THUMBNAIL_BINDING_INVALID");
  }
  assertExactKeys(value.thumbnailDimensions, ["width", "height"], "META_VIDEO_THUMBNAIL_BINDING_INVALID");
  if (!Number.isSafeInteger(value.thumbnailDimensions.width) || value.thumbnailDimensions.width <= 0
    || !Number.isSafeInteger(value.thumbnailDimensions.height) || value.thumbnailDimensions.height <= 0) {
    fail("META_VIDEO_THUMBNAIL_BINDING_INVALID");
  }
  if (!["image/png", "image/jpeg"].includes(value.thumbnailMimeType)) fail("META_VIDEO_THUMBNAIL_BINDING_INVALID");
  parseTime(value.verifiedAt, "META_VIDEO_THUMBNAIL_BINDING_INVALID");
  if (asset.mediaType !== "VIDEO" || value.adAccountId !== adAccountId
    || value.sourceAssetId !== asset.assetId || value.sourceAssetVersion !== asset.version
    || value.sourceVideoChecksumSha256 !== asset.checksumSha256
    || value.sourceHumanProductionApprovalId !== asset.approvalEvidence.approvalId) {
    fail("META_VIDEO_THUMBNAIL_SOURCE_MISMATCH");
  }
  if (value.bindingMode === "IMAGE_HASH") {
    if (value.providerImageHash === null || !META_IMAGE_HASH.test(value.providerImageHash)
      || value.imageUrl !== null || value.imageUrlPublicRetrievalVerified || value.imageUrlImmutable
      || value.imageUploadConfigurationDigestSha256 === null || value.imageUploadAuthorizationId === null
      || value.imageUploadReceiptDigestSha256 === null) fail("META_VIDEO_THUMBNAIL_IMAGE_HASH_INVALID");
    requireSha(value.imageUploadConfigurationDigestSha256, "META_VIDEO_THUMBNAIL_IMAGE_HASH_INVALID");
    requireSafeId(value.imageUploadAuthorizationId, "META_VIDEO_THUMBNAIL_IMAGE_HASH_INVALID");
    requireSha(value.imageUploadReceiptDigestSha256, "META_VIDEO_THUMBNAIL_IMAGE_HASH_INVALID");
  } else if (value.bindingMode === "IMAGE_URL") {
    if (value.providerImageHash !== null || value.imageUrl === null
      || !value.imageUrlPublicRetrievalVerified || !value.imageUrlImmutable
      || value.imageUploadConfigurationDigestSha256 !== null || value.imageUploadAuthorizationId !== null
      || value.imageUploadReceiptDigestSha256 !== null) fail("META_VIDEO_THUMBNAIL_IMAGE_URL_INVALID");
    let parsed: URL;
    try { parsed = new URL(value.imageUrl); } catch { fail("META_VIDEO_THUMBNAIL_IMAGE_URL_INVALID"); }
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.hash) {
      fail("META_VIDEO_THUMBNAIL_IMAGE_URL_INVALID");
    }
  } else {
    fail("META_VIDEO_THUMBNAIL_BINDING_INVALID");
  }
}

const CAMPAIGN_PAYLOAD_FIELDS = [
  "name",
  "objective",
  "special_ad_categories",
  "status",
  "is_adset_budget_sharing_enabled",
  "daily_budget",
  "bid_strategy",
] as const;

/** CBO-BID: the only bid strategy a CBO Campaign may carry. Meta defaults an unset CBO Campaign to a bid cap. */
export const CBO_CAMPAIGN_BID_STRATEGY = "LOWEST_COST_WITHOUT_CAP";

/**
 * REGIONAL-ID: Malaysia regional regulation. Without the verified advertiser (beneficiary) and payer, Meta rejects
 * an Ad Set (code 100, subcode 3858634, "缺少广告主"). Format and values as on the Owner's own Ad Sets (Graph GET).
 */
export const MY_REGIONAL_REGULATED_CATEGORIES = ["MALAYSIA_UNIVERSAL", "VOLUNTARY_VERIFICATION"] as const;
export interface AdSetRegionalRegulation {
  categories: string[];
  identities: { universal_beneficiary: string; universal_payer: string };
}

/** The only approved regional regulation value: the Malaysia categories plus two verified identity IDs. */
export function assertAdSetRegionalRegulation(categories: unknown, identities: unknown, code = "ADSET_REGIONAL_REGULATION_INVALID"): void {
  if (!Array.isArray(categories) || canonicalJson(categories) !== canonicalJson(MY_REGIONAL_REGULATED_CATEGORIES)) fail(code);
  if (!identities || Array.isArray(identities) || typeof identities !== "object") fail(code);
  const value = identities as Record<string, unknown>;
  if (Object.keys(value).length !== 2) fail(code);
  for (const key of ["universal_beneficiary", "universal_payer"]) {
    if (typeof value[key] !== "string" || !META_ID.test(value[key])) fail(code);
  }
}

export function assertCampaignCreatePayload(payload: JsonObject): void {
  assertExactKeys(payload, CAMPAIGN_PAYLOAD_FIELDS, "CAMPAIGN_PAYLOAD_FIELD_NOT_APPROVED");
  if (typeof payload.name !== "string" || payload.name.trim() !== payload.name || payload.name.length < 1 || payload.name.length > 255) {
    fail("CAMPAIGN_NAME_INVALID");
  }
  if (typeof payload.objective !== "string" || !/^OUTCOME_[A-Z_]{2,80}$/.test(payload.objective)) {
    fail("CAMPAIGN_OBJECTIVE_INVALID");
  }
  if (!Array.isArray(payload.special_ad_categories)
    || payload.special_ad_categories.some((value) => typeof value !== "string" || !/^[A-Z_]{2,80}$/.test(value))) {
    fail("CAMPAIGN_SPECIAL_AD_CATEGORIES_INVALID");
  }
  if (payload.status !== "PAUSED") fail("NON_DELIVERING_STATE_REQUIRED");
  // FIX7: is_adset_budget_sharing_enabled is an ABO-only Meta parameter. A CBO Campaign (daily_budget on the
  // Campaign) must not send it; Meta rejects the pair (HTTP 400, code 100, subcode 4834002). ABO sends false.
  const sharing = payload.is_adset_budget_sharing_enabled;
  if (sharing !== undefined && typeof sharing !== "boolean") fail("CAMPAIGN_ADSET_BUDGET_SHARING_INVALID");
  const daily = payloadMinorUnits(payload.daily_budget, "BUDGET_PAYLOAD_INVALID");
  if (daily !== null) {
    if (sharing === false) fail("CAMPAIGN_PAYLOAD_FIELD_NOT_APPROVED");
    if (sharing !== undefined) fail("CAMPAIGN_CBO_BUDGET_SHARING_PARAMETER_FORBIDDEN");
    if (daily <= 0) fail("CAMPAIGN_CBO_BUDGET_INVALID");
    // CBO-BID: an unset CBO bid strategy became LOWEST_COST_WITH_BID_CAP on Meta (Campaign 52583318497209),
    // so every Ad Set was then rejected for a missing bid_amount (HTTP 400, code 100, subcode 1815857).
    if (payload.bid_strategy !== CBO_CAMPAIGN_BID_STRATEGY) fail("CAMPAIGN_CBO_BID_STRATEGY_REQUIRED");
  } else {
    if (sharing !== false) fail("CAMPAIGN_ADSET_BUDGET_SHARING_INVALID");
    // ABO bidding stays on the Ad Set.
    if (payload.bid_strategy !== undefined) fail("CAMPAIGN_PAYLOAD_FIELD_NOT_APPROVED");
  }
}

const AD_PAYLOAD_FIELDS = ["name", "adset_id", "creative", "status"] as const;

export function assertAdCreatePayload(payload: JsonObject): void {
  assertExactKeys(payload, AD_PAYLOAD_FIELDS, "AD_PAYLOAD_FIELD_NOT_APPROVED");
  if (typeof payload.name !== "string" || payload.name.trim() !== payload.name
    || payload.name.length < 1 || payload.name.length > 255) fail("AD_NAME_INVALID");
  requireMetaId(typeof payload.adset_id === "string" ? payload.adset_id : null, "AD_ADSET_ID_INVALID");
  const creative = payload.creative;
  if (!creative || Array.isArray(creative) || typeof creative !== "object") fail("AD_CREATIVE_BINDING_INVALID");
  assertExactKeys(creative, ["creative_id"], "AD_CREATIVE_BINDING_INVALID");
  requireMetaId(typeof creative.creative_id === "string" ? creative.creative_id : null, "AD_CREATIVE_BINDING_INVALID");
  if (payload.status !== "PAUSED") fail("NON_DELIVERING_STATE_REQUIRED");
}

function assertCampaignExecutionBinding(request: MetaExecutionRequest): void {
  const binding = request.campaignBinding;
  if (!binding) fail("CAMPAIGN_AUTHORITY_BINDING_MISSING");
  assertExactKeys(binding, [
    "schemaVersion", "internalCampaignId", "taskId", "adsOutput", "activeBrain",
    "adsPlanApprovalId", "adAccountId", "campaignName", "objective", "status",
    "specialAdCategories", "isAdSetBudgetSharingEnabled", "campaignBudgetUsed", "provenance",
  ], "CAMPAIGN_AUTHORITY_BINDING_INVALID");
  assertExactKeys(binding.adsOutput, ["id", "version"], "CAMPAIGN_AUTHORITY_BINDING_INVALID");
  assertExactKeys(binding.activeBrain, ["versionId", "digestSha256"], "CAMPAIGN_AUTHORITY_BINDING_INVALID");
  assertExactKeys(binding.provenance, ["classification", "authority", "approvedBy", "approvedAt", "sourceEvidence"], "CAMPAIGN_AUTHORITY_BINDING_INVALID");
  if (binding.schemaVersion !== "1.0.0" || binding.status !== "PAUSED"
    || typeof binding.isAdSetBudgetSharingEnabled !== "boolean" || typeof binding.campaignBudgetUsed !== "boolean"
    || binding.isAdSetBudgetSharingEnabled !== false
    || binding.provenance.classification !== "HUMAN_APPROVED") {
    fail("CAMPAIGN_AUTHORITY_BINDING_INVALID");
  }
  for (const id of [
    binding.internalCampaignId, binding.taskId, binding.adsOutput.id, binding.adsOutput.version,
    binding.activeBrain.versionId, binding.adsPlanApprovalId, binding.adAccountId,
    binding.provenance.authority, binding.provenance.approvedBy,
  ]) requireSafeId(id, "CAMPAIGN_AUTHORITY_BINDING_INVALID");
  requireMetaId(binding.adAccountId, "CAMPAIGN_AUTHORITY_BINDING_INVALID");
  requireSha(binding.activeBrain.digestSha256, "CAMPAIGN_AUTHORITY_BINDING_INVALID");
  parseTime(binding.provenance.approvedAt, "CAMPAIGN_AUTHORITY_BINDING_INVALID");
  if (!binding.provenance.sourceEvidence.trim()) fail("CAMPAIGN_AUTHORITY_BINDING_INVALID");

  assertCampaignCreatePayload(request.payload);
  const expectedPayload: JsonObject = {
    name: binding.campaignName,
    objective: binding.objective,
    special_ad_categories: binding.specialAdCategories,
    status: binding.status,
    ...(binding.campaignBudgetUsed ? { daily_budget: request.budgetBoundary?.maximumDailyMinorUnits ?? null,
      bid_strategy: CBO_CAMPAIGN_BID_STRATEGY }
      : { is_adset_budget_sharing_enabled: binding.isAdSetBudgetSharingEnabled }),
  };
  if (canonicalJson(request.payload) !== canonicalJson(expectedPayload)) fail("CAMPAIGN_CONFIGURATION_BINDING_MISMATCH");
  if (canonicalJson(request.readBack.expected) !== canonicalJson(expectedPayload)
    || Object.keys(expectedPayload).some((field) => !request.readBack.fields.includes(field))) {
    fail("CAMPAIGN_READBACK_CONTRACT_INCOMPLETE");
  }
  if (binding.taskId !== request.taskId
    || canonicalJson(binding.adsOutput) !== canonicalJson(request.adsOutput)
    || canonicalJson(binding.activeBrain) !== canonicalJson(request.activeBrain)
    || binding.adsPlanApprovalId !== request.planApproval.approvalId
    || binding.adAccountId !== request.connection.adAccountId) {
    fail("CAMPAIGN_AUTHORITY_BINDING_MISMATCH");
  }
  if ((binding.campaignBudgetUsed
      ? request.budgetBoundary === null || request.budgetBoundary.maximumDailyMinorUnits === null
      : request.budgetBoundary !== null)
    || request.creativeAsset !== null
    || request.verifiedVideoBinding !== null || request.verifiedVideoThumbnailBinding !== null
    || request.pageIdentityId !== null || request.copy !== null || request.headline !== null) {
    fail("CAMPAIGN_BOUNDARY_INVALID");
  }
}

const ADSET_PAYLOAD_FIELDS = [
  "name", "campaign_id", "daily_budget", "lifetime_budget", "start_time", "end_time",
  "targeting", "optimization_goal", "billing_event", "bid_strategy", "bid_amount",
  "destination_type", "promoted_object", "attribution_spec", "status",
  "regional_regulated_categories", "regional_regulation_identities",
] as const;

const ADSET_TARGETING_FIELDS = [
  "geo_locations", "age_min", "age_max", "genders", "locales", "interests",
  "custom_audiences", "excluded_custom_audiences", "publisher_platforms",
  "facebook_positions", "instagram_positions", "messenger_positions",
  "audience_network_positions", "device_platforms", "targeting_automation",
] as const;

export function assertAdSetCreatePayload(payload: JsonObject): void {
  assertExactKeys(payload, ADSET_PAYLOAD_FIELDS, "ADSET_PAYLOAD_FIELD_NOT_APPROVED");
  if (typeof payload.name !== "string" || payload.name.trim() !== payload.name
    || payload.name.length < 1 || payload.name.length > 255) fail("ADSET_NAME_INVALID");
  requireMetaId(typeof payload.campaign_id === "string" ? payload.campaign_id : null, "ADSET_CAMPAIGN_ID_INVALID");
  if (payload.status !== "PAUSED") fail("NON_DELIVERING_STATE_REQUIRED");
  const daily = payloadMinorUnits(payload.daily_budget, "BUDGET_PAYLOAD_INVALID");
  const lifetime = payloadMinorUnits(payload.lifetime_budget, "BUDGET_PAYLOAD_INVALID");
  const campaignCbo = daily === null && lifetime === null;
  if (!campaignCbo && ((daily === null) === (lifetime === null) || (daily ?? lifetime ?? 0) <= 0)) fail("ADSET_EXACT_BUDGET_REQUIRED");
  if (typeof payload.start_time !== "string" || typeof payload.end_time !== "string") fail("SCHEDULE_INVALID");
  const targeting = payload.targeting;
  if (!targeting || Array.isArray(targeting) || typeof targeting !== "object") fail("ADSET_TARGETING_INVALID");
  assertExactKeys(targeting, ADSET_TARGETING_FIELDS, "ADSET_TARGETING_FIELD_NOT_APPROVED");
  const geo = targeting.geo_locations;
  if (!geo || Array.isArray(geo) || typeof geo !== "object") fail("ADSET_TARGETING_INVALID");
  assertExactKeys(geo, ["countries", "custom_locations"], "ADSET_TARGETING_FIELD_NOT_APPROVED");
  const countriesValid = geo.countries === undefined || (Array.isArray(geo.countries)
    && geo.countries.every((country) => typeof country === "string" && /^[A-Z]{2}$/.test(country)));
  const locationsValid = geo.custom_locations === undefined || (Array.isArray(geo.custom_locations)
    && geo.custom_locations.every(location => location && !Array.isArray(location) && typeof location === "object"
      && typeof location.latitude === "number" && location.latitude >= -90 && location.latitude <= 90
      && typeof location.longitude === "number" && location.longitude >= -180 && location.longitude <= 180
      && Number.isInteger(location.radius) && Number(location.radius) >= 1 && Number(location.radius) <= 80
      && location.distance_unit === "kilometer"));
  if (!countriesValid || !locationsValid
    || (!(Array.isArray(geo.countries) && geo.countries.length) && !(Array.isArray(geo.custom_locations) && geo.custom_locations.length))) {
    fail("ADSET_TARGETING_INVALID");
  }
  for (const key of ["age_min", "age_max"] as const) {
    if (!Number.isSafeInteger(targeting[key]) || Number(targeting[key]) < 13 || Number(targeting[key]) > 65) {
      fail("ADSET_TARGETING_INVALID");
    }
  }
  if (Number(targeting.age_max) < Number(targeting.age_min)) fail("ADSET_TARGETING_INVALID");
  if (!Array.isArray(targeting.publisher_platforms) || targeting.publisher_platforms.length === 0) {
    fail("ADSET_PLACEMENT_INVALID");
  }
  if (!Array.isArray(targeting.device_platforms) || targeting.device_platforms.length === 0) {
    fail("ADSET_PLACEMENT_INVALID");
  }
  if (targeting.publisher_platforms.includes("facebook")
    && (!Array.isArray(targeting.facebook_positions) || targeting.facebook_positions.length === 0)) {
    fail("ADSET_PLACEMENT_INVALID");
  }
  const automation = targeting.targeting_automation;
  if (!automation || Array.isArray(automation) || typeof automation !== "object") fail("ADSET_TARGETING_AUTOMATION_REQUIRED");
  assertExactKeys(automation, ["advantage_audience"], "ADSET_TARGETING_AUTOMATION_INVALID");
  if (![0, 1].includes(Number(automation.advantage_audience))) fail("ADSET_TARGETING_AUTOMATION_INVALID");
  for (const key of ["optimization_goal", "billing_event"] as const) {
    if (typeof payload[key] !== "string" || !/^[A-Z][A-Z0-9_]{1,79}$/.test(payload[key])) {
      fail("ADSET_DELIVERY_CONFIGURATION_INVALID");
    }
  }
  const bidAmount = payloadMinorUnits(payload.bid_amount, "ADSET_BID_CONFIGURATION_INVALID");
  if (campaignCbo) {
    // CBO-BID: under CBO the Campaign owns the bid strategy; the Ad Set sends neither bid field.
    if (payload.bid_strategy !== undefined || bidAmount !== null) fail("ADSET_CBO_BID_PARAMETER_FORBIDDEN");
  } else {
    if (typeof payload.bid_strategy !== "string" || !/^[A-Z][A-Z0-9_]{1,79}$/.test(payload.bid_strategy)) {
      fail("ADSET_DELIVERY_CONFIGURATION_INVALID");
    }
    if (payload.bid_strategy === "LOWEST_COST_WITHOUT_CAP" && bidAmount !== null) fail("ADSET_BID_CONFIGURATION_INVALID");
    if (payload.bid_strategy !== "LOWEST_COST_WITHOUT_CAP" && (bidAmount === null || bidAmount <= 0)) {
      fail("ADSET_BID_CONFIGURATION_INVALID");
    }
  }
  if (payload.destination_type !== undefined
    && (typeof payload.destination_type !== "string" || !/^[A-Z][A-Z0-9_]{1,79}$/.test(payload.destination_type))) {
    fail("ADSET_DESTINATION_INVALID");
  }
  if (payload.promoted_object !== undefined
    && (!payload.promoted_object || Array.isArray(payload.promoted_object) || typeof payload.promoted_object !== "object")) {
    fail("ADSET_PROMOTED_OBJECT_INVALID");
  }
  if (payload.attribution_spec !== undefined && !Array.isArray(payload.attribution_spec)) fail("ADSET_ATTRIBUTION_INVALID");
  // REGIONAL-ID: both regional fields together, or neither.
  if ((payload.regional_regulated_categories === undefined) !== (payload.regional_regulation_identities === undefined)) {
    fail("ADSET_REGIONAL_REGULATION_INVALID");
  }
  if (payload.regional_regulated_categories !== undefined) {
    assertAdSetRegionalRegulation(payload.regional_regulated_categories, payload.regional_regulation_identities);
  }
}

function assertAdSetExecutionBinding(request: MetaExecutionRequest): void {
  const binding = request.adSetBinding;
  if (!binding) fail("ADSET_AUTHORITY_BINDING_MISSING");
  assertExactKeys(binding, [
    "schemaVersion", "internalAdSetId", "realCampaignId", "taskId", "adsOutput", "activeBrain",
    "adsPlanApprovalId", "adAccountId", "adSetName", "budgetType", "budgetMinorUnits",
    "optimizationGoal", "billingEvent", "bidStrategy", "bidAmountMinorUnits", "destinationType",
    "promotedObject", "promotedObjectOmissionApproved", "attributionSpec", "attributionOmissionApproved",
    "targeting", "status", "provenance", "regionalRegulation",
  ], "ADSET_AUTHORITY_BINDING_INVALID");
  if (binding.regionalRegulation !== undefined) {
    if (!binding.regionalRegulation || typeof binding.regionalRegulation !== "object") fail("ADSET_REGIONAL_REGULATION_INVALID");
    assertExactKeys(binding.regionalRegulation, ["categories", "identities"], "ADSET_REGIONAL_REGULATION_INVALID");
    assertAdSetRegionalRegulation(binding.regionalRegulation.categories, binding.regionalRegulation.identities);
  }
  assertExactKeys(binding.adsOutput, ["id", "version"], "ADSET_AUTHORITY_BINDING_INVALID");
  assertExactKeys(binding.activeBrain, ["versionId", "digestSha256"], "ADSET_AUTHORITY_BINDING_INVALID");
  assertExactKeys(binding.provenance, ["classification", "authority", "approvedBy", "approvedAt", "sourceEvidence"], "ADSET_AUTHORITY_BINDING_INVALID");
  if (binding.schemaVersion !== "1.0.0" || binding.status !== "PAUSED"
    || binding.provenance.classification !== "HUMAN_APPROVED"
    || !["DAILY", "LIFETIME", "CAMPAIGN_CBO"].includes(binding.budgetType)
    || !Number.isSafeInteger(binding.budgetMinorUnits)
    || (binding.budgetType === "CAMPAIGN_CBO" ? binding.budgetMinorUnits !== 0 : binding.budgetMinorUnits <= 0)) {
    fail("ADSET_AUTHORITY_BINDING_INVALID");
  }
  // CBO-BID: a CBO Ad Set inherits the Campaign's uncapped strategy and never has its own bid amount.
  if (binding.budgetType === "CAMPAIGN_CBO"
    && (binding.bidStrategy !== CBO_CAMPAIGN_BID_STRATEGY || binding.bidAmountMinorUnits !== null)) {
    fail("ADSET_CBO_BID_PARAMETER_FORBIDDEN");
  }
  for (const id of [
    binding.internalAdSetId, binding.taskId, binding.adsOutput.id, binding.adsOutput.version,
    binding.activeBrain.versionId, binding.adsPlanApprovalId, binding.adAccountId,
    binding.provenance.authority, binding.provenance.approvedBy,
  ]) requireSafeId(id, "ADSET_AUTHORITY_BINDING_INVALID");
  requireMetaId(binding.realCampaignId, "ADSET_AUTHORITY_BINDING_INVALID");
  requireMetaId(binding.adAccountId, "ADSET_AUTHORITY_BINDING_INVALID");
  requireSha(binding.activeBrain.digestSha256, "ADSET_AUTHORITY_BINDING_INVALID");
  parseTime(binding.provenance.approvedAt, "ADSET_AUTHORITY_BINDING_INVALID");
  if (!binding.provenance.sourceEvidence.trim()) fail("ADSET_AUTHORITY_BINDING_INVALID");
  if ((binding.promotedObject === null) === !binding.promotedObjectOmissionApproved
    || (binding.attributionSpec === null) === !binding.attributionOmissionApproved) {
    fail("ADSET_OPTIONAL_DECISION_NOT_EXPLICIT");
  }

  assertAdSetCreatePayload(request.payload);
  const expectedPayload: JsonObject = {
    name: binding.adSetName,
    campaign_id: binding.realCampaignId,
    ...(binding.budgetType === "CAMPAIGN_CBO" ? {}
      : { [binding.budgetType === "DAILY" ? "daily_budget" : "lifetime_budget"]: binding.budgetMinorUnits }),
    start_time: request.schedule.startAt,
    end_time: request.schedule.endAt,
    targeting: binding.targeting,
    optimization_goal: binding.optimizationGoal,
    billing_event: binding.billingEvent,
    ...(binding.budgetType === "CAMPAIGN_CBO" ? {} : { bid_strategy: binding.bidStrategy,
      ...(binding.bidAmountMinorUnits === null ? {} : { bid_amount: binding.bidAmountMinorUnits }) }),
    ...(binding.destinationType === null ? {} : { destination_type: binding.destinationType }),
    ...(binding.promotedObject === null ? {} : { promoted_object: binding.promotedObject }),
    ...(binding.attributionSpec === null ? {} : { attribution_spec: binding.attributionSpec }),
    ...(binding.regionalRegulation === undefined ? {} : {
      regional_regulated_categories: binding.regionalRegulation.categories,
      regional_regulation_identities: binding.regionalRegulation.identities }),
    status: binding.status,
  };
  if (canonicalJson(request.payload) !== canonicalJson(expectedPayload)) fail("ADSET_CONFIGURATION_BINDING_MISMATCH");
  if (canonicalJson(request.readBack.expected) !== canonicalJson(expectedPayload)
    || Object.keys(expectedPayload).some((field) => !request.readBack.fields.includes(field))) {
    fail("ADSET_READBACK_CONTRACT_INCOMPLETE");
  }
  if (binding.taskId !== request.taskId
    || canonicalJson(binding.adsOutput) !== canonicalJson(request.adsOutput)
    || canonicalJson(binding.activeBrain) !== canonicalJson(request.activeBrain)
    || binding.adsPlanApprovalId !== request.planApproval.approvalId
    || binding.adAccountId !== request.connection.adAccountId
    || binding.realCampaignId !== request.parentObjectIds.campaignId) {
    fail("ADSET_AUTHORITY_BINDING_MISMATCH");
  }
  if (request.campaignBinding !== undefined || request.creativeAsset !== null
    || request.verifiedVideoBinding !== null || request.verifiedVideoThumbnailBinding !== null
    || request.pageIdentityId !== null || request.copy !== null || request.headline !== null) {
    fail("ADSET_BOUNDARY_INVALID");
  }
}

function assertParentBinding(request: MetaExecutionRequest): void {
  const { campaignId, adSetId, creativeId } = request.parentObjectIds;
  if (request.action === "CAMPAIGN_CREATE") {
    if (request.adSetBinding !== undefined || request.objectType !== "CAMPAIGN" || campaignId !== null || adSetId !== null || creativeId !== null) fail("PARENT_BINDING_INVALID");
    assertCampaignExecutionBinding(request);
  } else if (request.action === "ADSET_CREATE") {
    if (request.campaignBinding !== undefined) fail("CAMPAIGN_AUTHORITY_BINDING_INVALID");
    if (request.objectType !== "AD_SET" || adSetId !== null || creativeId !== null) fail("PARENT_BINDING_INVALID");
    requireMetaId(campaignId, "PARENT_BINDING_INVALID");
    if (request.payload.campaign_id !== campaignId) fail("PARENT_BINDING_INVALID");
    assertAdSetExecutionBinding(request);
  } else if (request.action === "CREATIVE_CREATE") {
    if (request.campaignBinding !== undefined || request.adSetBinding !== undefined) fail("CAMPAIGN_AUTHORITY_BINDING_INVALID");
    if (request.objectType !== "CREATIVE" || campaignId !== null || adSetId !== null || creativeId !== null) fail("PARENT_BINDING_INVALID");
  } else if (request.action === "AD_CREATE") {
    if (request.campaignBinding !== undefined || request.adSetBinding !== undefined) fail("CAMPAIGN_AUTHORITY_BINDING_INVALID");
    if (request.objectType !== "AD") fail("PARENT_BINDING_INVALID");
    requireMetaId(campaignId, "PARENT_BINDING_INVALID");
    requireMetaId(adSetId, "PARENT_BINDING_INVALID");
    requireMetaId(creativeId, "PARENT_BINDING_INVALID");
    if (request.payload.adset_id !== adSetId) fail("PARENT_BINDING_INVALID");
    const creative = request.payload.creative;
    if (!creative || Array.isArray(creative) || typeof creative !== "object" || creative.creative_id !== creativeId) fail("PARENT_BINDING_INVALID");
    assertAdCreatePayload(request.payload);
    const adName = request.payload.name;
    if (typeof adName !== "string") fail("AD_NAME_INVALID");
    const expectedReadBack: JsonObject = { name: adName, status: "PAUSED" };
    if (canonicalJson(request.readBack.expected) !== canonicalJson(expectedReadBack)
      || ["name", "creative"].some((field) => !request.readBack.fields.includes(field))) {
      fail("AD_READBACK_CONTRACT_INCOMPLETE");
    }
    if (request.budgetBoundary !== null) fail("AD_BOUNDARY_INVALID");
  } else if (request.action === "PUBLISH_ACTIVATE") {
    if (request.campaignBinding !== undefined || request.adSetBinding !== undefined) fail("CAMPAIGN_AUTHORITY_BINDING_INVALID");
    if (![campaignId, adSetId, creativeId].some((id) => id !== null)) fail("PARENT_BINDING_INVALID");
  }
}

function assertNonDeliveringCreate(request: MetaExecutionRequest): void {
  if (request.action === "PUBLISH_ACTIVATE") return;
  if (request.executionAuthorization.purpose !== "CREATE_NON_DELIVERING") fail("AUTHORIZATION_PURPOSE_MISMATCH");
  if (request.budgetBoundary && request.budgetBoundary.spendAuthorized !== false) fail("SPEND_AUTHORIZATION_PROHIBITED");
  if (["CAMPAIGN_CREATE", "ADSET_CREATE", "AD_CREATE"].includes(request.action) && request.payload.status !== "PAUSED") fail("NON_DELIVERING_STATE_REQUIRED");
  if (request.action === "CREATIVE_CREATE") {
    if (!request.creativeAsset) fail("BRAND_ASSET_MISSING");
    assertApprovedFinalAssetReference(request.creativeAsset);
    requireMetaId(request.pageIdentityId, "META_PAGE_IDENTITY_MISSING");
    if (!request.copy?.trim()) fail("CREATIVE_CONFIGURATION_INCOMPLETE");
    const story = request.payload.object_story_spec;
    if (!story || Array.isArray(story) || typeof story !== "object" || story.page_id !== request.pageIdentityId) fail("META_PAGE_BINDING_MISMATCH");
    const content = story.link_data ?? story.video_data;
    if (!content || Array.isArray(content) || typeof content !== "object") fail("CREATIVE_CONFIGURATION_INCOMPLETE");
    if (story.link_data) {
      const provider = request.creativeAsset.providerAssetBinding;
      if (request.creativeAsset.mediaType !== "IMAGE"
        || provider.provider !== "META"
        || provider.adAccountId !== request.connection.adAccountId
        || content.image_hash !== provider.imageHash) fail("META_IMAGE_HASH_BINDING_MISMATCH");
      if (request.verifiedVideoBinding !== null) fail("META_VIDEO_BINDING_INVALID");
      if (request.verifiedVideoThumbnailBinding !== null) fail("META_VIDEO_THUMBNAIL_BINDING_INVALID");
    } else if (story.video_data) {
      if (request.creativeAsset.mediaType !== "VIDEO" || request.verifiedVideoBinding === null) fail("META_VIDEO_BINDING_MISSING");
      assertVerifiedMetaVideoBinding(request.verifiedVideoBinding, request.creativeAsset, request.connection.adAccountId);
      if (content.video_id !== request.verifiedVideoBinding.videoId) fail("META_VIDEO_ID_BINDING_MISMATCH");
      if (request.verifiedVideoThumbnailBinding === null) fail("META_VIDEO_THUMBNAIL_BINDING_MISSING");
      assertVerifiedMetaVideoThumbnailBinding(request.verifiedVideoThumbnailBinding, request.creativeAsset, request.connection.adAccountId);
      const hasImageHash = Object.hasOwn(content, "image_hash");
      const hasImageUrl = Object.hasOwn(content, "image_url");
      if (hasImageHash === hasImageUrl) fail("META_VIDEO_THUMBNAIL_EXACTLY_ONE_REQUIRED");
      if (request.verifiedVideoThumbnailBinding.bindingMode === "IMAGE_HASH") {
        if (!hasImageHash || content.image_hash !== request.verifiedVideoThumbnailBinding.providerImageHash) {
          fail("META_VIDEO_THUMBNAIL_IMAGE_HASH_MISMATCH");
        }
      } else if (!hasImageUrl || content.image_url !== request.verifiedVideoThumbnailBinding.imageUrl) {
        fail("META_VIDEO_THUMBNAIL_IMAGE_URL_MISMATCH");
      }
    } else {
      fail("CREATIVE_CONFIGURATION_INCOMPLETE");
    }
    const callToAction = content.call_to_action;
    const callToActionValue = callToAction && !Array.isArray(callToAction) && typeof callToAction === "object" ? callToAction.value : null;
    const destination = content.link ?? (callToActionValue && !Array.isArray(callToActionValue) && typeof callToActionValue === "object" ? callToActionValue.link : null);
    if (!callToAction || Array.isArray(callToAction) || typeof callToAction !== "object" || callToAction.type !== request.cta || destination !== request.destination || content.message !== request.copy) fail("CREATIVE_CONFIGURATION_BINDING_MISMATCH");
    const providerHeadline = story.link_data ? content.name : content.title;
    if (request.headline !== null && providerHeadline !== request.headline) fail("CREATIVE_CONFIGURATION_BINDING_MISMATCH");
    if (!Object.hasOwn(request.readBack.expected, "object_story_spec")) fail("CREATIVE_READBACK_CONTRACT_INCOMPLETE");
  }
}

function payloadMinorUnits(value: JsonValue | undefined, code: string): number | null {
  if (value === undefined || value === null) return null;
  const parsed = typeof value === "number" ? value : typeof value === "string" && /^\d+$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isSafeInteger(parsed) || parsed < 0) fail(code);
  return parsed;
}

function assertBudgetAndScheduleBinding(request: MetaExecutionRequest, now: Date): void {
  const daily = payloadMinorUnits(request.payload.daily_budget, "BUDGET_PAYLOAD_INVALID");
  const lifetime = payloadMinorUnits(request.payload.lifetime_budget, "BUDGET_PAYLOAD_INVALID");
  if ((daily !== null || lifetime !== null) && request.budgetBoundary === null) fail("BUDGET_BOUNDARY_MISSING");
  if (request.budgetBoundary) {
    if (daily !== null && (request.budgetBoundary.maximumDailyMinorUnits === null || daily > request.budgetBoundary.maximumDailyMinorUnits)) fail("BUDGET_BOUNDARY_EXCEEDED");
    if (lifetime !== null && (request.budgetBoundary.maximumLifetimeMinorUnits === null || lifetime > request.budgetBoundary.maximumLifetimeMinorUnits)) fail("BUDGET_BOUNDARY_EXCEEDED");
  }
  if (request.action === "ADSET_CREATE") {
    if (request.payload.start_time !== request.schedule.startAt || request.payload.end_time !== request.schedule.endAt) fail("SCHEDULE_BINDING_MISMATCH");
    if (Date.parse(request.schedule.startAt) <= now.getTime()) fail("ADSET_SCHEDULE_EXPIRED");
  }
}

function assertApprovalBindings(request: MetaExecutionRequest, now: Date): void {
  const plan = request.planApproval;
  if (plan.approvalType !== "ADS_PLAN_APPROVAL" || plan.status !== "APPROVED" || plan.adsOutputId !== request.adsOutput.id || plan.adsOutputVersion !== request.adsOutput.version) fail("ADS_PLAN_APPROVAL_INVALID");
  for (const id of [plan.approvalId, plan.approvedBy]) requireSafeId(id, "ADS_PLAN_APPROVAL_INVALID");
  parseTime(plan.approvedAt, "ADS_PLAN_APPROVAL_INVALID");

  const auth = request.executionAuthorization;
  if (auth.approvalType !== "META_EXECUTION_AUTHORIZATION") fail("META_EXECUTION_AUTHORIZATION_MISSING");
  const exact = auth.taskId === request.taskId
    && auth.adsOutputId === request.adsOutput.id
    && auth.adsOutputVersion === request.adsOutput.version
    && auth.brainVersionId === request.activeBrain.versionId
    && auth.brainDigestSha256 === request.activeBrain.digestSha256
    && auth.connectionId === request.connection.connectionId
    && auth.adAccountId === request.connection.adAccountId
    && auth.action === request.action
    && auth.configurationDigestSha256 === request.configurationDigestSha256
    && canonicalJson(auth.parentObjectIds) === canonicalJson(request.parentObjectIds)
    && auth.singleUse === true
    && auth.automaticRetryAllowed === false;
  if (!exact) fail("META_EXECUTION_AUTHORIZATION_BINDING_MISMATCH");
  if (request.action === "PUBLISH_ACTIVATE" ? auth.purpose !== "PUBLISH_ACTIVATE" : auth.purpose !== "CREATE_NON_DELIVERING") fail("AUTHORIZATION_PURPOSE_MISMATCH");
  for (const id of [auth.authorizationId, auth.authorizedBy, auth.idempotencyKey]) requireSafeId(id, "META_EXECUTION_AUTHORIZATION_INVALID");
  requireSha(auth.authorizationDigestSha256, "META_EXECUTION_AUTHORIZATION_INVALID");
  requireSha(auth.brainDigestSha256, "META_EXECUTION_AUTHORIZATION_INVALID");
  requireSha(auth.configurationDigestSha256, "META_EXECUTION_AUTHORIZATION_INVALID");
  if (computeMetaExecutionAuthorizationDigest(auth) !== auth.authorizationDigestSha256) fail("AUTHORIZATION_DIGEST_MISMATCH");
  const authorizedAt = parseTime(auth.authorizedAt, "META_EXECUTION_AUTHORIZATION_INVALID");
  const notBefore = parseTime(auth.notBefore, "META_EXECUTION_AUTHORIZATION_INVALID");
  const expiresAt = parseTime(auth.expiresAt, "META_EXECUTION_AUTHORIZATION_INVALID");
  if (authorizedAt > notBefore || expiresAt <= notBefore || expiresAt - notBefore > 15 * 60_000) fail("AUTHORIZATION_WINDOW_INVALID");
  if (now.getTime() < notBefore || now.getTime() >= expiresAt) fail("AUTHORIZATION_EXPIRED");
}

export function assertMetaExecutionRequest(request: MetaExecutionRequest, now = new Date()): void {
  assertCredentialFree(request);
  if (request.schemaVersion !== "1.0.0" || !META_WRITE_ACTIONS.includes(request.action)) fail("EXECUTION_CONTRACT_INVALID");
  for (const id of [request.taskId, request.adsOutput.id, request.adsOutput.version, request.activeBrain.versionId, request.connection.connectionId]) requireSafeId(id, "EXECUTION_CONTRACT_INVALID");
  requireMetaId(request.connection.adAccountId, "ACCOUNT_BINDING_INVALID");
  if (!/^v\d+\.\d+$/.test(request.connection.graphVersion)) fail("GRAPH_VERSION_INVALID");
  requireSha(request.activeBrain.digestSha256, "BRAIN_BINDING_INVALID");
  requireSha(request.configurationDigestSha256, "CONFIGURATION_DIGEST_INVALID");
  if (computeMetaExecutionConfigurationDigest(request) !== request.configurationDigestSha256) fail("CONFIGURATION_DIGEST_MISMATCH");
  if (!request.cta.trim() || !request.destination.trim()) fail("CTA_DESTINATION_MISSING");
  if (!request.trackingLimitation.trim() || request.trackingLimitation.length > 1_000) fail("TRACKING_LIMITATION_MISSING");
  if (!request.readBack.fields.length || !Object.keys(request.readBack.expected).length || request.readBack.fields.some((field) => !FIELD.test(field)) || new Set(request.readBack.fields).size !== request.readBack.fields.length) fail("READBACK_CONTRACT_INVALID");
  const start = parseTime(request.schedule.startAt, "SCHEDULE_INVALID");
  const end = parseTime(request.schedule.endAt, "SCHEDULE_INVALID");
  if (end <= start) fail("SCHEDULE_INVALID");
  if (request.budgetBoundary) {
    const budget = request.budgetBoundary;
    if (!/^[A-Z]{3}$/.test(budget.currency) || budget.spendAuthorized !== false) fail("BUDGET_BOUNDARY_INVALID");
    for (const value of [budget.maximumDailyMinorUnits, budget.maximumLifetimeMinorUnits]) if (value !== null && (!Number.isSafeInteger(value) || value < 0)) fail("BUDGET_BOUNDARY_INVALID");
  }
  assertParentBinding(request);
  assertApprovalBindings(request, now);
  assertNonDeliveringCreate(request);
  assertBudgetAndScheduleBinding(request, now);
}
