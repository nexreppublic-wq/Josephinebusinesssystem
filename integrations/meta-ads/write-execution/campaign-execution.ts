import type { MetaSecretStore } from "../credentials.js";
import {
  CBO_CAMPAIGN_BID_STRATEGY,
  assertCampaignCreatePayload,
  assertCredentialFree,
  assertMetaExecutionRequest,
  canonicalJson,
  computeMetaExecutionConfigurationDigest,
  type AdsPlanApprovalBinding,
  type CampaignExecutionBinding,
  type JsonObject,
  type JsonValue,
  type MetaExecutionAuthorization,
  type MetaExecutionConfigurationInput,
  type MetaExecutionRequest,
  type MetaScheduleBinding,
  type MetaWriteConnectionBinding,
} from "./contracts.js";
import {
  CampaignMetaExecutor,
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

export class CampaignExecutionLayerError extends Error {
  constructor(readonly code: string) {
    super("Campaign execution materialization was rejected by a deterministic safety contract.");
    this.name = "CampaignExecutionLayerError";
  }
}

function fail(code: string): never {
  throw new CampaignExecutionLayerError(code);
}

export interface HumanApprovedCampaignConfiguration {
  binding: CampaignExecutionBinding;
  connection: Pick<MetaWriteConnectionBinding, "connectionId" | "adAccountId" | "graphVersion">;
  planApproval: AdsPlanApprovalBinding;
  campaignContext: {
    cta: string;
    destination: string;
    schedule: MetaScheduleBinding;
    trackingLimitation: string;
    /** Present only for Campaign Budget Optimization (CBO). */
    dailyBudgetMinorUnits?: number;
  };
}

export interface MaterializedCampaignCreate {
  configuration: HumanApprovedCampaignConfiguration;
  configurationInput: MetaExecutionConfigurationInput;
  configurationDigestSha256: string;
  payload: JsonObject;
  readBack: { fields: string[]; expected: JsonObject };
}

function exact(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

export function materializeCampaignCreate(input: HumanApprovedCampaignConfiguration): MaterializedCampaignCreate {
  assertCredentialFree(input);
  const { binding, connection, planApproval, campaignContext } = structuredClone(input);
  if (binding.schemaVersion !== "1.0.0" || binding.provenance.classification !== "HUMAN_APPROVED") {
    fail("CAMPAIGN_HUMAN_APPROVAL_REQUIRED");
  }
  if (binding.taskId.length === 0 || binding.internalCampaignId.length === 0
    || binding.adsOutput.id.length === 0 || binding.adsOutput.version.length === 0
    || binding.activeBrain.versionId.length === 0 || binding.activeBrain.digestSha256.length !== 64
    || binding.adsPlanApprovalId.length === 0 || binding.provenance.authority.length === 0
    || binding.provenance.approvedBy.length === 0 || !Number.isFinite(Date.parse(binding.provenance.approvedAt))
    || binding.provenance.sourceEvidence.trim().length === 0) {
    fail("CAMPAIGN_AUTHORITY_BINDING_INCOMPLETE");
  }
  // FIX7: budget sharing is never enabled; CBO is expressed by campaignBudgetUsed alone.
  if (binding.status !== "PAUSED" || binding.isAdSetBudgetSharingEnabled !== false) {
    fail("CAMPAIGN_NON_DELIVERING_BUDGET_BOUNDARY_INVALID");
  }
  const cboBudget = campaignContext.dailyBudgetMinorUnits;
  if (binding.campaignBudgetUsed
    ? !Number.isSafeInteger(cboBudget) || Number(cboBudget) <= 0
    : cboBudget !== undefined) fail("CAMPAIGN_NON_DELIVERING_BUDGET_BOUNDARY_INVALID");
  if (connection.connectionId.length === 0 || connection.adAccountId !== binding.adAccountId
    || !/^v\d+\.\d+$/.test(connection.graphVersion)) {
    fail("CAMPAIGN_CONNECTION_BINDING_MISMATCH");
  }
  if (planApproval.approvalType !== "ADS_PLAN_APPROVAL" || planApproval.status !== "APPROVED"
    || planApproval.approvalId !== binding.adsPlanApprovalId
    || planApproval.adsOutputId !== binding.adsOutput.id
    || planApproval.adsOutputVersion !== binding.adsOutput.version) {
    fail("CAMPAIGN_PLAN_APPROVAL_BINDING_MISMATCH");
  }
  if (!campaignContext.cta.trim() || !campaignContext.destination.trim()
    || !campaignContext.trackingLimitation.trim()
    || !Number.isFinite(Date.parse(campaignContext.schedule.startAt))
    || !Number.isFinite(Date.parse(campaignContext.schedule.endAt))
    || Date.parse(campaignContext.schedule.endAt) <= Date.parse(campaignContext.schedule.startAt)) {
    fail("CAMPAIGN_CONTEXT_INVALID");
  }

  const payload: JsonObject = {
    name: binding.campaignName,
    objective: binding.objective,
    special_ad_categories: [...binding.specialAdCategories],
    status: binding.status,
    // CBO sends the Campaign daily_budget and the explicit uncapped bid strategy (CBO-BID); ABO sends
    // is_adset_budget_sharing_enabled=false (FIX7) and keeps bidding on the Ad Set.
    ...(binding.campaignBudgetUsed ? { daily_budget: cboBudget!, bid_strategy: CBO_CAMPAIGN_BID_STRATEGY }
      : { is_adset_budget_sharing_enabled: binding.isAdSetBudgetSharingEnabled }),
  };
  assertCampaignCreatePayload(payload);
  const readBack = {
    fields: Object.keys(payload),
    expected: structuredClone(payload),
  };
  const configurationInput: MetaExecutionConfigurationInput = {
    taskId: binding.taskId,
    adsOutput: structuredClone(binding.adsOutput),
    activeBrain: structuredClone(binding.activeBrain),
    connection: structuredClone(connection),
    action: "CAMPAIGN_CREATE",
    objectType: "CAMPAIGN",
    parentObjectIds: { campaignId: null, adSetId: null, creativeId: null },
    budgetBoundary: binding.campaignBudgetUsed ? {
      currency: "MYR", maximumDailyMinorUnits: cboBudget!, maximumLifetimeMinorUnits: null, spendAuthorized: false,
    } : null,
    creativeAsset: null,
    verifiedVideoBinding: null,
    verifiedVideoThumbnailBinding: null,
    pageIdentityId: null,
    copy: null,
    headline: null,
    cta: campaignContext.cta,
    destination: campaignContext.destination,
    schedule: structuredClone(campaignContext.schedule),
    trackingLimitation: campaignContext.trackingLimitation,
    campaignBinding: structuredClone(binding),
    payload,
    readBack,
  };
  return {
    configuration: { binding, connection, planApproval, campaignContext },
    configurationInput,
    configurationDigestSha256: computeMetaExecutionConfigurationDigest(configurationInput),
    payload,
    readBack,
  };
}

export function buildCampaignExecutionRequest(
  materialized: MaterializedCampaignCreate,
  connection: MetaWriteConnectionBinding,
  executionAuthorization: MetaExecutionAuthorization,
  now = new Date(),
): MetaExecutionRequest {
  const approvedConnection = materialized.configuration.connection;
  if (connection.connectionId !== approvedConnection.connectionId
    || connection.adAccountId !== approvedConnection.adAccountId
    || connection.graphVersion !== approvedConnection.graphVersion) {
    fail("CAMPAIGN_CONNECTION_BINDING_MISMATCH");
  }
  if (!exact(materialized.payload, materialized.configurationInput.payload)
    || materialized.configurationDigestSha256 !== computeMetaExecutionConfigurationDigest(materialized.configurationInput)) {
    fail("CAMPAIGN_MATERIALIZATION_DRIFT");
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

export function serializeCampaignCreatePayload(payload: JsonObject): URLSearchParams {
  assertCampaignCreatePayload(payload);
  const form = new URLSearchParams();
  for (const key of ["name", "objective", "special_ad_categories", "status", "is_adset_budget_sharing_enabled", "daily_budget",
    "bid_strategy"] as const) {
    const value = payload[key];
    if (value === undefined) continue;
    if (Array.isArray(value) || (value !== null && typeof value === "object")) form.set(key, canonicalJson(value));
    else if (typeof value === "boolean") form.set(key, value ? "true" : "false");
    else form.set(key, String(value));
  }
  return form;
}

export interface CampaignMetaGraphTransportOptions {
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
    if (success) throw new MetaWriteTransportError({ code: "META_CAMPAIGN_RESPONSE_INVALID", outcome: "UNCERTAIN" });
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
      message: safeText(providerError.message, "Meta rejected the Campaign request."),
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

export class CampaignMetaGraphTransport implements MetaWriteTransport {
  private readonly options: CampaignMetaGraphTransportOptions;

  constructor(
    options: CampaignMetaGraphTransportOptions,
    private readonly secrets: MetaSecretStore,
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
  ) {
    this.options = structuredClone(options);
    if (!options.workspaceId || !options.connectionId || !options.credentialReference
      || !META_ID.test(options.adAccountId) || !/^v\d+\.\d+$/.test(options.graphVersion)) {
      fail("CAMPAIGN_TRANSPORT_BINDING_INVALID");
    }
  }

  async create(command: MetaTransportCommand): Promise<MetaTransportResponse> {
    this.assertCommandBinding(command);
    if (command.method !== "POST" || command.path !== `act_${this.options.adAccountId}/campaigns`
      || command.body === null || command.fields.length !== 0) {
      throw new MetaWriteTransportError({ code: "META_CAMPAIGN_CREATE_COMMAND_INVALID", outcome: "REJECTED" });
    }
    const body = serializeCampaignCreatePayload(command.body);
    return this.request(command, body);
  }

  async readBack(command: MetaTransportCommand): Promise<MetaTransportResponse> {
    this.assertCommandBinding(command);
    if (command.method !== "GET" || !META_ID.test(command.path) || command.body !== null || command.fields.length === 0) {
      throw new MetaWriteTransportError({ code: "META_CAMPAIGN_READBACK_COMMAND_INVALID", outcome: "REJECTED" });
    }
    return this.request(command, null);
  }

  private assertCommandBinding(command: MetaTransportCommand): void {
    if (command.connectionId !== this.options.connectionId
      || command.credentialReference !== this.options.credentialReference
      || command.graphVersion !== this.options.graphVersion
      || command.accountId !== this.options.adAccountId) {
      throw new MetaWriteTransportError({ code: "META_CAMPAIGN_TRANSPORT_BINDING_MISMATCH", outcome: "REJECTED" });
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
        code: networkStarted ? "META_CAMPAIGN_NETWORK_AMBIGUOUS" : "META_CAMPAIGN_CREDENTIAL_UNAVAILABLE",
        outcome: networkStarted ? "UNCERTAIN" : "REJECTED",
      });
    }
  }
}

export function createLiveCampaignExecutor(input: {
  transport: CampaignMetaGraphTransportOptions;
  secrets: MetaSecretStore;
  journal: FileMetaExecutionJournal;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  /** READBACK-RETRY: test hooks (wait / log) for the extra read-back GETs; production uses the defaults. */
  coreOptions?: MetaExecutionCoreOptions;
}): CampaignMetaExecutor {
  const transport = new CampaignMetaGraphTransport(input.transport, input.secrets, input.fetchImpl ?? globalThis.fetch);
  return new CampaignMetaExecutor(new GenericMetaWriteExecutionCore(transport, input.journal, input.now, input.coreOptions));
}
