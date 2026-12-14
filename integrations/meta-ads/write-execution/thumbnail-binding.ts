import type {
  ApprovedFinalAssetReference,
  MetaWriteConnectionBinding,
  VerifiedMetaVideoThumbnailBinding,
} from "./contracts.js";
import {
  assertApprovedFinalAssetReference,
  assertCredentialFree,
  canonicalJson,
  sha256,
  type JsonObject,
} from "./contracts.js";
import { FileMetaExecutionJournal, type MetaExecutionJournalIdentity, type MetaExecutionJournalState } from "./journal.js";
import { evaluateMetaWritePreflight } from "./preflight.js";

const SHA256 = /^[a-f0-9]{64}$/;
const META_ID = /^\d{1,40}$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;
const SAFE_OBJECT_KEY = /^(?![A-Za-z]:)(?![/\\])(?!.*(?:^|[/\\])\.\.(?:[/\\]|$)).+$/;

export const META_VIDEO_THUMBNAIL_EXTRACTION_METHOD = "WINDOWS_MEDIA_FOUNDATION_WPF_FRAME_CAPTURE_V1" as const;

export interface VideoThumbnailCandidate {
  schemaVersion: "1.0.0";
  state: "VIDEO_THUMBNAIL_CANDIDATE";
  source: {
    assetId: string;
    assetVersion: string;
    finalMp4ChecksumSha256: string;
    finalMp4DurationSeconds: number;
    humanProductionApprovalId: string;
    humanProductionApprovalStatus: "APPROVED";
  };
  frame: {
    timestampMilliseconds: number;
    width: number;
    height: number;
    format: "PNG" | "JPEG";
    mimeType: "image/png" | "image/jpeg";
    byteSize: number;
    checksumSha256: string;
    storageAdapter: "EVIDENCE_FILE" | "ASSET_SERVICE";
    objectKey: string;
    extractionMethod: typeof META_VIDEO_THUMBNAIL_EXTRACTION_METHOD;
  };
  approval: {
    status: "PENDING" | "APPROVED";
    approvalId: string | null;
    approvedBy: string | null;
    approvedAt: string | null;
  };
}

export interface MetaImageUploadConfigurationInput {
  taskId: string;
  action: "META_IMAGE_UPLOAD";
  connection: Pick<MetaWriteConnectionBinding, "connectionId" | "adAccountId" | "graphVersion">;
  thumbnail: VideoThumbnailCandidate;
  expectedReadBack: { fields: ["id", "hash", "account_id", "width", "height"] };
  deliveryAuthorized: false;
  spendAuthorized: false;
}

export interface MetaImageUploadAuthorization {
  approvalType: "META_EXECUTION_AUTHORIZATION";
  authorizationId: string;
  purpose: "UPLOAD_APPROVED_VIDEO_THUMBNAIL";
  taskId: string;
  thumbnailChecksumSha256: string;
  sourceVideoChecksumSha256: string;
  connectionId: string;
  adAccountId: string;
  action: "META_IMAGE_UPLOAD";
  configurationDigestSha256: string;
  idempotencyKey: string;
  authorizedBy: string;
  authorizedAt: string;
  notBefore: string;
  expiresAt: string;
  singleUse: true;
  automaticRetryAllowed: false;
  authorizationDigestSha256: string;
}

export interface MetaImageUploadRequest extends Omit<MetaImageUploadConfigurationInput, "connection"> {
  schemaVersion: "1.0.0";
  connection: MetaWriteConnectionBinding;
  configurationDigestSha256: string;
  executionAuthorization: MetaImageUploadAuthorization;
}

export interface MetaImageUploadVerifiedEvidence {
  provider: "META";
  verificationState: "VERIFIED";
  adAccountId: string;
  providerImageHash: string;
  thumbnailChecksumSha256: string;
  imageUploadConfigurationDigestSha256: string;
  imageUploadAuthorizationId: string;
  imageUploadReceiptDigestSha256: string;
  verifiedAt: string;
}

export interface MetaImageUploadTransportCommand {
  connectionId: string;
  credentialReference: string;
  graphVersion: string;
  accountId: string;
  method: "POST" | "GET";
  path: string;
  fields: string[];
  imageHashes: string[];
  source: VideoThumbnailCandidate["frame"] | null;
}

export interface MetaImageUploadTransportResponse {
  httpStatus: number;
  body: JsonObject;
  requestId: string | null;
  traceId: string | null;
}

/** No network adapter is installed. A real adapter requires an exact Human WRITE gate. */
export interface MetaImageUploadTransport {
  upload(command: MetaImageUploadTransportCommand): Promise<MetaImageUploadTransportResponse>;
  readBack(command: MetaImageUploadTransportCommand): Promise<MetaImageUploadTransportResponse>;
}

export interface MetaImageUploadReceipt {
  schemaVersion: "1.0.0";
  action: "META_IMAGE_UPLOAD";
  taskId: string;
  accountId: string;
  providerImageHash: string | null;
  thumbnailChecksumSha256: string;
  sourceVideoChecksumSha256: string;
  configurationDigestSha256: string;
  authorizationId: string;
  authorizationDigestSha256: string;
  idempotencyKeyHashSha256: string;
  executionState: Exclude<MetaExecutionJournalState, "PENDING">;
  requestOutcome: "ACCEPTED" | "REJECTED" | "UNKNOWN";
  readBackResult: "VERIFIED" | "MISMATCH" | "NOT_COMPLETED";
  platformRequestId: string | null;
  platformTraceId: string | null;
  errorCategory: string | null;
  startedAt: string;
  completedAt: string;
  providerCallCount: 1 | 2;
  providerWriteCount: 1;
  deliveryAuthorized: false;
  spendAuthorized: false;
  automaticRetryAllowed: false;
  credentialIncluded: false;
}

export class MetaVideoThumbnailBindingError extends Error {
  constructor(readonly code: string) {
    super("Meta video thumbnail binding was rejected by a deterministic safety contract.");
    this.name = "MetaVideoThumbnailBindingError";
  }
}

function fail(code: string): never { throw new MetaVideoThumbnailBindingError(code); }

function time(value: string | null, code: string): void {
  if (value === null || !Number.isFinite(Date.parse(value))) fail(code);
}

export function assertVideoThumbnailCandidate(
  candidate: VideoThumbnailCandidate,
  asset: ApprovedFinalAssetReference,
  requireApproval = false,
): void {
  assertApprovedFinalAssetReference(asset);
  if (candidate.schemaVersion !== "1.0.0" || candidate.state !== "VIDEO_THUMBNAIL_CANDIDATE") fail("THUMBNAIL_CONTRACT_INVALID");
  if (asset.mediaType !== "VIDEO" || candidate.source.assetId !== asset.assetId
    || candidate.source.assetVersion !== asset.version
    || candidate.source.finalMp4ChecksumSha256 !== asset.checksumSha256
    || candidate.source.humanProductionApprovalId !== asset.approvalEvidence.approvalId
    || candidate.source.humanProductionApprovalStatus !== "APPROVED") fail("THUMBNAIL_SOURCE_VIDEO_MISMATCH");
  if (!SHA256.test(candidate.source.finalMp4ChecksumSha256)
    || !Number.isFinite(candidate.source.finalMp4DurationSeconds) || candidate.source.finalMp4DurationSeconds <= 0) {
    fail("THUMBNAIL_SOURCE_VIDEO_INVALID");
  }
  const frame = candidate.frame;
  if (!Number.isSafeInteger(frame.timestampMilliseconds) || frame.timestampMilliseconds < 0
    || frame.timestampMilliseconds >= Math.round(candidate.source.finalMp4DurationSeconds * 1_000)
    || !Number.isSafeInteger(frame.width) || frame.width <= 0
    || !Number.isSafeInteger(frame.height) || frame.height <= 0
    || frame.width !== asset.dimensions.width || frame.height !== asset.dimensions.height
    || !Number.isSafeInteger(frame.byteSize) || frame.byteSize <= 0
    || !SHA256.test(frame.checksumSha256)
    || !SAFE_OBJECT_KEY.test(frame.objectKey)
    || frame.extractionMethod !== META_VIDEO_THUMBNAIL_EXTRACTION_METHOD
    || (frame.format === "PNG" && frame.mimeType !== "image/png")
    || (frame.format === "JPEG" && frame.mimeType !== "image/jpeg")) fail("THUMBNAIL_FRAME_INVALID");
  if (candidate.approval.status === "PENDING") {
    if (candidate.approval.approvalId !== null || candidate.approval.approvedBy !== null || candidate.approval.approvedAt !== null) {
      fail("THUMBNAIL_APPROVAL_INVALID");
    }
    if (requireApproval) fail("THUMBNAIL_HUMAN_APPROVAL_REQUIRED");
  } else if (candidate.approval.status === "APPROVED") {
    if (candidate.approval.approvalId === null || !SAFE_ID.test(candidate.approval.approvalId)
      || candidate.approval.approvedBy === null || !SAFE_ID.test(candidate.approval.approvedBy)) fail("THUMBNAIL_APPROVAL_INVALID");
    time(candidate.approval.approvedAt, "THUMBNAIL_APPROVAL_INVALID");
  } else {
    fail("THUMBNAIL_APPROVAL_INVALID");
  }
}

export function metaImageUploadConfiguration(
  request: MetaImageUploadRequest | MetaImageUploadConfigurationInput,
): MetaImageUploadConfigurationInput {
  return {
    taskId: request.taskId,
    action: request.action,
    connection: {
      connectionId: request.connection.connectionId,
      adAccountId: request.connection.adAccountId,
      graphVersion: request.connection.graphVersion,
    },
    thumbnail: structuredClone(request.thumbnail),
    expectedReadBack: { fields: [...request.expectedReadBack.fields] as MetaImageUploadConfigurationInput["expectedReadBack"]["fields"] },
    deliveryAuthorized: false,
    spendAuthorized: false,
  };
}

export function computeMetaImageUploadConfigurationDigest(
  request: MetaImageUploadRequest | MetaImageUploadConfigurationInput,
): string { return sha256(metaImageUploadConfiguration(request)); }

export function computeMetaImageUploadAuthorizationDigest(
  authorization: MetaImageUploadAuthorization | Omit<MetaImageUploadAuthorization, "authorizationDigestSha256">,
): string {
  const { authorizationDigestSha256: _digest, ...input } = authorization as MetaImageUploadAuthorization;
  return sha256(input);
}

export function assertMetaImageUploadRequest(
  request: MetaImageUploadRequest,
  asset: ApprovedFinalAssetReference,
  now = new Date(),
): void {
  assertCredentialFree(request);
  if (request.schemaVersion !== "1.0.0" || request.action !== "META_IMAGE_UPLOAD"
    || request.deliveryAuthorized !== false || request.spendAuthorized !== false) fail("META_IMAGE_UPLOAD_CONTRACT_INVALID");
  if (!SAFE_ID.test(request.taskId) || !SAFE_ID.test(request.connection.connectionId)
    || !META_ID.test(request.connection.adAccountId) || !/^v\d{1,3}\.\d{1,3}$/.test(request.connection.graphVersion)) {
    fail("META_IMAGE_UPLOAD_CONNECTION_INVALID");
  }
  if (asset.providerAssetBinding.adAccountId !== request.connection.adAccountId) fail("META_IMAGE_UPLOAD_ACCOUNT_MISMATCH");
  assertVideoThumbnailCandidate(request.thumbnail, asset, true);
  if (canonicalJson(request.expectedReadBack.fields) !== canonicalJson(["id", "hash", "account_id", "width", "height"])) {
    fail("META_IMAGE_UPLOAD_READBACK_INVALID");
  }
  if (!SHA256.test(request.configurationDigestSha256)
    || computeMetaImageUploadConfigurationDigest(request) !== request.configurationDigestSha256) {
    fail("META_IMAGE_UPLOAD_CONFIGURATION_DIGEST_MISMATCH");
  }
  const auth = request.executionAuthorization;
  if (auth.approvalType !== "META_EXECUTION_AUTHORIZATION"
    || auth.purpose !== "UPLOAD_APPROVED_VIDEO_THUMBNAIL" || auth.action !== request.action
    || auth.taskId !== request.taskId || auth.thumbnailChecksumSha256 !== request.thumbnail.frame.checksumSha256
    || auth.sourceVideoChecksumSha256 !== request.thumbnail.source.finalMp4ChecksumSha256
    || auth.connectionId !== request.connection.connectionId || auth.adAccountId !== request.connection.adAccountId
    || auth.configurationDigestSha256 !== request.configurationDigestSha256 || !SAFE_ID.test(auth.authorizationId)
    || !SAFE_ID.test(auth.idempotencyKey) || !SAFE_ID.test(auth.authorizedBy)
    || auth.singleUse !== true || auth.automaticRetryAllowed !== false) fail("META_IMAGE_UPLOAD_AUTHORIZATION_INVALID");
  for (const value of [auth.thumbnailChecksumSha256, auth.sourceVideoChecksumSha256,
    auth.configurationDigestSha256, auth.authorizationDigestSha256]) if (!SHA256.test(value)) fail("META_IMAGE_UPLOAD_AUTHORIZATION_INVALID");
  const notBefore = Date.parse(auth.notBefore); const expiresAt = Date.parse(auth.expiresAt); const authorizedAt = Date.parse(auth.authorizedAt);
  if (![notBefore, expiresAt, authorizedAt].every(Number.isFinite) || authorizedAt > notBefore
    || notBefore >= expiresAt || expiresAt - notBefore > 15 * 60_000
    || now.getTime() < notBefore || now.getTime() >= expiresAt
    || computeMetaImageUploadAuthorizationDigest(auth) !== auth.authorizationDigestSha256) {
    fail("META_IMAGE_UPLOAD_AUTHORIZATION_INVALID");
  }
}

export function computeMetaImageUploadReceiptDigest(receipt: MetaImageUploadReceipt): string {
  return sha256(receipt);
}

function imageUploadJournalIdentity(request: MetaImageUploadRequest): MetaExecutionJournalIdentity {
  return {
    taskId: request.taskId,
    action: request.action,
    objectType: "IMAGE",
    accountId: request.connection.adAccountId,
    configurationDigestSha256: request.configurationDigestSha256,
    authorizationId: request.executionAuthorization.authorizationId,
    authorizationDigestSha256: request.executionAuthorization.authorizationDigestSha256,
    idempotencyKeyHashSha256: sha256(request.executionAuthorization.idempotencyKey),
  };
}

function providerImageHash(body: JsonObject): string | null {
  const values: unknown[] = [body.hash];
  if (body.images && typeof body.images === "object" && !Array.isArray(body.images)) {
    values.push(...Object.values(body.images).map((value) => value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>).hash : null));
  }
  if (Array.isArray(body.data)) {
    values.push(...body.data.map((value) => value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>).hash : null));
  }
  const hashes = [...new Set(values.map((value) => String(value ?? "")).filter((value) => /^[a-f0-9]{32}$/i.test(value)))];
  return hashes.length === 1 ? hashes[0]!.toLowerCase() : null;
}

function platformReference(value: string | null): string | null {
  return value && SAFE_ID.test(value) ? value : null;
}

function readBackEntry(body: JsonObject, hash: string): Record<string, unknown> | null {
  const candidates: unknown[] = [];
  if (Array.isArray(body.data)) candidates.push(...body.data);
  if (body.images && typeof body.images === "object" && !Array.isArray(body.images)) candidates.push(...Object.values(body.images));
  if (body.hash) candidates.push(body);
  return (candidates.find((value) => value && typeof value === "object" && !Array.isArray(value)
    && String((value as Record<string, unknown>).hash ?? "").toLowerCase() === hash) as Record<string, unknown> | undefined) ?? null;
}

export class MetaImageUploadExecutionCore {
  constructor(
    private readonly transport: MetaImageUploadTransport,
    private readonly journal: FileMetaExecutionJournal,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async execute(request: MetaImageUploadRequest, asset: ApprovedFinalAssetReference): Promise<MetaImageUploadReceipt> {
    const current = this.now();
    assertMetaImageUploadRequest(request, asset, current);
    const preflight = evaluateMetaWritePreflight(request.connection, current);
    if (preflight.state !== "WRITE_READY") fail(`META_IMAGE_UPLOAD_PREFLIGHT_${preflight.state}`);
    const credentialReference = request.connection.credentialReference;
    if (!credentialReference) fail("META_IMAGE_UPLOAD_PREFLIGHT_NOT_CONFIGURED");
    const identity = imageUploadJournalIdentity(request);
    const startedAt = current.toISOString();
    await this.journal.claim(identity, startedAt);
    let hash: string | null = null;

    const finish = async (input: Pick<MetaImageUploadReceipt,
      "executionState" | "requestOutcome" | "readBackResult" | "platformRequestId" |
      "platformTraceId" | "errorCategory" | "providerCallCount">): Promise<MetaImageUploadReceipt> => {
      const receipt: MetaImageUploadReceipt = {
        schemaVersion: "1.0.0", action: "META_IMAGE_UPLOAD", taskId: request.taskId,
        accountId: request.connection.adAccountId, providerImageHash: hash,
        thumbnailChecksumSha256: request.thumbnail.frame.checksumSha256,
        sourceVideoChecksumSha256: request.thumbnail.source.finalMp4ChecksumSha256,
        configurationDigestSha256: request.configurationDigestSha256,
        authorizationId: request.executionAuthorization.authorizationId,
        authorizationDigestSha256: request.executionAuthorization.authorizationDigestSha256,
        idempotencyKeyHashSha256: identity.idempotencyKeyHashSha256,
        ...input, startedAt, completedAt: this.now().toISOString(), providerWriteCount: 1,
        deliveryAuthorized: false, spendAuthorized: false, automaticRetryAllowed: false, credentialIncluded: false,
      };
      await this.journal.complete(identity, receipt.executionState, {
        providerImageHash: receipt.providerImageHash,
        thumbnailChecksumSha256: receipt.thumbnailChecksumSha256,
        sourceVideoChecksumSha256: receipt.sourceVideoChecksumSha256,
        receiptDigestSha256: computeMetaImageUploadReceiptDigest(receipt),
        requestOutcome: receipt.requestOutcome, readBackResult: receipt.readBackResult,
        platformRequestId: receipt.platformRequestId, errorCategory: receipt.errorCategory,
      }, receipt.completedAt);
      return receipt;
    };

    let upload: MetaImageUploadTransportResponse;
    try {
      upload = await this.transport.upload({
        connectionId: request.connection.connectionId, credentialReference,
        graphVersion: request.connection.graphVersion, accountId: request.connection.adAccountId,
        method: "POST", path: `act_${request.connection.adAccountId}/adimages`, fields: [], imageHashes: [],
        source: request.thumbnail.frame,
      });
      assertCredentialFree(upload.body, "META_IMAGE_UPLOAD_TRANSPORT_CREDENTIAL_EXPOSURE");
    } catch {
      return finish({ executionState: "UNCERTAIN", requestOutcome: "UNKNOWN", readBackResult: "NOT_COMPLETED",
        platformRequestId: null, platformTraceId: null, errorCategory: "META_IMAGE_UPLOAD_TRANSPORT_FAILURE", providerCallCount: 1 });
    }
    if (upload.httpStatus < 200 || upload.httpStatus >= 300) {
      return finish({ executionState: "FAILED", requestOutcome: "REJECTED", readBackResult: "NOT_COMPLETED",
        platformRequestId: platformReference(upload.requestId), platformTraceId: platformReference(upload.traceId),
        errorCategory: "META_IMAGE_UPLOAD_REJECTED", providerCallCount: 1 });
    }
    hash = providerImageHash(upload.body);
    if (!hash) {
      return finish({ executionState: "UNCERTAIN", requestOutcome: "ACCEPTED", readBackResult: "NOT_COMPLETED",
        platformRequestId: platformReference(upload.requestId), platformTraceId: platformReference(upload.traceId),
        errorCategory: "META_PROVIDER_IMAGE_HASH_MISSING", providerCallCount: 1 });
    }

    let read: MetaImageUploadTransportResponse;
    try {
      read = await this.transport.readBack({
        connectionId: request.connection.connectionId, credentialReference,
        graphVersion: request.connection.graphVersion, accountId: request.connection.adAccountId,
        method: "GET", path: `act_${request.connection.adAccountId}/adimages`,
        fields: [...request.expectedReadBack.fields], imageHashes: [hash], source: null,
      });
      assertCredentialFree(read.body, "META_IMAGE_UPLOAD_TRANSPORT_CREDENTIAL_EXPOSURE");
    } catch {
      return finish({ executionState: "UNCERTAIN", requestOutcome: "ACCEPTED", readBackResult: "NOT_COMPLETED",
        platformRequestId: platformReference(upload.requestId), platformTraceId: platformReference(upload.traceId),
        errorCategory: "META_IMAGE_UPLOAD_READBACK_FAILED", providerCallCount: 2 });
    }
    if (read.httpStatus < 200 || read.httpStatus >= 300) {
      return finish({ executionState: "UNCERTAIN", requestOutcome: "ACCEPTED", readBackResult: "NOT_COMPLETED",
        platformRequestId: platformReference(read.requestId) ?? platformReference(upload.requestId),
        platformTraceId: platformReference(read.traceId) ?? platformReference(upload.traceId),
        errorCategory: "META_IMAGE_UPLOAD_READBACK_FAILED", providerCallCount: 2 });
    }
    const entry = readBackEntry(read.body, hash);
    const account = String(entry?.account_id ?? "").replace(/^act_/, "");
    const exact = entry !== null && account === request.connection.adAccountId
      && Number(entry.width) === request.thumbnail.frame.width && Number(entry.height) === request.thumbnail.frame.height;
    if (!exact) {
      return finish({ executionState: "UNVERIFIED", requestOutcome: "ACCEPTED", readBackResult: "MISMATCH",
        platformRequestId: platformReference(read.requestId), platformTraceId: platformReference(read.traceId),
        errorCategory: "META_IMAGE_UPLOAD_READBACK_MISMATCH", providerCallCount: 2 });
    }
    return finish({ executionState: "VERIFIED", requestOutcome: "ACCEPTED", readBackResult: "VERIFIED",
      platformRequestId: platformReference(read.requestId), platformTraceId: platformReference(read.traceId),
      errorCategory: null, providerCallCount: 2 });
  }
}

export function createMetaImageUploadVerifiedEvidence(
  request: MetaImageUploadRequest,
  receipt: MetaImageUploadReceipt,
): MetaImageUploadVerifiedEvidence {
  if (receipt.executionState !== "VERIFIED" || receipt.readBackResult !== "VERIFIED" || !receipt.providerImageHash
    || receipt.accountId !== request.connection.adAccountId
    || receipt.thumbnailChecksumSha256 !== request.thumbnail.frame.checksumSha256
    || receipt.sourceVideoChecksumSha256 !== request.thumbnail.source.finalMp4ChecksumSha256
    || receipt.configurationDigestSha256 !== request.configurationDigestSha256
    || receipt.authorizationId !== request.executionAuthorization.authorizationId
    || receipt.authorizationDigestSha256 !== request.executionAuthorization.authorizationDigestSha256) {
    fail("META_IMAGE_UPLOAD_RECEIPT_NOT_VERIFIED");
  }
  return {
    provider: "META", verificationState: "VERIFIED", adAccountId: receipt.accountId,
    providerImageHash: receipt.providerImageHash,
    thumbnailChecksumSha256: receipt.thumbnailChecksumSha256,
    imageUploadConfigurationDigestSha256: receipt.configurationDigestSha256,
    imageUploadAuthorizationId: receipt.authorizationId,
    imageUploadReceiptDigestSha256: computeMetaImageUploadReceiptDigest(receipt),
    verifiedAt: receipt.completedAt,
  };
}

export function createVerifiedImageHashThumbnailBinding(input: {
  asset: ApprovedFinalAssetReference;
  thumbnail: VideoThumbnailCandidate;
  evidence: MetaImageUploadVerifiedEvidence;
}): VerifiedMetaVideoThumbnailBinding {
  assertVideoThumbnailCandidate(input.thumbnail, input.asset, true);
  const { evidence, thumbnail, asset } = input;
  if (evidence.provider !== "META" || evidence.verificationState !== "VERIFIED"
    || evidence.adAccountId !== asset.providerAssetBinding.adAccountId
    || !/^[a-f0-9]{32}$/i.test(evidence.providerImageHash)
    || evidence.thumbnailChecksumSha256 !== thumbnail.frame.checksumSha256) fail("META_IMAGE_UPLOAD_EVIDENCE_INVALID");
  for (const digest of [evidence.imageUploadConfigurationDigestSha256,
    evidence.imageUploadReceiptDigestSha256]) if (!SHA256.test(digest)) fail("META_IMAGE_UPLOAD_EVIDENCE_INVALID");
  if (!SAFE_ID.test(evidence.imageUploadAuthorizationId) || !Number.isFinite(Date.parse(evidence.verifiedAt))) {
    fail("META_IMAGE_UPLOAD_EVIDENCE_INVALID");
  }
  const bindingBase = {
    schemaVersion: "1.0.0" as const, provider: "META" as const, verificationState: "VERIFIED" as const,
    bindingMode: "IMAGE_HASH" as const, adAccountId: evidence.adAccountId,
    sourceAssetId: asset.assetId, sourceAssetVersion: asset.version,
    sourceVideoChecksumSha256: asset.checksumSha256,
    sourceHumanProductionApprovalId: asset.approvalEvidence.approvalId,
    frameTimestampMilliseconds: thumbnail.frame.timestampMilliseconds,
    thumbnailChecksumSha256: thumbnail.frame.checksumSha256,
    thumbnailDimensions: { width: thumbnail.frame.width, height: thumbnail.frame.height },
    thumbnailMimeType: thumbnail.frame.mimeType,
    thumbnailHumanApprovalId: thumbnail.approval.approvalId!,
    providerImageHash: evidence.providerImageHash, imageUrl: null,
    imageUrlPublicRetrievalVerified: false, imageUrlImmutable: false,
    imageUploadConfigurationDigestSha256: evidence.imageUploadConfigurationDigestSha256,
    imageUploadAuthorizationId: evidence.imageUploadAuthorizationId,
    imageUploadReceiptDigestSha256: evidence.imageUploadReceiptDigestSha256,
    verifiedAt: evidence.verifiedAt,
  };
  return { ...bindingBase, verificationDigestSha256: sha256(bindingBase) };
}
