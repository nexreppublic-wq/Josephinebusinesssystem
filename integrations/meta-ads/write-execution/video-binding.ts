import {
  assertApprovedFinalAssetReference,
  assertCredentialFree,
  canonicalJson,
  sha256,
  type ApprovedFinalAssetReference,
  type JsonObject,
  type MetaWriteConnectionBinding,
  type VerifiedMetaVideoBinding,
} from "./contracts.js";
import { FileMetaExecutionJournal, type MetaExecutionJournalIdentity, type MetaExecutionJournalState } from "./journal.js";
import { evaluateMetaWritePreflight } from "./preflight.js";

export type MetaVideoAction = "META_VIDEO_UPLOAD" | "META_VIDEO_PROCESSING_VERIFICATION";
export type MetaVideoProcessingState = "UPLOADED" | "PROCESSING" | "READY" | "FAILED" | "UNKNOWN";

export interface MetaVideoSourceFile {
  storageAdapter: "ASSET_SERVICE";
  objectKey: string;
  assetId: string;
  assetVersion: string;
  mimeType: "video/mp4";
  byteSize: number;
  durationSeconds: number;
  checksumSha256: string;
}

export interface MetaVideoUploadAuthorization {
  approvalType: "META_EXECUTION_AUTHORIZATION";
  authorizationId: string;
  authorizationDigestSha256: string;
  purpose: "UPLOAD_APPROVED_VIDEO";
  taskId: string;
  assetId: string;
  assetVersion: string;
  assetChecksumSha256: string;
  connectionId: string;
  adAccountId: string;
  action: "META_VIDEO_UPLOAD";
  configurationDigestSha256: string;
  parentObjectIds: { campaignId: null; adSetId: null; creativeId: null };
  idempotencyKey: string;
  authorizedBy: string;
  authorizedAt: string;
  notBefore: string;
  expiresAt: string;
  singleUse: true;
  automaticRetryAllowed: false;
}

export interface MetaVideoUploadRequest {
  schemaVersion: "1.0.0";
  taskId: string;
  connection: MetaWriteConnectionBinding;
  action: "META_VIDEO_UPLOAD";
  configurationDigestSha256: string;
  creativeAsset: ApprovedFinalAssetReference;
  sourceFile: MetaVideoSourceFile;
  title: string;
  expectedReadBack: { fields: ["id", "account_id", "status"] };
  executionAuthorization: MetaVideoUploadAuthorization;
  deliveryAuthorized: false;
  spendAuthorized: false;
}

export interface MetaVideoUploadConfigurationInput {
  taskId: string;
  connection: Pick<MetaWriteConnectionBinding, "connectionId" | "adAccountId" | "graphVersion">;
  action: "META_VIDEO_UPLOAD";
  creativeAsset: ApprovedFinalAssetReference;
  sourceFile: MetaVideoSourceFile;
  title: string;
  expectedReadBack: MetaVideoUploadRequest["expectedReadBack"];
  deliveryAuthorized: false;
  spendAuthorized: false;
}

export interface MetaVideoTransportCommand {
  connectionId: string;
  credentialReference: string;
  graphVersion: string;
  accountId: string;
  method: "POST" | "GET";
  path: string;
  fields: string[];
  sourceFile: MetaVideoSourceFile | null;
  body: JsonObject | null;
}

export interface MetaVideoTransportResponse {
  httpStatus: number;
  body: JsonObject;
  requestId: string | null;
  traceId: string | null;
}

/** No network adapter is installed here. A real adapter requires a separate Human gate. */
export interface MetaVideoTransport {
  upload(command: MetaVideoTransportCommand): Promise<MetaVideoTransportResponse>;
  readBack(command: MetaVideoTransportCommand): Promise<MetaVideoTransportResponse>;
}

export interface MetaVideoUploadReceipt {
  schemaVersion: "1.0.0";
  action: "META_VIDEO_UPLOAD";
  taskId: string;
  accountId: string;
  videoId: string | null;
  assetId: string;
  assetVersion: string;
  assetChecksumSha256: string;
  configurationDigestSha256: string;
  authorizationId: string;
  authorizationDigestSha256: string;
  idempotencyKeyHashSha256: string;
  executionState: Exclude<MetaExecutionJournalState, "PENDING">;
  requestOutcome: "ACCEPTED" | "REJECTED" | "UNKNOWN";
  readBackResult: "VERIFIED" | "MISMATCH" | "NOT_COMPLETED";
  processingState: MetaVideoProcessingState;
  platformRequestId: string | null;
  platformTraceId: string | null;
  errorCategory: string | null;
  startedAt: string;
  completedAt: string;
  deliveryAuthorized: false;
  spendAuthorized: false;
  automaticRetryAllowed: false;
  creativeReady: false;
  credentialIncluded: false;
}

export interface MetaVideoProcessingVerificationRequest {
  schemaVersion: "1.0.0";
  action: "META_VIDEO_PROCESSING_VERIFICATION";
  verificationId: string;
  configurationDigestSha256: string;
  connection: MetaWriteConnectionBinding;
  creativeAsset: ApprovedFinalAssetReference;
  videoId: string;
  uploadReceipt: MetaVideoUploadReceipt;
  uploadReceiptDigestSha256: string;
  expectedReadBack: { fields: ["id", "account_id", "status"] };
}

export interface MetaVideoProcessingVerificationResult {
  schemaVersion: "1.0.0";
  action: "META_VIDEO_PROCESSING_VERIFICATION";
  verificationId: string;
  videoId: string;
  processingState: "PROCESSING" | "READY" | "FAILED" | "UNKNOWN";
  verificationState: "PENDING" | "VERIFIED" | "FAILED";
  binding: VerifiedMetaVideoBinding | null;
  providerCallCount: 1;
  providerWriteCount: 0;
  credentialIncluded: false;
}

export class MetaVideoBindingError extends Error {
  constructor(readonly code: string) {
    super("Meta video binding was rejected by a deterministic safety contract.");
    this.name = "MetaVideoBindingError";
  }
}

const SHA = /^[a-f0-9]{64}$/;
const META_ID = /^\d{1,40}$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;

function fail(code: string): never { throw new MetaVideoBindingError(code); }
function safeId(value: string, code: string): void { if (!SAFE_ID.test(value)) fail(code); }
function digest(value: string, code: string): void { if (!SHA.test(value)) fail(code); }
function metaId(value: unknown): string | null {
  const candidate = String(value ?? "").replace(/^act_/, "");
  return META_ID.test(candidate) ? candidate : null;
}
function timestamp(value: string, code: string): number {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) fail(code);
  return parsed;
}
function platformReference(value: string | null | undefined): string | null {
  return value && SAFE_ID.test(value) ? value : null;
}

export function metaVideoUploadConfiguration(request: MetaVideoUploadRequest | MetaVideoUploadConfigurationInput): MetaVideoUploadConfigurationInput {
  return {
    taskId: request.taskId,
    connection: {
      connectionId: request.connection.connectionId,
      adAccountId: request.connection.adAccountId,
      graphVersion: request.connection.graphVersion,
    },
    action: request.action,
    creativeAsset: request.creativeAsset,
    sourceFile: request.sourceFile,
    title: request.title,
    expectedReadBack: request.expectedReadBack,
    deliveryAuthorized: request.deliveryAuthorized,
    spendAuthorized: request.spendAuthorized,
  };
}

export function computeMetaVideoUploadConfigurationDigest(request: MetaVideoUploadRequest | MetaVideoUploadConfigurationInput): string {
  return sha256(metaVideoUploadConfiguration(request));
}

export function computeMetaVideoUploadAuthorizationDigest(authorization: MetaVideoUploadAuthorization | Omit<MetaVideoUploadAuthorization, "authorizationDigestSha256">): string {
  const { authorizationDigestSha256: _digest, ...input } = authorization as MetaVideoUploadAuthorization;
  return sha256(input);
}

export function computeMetaVideoUploadReceiptDigest(receipt: MetaVideoUploadReceipt): string { return sha256(receipt); }

export function assertMetaVideoUploadRequest(request: MetaVideoUploadRequest, now = new Date()): void {
  assertCredentialFree(request);
  if (request.schemaVersion !== "1.0.0" || request.action !== "META_VIDEO_UPLOAD") fail("META_VIDEO_UPLOAD_CONTRACT_INVALID");
  for (const id of [request.taskId, request.connection.connectionId]) safeId(id, "META_VIDEO_UPLOAD_CONTRACT_INVALID");
  if (!META_ID.test(request.connection.adAccountId) || !/^v\d+\.\d+$/.test(request.connection.graphVersion)) fail("META_VIDEO_ACCOUNT_BINDING_INVALID");
  assertApprovedFinalAssetReference(request.creativeAsset);
  if (request.creativeAsset.mediaType !== "VIDEO") fail("META_VIDEO_ASSET_REQUIRED");
  if (request.creativeAsset.providerAssetBinding.adAccountId !== request.connection.adAccountId || request.creativeAsset.providerAssetBinding.imageHash !== null) fail("META_VIDEO_ACCOUNT_BINDING_INVALID");
  if (request.sourceFile.storageAdapter !== "ASSET_SERVICE" || request.sourceFile.mimeType !== "video/mp4" || !request.sourceFile.objectKey || /(^[A-Za-z]:|^[/\\]|\.\.)/.test(request.sourceFile.objectKey)) fail("META_VIDEO_SOURCE_INVALID");
  if (!Number.isSafeInteger(request.sourceFile.byteSize) || request.sourceFile.byteSize <= 0 || !Number.isFinite(request.sourceFile.durationSeconds) || request.sourceFile.durationSeconds <= 0) fail("META_VIDEO_SOURCE_INVALID");
  digest(request.sourceFile.checksumSha256, "META_VIDEO_SOURCE_INVALID");
  if (request.sourceFile.assetId !== request.creativeAsset.assetId || request.sourceFile.assetVersion !== request.creativeAsset.version) fail("META_VIDEO_ASSET_VERSION_MISMATCH");
  if (request.sourceFile.checksumSha256 !== request.creativeAsset.checksumSha256) fail("META_VIDEO_SOURCE_CHECKSUM_MISMATCH");
  if (!request.title.trim() || request.title.length > 200 || canonicalJson(request.expectedReadBack.fields) !== canonicalJson(["id", "account_id", "status"])) fail("META_VIDEO_READBACK_CONTRACT_INVALID");
  if (request.deliveryAuthorized !== false || request.spendAuthorized !== false) fail("META_VIDEO_SPEND_PROHIBITED");
  digest(request.configurationDigestSha256, "META_VIDEO_CONFIGURATION_DIGEST_INVALID");
  if (computeMetaVideoUploadConfigurationDigest(request) !== request.configurationDigestSha256) fail("META_VIDEO_CONFIGURATION_DIGEST_MISMATCH");
  const auth = request.executionAuthorization;
  const exact = auth.approvalType === "META_EXECUTION_AUTHORIZATION"
    && auth.purpose === "UPLOAD_APPROVED_VIDEO"
    && auth.taskId === request.taskId
    && auth.assetId === request.creativeAsset.assetId
    && auth.assetVersion === request.creativeAsset.version
    && auth.assetChecksumSha256 === request.creativeAsset.checksumSha256
    && auth.connectionId === request.connection.connectionId
    && auth.adAccountId === request.connection.adAccountId
    && auth.action === request.action
    && auth.configurationDigestSha256 === request.configurationDigestSha256
    && canonicalJson(auth.parentObjectIds) === canonicalJson({ campaignId: null, adSetId: null, creativeId: null })
    && auth.singleUse === true
    && auth.automaticRetryAllowed === false;
  if (!exact) fail("META_VIDEO_AUTHORIZATION_BINDING_MISMATCH");
  for (const id of [auth.authorizationId, auth.authorizedBy, auth.idempotencyKey]) safeId(id, "META_VIDEO_AUTHORIZATION_INVALID");
  for (const value of [auth.authorizationDigestSha256, auth.assetChecksumSha256, auth.configurationDigestSha256]) digest(value, "META_VIDEO_AUTHORIZATION_INVALID");
  if (computeMetaVideoUploadAuthorizationDigest(auth) !== auth.authorizationDigestSha256) fail("META_VIDEO_AUTHORIZATION_DIGEST_MISMATCH");
  const authorizedAt = timestamp(auth.authorizedAt, "META_VIDEO_AUTHORIZATION_INVALID");
  const notBefore = timestamp(auth.notBefore, "META_VIDEO_AUTHORIZATION_INVALID");
  const expiresAt = timestamp(auth.expiresAt, "META_VIDEO_AUTHORIZATION_INVALID");
  if (authorizedAt > notBefore || expiresAt <= notBefore || expiresAt - notBefore > 15 * 60_000) fail("META_VIDEO_AUTHORIZATION_WINDOW_INVALID");
  if (now.getTime() < notBefore || now.getTime() >= expiresAt) fail("META_VIDEO_AUTHORIZATION_EXPIRED");
}

function journalIdentity(request: MetaVideoUploadRequest): MetaExecutionJournalIdentity {
  return {
    taskId: request.taskId,
    action: request.action,
    objectType: "VIDEO",
    accountId: request.connection.adAccountId,
    configurationDigestSha256: request.configurationDigestSha256,
    authorizationId: request.executionAuthorization.authorizationId,
    authorizationDigestSha256: request.executionAuthorization.authorizationDigestSha256,
    idempotencyKeyHashSha256: sha256(request.executionAuthorization.idempotencyKey),
  };
}

function processingState(body: JsonObject): MetaVideoProcessingState {
  const status = body.status;
  const videoStatus = status && !Array.isArray(status) && typeof status === "object" ? String(status.video_status ?? "").toLowerCase() : "";
  if (videoStatus === "ready") return "READY";
  if (videoStatus === "processing") return "PROCESSING";
  if (["error", "failed"].includes(videoStatus)) return "FAILED";
  return "UNKNOWN";
}

export class MetaVideoUploadExecutionCore {
  constructor(private readonly transport: MetaVideoTransport, private readonly journal: FileMetaExecutionJournal, private readonly now: () => Date = () => new Date()) {}

  async execute(request: MetaVideoUploadRequest): Promise<MetaVideoUploadReceipt> {
    const current = this.now();
    assertMetaVideoUploadRequest(request, current);
    const preflight = evaluateMetaWritePreflight(request.connection, current);
    if (preflight.state !== "WRITE_READY") fail(`META_VIDEO_PREFLIGHT_${preflight.state}`);
    const credentialReference = request.connection.credentialReference;
    if (!credentialReference) fail("META_VIDEO_PREFLIGHT_NOT_CONFIGURED");
    const identity = journalIdentity(request);
    const startedAt = current.toISOString();
    await this.journal.claim(identity, startedAt);
    let videoId: string | null = null;

    const finish = async (input: Pick<MetaVideoUploadReceipt, "executionState" | "requestOutcome" | "readBackResult" | "processingState" | "platformRequestId" | "platformTraceId" | "errorCategory">): Promise<MetaVideoUploadReceipt> => {
      const completedAt = this.now().toISOString();
      const receipt: MetaVideoUploadReceipt = {
        schemaVersion: "1.0.0", action: "META_VIDEO_UPLOAD", taskId: request.taskId, accountId: request.connection.adAccountId,
        videoId, assetId: request.creativeAsset.assetId, assetVersion: request.creativeAsset.version, assetChecksumSha256: request.creativeAsset.checksumSha256,
        configurationDigestSha256: request.configurationDigestSha256, authorizationId: request.executionAuthorization.authorizationId,
        authorizationDigestSha256: request.executionAuthorization.authorizationDigestSha256, idempotencyKeyHashSha256: identity.idempotencyKeyHashSha256,
        ...input, startedAt, completedAt, deliveryAuthorized: false, spendAuthorized: false, automaticRetryAllowed: false, creativeReady: false, credentialIncluded: false,
      };
      await this.journal.complete(identity, receipt.executionState, {
        videoId, assetId: receipt.assetId, assetVersion: receipt.assetVersion, assetChecksumSha256: receipt.assetChecksumSha256,
        receiptDigestSha256: computeMetaVideoUploadReceiptDigest(receipt), requestOutcome: receipt.requestOutcome, readBackResult: receipt.readBackResult,
        processingState: receipt.processingState, platformRequestId: receipt.platformRequestId, errorCategory: receipt.errorCategory,
      }, completedAt);
      return receipt;
    };

    let upload: MetaVideoTransportResponse;
    try {
      upload = await this.transport.upload({
        connectionId: request.connection.connectionId, credentialReference, graphVersion: request.connection.graphVersion,
        accountId: request.connection.adAccountId, method: "POST", path: `act_${request.connection.adAccountId}/advideos`, fields: [],
        sourceFile: request.sourceFile, body: { title: request.title, published: false },
      });
      assertCredentialFree(upload.body, "META_VIDEO_TRANSPORT_CREDENTIAL_EXPOSURE");
    } catch {
      return finish({ executionState: "UNCERTAIN", requestOutcome: "UNKNOWN", readBackResult: "NOT_COMPLETED", processingState: "UNKNOWN", platformRequestId: null, platformTraceId: null, errorCategory: "META_VIDEO_UPLOAD_TRANSPORT_FAILURE" });
    }
    if (upload.httpStatus < 200 || upload.httpStatus >= 300) return finish({ executionState: "FAILED", requestOutcome: "REJECTED", readBackResult: "NOT_COMPLETED", processingState: "FAILED", platformRequestId: platformReference(upload.requestId), platformTraceId: platformReference(upload.traceId), errorCategory: "META_VIDEO_UPLOAD_REJECTED" });
    videoId = metaId(upload.body.id);
    if (!videoId) return finish({ executionState: "UNCERTAIN", requestOutcome: "UNKNOWN", readBackResult: "NOT_COMPLETED", processingState: "UNKNOWN", platformRequestId: platformReference(upload.requestId), platformTraceId: platformReference(upload.traceId), errorCategory: "META_VIDEO_ID_MISSING" });

    let read: MetaVideoTransportResponse;
    try {
      read = await this.transport.readBack({
        connectionId: request.connection.connectionId, credentialReference, graphVersion: request.connection.graphVersion,
        accountId: request.connection.adAccountId, method: "GET", path: videoId, fields: [...request.expectedReadBack.fields], sourceFile: null, body: null,
      });
      assertCredentialFree(read.body, "META_VIDEO_TRANSPORT_CREDENTIAL_EXPOSURE");
    } catch {
      return finish({ executionState: "UNCERTAIN", requestOutcome: "ACCEPTED", readBackResult: "NOT_COMPLETED", processingState: "UNKNOWN", platformRequestId: platformReference(upload.requestId), platformTraceId: platformReference(upload.traceId), errorCategory: "META_VIDEO_READBACK_FAILED" });
    }
    if (read.httpStatus < 200 || read.httpStatus >= 300) return finish({ executionState: "UNCERTAIN", requestOutcome: "ACCEPTED", readBackResult: "NOT_COMPLETED", processingState: "UNKNOWN", platformRequestId: platformReference(read.requestId) ?? platformReference(upload.requestId), platformTraceId: platformReference(read.traceId) ?? platformReference(upload.traceId), errorCategory: "META_VIDEO_READBACK_FAILED" });
    const state = processingState(read.body);
    const exact = metaId(read.body.id) === videoId && metaId(read.body.account_id) === request.connection.adAccountId;
    if (!exact) return finish({ executionState: "UNVERIFIED", requestOutcome: "ACCEPTED", readBackResult: "MISMATCH", processingState: state, platformRequestId: platformReference(read.requestId), platformTraceId: platformReference(read.traceId), errorCategory: "META_VIDEO_READBACK_MISMATCH" });
    return finish({ executionState: state === "PROCESSING" || state === "READY" ? "VERIFIED" : "UNVERIFIED", requestOutcome: "ACCEPTED", readBackResult: "VERIFIED", processingState: state, platformRequestId: platformReference(read.requestId), platformTraceId: platformReference(read.traceId), errorCategory: state === "FAILED" ? "META_VIDEO_PROCESSING_FAILED" : state === "UNKNOWN" ? "META_VIDEO_PROCESSING_UNKNOWN" : null });
  }
}

function processingVerificationConfiguration(request: MetaVideoProcessingVerificationRequest): object {
  return {
    action: request.action,
    verificationId: request.verificationId,
    connection: { connectionId: request.connection.connectionId, adAccountId: request.connection.adAccountId, graphVersion: request.connection.graphVersion },
    creativeAsset: request.creativeAsset,
    videoId: request.videoId,
    uploadReceiptDigestSha256: request.uploadReceiptDigestSha256,
    expectedReadBack: request.expectedReadBack,
  };
}

export function computeMetaVideoProcessingVerificationDigest(request: MetaVideoProcessingVerificationRequest | Omit<MetaVideoProcessingVerificationRequest, "configurationDigestSha256">): string {
  return sha256(processingVerificationConfiguration(request as MetaVideoProcessingVerificationRequest));
}

function assertProcessingRequest(request: MetaVideoProcessingVerificationRequest): void {
  assertCredentialFree(request);
  if (request.schemaVersion !== "1.0.0" || request.action !== "META_VIDEO_PROCESSING_VERIFICATION") fail("META_VIDEO_PROCESSING_CONTRACT_INVALID");
  safeId(request.verificationId, "META_VIDEO_PROCESSING_CONTRACT_INVALID");
  if (!META_ID.test(request.videoId) || request.videoId !== request.uploadReceipt.videoId) fail("META_VIDEO_ID_BINDING_MISMATCH");
  digest(request.configurationDigestSha256, "META_VIDEO_PROCESSING_DIGEST_INVALID");
  digest(request.uploadReceiptDigestSha256, "META_VIDEO_UPLOAD_RECEIPT_INVALID");
  if (computeMetaVideoUploadReceiptDigest(request.uploadReceipt) !== request.uploadReceiptDigestSha256) fail("META_VIDEO_UPLOAD_RECEIPT_INVALID");
  if (computeMetaVideoProcessingVerificationDigest(request) !== request.configurationDigestSha256) fail("META_VIDEO_PROCESSING_DIGEST_MISMATCH");
  assertApprovedFinalAssetReference(request.creativeAsset);
  if (request.creativeAsset.mediaType !== "VIDEO"
    || request.uploadReceipt.executionState !== "VERIFIED"
    || request.uploadReceipt.accountId !== request.connection.adAccountId
    || request.uploadReceipt.assetId !== request.creativeAsset.assetId
    || request.uploadReceipt.assetVersion !== request.creativeAsset.version
    || request.uploadReceipt.assetChecksumSha256 !== request.creativeAsset.checksumSha256) fail("META_VIDEO_ASSET_BINDING_MISMATCH");
}

export class MetaVideoProcessingVerifier {
  constructor(private readonly transport: Pick<MetaVideoTransport, "readBack">, private readonly now: () => Date = () => new Date()) {}

  async verify(request: MetaVideoProcessingVerificationRequest): Promise<MetaVideoProcessingVerificationResult> {
    assertProcessingRequest(request);
    const preflight = evaluateMetaWritePreflight(request.connection, this.now());
    if (preflight.state !== "WRITE_READY") fail(`META_VIDEO_PREFLIGHT_${preflight.state}`);
    const credentialReference = request.connection.credentialReference;
    if (!credentialReference) fail("META_VIDEO_PREFLIGHT_NOT_CONFIGURED");
    const response = await this.transport.readBack({
      connectionId: request.connection.connectionId, credentialReference, graphVersion: request.connection.graphVersion,
      accountId: request.connection.adAccountId, method: "GET", path: request.videoId, fields: [...request.expectedReadBack.fields], sourceFile: null, body: null,
    });
    assertCredentialFree(response.body, "META_VIDEO_TRANSPORT_CREDENTIAL_EXPOSURE");
    if (response.httpStatus < 200 || response.httpStatus >= 300) fail("META_VIDEO_READBACK_FAILED");
    if (metaId(response.body.id) !== request.videoId || metaId(response.body.account_id) !== request.connection.adAccountId) fail("META_VIDEO_READBACK_MISMATCH");
    const state = processingState(response.body);
    if (state === "PROCESSING") return { schemaVersion: "1.0.0", action: request.action, verificationId: request.verificationId, videoId: request.videoId, processingState: state, verificationState: "PENDING", binding: null, providerCallCount: 1, providerWriteCount: 0, credentialIncluded: false };
    if (state !== "READY") return { schemaVersion: "1.0.0", action: request.action, verificationId: request.verificationId, videoId: request.videoId, processingState: state === "UPLOADED" ? "UNKNOWN" : state, verificationState: "FAILED", binding: null, providerCallCount: 1, providerWriteCount: 0, credentialIncluded: false };
    const verifiedAt = this.now().toISOString();
    const processingVerificationDigestSha256 = sha256({ configurationDigestSha256: request.configurationDigestSha256, response: response.body, verifiedAt });
    const binding: VerifiedMetaVideoBinding = {
      schemaVersion: "1.0.0", provider: "META", verificationState: "VERIFIED", processingState: "READY",
      adAccountId: request.connection.adAccountId, videoId: request.videoId, assetId: request.creativeAsset.assetId,
      assetVersion: request.creativeAsset.version, assetChecksumSha256: request.creativeAsset.checksumSha256,
      uploadConfigurationDigestSha256: request.uploadReceipt.configurationDigestSha256,
      uploadAuthorizationId: request.uploadReceipt.authorizationId, uploadReceiptDigestSha256: request.uploadReceiptDigestSha256,
      processingVerificationDigestSha256, verifiedAt,
    };
    return { schemaVersion: "1.0.0", action: request.action, verificationId: request.verificationId, videoId: request.videoId, processingState: "READY", verificationState: "VERIFIED", binding, providerCallCount: 1, providerWriteCount: 0, credentialIncluded: false };
  }
}
