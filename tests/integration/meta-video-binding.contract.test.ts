import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  FileMetaExecutionJournal,
  GenericMetaWriteExecutionCore,
  MetaExecutionContractError,
  MetaExecutionJournalError,
  MetaVideoBindingError,
  MetaVideoProcessingVerifier,
  MetaVideoUploadExecutionCore,
  assertMetaExecutionRequest,
  assertMetaVideoUploadRequest,
  computeMetaExecutionAuthorizationDigest,
  computeMetaExecutionConfigurationDigest,
  computeMetaVideoProcessingVerificationDigest,
  computeMetaVideoUploadAuthorizationDigest,
  computeMetaVideoUploadConfigurationDigest,
  computeMetaVideoUploadReceiptDigest,
  createVerifiedImageHashThumbnailBinding,
  type ApprovedFinalAssetReference,
  type JsonObject,
  type MetaExecutionRequest,
  type MetaTransportCommand,
  type MetaTransportResponse,
  type MetaVideoProcessingVerificationRequest,
  type MetaVideoTransport,
  type MetaVideoTransportCommand,
  type MetaVideoTransportResponse,
  type MetaVideoUploadReceipt,
  type MetaVideoUploadRequest,
  type MetaWriteConnectionBinding,
  type MetaWriteTransport,
  type VideoThumbnailCandidate,
  type VerifiedMetaVideoBinding,
  type VerifiedMetaVideoThumbnailBinding,
} from "../../integrations/meta-ads/write-execution/index.js";

const NOW = new Date("2026-10-03T02:05:00.000Z");
const ACCOUNT_ID = "123456789012345";
const VIDEO_ID = "700000000000001";
const CREATIVE_ID = "400000000000001";
const ASSET_ID = "fc1a1887-d0a2-4ad4-87ee-385a00af5d5f";
const ASSET_SHA = "0335edde1502c859c39046565acb9de2cfa0040f02caee9f08631a3af19cdbe8";
const OBJECT_KEY = `media/${ASSET_ID}/${ASSET_ID}.mp4`;
const THUMBNAIL_SHA = "667d264baeaeb6e2eb6ba5dc608d7be75afa169fe5eb388afc2eac4c3b7a74e3";

function connection(): MetaWriteConnectionBinding {
  return {
    connectionId: "meta-connection-video-01", adAccountId: ACCOUNT_ID, graphVersion: "v26.0", status: "CONNECTED",
    scopes: ["ads_read", "ads_management"], readCapability: true, writeCapability: true,
    credentialReference: "server-vault-reference-video-01", writePermissionVerifiedAt: "2026-10-03T01:55:00.000Z",
  };
}

function approvedVideoAsset(): ApprovedFinalAssetReference {
  return {
    schemaVersion: "1.0.0", assetId: ASSET_ID, version: "1", checksumSha256: ASSET_SHA,
    providerAssetBinding: { provider: "META", adAccountId: ACCOUNT_ID, imageHash: null },
    mediaType: "VIDEO", dimensions: { width: 1080, height: 1920, aspectRatio: "9:16" },
    approvalEvidence: { approvalId: "af0291de-e436-456e-b6ab-95b7133c570d", approvedBy: "human-owner", approvedAt: "2026-10-02T15:45:57.596Z", status: "APPROVED" },
    paidUseAuthorization: { status: "AUTHORIZED", authorizedBy: "human-owner", authorizedAt: "2026-10-02T15:45:57.596Z", scope: "This exact approved Final MP4 may be used for the approved Meta Ads task." },
    sourceCreativePackage: { outputId: "7a6e0831-ae30-4cc4-a1ec-56c97434e9e9", version: "1", digestSha256: "c".repeat(64) },
    humanProductionReview: { status: "APPROVED", reviewedBy: "human-owner", reviewedAt: "2026-10-02T15:45:57.596Z" },
  };
}

function approvedThumbnail(): VideoThumbnailCandidate {
  return {
    schemaVersion: "1.0.0", state: "VIDEO_THUMBNAIL_CANDIDATE",
    source: { assetId: ASSET_ID, assetVersion: "1", finalMp4ChecksumSha256: ASSET_SHA,
      finalMp4DurationSeconds: 35.584, humanProductionApprovalId: "af0291de-e436-456e-b6ab-95b7133c570d",
      humanProductionApprovalStatus: "APPROVED" },
    frame: { timestampMilliseconds: 3_000, width: 1080, height: 1920, format: "PNG", mimeType: "image/png",
      byteSize: 2_130_655, checksumSha256: THUMBNAIL_SHA, storageAdapter: "EVIDENCE_FILE",
      objectKey: "05_FINAL_TESTS/meta-video-thumbnail-candidate/FinalMaster_Video_Thumbnail_Candidate_t03.000.png",
      extractionMethod: "WINDOWS_MEDIA_FOUNDATION_WPF_FRAME_CAPTURE_V1" },
    approval: { status: "APPROVED", approvalId: "thumbnail-human-approval-01",
      approvedBy: "human-owner", approvedAt: "2026-10-03T04:00:00.000Z" },
  };
}

function verifiedThumbnailBinding(): VerifiedMetaVideoThumbnailBinding {
  return createVerifiedImageHashThumbnailBinding({ asset: approvedVideoAsset(), thumbnail: approvedThumbnail(), evidence: {
    provider: "META", verificationState: "VERIFIED", adAccountId: ACCOUNT_ID,
    providerImageHash: "a".repeat(32), thumbnailChecksumSha256: THUMBNAIL_SHA,
    imageUploadConfigurationDigestSha256: "d".repeat(64), imageUploadAuthorizationId: "thumbnail-upload-auth-01",
    imageUploadReceiptDigestSha256: "e".repeat(64), verifiedAt: "2026-10-03T04:05:00.000Z",
  } });
}

function uploadRequest(sequence = 1): MetaVideoUploadRequest {
  const asset = approvedVideoAsset();
  const base = {
    schemaVersion: "1.0.0" as const, taskId: `video-ads-task-${sequence}`,
    connection: connection(), action: "META_VIDEO_UPLOAD" as const,
    creativeAsset: asset,
    sourceFile: { storageAdapter: "ASSET_SERVICE" as const, objectKey: OBJECT_KEY, assetId: ASSET_ID, assetVersion: "1", mimeType: "video/mp4" as const, byteSize: 17_070_553, durationSeconds: 35.584, checksumSha256: ASSET_SHA },
    title: "Approved Final Brand Video", expectedReadBack: { fields: ["id", "account_id", "status"] as ["id", "account_id", "status"] },
    deliveryAuthorized: false as const, spendAuthorized: false as const,
  };
  const configurationDigestSha256 = computeMetaVideoUploadConfigurationDigest(base);
  const authorizationInput = {
    approvalType: "META_EXECUTION_AUTHORIZATION" as const, authorizationId: `video-upload-authorization-${sequence}`, purpose: "UPLOAD_APPROVED_VIDEO" as const,
    taskId: base.taskId, assetId: asset.assetId, assetVersion: asset.version, assetChecksumSha256: asset.checksumSha256,
    connectionId: base.connection.connectionId, adAccountId: base.connection.adAccountId, action: "META_VIDEO_UPLOAD" as const,
    configurationDigestSha256, parentObjectIds: { campaignId: null, adSetId: null, creativeId: null },
    idempotencyKey: `video-upload-idempotency-${sequence}`, authorizedBy: "human-owner", authorizedAt: "2026-10-03T02:00:00.000Z",
    notBefore: "2026-10-03T02:01:00.000Z", expiresAt: "2026-10-03T02:10:00.000Z", singleUse: true as const, automaticRetryAllowed: false as const,
  };
  return { ...base, configurationDigestSha256, executionAuthorization: { ...authorizationInput, authorizationDigestSha256: computeMetaVideoUploadAuthorizationDigest(authorizationInput) } };
}

function rebindUpload(request: MetaVideoUploadRequest): MetaVideoUploadRequest {
  request.configurationDigestSha256 = computeMetaVideoUploadConfigurationDigest(request);
  request.executionAuthorization.configurationDigestSha256 = request.configurationDigestSha256;
  request.executionAuthorization.authorizationDigestSha256 = computeMetaVideoUploadAuthorizationDigest(request.executionAuthorization);
  return request;
}

class OfflineVideoTransport implements MetaVideoTransport {
  readonly commands: MetaVideoTransportCommand[] = [];
  uploadError: unknown = null;
  readError: unknown = null;
  readBody: JsonObject;
  constructor(readonly state: "processing" | "ready" = "processing") {
    this.readBody = { id: VIDEO_ID, account_id: ACCOUNT_ID, status: { video_status: state } };
  }
  async upload(command: MetaVideoTransportCommand): Promise<MetaVideoTransportResponse> {
    this.commands.push(structuredClone(command));
    if (this.uploadError) throw this.uploadError;
    return { httpStatus: 200, body: { id: VIDEO_ID }, requestId: "offline-video-upload", traceId: "offline-video-upload-trace" };
  }
  async readBack(command: MetaVideoTransportCommand): Promise<MetaVideoTransportResponse> {
    this.commands.push(structuredClone(command));
    if (this.readError) throw this.readError;
    return { httpStatus: 200, body: structuredClone(this.readBody), requestId: "offline-video-read", traceId: "offline-video-read-trace" };
  }
}

async function fixture(): Promise<{ root: string; journal: FileMetaExecutionJournal; close(): Promise<void> }> {
  const root = await mkdtemp(path.join(tmpdir(), "meta-video-binding-"));
  return { root, journal: new FileMetaExecutionJournal(root), close: () => rm(root, { recursive: true, force: true }) };
}

async function executeUpload(request = uploadRequest(), state: "processing" | "ready" = "processing") {
  const files = await fixture();
  const transport = new OfflineVideoTransport(state);
  const receipt = await new MetaVideoUploadExecutionCore(transport, files.journal, () => NOW).execute(request);
  return { files, transport, receipt };
}

function processingRequest(receipt: MetaVideoUploadReceipt, asset = approvedVideoAsset()): MetaVideoProcessingVerificationRequest {
  const base = {
    schemaVersion: "1.0.0" as const, action: "META_VIDEO_PROCESSING_VERIFICATION" as const, verificationId: "video-processing-verification-01",
    connection: connection(), creativeAsset: asset, videoId: receipt.videoId ?? "", uploadReceipt: receipt,
    uploadReceiptDigestSha256: computeMetaVideoUploadReceiptDigest(receipt), expectedReadBack: { fields: ["id", "account_id", "status"] as ["id", "account_id", "status"] },
  };
  return { ...base, configurationDigestSha256: computeMetaVideoProcessingVerificationDigest(base) };
}

function creativeRequest(
  binding: VerifiedMetaVideoBinding | null,
  thumbnailBinding: VerifiedMetaVideoThumbnailBinding | null = verifiedThumbnailBinding(),
): MetaExecutionRequest {
  const asset = approvedVideoAsset();
  const story = { page_id: "600000000000001", video_data: { video_id: binding?.videoId ?? VIDEO_ID,
    image_hash: thumbnailBinding?.providerImageHash ?? "a".repeat(32), message: "Approved campaign copy.",
    title: "Approved headline", link: "https://example.test/approved", call_to_action: { type: "LEARN_MORE" } } };
  const base = {
    schemaVersion: "1.0.0" as const, taskId: "video-creative-task-01", adsOutput: { id: "video-creative-output-01", version: "1" },
    activeBrain: { versionId: "active-brain-01", digestSha256: "b".repeat(64) }, connection: connection(), action: "CREATIVE_CREATE" as const, objectType: "CREATIVE" as const,
    parentObjectIds: { campaignId: null, adSetId: null, creativeId: null }, budgetBoundary: null, creativeAsset: asset,
    verifiedVideoBinding: binding, verifiedVideoThumbnailBinding: thumbnailBinding,
    pageIdentityId: "600000000000001", copy: "Approved campaign copy.", headline: "Approved headline", cta: "LEARN_MORE", destination: "https://example.test/approved",
    schedule: { startAt: "2026-11-01T00:00:00.000Z", endAt: "2026-11-30T00:00:00.000Z" }, trackingLimitation: "Offline contract only; no live delivery or spend.",
    payload: { name: "Approved video creative", object_story_spec: story }, readBack: { fields: ["name", "object_story_spec"], expected: { name: "Approved video creative", object_story_spec: story } },
    planApproval: { approvalType: "ADS_PLAN_APPROVAL" as const, approvalId: "video-creative-plan-approval", adsOutputId: "video-creative-output-01", adsOutputVersion: "1", approvedBy: "human-owner", approvedAt: "2026-10-03T01:45:00.000Z", status: "APPROVED" as const },
  };
  const configurationDigestSha256 = computeMetaExecutionConfigurationDigest(base);
  const authInput = {
    approvalType: "META_EXECUTION_AUTHORIZATION" as const, authorizationId: "video-creative-authorization", purpose: "CREATE_NON_DELIVERING" as const,
    taskId: base.taskId, adsOutputId: base.adsOutput.id, adsOutputVersion: base.adsOutput.version, brainVersionId: base.activeBrain.versionId,
    brainDigestSha256: base.activeBrain.digestSha256, connectionId: base.connection.connectionId, adAccountId: base.connection.adAccountId,
    action: "CREATIVE_CREATE" as const, configurationDigestSha256, parentObjectIds: base.parentObjectIds, idempotencyKey: "video-creative-idempotency",
    authorizedBy: "human-owner", authorizedAt: "2026-10-03T02:00:00.000Z", notBefore: "2026-10-03T02:01:00.000Z", expiresAt: "2026-10-03T02:10:00.000Z",
    singleUse: true as const, automaticRetryAllowed: false as const,
  };
  return { ...base, configurationDigestSha256, executionAuthorization: { ...authInput, authorizationDigestSha256: computeMetaExecutionAuthorizationDigest(authInput) } };
}

function rebindCreative(request: MetaExecutionRequest): MetaExecutionRequest {
  request.configurationDigestSha256 = computeMetaExecutionConfigurationDigest(request);
  request.executionAuthorization.configurationDigestSha256 = request.configurationDigestSha256;
  request.executionAuthorization.authorizationDigestSha256 = computeMetaExecutionAuthorizationDigest(request.executionAuthorization);
  return request;
}

async function readyBinding(): Promise<VerifiedMetaVideoBinding> {
  const uploaded = await executeUpload(uploadRequest(90), "processing");
  try {
    const request = processingRequest(uploaded.receipt);
    const transport = new OfflineVideoTransport("ready");
    const result = await new MetaVideoProcessingVerifier(transport, () => NOW).verify(request);
    assert.ok(result.binding);
    return result.binding;
  } finally { await uploaded.files.close(); }
}

test("approved immutable Final MP4 enters the META_VIDEO_UPLOAD contract", () => {
  assert.doesNotThrow(() => assertMetaVideoUploadRequest(uploadRequest(), NOW));
});

test("unapproved asset is rejected before transport", () => {
  const request = uploadRequest(2);
  request.creativeAsset.approvalEvidence.status = "PENDING" as never;
  rebindUpload(request);
  assert.throws(() => assertMetaVideoUploadRequest(request, NOW), (error) => error instanceof MetaExecutionContractError && error.code === "BRAND_ASSET_NOT_APPROVED");
});

test("wrong file SHA-256 is rejected before transport", () => {
  const request = uploadRequest(3);
  request.sourceFile.checksumSha256 = "f".repeat(64);
  rebindUpload(request);
  assert.throws(() => assertMetaVideoUploadRequest(request, NOW), (error) => error instanceof MetaVideoBindingError && error.code === "META_VIDEO_SOURCE_CHECKSUM_MISMATCH");
});

test("wrong asset version is rejected before transport", () => {
  const request = uploadRequest(4);
  request.sourceFile.assetVersion = "2";
  rebindUpload(request);
  assert.throws(() => assertMetaVideoUploadRequest(request, NOW), (error) => error instanceof MetaVideoBindingError && error.code === "META_VIDEO_ASSET_VERSION_MISMATCH");
});

test("missing Human Production Approval is rejected before transport", () => {
  const request = uploadRequest(5);
  request.creativeAsset.humanProductionReview.status = "PENDING" as never;
  rebindUpload(request);
  assert.throws(() => assertMetaVideoUploadRequest(request, NOW), (error) => error instanceof MetaExecutionContractError && error.code === "BRAND_ASSET_NOT_APPROVED");
});

test("wrong provider video_id read-back is UNVERIFIED", async () => {
  const files = await fixture();
  try {
    const transport = new OfflineVideoTransport();
    transport.readBody.id = "700000000000099";
    const receipt = await new MetaVideoUploadExecutionCore(transport, files.journal, () => NOW).execute(uploadRequest(6));
    assert.equal(receipt.executionState, "UNVERIFIED");
    assert.equal(receipt.readBackResult, "MISMATCH");
  } finally { await files.close(); }
});

test("missing upload read-back is UNCERTAIN and not certified", async () => {
  const files = await fixture();
  try {
    const transport = new OfflineVideoTransport();
    transport.readError = new Error("offline missing readback");
    const receipt = await new MetaVideoUploadExecutionCore(transport, files.journal, () => NOW).execute(uploadRequest(7));
    assert.equal(receipt.executionState, "UNCERTAIN");
    assert.equal(receipt.creativeReady, false);
  } finally { await files.close(); }
});

test("PROCESSING video cannot prepare Creative", async () => {
  const uploaded = await executeUpload(uploadRequest(8), "processing");
  try {
    const verifier = new MetaVideoProcessingVerifier(new OfflineVideoTransport("processing"), () => NOW);
    const result = await verifier.verify(processingRequest(uploaded.receipt));
    assert.equal(result.verificationState, "PENDING");
    assert.equal(result.binding, null);
    assert.throws(() => assertMetaExecutionRequest(creativeRequest(result.binding), NOW), (error) => error instanceof MetaExecutionContractError && error.code === "META_VIDEO_BINDING_MISSING");
  } finally { await uploaded.files.close(); }
});

test("READY provider status creates a VERIFIED_VIDEO_ID binding and Creative becomes preparable", async () => {
  const binding = await readyBinding();
  assert.equal(binding.videoId, VIDEO_ID);
  assert.equal(binding.processingState, "READY");
  assert.doesNotThrow(() => assertMetaExecutionRequest(creativeRequest(binding), NOW));
});

test("video Creative rejects the static link_data headline field name", async () => {
  const request = creativeRequest(await readyBinding());
  const data = (request.payload.object_story_spec as JsonObject).video_data as JsonObject;
  data.name = "Approved headline";
  delete data.title;
  rebindCreative(request);
  assert.throws(() => assertMetaExecutionRequest(request, NOW), (error) => error instanceof MetaExecutionContractError && error.code === "CREATIVE_CONFIGURATION_BINDING_MISMATCH");
});

test("video Creative rejects a mismatched provider title", async () => {
  const request = creativeRequest(await readyBinding());
  const data = (request.payload.object_story_spec as JsonObject).video_data as JsonObject;
  data.title = "Tampered headline";
  rebindCreative(request);
  assert.throws(() => assertMetaExecutionRequest(request, NOW), (error) => error instanceof MetaExecutionContractError && error.code === "CREATIVE_CONFIGURATION_BINDING_MISMATCH");
});

test("wrong Page identity is rejected for video Creative", async () => {
  const request = creativeRequest(await readyBinding());
  (request.payload.object_story_spec as JsonObject).page_id = "600000000000099";
  rebindCreative(request);
  assert.throws(() => assertMetaExecutionRequest(request, NOW), (error) => error instanceof MetaExecutionContractError && error.code === "META_PAGE_BINDING_MISMATCH");
});

test("wrong destination is rejected for video Creative", async () => {
  const request = creativeRequest(await readyBinding());
  const data = (request.payload.object_story_spec as JsonObject).video_data as JsonObject;
  data.link = "https://example.test/tampered";
  rebindCreative(request);
  assert.throws(() => assertMetaExecutionRequest(request, NOW), (error) => error instanceof MetaExecutionContractError && error.code === "CREATIVE_CONFIGURATION_BINDING_MISMATCH");
});

test("wrong CTA or copy is rejected for video Creative", async () => {
  const binding = await readyBinding();
  for (const field of ["cta", "copy"] as const) {
    const request = creativeRequest(binding);
    if (field === "cta") request.cta = "SIGN_UP";
    else request.copy = "Tampered copy";
    rebindCreative(request);
    assert.throws(() => assertMetaExecutionRequest(request, NOW), (error) => error instanceof MetaExecutionContractError && error.code === "CREATIVE_CONFIGURATION_BINDING_MISMATCH");
  }
});

test("wrong VERIFIED_VIDEO_ID is rejected for video Creative", async () => {
  const request = creativeRequest(await readyBinding());
  const data = (request.payload.object_story_spec as JsonObject).video_data as JsonObject;
  data.video_id = "700000000000099";
  rebindCreative(request);
  assert.throws(() => assertMetaExecutionRequest(request, NOW), (error) => error instanceof MetaExecutionContractError && error.code === "META_VIDEO_ID_BINDING_MISMATCH");
});

test("META_VIDEO_UPLOAD idempotency is single-use", async () => {
  const files = await fixture();
  try {
    const request = uploadRequest(13);
    const transport = new OfflineVideoTransport();
    const core = new MetaVideoUploadExecutionCore(transport, files.journal, () => NOW);
    await core.execute(request);
    await assert.rejects(() => core.execute(request), (error) => error instanceof MetaExecutionJournalError && error.code === "IDEMPOTENCY_ALREADY_CLAIMED");
    assert.equal(transport.commands.filter((item) => item.method === "POST").length, 1);
  } finally { await files.close(); }
});

test("ambiguous upload consumes the key and is never auto-retried", async () => {
  const files = await fixture();
  try {
    const request = uploadRequest(14);
    const transport = new OfflineVideoTransport();
    transport.uploadError = new Error("ambiguous offline failure");
    const core = new MetaVideoUploadExecutionCore(transport, files.journal, () => NOW);
    const receipt = await core.execute(request);
    assert.equal(receipt.executionState, "UNCERTAIN");
    assert.equal(receipt.automaticRetryAllowed, false);
    await assert.rejects(() => core.execute(request), MetaExecutionJournalError);
    assert.equal(transport.commands.length, 1);
  } finally { await files.close(); }
});

test("video upload and processing receipts keep delivery and spend at zero", async () => {
  const uploaded = await executeUpload(uploadRequest(15), "processing");
  try {
    assert.equal(uploaded.receipt.spendAuthorized, false);
    assert.equal(uploaded.receipt.deliveryAuthorized, false);
    assert.equal(uploaded.receipt.creativeReady, false);
    const result = await new MetaVideoProcessingVerifier(new OfflineVideoTransport("ready"), () => NOW).verify(processingRequest(uploaded.receipt));
    assert.equal(result.providerWriteCount, 0);
  } finally { await uploaded.files.close(); }
});

test("offline recovery has no built-in network client and performs zero real Meta calls", async () => {
  const source = await readFile(new URL("../../integrations/meta-ads/write-execution/video-binding.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\bfetch\s*\(/);
  assert.doesNotMatch(source, /graph\.facebook\.com/);
  const uploaded = await executeUpload(uploadRequest(16), "processing");
  try {
    assert.deepEqual(uploaded.transport.commands.map((item) => item.method), ["POST", "GET"]);
    assert.equal(uploaded.transport.commands[0]?.path, `act_${ACCOUNT_ID}/advideos`);
    assert.ok(uploaded.transport.commands.every((item) => item.credentialReference === "server-vault-reference-video-01"));
  } finally { await uploaded.files.close(); }
});

test("VERIFIED video Creative runs only through injected offline POST plus independent GET", async () => {
  const binding = await readyBinding();
  const request = creativeRequest(binding);
  const commands: MetaTransportCommand[] = [];
  const transport: MetaWriteTransport = {
    async create(command) { commands.push(structuredClone(command)); return { httpStatus: 200, body: { id: CREATIVE_ID }, requestId: "offline-creative-create", traceId: null }; },
    async readBack(command): Promise<MetaTransportResponse> {
      commands.push(structuredClone(command));
      return { httpStatus: 200, body: { id: CREATIVE_ID, account_id: ACCOUNT_ID, ...request.readBack.expected }, requestId: "offline-creative-read", traceId: null };
    },
  };
  const files = await fixture();
  try {
    const receipt = await new GenericMetaWriteExecutionCore(transport, files.journal, () => NOW).execute(request);
    assert.equal(receipt.executionState, "VERIFIED");
    assert.equal(receipt.spendAuthorized, false);
    assert.deepEqual(commands.map((item) => item.method), ["POST", "GET"]);
  } finally { await files.close(); }
});
