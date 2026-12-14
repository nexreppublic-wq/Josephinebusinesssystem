import type { MetaSecretStore } from "../credentials.js";
import {
  assertAdCreatePayload,
  assertCredentialFree,
  assertMetaExecutionRequest,
  canonicalJson,
  computeMetaExecutionConfigurationDigest,
  type AdsPlanApprovalBinding,
  type JsonObject,
  type MetaExecutionAuthorization,
  type MetaExecutionConfigurationInput,
  type MetaExecutionRequest,
  type MetaScheduleBinding,
  type MetaWriteConnectionBinding,
} from "./contracts.js";
import {
  AdMetaExecutor,
  GenericMetaWriteExecutionCore,
  MetaWriteTransportError,
  type MetaTransportCommand,
  type MetaTransportResponse,
  type MetaWriteTransport,
  type MetaExecutionCoreOptions,
} from "./executor.js";
import type { FileMetaExecutionJournal } from "./journal.js";

const GRAPH_ORIGIN = "https://graph.facebook.com";
const META_ID = /^\d{1,40}$/;
const SHA256 = /^[a-f0-9]{64}$/;

export class AdExecutionLayerError extends Error {
  constructor(readonly code: string) {
    super("Ad execution materialization was rejected by a deterministic safety contract.");
    this.name = "AdExecutionLayerError";
  }
}

function fail(code: string): never {
  throw new AdExecutionLayerError(code);
}

export interface HumanApprovedAdConfiguration {
  schemaVersion: "1.0.0";
  internalAdId: string;
  taskId: string;
  adsOutput: { id: string; version: string };
  activeBrain: { versionId: string; digestSha256: string };
  adsPlanApprovalId: string;
  adAccountId: string;
  realCampaignId: string;
  realAdSetId: string;
  realCreativeId: string;
  adName: string;
  status: "PAUSED";
  provenance: {
    classification: "HUMAN_APPROVED";
    authority: string;
    approvedBy: string;
    approvedAt: string;
    sourceEvidence: string;
  };
  connection: Pick<MetaWriteConnectionBinding, "connectionId" | "adAccountId" | "graphVersion">;
  planApproval: AdsPlanApprovalBinding;
  adContext: {
    cta: string;
    destination: string;
    schedule: MetaScheduleBinding;
    trackingLimitation: string;
  };
}

export interface MaterializedAdCreate {
  configuration: HumanApprovedAdConfiguration;
  configurationInput: MetaExecutionConfigurationInput;
  configurationDigestSha256: string;
  payload: JsonObject;
  readBack: { fields: string[]; expected: JsonObject };
}

function exact(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

function validateConfiguration(input: HumanApprovedAdConfiguration): void {
  assertCredentialFree(input);
  if (input.schemaVersion !== "1.0.0" || input.status !== "PAUSED"
    || input.provenance.classification !== "HUMAN_APPROVED") fail("AD_HUMAN_APPROVAL_REQUIRED");
  if (![input.adAccountId, input.realCampaignId, input.realAdSetId, input.realCreativeId].every((id) => META_ID.test(id))) {
    fail("AD_PROVIDER_BINDING_INVALID");
  }
  if (!input.internalAdId || !input.taskId || !input.adsOutput.id || !input.adsOutput.version
    || !input.activeBrain.versionId || !SHA256.test(input.activeBrain.digestSha256)
    || !input.adsPlanApprovalId || !input.adName.trim()
    || !input.provenance.authority || !input.provenance.approvedBy
    || !Number.isFinite(Date.parse(input.provenance.approvedAt)) || !input.provenance.sourceEvidence.trim()) {
    fail("AD_AUTHORITY_BINDING_INCOMPLETE");
  }
  if (!input.connection.connectionId || input.connection.adAccountId !== input.adAccountId
    || !/^v\d+\.\d+$/.test(input.connection.graphVersion)) fail("AD_CONNECTION_BINDING_MISMATCH");
  if (input.planApproval.approvalType !== "ADS_PLAN_APPROVAL" || input.planApproval.status !== "APPROVED"
    || input.planApproval.approvalId !== input.adsPlanApprovalId
    || input.planApproval.adsOutputId !== input.adsOutput.id
    || input.planApproval.adsOutputVersion !== input.adsOutput.version) fail("AD_PLAN_APPROVAL_BINDING_MISMATCH");
  if (!input.adContext.cta.trim() || !input.adContext.destination.trim() || !input.adContext.trackingLimitation.trim()
    || !Number.isFinite(Date.parse(input.adContext.schedule.startAt))
    || !Number.isFinite(Date.parse(input.adContext.schedule.endAt))
    || Date.parse(input.adContext.schedule.endAt) <= Date.parse(input.adContext.schedule.startAt)) {
    fail("AD_CONTEXT_INVALID");
  }
}

export function materializeAdCreate(input: HumanApprovedAdConfiguration): MaterializedAdCreate {
  const configuration = structuredClone(input);
  validateConfiguration(configuration);
  const payload: JsonObject = {
    name: configuration.adName,
    adset_id: configuration.realAdSetId,
    creative: { creative_id: configuration.realCreativeId },
    status: "PAUSED",
  };
  assertAdCreatePayload(payload);
  const readBack = {
    fields: ["name", "creative", "status"],
    expected: { name: configuration.adName, status: "PAUSED" } as JsonObject,
  };
  const configurationInput: MetaExecutionConfigurationInput = {
    taskId: configuration.taskId,
    adsOutput: structuredClone(configuration.adsOutput),
    activeBrain: structuredClone(configuration.activeBrain),
    connection: structuredClone(configuration.connection),
    action: "AD_CREATE",
    objectType: "AD",
    parentObjectIds: {
      campaignId: configuration.realCampaignId,
      adSetId: configuration.realAdSetId,
      creativeId: configuration.realCreativeId,
    },
    budgetBoundary: null,
    creativeAsset: null,
    verifiedVideoBinding: null,
    verifiedVideoThumbnailBinding: null,
    pageIdentityId: null,
    copy: null,
    headline: null,
    cta: configuration.adContext.cta,
    destination: configuration.adContext.destination,
    schedule: structuredClone(configuration.adContext.schedule),
    trackingLimitation: configuration.adContext.trackingLimitation,
    payload,
    readBack,
  };
  return {
    configuration,
    configurationInput,
    configurationDigestSha256: computeMetaExecutionConfigurationDigest(configurationInput),
    payload,
    readBack,
  };
}

export function buildAdExecutionRequest(
  materialized: MaterializedAdCreate,
  connection: MetaWriteConnectionBinding,
  executionAuthorization: MetaExecutionAuthorization,
  now = new Date(),
): MetaExecutionRequest {
  const approvedConnection = materialized.configuration.connection;
  if (connection.connectionId !== approvedConnection.connectionId
    || connection.adAccountId !== approvedConnection.adAccountId
    || connection.graphVersion !== approvedConnection.graphVersion) fail("AD_CONNECTION_BINDING_MISMATCH");
  if (!exact(materialized.payload, materialized.configurationInput.payload)
    || materialized.configurationDigestSha256 !== computeMetaExecutionConfigurationDigest(materialized.configurationInput)) {
    fail("AD_MATERIALIZATION_DRIFT");
  }
  const request: MetaExecutionRequest = {
    schemaVersion: "1.0.0",
    ...structuredClone(materialized.configurationInput),
    connection: structuredClone(connection),
    configurationDigestSha256: materialized.configurationDigestSha256,
    planApproval: structuredClone(materialized.configuration.planApproval),
    executionAuthorization: structuredClone(executionAuthorization),
  };
  assertMetaExecutionRequest(request, now);
  return request;
}

export function serializeAdCreatePayload(payload: JsonObject): URLSearchParams {
  assertAdCreatePayload(payload);
  const form = new URLSearchParams();
  for (const key of ["name", "adset_id", "creative", "status"] as const) {
    const value = payload[key];
    if (value !== null && typeof value === "object") form.set(key, canonicalJson(value));
    else form.set(key, String(value));
  }
  return form;
}

export interface AdMetaGraphTransportOptions {
  workspaceId: string;
  connectionId: string;
  credentialReference: string;
  graphVersion: string;
  adAccountId: string;
}

function safeText(value: unknown, fallback: string): string {
  if (typeof value !== "string" || !value.trim()) return fallback;
  if (/\bBearer\s+\S+|access_token=|\bEAA[A-Za-z0-9_-]{16,}\b/i.test(value)) return fallback;
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 500);
}

function safeProviderBody(value: unknown, success: boolean): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    if (success) throw new MetaWriteTransportError({ code: "META_AD_RESPONSE_INVALID", outcome: "UNCERTAIN" });
    return { error: { message: "Meta returned a non-JSON rejection." } };
  }
  const body = value as Record<string, unknown>;
  if (success) {
    assertCredentialFree(body);
    return body as JsonObject;
  }
  const providerError = body.error && typeof body.error === "object" && !Array.isArray(body.error)
    ? body.error as Record<string, unknown>
    : {};
  const sanitized: JsonObject = {
    error: {
      message: safeText(providerError.message, "Meta rejected the Ad request."),
      type: safeText(providerError.type, "UNKNOWN"),
      code: typeof providerError.code === "number" || typeof providerError.code === "string" ? providerError.code : null,
      error_subcode: typeof providerError.error_subcode === "number" || typeof providerError.error_subcode === "string" ? providerError.error_subcode : null,
      fbtrace_id: safeText(providerError.fbtrace_id, "UNKNOWN"),
      // FIX7: Meta's user-facing explanation; token-like text becomes empty and is never stored.
      error_user_title: safeText(providerError.error_user_title, ""),
      error_user_msg: safeText(providerError.error_user_msg, ""),
    },
  };
  assertCredentialFree(sanitized);
  return sanitized;
}

export class AdMetaGraphTransport implements MetaWriteTransport {
  private readonly options: AdMetaGraphTransportOptions;

  constructor(
    options: AdMetaGraphTransportOptions,
    private readonly secrets: MetaSecretStore,
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
  ) {
    this.options = structuredClone(options);
    if (!options.workspaceId || !options.connectionId || !options.credentialReference
      || !META_ID.test(options.adAccountId) || !/^v\d+\.\d+$/.test(options.graphVersion)) {
      fail("AD_TRANSPORT_BINDING_INVALID");
    }
  }

  async create(command: MetaTransportCommand): Promise<MetaTransportResponse> {
    this.assertCommandBinding(command);
    if (command.method !== "POST" || command.path !== `act_${this.options.adAccountId}/ads`
      || command.body === null || command.fields.length !== 0) {
      throw new MetaWriteTransportError({ code: "META_AD_CREATE_COMMAND_INVALID", outcome: "REJECTED" });
    }
    return this.request(command, serializeAdCreatePayload(command.body));
  }

  async readBack(command: MetaTransportCommand): Promise<MetaTransportResponse> {
    this.assertCommandBinding(command);
    if (command.method !== "GET" || !META_ID.test(command.path) || command.body !== null || command.fields.length === 0) {
      throw new MetaWriteTransportError({ code: "META_AD_READBACK_COMMAND_INVALID", outcome: "REJECTED" });
    }
    return this.request(command, null);
  }

  private assertCommandBinding(command: MetaTransportCommand): void {
    if (command.connectionId !== this.options.connectionId
      || command.credentialReference !== this.options.credentialReference
      || command.graphVersion !== this.options.graphVersion
      || command.accountId !== this.options.adAccountId) {
      throw new MetaWriteTransportError({ code: "META_AD_TRANSPORT_BINDING_MISMATCH", outcome: "REJECTED" });
    }
  }

  private async request(command: MetaTransportCommand, body: URLSearchParams | null): Promise<MetaTransportResponse> {
    const url = new URL(`${GRAPH_ORIGIN}/${this.options.graphVersion}/${command.path}`);
    if (command.method === "GET") url.searchParams.set("fields", command.fields.join(","));
    let networkStarted = false;
    try {
      return await this.secrets.withToken({
        workspaceId: this.options.workspaceId,
        connectionId: this.options.connectionId,
        referenceId: this.options.credentialReference,
      }, async (token) => {
        networkStarted = true;
        const response = await this.fetchImpl(url, {
          method: command.method,
          redirect: "error",
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
            ...(body ? { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8" } : {}),
          },
          ...(body ? { body } : {}),
        });
        const text = await response.text();
        let parsed: unknown = null;
        try { parsed = text ? JSON.parse(text) : null; } catch { parsed = null; }
        const responseBody = safeProviderBody(parsed, response.ok);
        const providerError = responseBody.error;
        const traceId = providerError && typeof providerError === "object" && !Array.isArray(providerError)
          ? safeText(providerError.fbtrace_id, "") || null
          : null;
        return {
          httpStatus: response.status,
          body: responseBody,
          requestId: response.headers.get("x-fb-request-id"),
          traceId,
        };
      });
    } catch (error) {
      if (error instanceof MetaWriteTransportError) throw error;
      throw new MetaWriteTransportError({
        code: networkStarted ? "META_AD_NETWORK_AMBIGUOUS" : "META_AD_CREDENTIAL_UNAVAILABLE",
        outcome: networkStarted ? "UNCERTAIN" : "REJECTED",
      });
    }
  }
}

export function createLiveAdExecutor(input: {
  transport: AdMetaGraphTransportOptions;
  secrets: MetaSecretStore;
  journal: FileMetaExecutionJournal;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  /** READBACK-RETRY: test hooks (wait / log) for the extra read-back GETs; production uses the defaults. */
  coreOptions?: MetaExecutionCoreOptions;
}): AdMetaExecutor {
  const transport = new AdMetaGraphTransport(input.transport, input.secrets, input.fetchImpl ?? globalThis.fetch);
  return new AdMetaExecutor(new GenericMetaWriteExecutionCore(transport, input.journal, input.now, input.coreOptions));
}
