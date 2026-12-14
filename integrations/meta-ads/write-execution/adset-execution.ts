import type { MetaSecretStore } from "../credentials.js";
import {
  assertAdSetCreatePayload,
  assertAdSetRegionalRegulation,
  assertCredentialFree,
  assertMetaExecutionRequest,
  canonicalJson,
  computeMetaExecutionConfigurationDigest,
  type AdSetExecutionBinding,
  type AdSetRegionalRegulation,
  type AdsPlanApprovalBinding,
  type JsonObject,
  type JsonValue,
  type MetaBudgetBoundary,
  type MetaExecutionAuthorization,
  type MetaExecutionConfigurationInput,
  type MetaExecutionRequest,
  type MetaWriteConnectionBinding,
} from "./contracts.js";
import {
  AdSetMetaExecutor,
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

export class AdSetExecutionLayerError extends Error {
  constructor(readonly code: string) {
    super("Ad Set execution materialization was rejected by a deterministic safety contract.");
    this.name = "AdSetExecutionLayerError";
  }
}

function fail(code: string): never {
  throw new AdSetExecutionLayerError(code);
}

const SUPPORTED_CURRENCY_MINOR_DIGITS: Readonly<Record<string, number>> = Object.freeze({ MYR: 2 });

export function materializeCurrencyMinorUnits(currency: string, humanAmount: string): number {
  const digits = SUPPORTED_CURRENCY_MINOR_DIGITS[currency];
  if (digits === undefined || !new RegExp(`^(?:0|[1-9]\\d*)\\.\\d{${digits}}$`).test(humanAmount)) {
    fail("ADSET_CURRENCY_MINOR_UNIT_INPUT_INVALID");
  }
  const [whole, fraction] = humanAmount.split(".");
  const value = (Number(whole) * (10 ** digits)) + Number(fraction);
  if (!Number.isSafeInteger(value) || value <= 0) fail("ADSET_CURRENCY_MINOR_UNIT_INPUT_INVALID");
  return value;
}

export type AdSetAuthorityClassification =
  | "HUMAN_APPROVED"
  | "UPSTREAM_APPROVED"
  | "META_REQUIRED_TECHNICAL_VALUE";

export interface AdSetFieldAuthority {
  classification: AdSetAuthorityClassification;
  authority: string;
  approvedBy: string;
  approvedAt: string;
  sourceEvidence: string;
}

export type AdSetHumanDecision<T extends JsonValue> =
  | { state: "APPROVED"; value: T; authority: AdSetFieldAuthority }
  | { state: "APPROVED_OMISSION"; value: null; authority: AdSetFieldAuthority }
  | { state: "MISSING_HUMAN_INPUT"; value: null; field: string };

export interface AdSetConfigurationDraft {
  schemaVersion: "1.0.0";
  internalAdSetId: string;
  realCampaignId: string;
  taskId: string;
  adsOutput: { id: string; version: string };
  activeBrain: { versionId: string; digestSha256: string };
  adsPlanApprovalId: string;
  adAccountId: string;
  adSetName: string;
  optimizationGoal: string;
  billingEvent: string;
  bidStrategy: string;
  bidAmount: AdSetHumanDecision<number>;
  destinationType: string | null;
  baseTargeting: {
    countries: string[];
    customLocations?: Array<{ latitude: number; longitude: number; radius: number; distance_unit: "kilometer" }>;
    ageMin: number;
    ageMax: number;
    genders?: number[];
    customAudiences?: Array<{ id: string }>;
    excludedCustomAudiences?: Array<{ id: string }>;
    publisherPlatforms: string[];
  };
  budgetBoundary: MetaBudgetBoundary;
  decisions: {
    budgetType: AdSetHumanDecision<"DAILY" | "LIFETIME" | "CAMPAIGN_CBO">;
    budgetMinorUnits: AdSetHumanDecision<number>;
    startTime: AdSetHumanDecision<string>;
    endTime: AdSetHumanDecision<string>;
    targetingAutomation: AdSetHumanDecision<"DISABLED" | "ADVANTAGE_AUDIENCE">;
    attributionSpec: AdSetHumanDecision<JsonValue[]>;
    facebookPositions: AdSetHumanDecision<string[]>;
    devicePlatforms: AdSetHumanDecision<string[]>;
    promotedObject: AdSetHumanDecision<JsonObject>;
  };
  status: "PAUSED";
  provenance: AdSetExecutionBinding["provenance"];
  /** REGIONAL-ID: the Malaysia advertiser and payer (verified identity IDs); U4b always supplies it. */
  regionalRegulation?: AdSetRegionalRegulation;
  connection: Pick<MetaWriteConnectionBinding, "connectionId" | "adAccountId" | "graphVersion">;
  planApproval: AdsPlanApprovalBinding;
  campaignContext: {
    cta: string;
    destination: string;
    trackingLimitation: string;
  };
}

export interface NotReadyAdSetCreate {
  state: "NOT_READY";
  reason: "MISSING_HUMAN_INPUT";
  executable: false;
  missingFields: string[];
  payload: null;
  configurationDigestSha256: null;
}

export interface MaterializedAdSetCreate {
  state: "READY";
  executable: true;
  configuration: AdSetConfigurationDraft;
  binding: AdSetExecutionBinding;
  configurationInput: MetaExecutionConfigurationInput;
  configurationDigestSha256: string;
  payload: JsonObject;
  readBack: { fields: string[]; expected: JsonObject };
}

export type AdSetMaterializationResult = NotReadyAdSetCreate | MaterializedAdSetCreate;

function exact(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

function approved<T extends JsonValue>(decision: AdSetHumanDecision<T>): decision is Extract<AdSetHumanDecision<T>, { state: "APPROVED" }> {
  return decision.state === "APPROVED";
}

function omissionApproved<T extends JsonValue>(decision: AdSetHumanDecision<T>): boolean {
  return decision.state === "APPROVED_OMISSION";
}

function missingDecisionFields(input: AdSetConfigurationDraft, now: Date): string[] {
  const entries: Array<[string, AdSetHumanDecision<JsonValue>]> = [
    ["budgetType", input.decisions.budgetType],
    ["budgetMinorUnits", input.decisions.budgetMinorUnits],
    ["startTime", input.decisions.startTime],
    ["endTime", input.decisions.endTime],
    ["targetingAutomation", input.decisions.targetingAutomation],
    ["attributionSpec", input.decisions.attributionSpec],
    ["facebookPositions", input.decisions.facebookPositions],
    ["devicePlatforms", input.decisions.devicePlatforms],
    ["promotedObject", input.decisions.promotedObject],
    ["bidAmount", input.bidAmount],
  ];
  const missing = entries.filter(([, decision]) => decision.state === "MISSING_HUMAN_INPUT").map(([field]) => field);
  if (approved(input.decisions.startTime) && Date.parse(input.decisions.startTime.value) <= now.getTime()) missing.push("startTime");
  if (approved(input.decisions.endTime) && Date.parse(input.decisions.endTime.value) <= now.getTime()) missing.push("endTime");
  return [...new Set(missing)].sort();
}

function validateDraft(input: AdSetConfigurationDraft): void {
  assertCredentialFree(input);
  if (input.schemaVersion !== "1.0.0" || input.status !== "PAUSED"
    || input.provenance.classification !== "HUMAN_APPROVED") fail("ADSET_HUMAN_APPROVAL_REQUIRED");
  if (!META_ID.test(input.realCampaignId) || !META_ID.test(input.adAccountId)
    || input.connection.adAccountId !== input.adAccountId || !/^v\d+\.\d+$/.test(input.connection.graphVersion)) {
    fail("ADSET_CONNECTION_OR_CAMPAIGN_BINDING_INVALID");
  }
  if (!input.internalAdSetId || !input.taskId || !input.adsOutput.id || !input.adsOutput.version
    || !input.activeBrain.versionId || !/^[a-f0-9]{64}$/.test(input.activeBrain.digestSha256)
    || !input.adsPlanApprovalId || !input.adSetName.trim()) fail("ADSET_AUTHORITY_BINDING_INCOMPLETE");
  if (input.planApproval.approvalType !== "ADS_PLAN_APPROVAL" || input.planApproval.status !== "APPROVED"
    || input.planApproval.approvalId !== input.adsPlanApprovalId
    || input.planApproval.adsOutputId !== input.adsOutput.id
    || input.planApproval.adsOutputVersion !== input.adsOutput.version) fail("ADSET_PLAN_APPROVAL_BINDING_MISMATCH");
  if (!input.campaignContext.cta.trim() || !input.campaignContext.destination.trim()
    || !input.campaignContext.trackingLimitation.trim()) fail("ADSET_CONTEXT_INVALID");
  if (!/^[A-Z][A-Z0-9_]{1,79}$/.test(input.optimizationGoal)
    || !/^[A-Z][A-Z0-9_]{1,79}$/.test(input.billingEvent)
    || !/^[A-Z][A-Z0-9_]{1,79}$/.test(input.bidStrategy)) fail("ADSET_DELIVERY_CONFIGURATION_INVALID");
  const locations = input.baseTargeting.customLocations ?? [];
  if ((!input.baseTargeting.countries.length && !locations.length)
    || input.baseTargeting.countries.some((country) => !/^[A-Z]{2}$/.test(country))
    || locations.some(location => !Number.isFinite(location.latitude) || location.latitude < -90 || location.latitude > 90
      || !Number.isFinite(location.longitude) || location.longitude < -180 || location.longitude > 180
      || !Number.isInteger(location.radius) || location.radius < 1 || location.radius > 80 || location.distance_unit !== "kilometer")
    || !Number.isSafeInteger(input.baseTargeting.ageMin) || !Number.isSafeInteger(input.baseTargeting.ageMax)
    || input.baseTargeting.ageMin < 13 || input.baseTargeting.ageMax > 65
    || input.baseTargeting.ageMax < input.baseTargeting.ageMin
    || !input.baseTargeting.publisherPlatforms.length) fail("ADSET_TARGETING_INVALID");
  if (!/^[A-Z]{3}$/.test(input.budgetBoundary.currency) || input.budgetBoundary.spendAuthorized !== false) {
    fail("ADSET_BUDGET_BOUNDARY_INVALID");
  }
  if (input.regionalRegulation !== undefined) {
    assertAdSetRegionalRegulation(input.regionalRegulation?.categories, input.regionalRegulation?.identities);
  }
}

export function materializeAdSetCreate(input: AdSetConfigurationDraft, now = new Date()): AdSetMaterializationResult {
  const configuration = structuredClone(input);
  validateDraft(configuration);
  const missingFields = missingDecisionFields(configuration, now);
  if (missingFields.length) {
    return { state: "NOT_READY", reason: "MISSING_HUMAN_INPUT", executable: false, missingFields, payload: null, configurationDigestSha256: null };
  }

  if (!approved(configuration.decisions.budgetType) || !approved(configuration.decisions.budgetMinorUnits)
    || !approved(configuration.decisions.startTime) || !approved(configuration.decisions.endTime)
    || !approved(configuration.decisions.targetingAutomation)
    || !approved(configuration.decisions.facebookPositions) || !approved(configuration.decisions.devicePlatforms)) {
    fail("ADSET_REQUIRED_HUMAN_DECISION_NOT_APPROVED");
  }
  const attributionApproved = approved(configuration.decisions.attributionSpec);
  const attributionOmitted = omissionApproved(configuration.decisions.attributionSpec);
  const promotedApproved = approved(configuration.decisions.promotedObject);
  const promotedOmitted = omissionApproved(configuration.decisions.promotedObject);
  if ((!attributionApproved && !attributionOmitted) || (!promotedApproved && !promotedOmitted)) {
    fail("ADSET_OPTIONAL_DECISION_NOT_EXPLICIT");
  }
  const bidAmountApproved = approved(configuration.bidAmount);
  const bidAmountOmitted = omissionApproved(configuration.bidAmount);
  if (configuration.bidStrategy === "LOWEST_COST_WITHOUT_CAP" ? !bidAmountOmitted : !bidAmountApproved) {
    fail("ADSET_BID_CONFIGURATION_INVALID");
  }

  const budgetMinorUnits = configuration.decisions.budgetMinorUnits.value;
  const budgetType = configuration.decisions.budgetType.value;
  // CBO-BID: a CBO Ad Set may only inherit the Campaign's uncapped strategy (no cap, no target cost).
  if (budgetType === "CAMPAIGN_CBO" && (configuration.bidStrategy !== "LOWEST_COST_WITHOUT_CAP" || !bidAmountOmitted)) {
    fail("ADSET_CBO_BID_PARAMETER_FORBIDDEN");
  }
  const maximum = budgetType === "CAMPAIGN_CBO" ? 0 : budgetType === "DAILY"
    ? configuration.budgetBoundary.maximumDailyMinorUnits
    : configuration.budgetBoundary.maximumLifetimeMinorUnits;
  if (budgetType === "CAMPAIGN_CBO"
    ? budgetMinorUnits !== 0
    : !Number.isSafeInteger(budgetMinorUnits) || budgetMinorUnits <= 0 || maximum === null || budgetMinorUnits > maximum) {
    fail("ADSET_BUDGET_BOUNDARY_EXCEEDED");
  }
  const startTime = configuration.decisions.startTime.value;
  const endTime = configuration.decisions.endTime.value;
  if (!Number.isFinite(Date.parse(startTime)) || !Number.isFinite(Date.parse(endTime))
    || Date.parse(startTime) <= now.getTime() || Date.parse(endTime) <= Date.parse(startTime)) {
    fail("ADSET_SCHEDULE_INVALID");
  }

  const targeting: JsonObject = {
    geo_locations: {
      ...(configuration.baseTargeting.countries.length ? { countries: configuration.baseTargeting.countries } : {}),
      ...(configuration.baseTargeting.customLocations?.length ? { custom_locations: configuration.baseTargeting.customLocations } : {}),
    },
    age_min: configuration.baseTargeting.ageMin,
    age_max: configuration.baseTargeting.ageMax,
    ...(configuration.baseTargeting.genders?.length ? { genders: configuration.baseTargeting.genders } : {}),
    ...(configuration.baseTargeting.customAudiences?.length ? { custom_audiences: configuration.baseTargeting.customAudiences } : {}),
    ...(configuration.baseTargeting.excludedCustomAudiences?.length ? { excluded_custom_audiences: configuration.baseTargeting.excludedCustomAudiences } : {}),
    publisher_platforms: configuration.baseTargeting.publisherPlatforms,
    facebook_positions: configuration.decisions.facebookPositions.value,
    device_platforms: configuration.decisions.devicePlatforms.value,
    targeting_automation: {
      advantage_audience: configuration.decisions.targetingAutomation.value === "ADVANTAGE_AUDIENCE" ? 1 : 0,
    },
  };
  const binding: AdSetExecutionBinding = {
    schemaVersion: "1.0.0",
    internalAdSetId: configuration.internalAdSetId,
    realCampaignId: configuration.realCampaignId,
    taskId: configuration.taskId,
    adsOutput: structuredClone(configuration.adsOutput),
    activeBrain: structuredClone(configuration.activeBrain),
    adsPlanApprovalId: configuration.adsPlanApprovalId,
    adAccountId: configuration.adAccountId,
    adSetName: configuration.adSetName,
    budgetType,
    budgetMinorUnits,
    optimizationGoal: configuration.optimizationGoal,
    billingEvent: configuration.billingEvent,
    bidStrategy: configuration.bidStrategy,
    bidAmountMinorUnits: bidAmountApproved ? configuration.bidAmount.value : null,
    destinationType: configuration.destinationType,
    promotedObject: promotedApproved ? configuration.decisions.promotedObject.value : null,
    promotedObjectOmissionApproved: promotedOmitted,
    attributionSpec: attributionApproved ? configuration.decisions.attributionSpec.value : null,
    attributionOmissionApproved: attributionOmitted,
    targeting,
    status: "PAUSED",
    provenance: structuredClone(configuration.provenance),
    ...(configuration.regionalRegulation === undefined ? {}
      : { regionalRegulation: { categories: [...configuration.regionalRegulation.categories],
        identities: { universal_beneficiary: configuration.regionalRegulation.identities.universal_beneficiary,
          universal_payer: configuration.regionalRegulation.identities.universal_payer } } }),
  };
  const payload: JsonObject = {
    name: binding.adSetName,
    campaign_id: binding.realCampaignId,
    ...(budgetType === "CAMPAIGN_CBO" ? {}
      : { [budgetType === "DAILY" ? "daily_budget" : "lifetime_budget"]: budgetMinorUnits }),
    start_time: startTime,
    end_time: endTime,
    targeting,
    optimization_goal: binding.optimizationGoal,
    billing_event: binding.billingEvent,
    // CBO-BID: under CBO the Campaign carries the bid strategy; the Ad Set sends no bid field. ABO is unchanged.
    ...(budgetType === "CAMPAIGN_CBO" ? {} : { bid_strategy: binding.bidStrategy,
      ...(binding.bidAmountMinorUnits === null ? {} : { bid_amount: binding.bidAmountMinorUnits }) }),
    ...(binding.destinationType === null ? {} : { destination_type: binding.destinationType }),
    ...(binding.promotedObject === null ? {} : { promoted_object: binding.promotedObject }),
    ...(binding.attributionSpec === null ? {} : { attribution_spec: binding.attributionSpec }),
    // REGIONAL-ID: the verified advertiser (beneficiary) and payer for the Malaysia audience (Meta 3858634 otherwise).
    ...(binding.regionalRegulation === undefined ? {} : {
      regional_regulated_categories: binding.regionalRegulation.categories,
      regional_regulation_identities: binding.regionalRegulation.identities }),
    status: "PAUSED",
  };
  assertAdSetCreatePayload(payload);
  const readBack = { fields: Object.keys(payload), expected: structuredClone(payload) };
  const configurationInput: MetaExecutionConfigurationInput = {
    taskId: binding.taskId,
    adsOutput: structuredClone(binding.adsOutput),
    activeBrain: structuredClone(binding.activeBrain),
    connection: structuredClone(configuration.connection),
    action: "ADSET_CREATE",
    objectType: "AD_SET",
    parentObjectIds: { campaignId: binding.realCampaignId, adSetId: null, creativeId: null },
    budgetBoundary: structuredClone(configuration.budgetBoundary),
    creativeAsset: null,
    verifiedVideoBinding: null,
    verifiedVideoThumbnailBinding: null,
    pageIdentityId: null,
    copy: null,
    headline: null,
    cta: configuration.campaignContext.cta,
    destination: configuration.campaignContext.destination,
    schedule: { startAt: startTime, endAt: endTime },
    trackingLimitation: configuration.campaignContext.trackingLimitation,
    adSetBinding: structuredClone(binding),
    payload,
    readBack,
  };
  return {
    state: "READY",
    executable: true,
    configuration,
    binding,
    configurationInput,
    configurationDigestSha256: computeMetaExecutionConfigurationDigest(configurationInput),
    payload,
    readBack,
  };
}

export function buildAdSetExecutionRequest(
  materialized: MaterializedAdSetCreate,
  connection: MetaWriteConnectionBinding,
  executionAuthorization: MetaExecutionAuthorization,
  now = new Date(),
): MetaExecutionRequest {
  const approvedConnection = materialized.configuration.connection;
  if (connection.connectionId !== approvedConnection.connectionId
    || connection.adAccountId !== approvedConnection.adAccountId
    || connection.graphVersion !== approvedConnection.graphVersion) fail("ADSET_CONNECTION_BINDING_MISMATCH");
  if (!exact(materialized.payload, materialized.configurationInput.payload)
    || materialized.configurationDigestSha256 !== computeMetaExecutionConfigurationDigest(materialized.configurationInput)) {
    fail("ADSET_MATERIALIZATION_DRIFT");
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

export function serializeAdSetCreatePayload(payload: JsonObject): URLSearchParams {
  assertAdSetCreatePayload(payload);
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries(payload)) {
    if (Array.isArray(value) || (value !== null && typeof value === "object")) form.set(key, canonicalJson(value));
    else form.set(key, String(value));
  }
  return form;
}

export interface AdSetMetaGraphTransportOptions {
  workspaceId: string;
  connectionId: string;
  credentialReference: string;
  graphVersion: string;
  adAccountId: string;
  executionPrincipalId: string;
}

function safeText(value: unknown, fallback: string): string {
  if (typeof value !== "string" || !value.trim()) return fallback;
  if (/\bBearer\s+\S+|access_token=|\bEAA[A-Za-z0-9_-]{16,}\b/i.test(value)) return fallback;
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 500);
}

function safeProviderBody(value: unknown, success: boolean): JsonObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    if (success) throw new MetaWriteTransportError({ code: "META_ADSET_RESPONSE_INVALID", outcome: "UNCERTAIN" });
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
      message: safeText(providerError.message, "Meta rejected the Ad Set request."),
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

export class AdSetMetaGraphTransport implements MetaWriteTransport {
  private readonly options: AdSetMetaGraphTransportOptions;

  constructor(
    options: AdSetMetaGraphTransportOptions,
    private readonly secrets: MetaSecretStore,
    private readonly fetchImpl: typeof fetch = globalThis.fetch,
  ) {
    this.options = structuredClone(options);
    if (!options.workspaceId || !options.connectionId || !options.credentialReference
      || !META_ID.test(options.adAccountId) || !META_ID.test(options.executionPrincipalId)
      || !/^v\d+\.\d+$/.test(options.graphVersion)) fail("ADSET_TRANSPORT_BINDING_INVALID");
  }

  async create(command: MetaTransportCommand): Promise<MetaTransportResponse> {
    this.assertCommandBinding(command);
    if (command.method !== "POST" || command.path !== `act_${this.options.adAccountId}/adsets`
      || command.body === null || command.fields.length !== 0) {
      throw new MetaWriteTransportError({ code: "META_ADSET_CREATE_COMMAND_INVALID", outcome: "REJECTED" });
    }
    return this.request(command, serializeAdSetCreatePayload(command.body));
  }

  async readBack(command: MetaTransportCommand): Promise<MetaTransportResponse> {
    this.assertCommandBinding(command);
    if (command.method !== "GET" || !META_ID.test(command.path) || command.body !== null || command.fields.length === 0) {
      throw new MetaWriteTransportError({ code: "META_ADSET_READBACK_COMMAND_INVALID", outcome: "REJECTED" });
    }
    return this.request(command, null);
  }

  private assertCommandBinding(command: MetaTransportCommand): void {
    if (command.connectionId !== this.options.connectionId
      || command.credentialReference !== this.options.credentialReference
      || command.graphVersion !== this.options.graphVersion
      || command.accountId !== this.options.adAccountId) {
      throw new MetaWriteTransportError({ code: "META_ADSET_TRANSPORT_BINDING_MISMATCH", outcome: "REJECTED" });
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
        code: networkStarted ? "META_ADSET_NETWORK_AMBIGUOUS" : "META_ADSET_CREDENTIAL_UNAVAILABLE",
        outcome: networkStarted ? "UNCERTAIN" : "REJECTED",
      });
    }
  }
}

export function createLiveAdSetExecutor(input: {
  transport: AdSetMetaGraphTransportOptions;
  secrets: MetaSecretStore;
  journal: FileMetaExecutionJournal;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  /** READBACK-RETRY: test hooks (wait / log) for the extra read-back GETs; production uses the defaults. */
  coreOptions?: MetaExecutionCoreOptions;
}): AdSetMetaExecutor {
  const transport = new AdSetMetaGraphTransport(input.transport, input.secrets, input.fetchImpl ?? globalThis.fetch);
  return new AdSetMetaExecutor(new GenericMetaWriteExecutionCore(transport, input.journal, input.now, input.coreOptions));
}
