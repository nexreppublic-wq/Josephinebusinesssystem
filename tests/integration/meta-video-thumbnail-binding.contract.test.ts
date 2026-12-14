import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  FileMetaExecutionJournal,
  MetaExecutionContractError,
  MetaExecutionJournalError,
  MetaImageUploadExecutionCore,
  MetaVideoThumbnailBindingError,
  assertMetaExecutionRequest,
  assertMetaImageUploadRequest,
  assertVideoThumbnailCandidate,
  computeMetaExecutionAuthorizationDigest,
  computeMetaExecutionConfigurationDigest,
  computeMetaImageUploadAuthorizationDigest,
  computeMetaImageUploadConfigurationDigest,
  createMetaImageUploadVerifiedEvidence,
  createVerifiedImageHashThumbnailBinding,
  sha256,
  type ApprovedFinalAssetReference,
  type JsonObject,
  type MetaExecutionRequest,
  type MetaImageUploadRequest,
  type MetaWriteConnectionBinding,
  type VerifiedMetaVideoBinding,
  type VerifiedMetaVideoThumbnailBinding,
  type VideoThumbnailCandidate,
} from "../../integrations/meta-ads/write-execution/index.js";

const NOW = new Date("2026-10-03T04:10:00.000Z");
const ACCOUNT_ID = "9876543210123456";
const PAGE_ID = "1112223334445556";
const VIDEO_ID = "2223334445556667";
const ASSET_ID = "fc1a1887-d0a2-4ad4-87ee-385a00af5d5f";
const VIDEO_SHA = "0335edde1502c859c39046565acb9de2cfa0040f02caee9f08631a3af19cdbe8";
const THUMBNAIL_SHA = "667d264baeaeb6e2eb6ba5dc608d7be75afa169fe5eb388afc2eac4c3b7a74e3";
const PROVIDER_IMAGE_HASH = "0123456789abcdef0123456789abcdef";

function connection(): MetaWriteConnectionBinding {
  return { connectionId: "student-meta-account-synthetic", adAccountId: ACCOUNT_ID,
    graphVersion: "v26.0", status: "CONNECTED", scopes: ["ads_read", "ads_management"],
    readCapability: true, writeCapability: true, credentialReference: "server-vault-reference",
    writePermissionVerifiedAt: "2026-10-03T03:00:00.000Z" };
}

function videoAsset(): ApprovedFinalAssetReference {
  return { schemaVersion: "1.0.0", assetId: ASSET_ID, version: "1", checksumSha256: VIDEO_SHA,
    providerAssetBinding: { provider: "META", adAccountId: ACCOUNT_ID, imageHash: null }, mediaType: "VIDEO",
    dimensions: { width: 1080, height: 1920, aspectRatio: "9:16" },
    approvalEvidence: { approvalId: "af0291de-e436-456e-b6ab-95b7133c570d", approvedBy: "human-owner",
      approvedAt: "2026-10-02T15:45:57.596Z", status: "APPROVED" },
    paidUseAuthorization: { status: "AUTHORIZED", authorizedBy: "human-owner",
      authorizedAt: "2026-10-02T15:45:57.596Z", scope: "Exact approved Final MP4 for the approved Ads task." },
    sourceCreativePackage: { outputId: "7a6e0831-ae30-4cc4-a1ec-56c97434e9e9", version: "1", digestSha256: "c".repeat(64) },
    humanProductionReview: { status: "APPROVED", reviewedBy: "human-owner", reviewedAt: "2026-10-02T15:45:57.596Z" } };
}

function thumbnail(status: "PENDING" | "APPROVED" = "APPROVED"): VideoThumbnailCandidate {
  return { schemaVersion: "1.0.0", state: "VIDEO_THUMBNAIL_CANDIDATE",
    source: { assetId: ASSET_ID, assetVersion: "1", finalMp4ChecksumSha256: VIDEO_SHA,
      finalMp4DurationSeconds: 35.584, humanProductionApprovalId: "af0291de-e436-456e-b6ab-95b7133c570d",
      humanProductionApprovalStatus: "APPROVED" },
    frame: { timestampMilliseconds: 3_000, width: 1080, height: 1920, format: "PNG", mimeType: "image/png",
      byteSize: 2_130_655, checksumSha256: THUMBNAIL_SHA, storageAdapter: "EVIDENCE_FILE",
      objectKey: "05_FINAL_TESTS/meta-video-thumbnail-candidate/FinalMaster_Video_Thumbnail_Candidate_t03.000.png",
      extractionMethod: "WINDOWS_MEDIA_FOUNDATION_WPF_FRAME_CAPTURE_V1" },
    approval: status === "APPROVED"
      ? { status, approvalId: "thumbnail-human-approval-01", approvedBy: "human-owner", approvedAt: "2026-10-03T04:00:00.000Z" }
      : { status, approvalId: null, approvedBy: null, approvedAt: null } };
}

function imageUploadRequest(candidate = thumbnail()): MetaImageUploadRequest {
  const base = { taskId: "e50f3200-feaa-49d4-89c2-70008a51e25d", action: "META_IMAGE_UPLOAD" as const,
    connection: connection(),
    thumbnail: candidate, expectedReadBack: { fields: ["id", "hash", "account_id", "width", "height"] as ["id", "hash", "account_id", "width", "height"] },
    deliveryAuthorized: false as const, spendAuthorized: false as const };
  const configurationDigestSha256 = computeMetaImageUploadConfigurationDigest(base);
  const authBase = { approvalType: "META_EXECUTION_AUTHORIZATION" as const,
    authorizationId: "thumbnail-image-upload-auth-01", purpose: "UPLOAD_APPROVED_VIDEO_THUMBNAIL" as const,
    taskId: base.taskId, thumbnailChecksumSha256: candidate.frame.checksumSha256,
    sourceVideoChecksumSha256: candidate.source.finalMp4ChecksumSha256,
    connectionId: base.connection.connectionId, adAccountId: ACCOUNT_ID, action: "META_IMAGE_UPLOAD" as const,
    configurationDigestSha256, idempotencyKey: "thumbnail-image-upload-idempotency-01",
    authorizedBy: "human-owner", authorizedAt: "2026-10-03T04:00:00.000Z",
    notBefore: "2026-10-03T04:01:00.000Z", expiresAt: "2026-10-03T04:15:00.000Z",
    singleUse: true as const, automaticRetryAllowed: false as const };
  return { schemaVersion: "1.0.0", ...base, configurationDigestSha256,
    executionAuthorization: { ...authBase, authorizationDigestSha256: computeMetaImageUploadAuthorizationDigest(authBase) } };
}

function videoBinding(): VerifiedMetaVideoBinding {
  return { schemaVersion: "1.0.0", provider: "META", verificationState: "VERIFIED", processingState: "READY",
    adAccountId: ACCOUNT_ID, videoId: VIDEO_ID, assetId: ASSET_ID, assetVersion: "1", assetChecksumSha256: VIDEO_SHA,
    uploadConfigurationDigestSha256: "1".repeat(64), uploadAuthorizationId: "video-upload-authorization",
    uploadReceiptDigestSha256: "2".repeat(64), processingVerificationDigestSha256: "3".repeat(64),
    verifiedAt: "2026-10-03T03:00:00.000Z" };
}

function imageHashBinding(): VerifiedMetaVideoThumbnailBinding {
  return createVerifiedImageHashThumbnailBinding({ asset: videoAsset(), thumbnail: thumbnail(), evidence: {
    provider: "META", verificationState: "VERIFIED", adAccountId: ACCOUNT_ID,
    providerImageHash: PROVIDER_IMAGE_HASH, thumbnailChecksumSha256: THUMBNAIL_SHA,
    imageUploadConfigurationDigestSha256: "4".repeat(64), imageUploadAuthorizationId: "thumbnail-upload-auth-01",
    imageUploadReceiptDigestSha256: "5".repeat(64), verifiedAt: "2026-10-03T04:05:00.000Z" } });
}

function imageUrlBinding(): VerifiedMetaVideoThumbnailBinding {
  const base = { schemaVersion: "1.0.0" as const, provider: "META" as const, verificationState: "VERIFIED" as const,
    bindingMode: "IMAGE_URL" as const, adAccountId: ACCOUNT_ID, sourceAssetId: ASSET_ID, sourceAssetVersion: "1",
    sourceVideoChecksumSha256: VIDEO_SHA, sourceHumanProductionApprovalId: "af0291de-e436-456e-b6ab-95b7133c570d",
    frameTimestampMilliseconds: 3_000, thumbnailChecksumSha256: THUMBNAIL_SHA,
    thumbnailDimensions: { width: 1080, height: 1920 }, thumbnailMimeType: "image/png" as const,
    thumbnailHumanApprovalId: "thumbnail-human-approval-01", providerImageHash: null,
    imageUrl: `https://immutable.example.test/video-thumbnails/${THUMBNAIL_SHA}.png`,
    imageUrlPublicRetrievalVerified: true, imageUrlImmutable: true,
    imageUploadConfigurationDigestSha256: null, imageUploadAuthorizationId: null,
    imageUploadReceiptDigestSha256: null, verifiedAt: "2026-10-03T04:05:00.000Z" };
  return { ...base, verificationDigestSha256: sha256(base) };
}

function creativeRequest(thumbnailBinding: VerifiedMetaVideoThumbnailBinding = imageHashBinding()): MetaExecutionRequest {
  const data: JsonObject = { video_id: VIDEO_ID, message: "Approved campaign copy.", title: "Approved headline",
    link: "https://example.test/approved", call_to_action: { type: "LEARN_MORE" } };
  if (thumbnailBinding.bindingMode === "IMAGE_HASH") data.image_hash = thumbnailBinding.providerImageHash;
  else data.image_url = thumbnailBinding.imageUrl;
  const story: JsonObject = { page_id: PAGE_ID, video_data: data };
  const base = { schemaVersion: "1.0.0" as const, taskId: "e50f3200-feaa-49d4-89c2-70008a51e25d",
    adsOutput: { id: "video-creative-output-01", version: "1" },
    activeBrain: { versionId: "active-brain-01", digestSha256: "b".repeat(64) }, connection: connection(),
    action: "CREATIVE_CREATE" as const, objectType: "CREATIVE" as const,
    parentObjectIds: { campaignId: null, adSetId: null, creativeId: null }, budgetBoundary: null,
    creativeAsset: videoAsset(), verifiedVideoBinding: videoBinding(), verifiedVideoThumbnailBinding: thumbnailBinding,
    pageIdentityId: PAGE_ID, copy: "Approved campaign copy.", headline: "Approved headline", cta: "LEARN_MORE",
    destination: "https://example.test/approved", schedule: { startAt: "2026-11-01T00:00:00.000Z", endAt: "2026-11-30T00:00:00.000Z" },
    trackingLimitation: "Offline only.", payload: { name: "Approved video creative", object_story_spec: story },
    readBack: { fields: ["name", "object_story_spec"], expected: { name: "Approved video creative", object_story_spec: story } },
    planApproval: { approvalType: "ADS_PLAN_APPROVAL" as const, approvalId: "video-plan-approval",
      adsOutputId: "video-creative-output-01", adsOutputVersion: "1", approvedBy: "human-owner",
      approvedAt: "2026-10-03T03:45:00.000Z", status: "APPROVED" as const } };
  const configurationDigestSha256 = computeMetaExecutionConfigurationDigest(base);
  const authBase = { approvalType: "META_EXECUTION_AUTHORIZATION" as const, authorizationId: "video-creative-auth",
    purpose: "CREATE_NON_DELIVERING" as const, taskId: base.taskId, adsOutputId: base.adsOutput.id,
    adsOutputVersion: base.adsOutput.version, brainVersionId: base.activeBrain.versionId,
    brainDigestSha256: base.activeBrain.digestSha256, connectionId: base.connection.connectionId,
    adAccountId: ACCOUNT_ID, action: "CREATIVE_CREATE" as const, configurationDigestSha256,
    parentObjectIds: base.parentObjectIds, idempotencyKey: "video-creative-thumbnail-idempotency",
    authorizedBy: "human-owner", authorizedAt: "2026-10-03T04:00:00.000Z",
    notBefore: "2026-10-03T04:01:00.000Z", expiresAt: "2026-10-03T04:15:00.000Z",
    singleUse: true as const, automaticRetryAllowed: false as const };
  return { ...base, configurationDigestSha256,
    executionAuthorization: { ...authBase, authorizationDigestSha256: computeMetaExecutionAuthorizationDigest(authBase) } };
}

function rebind(request: MetaExecutionRequest): void {
  request.configurationDigestSha256 = computeMetaExecutionConfigurationDigest(request);
  request.executionAuthorization.configurationDigestSha256 = request.configurationDigestSha256;
  request.executionAuthorization.authorizationDigestSha256 = computeMetaExecutionAuthorizationDigest(request.executionAuthorization);
}

test("thumbnail candidate derives from the exact Human-approved Final MP4", () => {
  assert.doesNotThrow(() => assertVideoThumbnailCandidate(thumbnail("PENDING"), videoAsset()));
});

test("wrong source video and missing Human Production Approval are rejected", () => {
  const wrong = thumbnail(); wrong.source.finalMp4ChecksumSha256 = "f".repeat(64);
  assert.throws(() => assertVideoThumbnailCandidate(wrong, videoAsset()), MetaVideoThumbnailBindingError);
  const asset = videoAsset(); asset.humanProductionReview.status = "PENDING" as never;
  assert.throws(() => assertVideoThumbnailCandidate(thumbnail(), asset), MetaExecutionContractError);
});

test("wrong thumbnail SHA or missing thumbnail Human approval rejects Image Upload preparation", () => {
  const wrong = imageUploadRequest(); wrong.thumbnail.frame.checksumSha256 = "f".repeat(64);
  assert.throws(() => assertMetaImageUploadRequest(wrong, videoAsset(), NOW), MetaVideoThumbnailBindingError);
  assert.throws(() => assertMetaImageUploadRequest(imageUploadRequest(thumbnail("PENDING")), videoAsset(), NOW),
    (error) => error instanceof MetaVideoThumbnailBindingError && error.code === "THUMBNAIL_HUMAN_APPROVAL_REQUIRED");
});

test("internal thumbnail SHA-256 and Meta provider image_hash remain separate", () => {
  const binding = imageHashBinding();
  assert.equal(binding.thumbnailChecksumSha256.length, 64);
  assert.equal(binding.providerImageHash?.length, 32);
  assert.notEqual(binding.thumbnailChecksumSha256, binding.providerImageHash);
});

test("approved thumbnail uses injected upload plus independent read-back and yields exact provider binding", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "meta-image-upload-journal-"));
  const calls: Array<{ method: string; path: string }> = [];
  const transport = {
    async upload(command: any) {
      calls.push({ method: command.method, path: command.path });
      return { httpStatus: 200, body: { images: { "thumbnail.png": { hash: PROVIDER_IMAGE_HASH } } },
        requestId: "image-upload-request", traceId: "image-upload-trace" };
    },
    async readBack(command: any) {
      calls.push({ method: command.method, path: command.path });
      return { httpStatus: 200, body: { data: [{ id: "image-1", hash: PROVIDER_IMAGE_HASH,
        account_id: ACCOUNT_ID, width: 1080, height: 1920 }] },
        requestId: "image-read-request", traceId: "image-read-trace" };
    },
  };
  try {
    const request = imageUploadRequest();
    const core = new MetaImageUploadExecutionCore(transport, new FileMetaExecutionJournal(root), () => NOW);
    const receipt = await core.execute(request, videoAsset());
    assert.equal(receipt.executionState, "VERIFIED");
    assert.equal(receipt.providerImageHash, PROVIDER_IMAGE_HASH);
    assert.deepEqual(calls, [
      { method: "POST", path: `act_${ACCOUNT_ID}/adimages` },
      { method: "GET", path: `act_${ACCOUNT_ID}/adimages` },
    ]);
    const evidence = createMetaImageUploadVerifiedEvidence(request, receipt);
    const binding = createVerifiedImageHashThumbnailBinding({ asset: videoAsset(), thumbnail: request.thumbnail, evidence });
    assert.equal(binding.providerImageHash, PROVIDER_IMAGE_HASH);
    assert.equal(binding.thumbnailChecksumSha256, THUMBNAIL_SHA);
    assert.throws(() => createMetaImageUploadVerifiedEvidence(request,
      { ...receipt, authorizationDigestSha256: "f".repeat(64) }), MetaVideoThumbnailBindingError);
    await assert.rejects(() => core.execute(request, videoAsset()),
      (error) => error instanceof MetaExecutionJournalError && error.code === "IDEMPOTENCY_ALREADY_CLAIMED");
    assert.equal(calls.length, 2);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("ambiguous thumbnail upload is consumed once and never auto-retried", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "meta-image-upload-ambiguous-"));
  let uploadCalls = 0;
  const transport = {
    async upload() { uploadCalls += 1; throw new Error("AMBIGUOUS_TRANSPORT_RESULT"); },
    async readBack() { throw new Error("READBACK_MUST_NOT_RUN"); },
  };
  try {
    const request = imageUploadRequest();
    const core = new MetaImageUploadExecutionCore(transport, new FileMetaExecutionJournal(root), () => NOW);
    const receipt = await core.execute(request, videoAsset());
    assert.equal(receipt.executionState, "UNCERTAIN");
    assert.equal(receipt.requestOutcome, "UNKNOWN");
    assert.equal(uploadCalls, 1);
    await assert.rejects(() => core.execute(request, videoAsset()), MetaExecutionJournalError);
    assert.equal(uploadCalls, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Video Creative accepts exactly one verified image_hash or stable verified HTTPS image_url", () => {
  assert.doesNotThrow(() => assertMetaExecutionRequest(creativeRequest(), NOW));
  assert.doesNotThrow(() => assertMetaExecutionRequest(creativeRequest(imageUrlBinding()), NOW));
  const missing = creativeRequest(); delete ((missing.payload.object_story_spec as any).video_data as any).image_hash; rebind(missing);
  assert.throws(() => assertMetaExecutionRequest(missing, NOW),
    (error) => error instanceof MetaExecutionContractError && error.code === "META_VIDEO_THUMBNAIL_EXACTLY_ONE_REQUIRED");
  const both = creativeRequest(); (both.payload.object_story_spec as any).video_data.image_url = "https://example.test/also.png"; rebind(both);
  assert.throws(() => assertMetaExecutionRequest(both, NOW), MetaExecutionContractError);
});

test("wrong provider image_hash and mutated thumbnail provenance are rejected", () => {
  const wrongHash = creativeRequest(); (wrongHash.payload.object_story_spec as any).video_data.image_hash = "f".repeat(32); rebind(wrongHash);
  assert.throws(() => assertMetaExecutionRequest(wrongHash, NOW),
    (error) => error instanceof MetaExecutionContractError && error.code === "META_VIDEO_THUMBNAIL_IMAGE_HASH_MISMATCH");
  const wrongSha = creativeRequest(); wrongSha.verifiedVideoThumbnailBinding!.thumbnailChecksumSha256 = "f".repeat(64); rebind(wrongSha);
  assert.throws(() => assertMetaExecutionRequest(wrongSha, NOW),
    (error) => error instanceof MetaExecutionContractError && error.code === "META_VIDEO_THUMBNAIL_VERIFICATION_DIGEST_MISMATCH");
});

test("video_id, Page, CTA, destination and title remain exact", () => {
  const cases: Array<[string, (request: MetaExecutionRequest) => void]> = [
    ["META_VIDEO_ID_BINDING_MISMATCH", (request) => { (request.payload.object_story_spec as any).video_data.video_id = "999"; }],
    ["META_PAGE_BINDING_MISMATCH", (request) => { (request.payload.object_story_spec as any).page_id = "999"; }],
    ["CREATIVE_CONFIGURATION_BINDING_MISMATCH", (request) => { (request.payload.object_story_spec as any).video_data.call_to_action.type = "SIGN_UP"; }],
    ["CREATIVE_CONFIGURATION_BINDING_MISMATCH", (request) => { (request.payload.object_story_spec as any).video_data.link = "https://example.test/wrong"; }],
    ["CREATIVE_CONFIGURATION_BINDING_MISMATCH", (request) => { (request.payload.object_story_spec as any).video_data.title = "Wrong"; }],
  ];
  for (const [code, mutate] of cases) {
    const request = creativeRequest(); mutate(request); rebind(request);
    assert.throws(() => assertMetaExecutionRequest(request, NOW),
      (error) => error instanceof MetaExecutionContractError && error.code === code);
  }
});

test("thumbnail execution has no built-in network client and cannot perform an un-injected Meta WRITE", async () => {
  const source = await readFile(new URL("../../integrations/meta-ads/write-execution/thumbnail-binding.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /graph\.facebook\.com/);
  assert.match(source, /A real adapter requires an exact Human WRITE gate/);
});
