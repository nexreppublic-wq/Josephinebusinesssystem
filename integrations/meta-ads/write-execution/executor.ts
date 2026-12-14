import {
  MetaExecutionContractError,
  assertCredentialFree,
  assertMetaExecutionRequest,
  canonicalJson,
  sha256,
  type JsonObject,
  type JsonValue,
  type MetaCreateAction,
  type MetaExecutionRequest,
  type MetaObjectType,
} from "./contracts.js";
import {
  FileMetaExecutionJournal,
  MetaExecutionJournalError,
  type MetaExecutionJournalEvidence,
  type MetaExecutionJournalIdentity,
  type MetaExecutionJournalState,
} from "./journal.js";
import { evaluateMetaWritePreflight, type MetaWritePreflightState } from "./preflight.js";

export interface MetaTransportCommand {
  connectionId: string;
  credentialReference: string;
  graphVersion: string;
  accountId: string;
  method: "POST" | "GET";
  path: string;
  body: JsonObject | null;
  fields: string[];
}

export interface MetaTransportResponse {
  httpStatus: number;
  body: JsonObject;
  requestId: string | null;
  traceId: string | null;
}

/** The execution core has no fetch implementation. A separately certified adapter
 * must be injected later; tests use only an offline transport. */
export interface MetaWriteTransport {
  create(command: MetaTransportCommand): Promise<MetaTransportResponse>;
  readBack(command: MetaTransportCommand): Promise<MetaTransportResponse>;
}

export type MetaTransportFailureOutcome = "REJECTED" | "UNCERTAIN";

export class MetaWriteTransportError extends Error {
  readonly code: string;
  readonly outcome: MetaTransportFailureOutcome;
  readonly requestId: string | null;
  readonly traceId: string | null;

  constructor(input: { code: string; outcome: MetaTransportFailureOutcome; requestId?: string | null; traceId?: string | null }) {
    super("The Meta transport returned a sanitized execution failure.");
    this.name = "MetaWriteTransportError";
    this.code = /^[A-Z0-9_]{3,80}$/.test(input.code) ? input.code : "TRANSPORT_FAILURE";
    this.outcome = input.outcome;
    this.requestId = safePlatformReference(input.requestId);
    this.traceId = safePlatformReference(input.traceId);
  }
}

export class MetaWriteExecutionError extends Error {
  constructor(readonly code: string, readonly preflightState: MetaWritePreflightState | null = null) {
    super("Meta WRITE execution was blocked by a deterministic safety boundary.");
    this.name = "MetaWriteExecutionError";
  }
}

export interface MetaExecutionReceipt {
  schemaVersion: "1.0.0";
  executionReference: string;
  taskId: string;
  action: MetaCreateAction;
  objectType: MetaObjectType;
  accountId: string;
  parentObjectId: string | null;
  metaObjectId: string | null;
  internalCampaignId?: string;
  internalAdSetId?: string;
  configurationDigestSha256: string;
  authorizationId: string;
  authorizationDigestSha256: string;
  idempotencyKeyHashSha256: string;
  startedAt: string;
  completedAt: string;
  executionState: Exclude<MetaExecutionJournalState, "PENDING">;
  requestOutcome: "ACCEPTED" | "REJECTED" | "UNKNOWN";
  readBackResult: "VERIFIED" | "MISMATCH" | "NOT_COMPLETED";
  errorCategory: string | null;
  platformRequestId: string | null;
  platformTraceId: string | null;
  platformError?: {
    httpStatus: number;
    code: string | number | null;
    errorSubcode: string | number | null;
    type: string | null;
    message: string;
    // FIX7: Meta's user-facing explanation (error_user_title / error_user_msg), token-filtered, max 500 chars.
    userTitle?: string | null;
    userMessage?: string | null;
  };
  deliveryAuthorized: false;
  spendAuthorized: false;
  automaticRetryAllowed: false;
  humanReviewRequired: boolean;
  credentialIncluded: false;
}

const ACTION_PATH: Record<MetaCreateAction, string> = {
  CAMPAIGN_CREATE: "campaigns",
  ADSET_CREATE: "adsets",
  CREATIVE_CREATE: "adcreatives",
  AD_CREATE: "ads",
};

const REQUIRED_FIELDS: Record<MetaCreateAction, string[]> = {
  CAMPAIGN_CREATE: [
    "id", "account_id", "name", "objective", "special_ad_categories",
    // FIX7: is_adset_budget_sharing_enabled is read back only when the ABO payload sends it (readBack.fields).
    "status", "effective_status", "daily_budget",
  ],
  ADSET_CREATE: ["id", "account_id", "campaign_id", "status", "effective_status"],
  CREATIVE_CREATE: ["id", "account_id"],
  AD_CREATE: ["id", "account_id", "campaign_id", "adset_id", "status", "effective_status"],
};

function fail(code: string, preflightState: MetaWritePreflightState | null = null): never {
  throw new MetaWriteExecutionError(code, preflightState);
}

function safePlatformReference(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return /^[A-Za-z0-9_.:-]{1,200}$/.test(value) ? value : null;
}

function metaId(value: JsonValue | undefined): string | null {
  const candidate = String(value ?? "");
  return /^\d{1,40}$/.test(candidate) ? candidate : null;
}

function normalizeAccountId(value: JsonValue | undefined): string | null {
  const candidate = String(value ?? "").replace(/^act_/, "");
  return /^\d{1,40}$/.test(candidate) ? candidate : null;
}

function parentObjectId(request: MetaExecutionRequest): string | null {
  return request.parentObjectIds.creativeId ?? request.parentObjectIds.adSetId ?? request.parentObjectIds.campaignId;
}

export function createMetaExecutionJournalIdentity(request: MetaExecutionRequest): MetaExecutionJournalIdentity {
  return {
    taskId: request.taskId,
    action: request.action,
    objectType: request.objectType,
    accountId: request.connection.adAccountId,
    configurationDigestSha256: request.configurationDigestSha256,
    authorizationId: request.executionAuthorization.authorizationId,
    authorizationDigestSha256: request.executionAuthorization.authorizationDigestSha256,
    idempotencyKeyHashSha256: sha256(request.executionAuthorization.idempotencyKey),
  };
}

function endpointFor(request: MetaExecutionRequest): string {
  if (request.action === "PUBLISH_ACTIVATE") fail("PUBLISH_ACTIVATE_NOT_ENABLED");
  return `act_${request.connection.adAccountId}/${ACTION_PATH[request.action]}`;
}

function readBackFields(request: MetaExecutionRequest): string[] {
  if (request.action === "PUBLISH_ACTIVATE") fail("PUBLISH_ACTIVATE_NOT_ENABLED");
  return [...new Set([...REQUIRED_FIELDS[request.action], ...request.readBack.fields])].sort();
}

/**
 * EFFECTIVE-STATUS (Owner 2026-11-10): read-back effective_status values that mean "not delivering". Meta puts a new
 * PAUSED Ad in PENDING_REVIEW (round 5, Ad 52583761476609) and a new Ad Set briefly in IN_PROCESS.
 * `status` must still be exactly PAUSED. Only these six pass (Owner 2026-11-10). ACTIVE and WITH_ISSUES never pass;
 * nor do DISAPPROVED / PENDING_BILLING_INFO (the Owner must see them as UNVERIFIED), DELETED / ARCHIVED (the object is
 * gone) or any value not listed here.
 */
export const META_NON_DELIVERING_EFFECTIVE_STATUSES: readonly string[] = Object.freeze([
  "PAUSED", "CAMPAIGN_PAUSED", "ADSET_PAUSED", "PENDING_REVIEW", "IN_PROCESS", "PREAPPROVED",
]);
export function metaEffectiveStatusNonDelivering(value: unknown): boolean {
  return typeof value === "string" && META_NON_DELIVERING_EFFECTIVE_STATUSES.includes(value);
}

function responseStateIsSafe(action: MetaCreateAction, body: JsonObject): boolean {
  if (action === "CREATIVE_CREATE") return true;
  if (body.status !== "PAUSED") return false;
  return metaEffectiveStatusNonDelivering(body.effective_status);
}

function expectedConfigurationMatches(expected: JsonObject, observed: JsonObject): boolean {
  return Object.entries(expected).every(([key, value]) => {
    if (!Object.hasOwn(observed, key)) return false;
    try {
      return canonicalJson(observed[key]) === canonicalJson(value);
    } catch {
      return false;
    }
  });
}

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function creativeNameMatches(expected: JsonValue | undefined, observed: JsonValue | undefined): boolean {
  if (typeof expected !== "string" || typeof observed !== "string") return false;
  if (observed === expected) return true;
  const escaped = expected.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^${escaped} \\d{4}-\\d{2}-\\d{2}-[0-9a-fA-F]{32}$`).test(observed);
}

function allowedProviderImageUrl(value: JsonValue | undefined): boolean {
  if (typeof value !== "string") return false;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

function creativeStorySpecMatches(expected: JsonValue | undefined, observed: JsonValue | undefined): boolean {
  if (!isJsonObject(expected) || !isJsonObject(observed)) return false;
  const expectedVideo = expected.video_data;
  const observedVideo = observed.video_data;
  if (!isJsonObject(expectedVideo) || !isJsonObject(observedVideo)) {
    return canonicalJson(observed) === canonicalJson(expected);
  }
  if (Object.hasOwn(expectedVideo, "image_url")) return false;
  if (Object.hasOwn(observedVideo, "image_url")) {
    if (!Object.hasOwn(expectedVideo, "image_hash")
      || !Object.hasOwn(observedVideo, "image_hash")
      || observedVideo.image_hash !== expectedVideo.image_hash
      || !allowedProviderImageUrl(observedVideo.image_url)) return false;
  }
  const normalized = structuredClone(observed);
  const normalizedVideo = normalized.video_data;
  if (!isJsonObject(normalizedVideo)) return false;
  delete normalizedVideo.image_url;
  return canonicalJson(normalized) === canonicalJson(expected);
}

function creativeConfigurationMatches(expected: JsonObject, observed: JsonObject): boolean {
  const allowedTopLevel = new Set([...Object.keys(expected), "id", "account_id"]);
  if (Object.keys(observed).some((key) => !allowedTopLevel.has(key))) return false;
  return Object.entries(expected).every(([key, value]) => {
    if (!Object.hasOwn(observed, key)) return false;
    if (key === "name") return creativeNameMatches(value, observed[key]);
    if (key === "object_story_spec") return creativeStorySpecMatches(value, observed[key]);
    try {
      return canonicalJson(observed[key]) === canonicalJson(value);
    } catch {
      return false;
    }
  });
}

export function campaignConfigurationMatches(expected: JsonObject, observed: JsonObject): boolean {
  const baseFields = ["name", "objective", "special_ad_categories", "status"] as const;
  // FIX7: CBO is the Campaign daily_budget (no budget-sharing parameter); ABO carries is_adset_budget_sharing_enabled=false.
  // CBO-BID: a CBO Campaign also carries bid_strategy=LOWEST_COST_WITHOUT_CAP, and the read-back must show
  // exactly that value (a bid cap on Meta is a mismatch, never VERIFIED).
  const cbo = Object.hasOwn(expected, "daily_budget");
  const semanticFields = new Set<string>([...baseFields, ...(cbo ? ["daily_budget", "bid_strategy"] : ["is_adset_budget_sharing_enabled"])]);
  if (Object.keys(expected).length !== semanticFields.size || Object.keys(expected).some((key) => !semanticFields.has(key))) return false;
  const allowedObserved = new Set([...semanticFields, "id", "account_id", "effective_status"]);
  if (Object.keys(observed).some((key) => !allowedObserved.has(key))) return false;
  if (expected.status !== "PAUSED" || (!cbo && expected.is_adset_budget_sharing_enabled !== false)) return false;
  if (cbo && expected.bid_strategy !== "LOWEST_COST_WITHOUT_CAP") return false;
  if (!cbo && Object.hasOwn(observed, "daily_budget")) return false;
  return [...semanticFields].every((key) => {
    if (!Object.hasOwn(observed, key)) return false;
    return key === "daily_budget" ? semanticScalarMatches(key, expected[key]!, observed[key])
      : (() => { try { return canonicalJson(observed[key]) === canonicalJson(expected[key]); } catch { return false; } })();
  });
}

function semanticScalarMatches(field: string, expected: JsonValue, observed: JsonValue | undefined): boolean {
  if (observed === undefined) return false;
  if (["daily_budget", "lifetime_budget", "bid_amount"].includes(field)) {
    const normalize = (value: JsonValue): number | null => {
      if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return value;
      if (typeof value === "string" && /^\d+$/.test(value)) return Number(value);
      return null;
    };
    return normalize(expected) !== null && normalize(expected) === normalize(observed);
  }
  if (["start_time", "end_time"].includes(field) && typeof expected === "string" && typeof observed === "string") {
    return Number.isFinite(Date.parse(expected)) && Date.parse(expected) === Date.parse(observed);
  }
  try { return canonicalJson(observed) === canonicalJson(expected); } catch { return false; }
}

function sameNumber(expected: JsonValue | undefined, observed: JsonValue | undefined): boolean {
  const value = typeof observed === "string" && observed.trim() !== "" ? Number(observed) : observed;
  return typeof expected === "number" && typeof value === "number" && Number.isFinite(value) && value === expected;
}

/**
 * READBACK-TARGETING: every value we sent must be in the read-back with the same value; keys Meta adds are not drift.
 * Objects: each sent key matches. Scalar arrays: the same set. Object arrays: same length, each sent item matched once.
 */
function sentValueMatches(expected: JsonValue, observed: JsonValue | undefined): boolean {
  if (observed === undefined) return false;
  if (typeof expected === "number") return sameNumber(expected, observed);
  if (expected === null || typeof expected !== "object") return observed === expected;
  if (Array.isArray(expected)) {
    if (!Array.isArray(observed) || observed.length !== expected.length) return false;
    if (expected.every(item => item === null || typeof item !== "object")) {
      const key = (item: JsonValue) => `${typeof item}:${String(item)}`;
      const left = expected.map(key).sort(), right = observed.map(key).sort();
      return left.every((item, index) => item === right[index]);
    }
    const used = new Set<number>();
    return expected.every(item => {
      const index = observed.findIndex((candidate, position) => !used.has(position) && sentValueMatches(item, candidate));
      if (index < 0) return false;
      used.add(index); return true;
    });
  }
  if (!isJsonObject(observed)) return false;
  return Object.entries(expected).every(([key, value]) => sentValueMatches(value, observed[key]));
}

// Geo keys that add audience. Meta may add location_types or per-location country/region details, never these.
const GEO_INCLUSION_KEYS = ["countries", "regions", "cities", "zips", "places", "custom_locations", "geo_markets",
  "electoral_districts", "neighborhoods", "subcities", "subneighborhoods", "metro_areas", "large_geo_areas",
  "medium_geo_areas", "small_geo_areas"] as const;

/**
 * READBACK-TARGETING (Owner-approved 2026-11-09). Meta reads targeting back with keys of its own (age_range,
 * brand_safety_content_filter_levels, location_types, targeting_automation.individual_setting, positions we did not
 * send, per-location country / region) and may rewrite age_max (65) when the real range is in age_range.
 * - age: compared against age_range when Meta returns it, otherwise against age_min / age_max.
 * - geo: each sent location must be read back with the same values; no audience-adding geo key may appear unsent.
 * - every other sent key: sentValueMatches. Keys only Meta added are ignored.
 */
export function adSetTargetingMatches(expected: JsonValue, observed: JsonValue | undefined): boolean {
  if (!isJsonObject(expected) || !isJsonObject(observed)) return false;
  const ageRange = observed.age_range;
  for (const [field, value] of Object.entries(expected)) {
    if (field === "age_min" || field === "age_max") {
      if (ageRange !== undefined) {
        if (!Array.isArray(ageRange) || ageRange.length !== 2) return false;
        if (!sameNumber(value, ageRange[field === "age_min" ? 0 : 1])) return false;
      } else if (!sameNumber(value, observed[field])) return false;
      continue;
    }
    if (field === "geo_locations") {
      const sentGeo = value, readGeo = observed.geo_locations;
      if (!isJsonObject(sentGeo) || !isJsonObject(readGeo)) return false;
      if (GEO_INCLUSION_KEYS.some(key => !Object.hasOwn(sentGeo, key) && readGeo[key] !== undefined
        && !(Array.isArray(readGeo[key]) && (readGeo[key] as JsonValue[]).length === 0))) return false;
      if (!sentValueMatches(sentGeo, readGeo)) return false;
      continue;
    }
    if (!sentValueMatches(value, observed[field])) return false;
  }
  return true;
}

/**
 * READBACK-PROMOTED: Meta reads promoted_object back with smart_pse_enabled:false, a key we never send
 * (Owner Graph API GET, 2026-11-09). Only that key, and only when it is false, is ignored; every sent key stays exact.
 */
export function adSetPromotedObjectMatches(expected: JsonValue, observed: JsonValue | undefined): boolean {
  if (expected && typeof expected === "object" && !Array.isArray(expected) && !Object.hasOwn(expected, "smart_pse_enabled")
    && observed && typeof observed === "object" && !Array.isArray(observed) && observed.smart_pse_enabled === false) {
    const { smart_pse_enabled: _metaDefault, ...rest } = observed;
    return semanticScalarMatches("promoted_object", expected, rest);
  }
  return semanticScalarMatches("promoted_object", expected, observed);
}

/**
 * READBACK-RETRY: the Ad Set fields that do not match, by name only (never values). Same rules as before; an empty
 * list means the configuration matches.
 */
export function adSetConfigurationMismatchFields(expected: JsonObject, observed: JsonObject): string[] {
  const semanticFields = new Set([
    "name", "campaign_id", "daily_budget", "lifetime_budget", "start_time", "end_time",
    "targeting", "optimization_goal", "billing_event", "bid_strategy", "bid_amount",
    "destination_type", "promoted_object", "attribution_spec", "status",
    // REGIONAL-ID: the Malaysia advertiser / payer are read back and compared exactly like every other field.
    "regional_regulated_categories", "regional_regulation_identities",
  ]);
  const mismatched = new Set<string>();
  for (const key of Object.keys(expected)) if (!semanticFields.has(key)) mismatched.add(key);
  const allowedObserved = new Set([...semanticFields, "id", "account_id", "effective_status"]);
  for (const key of Object.keys(observed)) if (!allowedObserved.has(key)) mismatched.add(`unexpected:${key}`);
  if (expected.status !== "PAUSED") mismatched.add("status");
  // CBO Ad Sets must inherit the Campaign budget. A provider-side budget that
  // was not in the approved request is a material drift, not harmless output.
  for (const field of ["daily_budget", "lifetime_budget", "bid_amount"] as const) {
    if (!Object.hasOwn(expected, field) && Object.hasOwn(observed, field)) mismatched.add(field);
  }
  // READBACK-TARGETING: targeting uses the sent-value comparison; every other field stays exact.
  // destination_type is not sent for U4b (Owner 11/09); a read-back value such as UNDEFINED is not compared.
  for (const [field, value] of Object.entries(expected)) {
    const matches = field === "targeting" ? adSetTargetingMatches(value, observed[field])
      : field === "promoted_object" ? adSetPromotedObjectMatches(value, observed[field])
      : semanticScalarMatches(field, value, observed[field]);
    if (!matches) mismatched.add(field);
  }
  return [...mismatched];
}

export function adSetConfigurationMatches(expected: JsonObject, observed: JsonObject): boolean {
  return adSetConfigurationMismatchFields(expected, observed).length === 0;
}

type MetaReadBackVerificationRequest = Pick<MetaExecutionRequest, "action" | "connection" | "parentObjectIds" | "readBack">;

function parentBindingMatches(request: MetaReadBackVerificationRequest, observed: JsonObject): boolean {
  if (request.action === "ADSET_CREATE") return metaId(observed.campaign_id) === request.parentObjectIds.campaignId;
  if (request.action === "AD_CREATE") {
    const creative = observed.creative;
    const observedCreativeId = creative && !Array.isArray(creative) && typeof creative === "object"
      ? metaId(creative.id ?? creative.creative_id)
      : null;
    return metaId(observed.campaign_id) === request.parentObjectIds.campaignId
      && metaId(observed.adset_id) === request.parentObjectIds.adSetId
      && observedCreativeId === request.parentObjectIds.creativeId;
  }
  return true;
}

export function verifyMetaExecutionReadBack(
  request: MetaReadBackVerificationRequest,
  objectId: string,
  observed: JsonObject,
): boolean {
  if (request.action === "PUBLISH_ACTIVATE") return false;
  assertCredentialFree(observed);
  return metaId(observed.id) === objectId
    && normalizeAccountId(observed.account_id) === request.connection.adAccountId
    && parentBindingMatches(request, observed)
    && responseStateIsSafe(request.action, observed)
    && (request.action === "CREATIVE_CREATE"
      ? creativeConfigurationMatches(request.readBack.expected, observed)
      : request.action === "CAMPAIGN_CREATE"
        ? campaignConfigurationMatches(request.readBack.expected, observed)
        : request.action === "ADSET_CREATE"
          ? adSetConfigurationMatches(request.readBack.expected, observed)
        : expectedConfigurationMatches(request.readBack.expected, observed));
}

/**
 * READBACK-RETRY: names of the read-back fields that failed verification, for Deploy Logs only. Never values.
 * The VERIFIED decision is always verifyMetaExecutionReadBack; this only explains a false result.
 */
export function metaReadBackMismatchFields(request: MetaReadBackVerificationRequest, objectId: string, observed: JsonObject): string[] {
  if (request.action === "PUBLISH_ACTIVATE") return ["action"];
  const fields: string[] = [];
  if (metaId(observed.id) !== objectId) fields.push("id");
  if (normalizeAccountId(observed.account_id) !== request.connection.adAccountId) fields.push("account_id");
  if (!parentBindingMatches(request, observed)) fields.push("parent");
  if (request.action !== "CREATIVE_CREATE") {
    if (observed.status !== "PAUSED") fields.push("status");
    if (!metaEffectiveStatusNonDelivering(observed.effective_status)) fields.push("effective_status");
  }
  if (request.action === "ADSET_CREATE") fields.push(...adSetConfigurationMismatchFields(request.readBack.expected, observed));
  else if (!(request.action === "CREATIVE_CREATE" ? creativeConfigurationMatches(request.readBack.expected, observed)
    : request.action === "CAMPAIGN_CREATE" ? campaignConfigurationMatches(request.readBack.expected, observed)
      : expectedConfigurationMatches(request.readBack.expected, observed))) fields.push("configuration");
  // Field names from Meta are printed only when they look like plain field names.
  const safe = [...new Set(fields)].map(name => /^(unexpected:)?[a-z][a-z0-9_]{0,63}$/.test(name) ? name : "unexpected:?");
  return safe.length ? safe : ["unknown"];
}

/** READBACK-RETRY: waits before each extra read-back GET (about 30 seconds in total). Owner-approved 2026-11-09. */
export const META_READBACK_RETRY_DELAYS_MS: readonly number[] = [3_000, 10_000, 17_000];

export interface MetaExecutionCoreOptions {
  /** Waits before the extra GETs after a mismatch; the default is META_READBACK_RETRY_DELAYS_MS. */
  readBackRetryDelaysMs?: readonly number[];
  sleep?: (milliseconds: number) => Promise<void>;
  /** One line per mismatch (field names only) for Deploy Logs. */
  log?: (line: string) => void;
}

function safeFailure(error: unknown, fallbackOutcome: MetaTransportFailureOutcome): { code: string; outcome: MetaTransportFailureOutcome; requestId: string | null; traceId: string | null } {
  if (error instanceof MetaWriteTransportError) return { code: error.code, outcome: error.outcome, requestId: error.requestId, traceId: error.traceId };
  return { code: "TRANSPORT_FAILURE", outcome: fallbackOutcome, requestId: null, traceId: null };
}

function platformErrorEvidence(response: MetaTransportResponse): NonNullable<MetaExecutionReceipt["platformError"]> {
  const candidate = response.body.error;
  const error = candidate && typeof candidate === "object" && !Array.isArray(candidate) ? candidate : {};
  const safeString = (value: JsonValue | undefined, fallback: string | null): string | null => {
    if (typeof value !== "string" || !value.trim()) return fallback;
    if (/\bBearer\s+\S+|access_token=|\bEAA[A-Za-z0-9_-]{16,}\b/i.test(value)) return fallback;
    return value.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 500);
  };
  const scalar = (value: JsonValue | undefined): string | number | null =>
    typeof value === "string" || typeof value === "number" ? value : null;
  return {
    httpStatus: response.httpStatus,
    code: scalar(error.code),
    errorSubcode: scalar(error.error_subcode),
    type: safeString(error.type, null),
    message: safeString(error.message, "Meta rejected the request.") ?? "Meta rejected the request.",
    userTitle: safeString(error.error_user_title, null),
    userMessage: safeString(error.error_user_msg, null),
  };
}

function buildReceipt(input: {
  request: MetaExecutionRequest;
  state: Exclude<MetaExecutionJournalState, "PENDING">;
  objectId: string | null;
  startedAt: string;
  completedAt: string;
  requestOutcome: MetaExecutionReceipt["requestOutcome"];
  readBackResult: MetaExecutionReceipt["readBackResult"];
  errorCategory: string | null;
  requestId: string | null;
  traceId: string | null;
  platformError?: MetaExecutionReceipt["platformError"];
}): MetaExecutionReceipt {
  if (input.request.action === "PUBLISH_ACTIVATE") fail("PUBLISH_ACTIVATE_NOT_ENABLED");
  return {
    schemaVersion: "1.0.0",
    executionReference: sha256({
      configurationDigestSha256: input.request.configurationDigestSha256,
      authorizationDigestSha256: input.request.executionAuthorization.authorizationDigestSha256,
      idempotencyKeyHashSha256: sha256(input.request.executionAuthorization.idempotencyKey),
    }),
    taskId: input.request.taskId,
    action: input.request.action,
    objectType: input.request.objectType,
    accountId: input.request.connection.adAccountId,
    parentObjectId: parentObjectId(input.request),
    metaObjectId: input.objectId,
    ...(input.request.campaignBinding ? { internalCampaignId: input.request.campaignBinding.internalCampaignId } : {}),
    ...(input.request.adSetBinding ? { internalAdSetId: input.request.adSetBinding.internalAdSetId } : {}),
    configurationDigestSha256: input.request.configurationDigestSha256,
    authorizationId: input.request.executionAuthorization.authorizationId,
    authorizationDigestSha256: input.request.executionAuthorization.authorizationDigestSha256,
    idempotencyKeyHashSha256: sha256(input.request.executionAuthorization.idempotencyKey),
    startedAt: input.startedAt,
    completedAt: input.completedAt,
    executionState: input.state,
    requestOutcome: input.requestOutcome,
    readBackResult: input.readBackResult,
    errorCategory: input.errorCategory,
    platformRequestId: input.requestId,
    platformTraceId: input.traceId,
    ...(input.platformError ? { platformError: input.platformError } : {}),
    deliveryAuthorized: false,
    spendAuthorized: false,
    automaticRetryAllowed: false,
    humanReviewRequired: input.state !== "VERIFIED",
    credentialIncluded: false,
  };
}

export class GenericMetaWriteExecutionCore {
  constructor(
    private readonly transport: MetaWriteTransport,
    private readonly journal: FileMetaExecutionJournal,
    private readonly now: () => Date = () => new Date(),
    private readonly options: MetaExecutionCoreOptions = {},
  ) {}

  async execute(request: MetaExecutionRequest): Promise<MetaExecutionReceipt> {
    const current = this.now();
    assertMetaExecutionRequest(request, current);
    const preflight = evaluateMetaWritePreflight(request.connection, current);
    if (preflight.state !== "WRITE_READY") fail(`WRITE_PREFLIGHT_${preflight.state}`, preflight.state);
    if (request.action === "PUBLISH_ACTIVATE") fail("PUBLISH_ACTIVATE_NOT_ENABLED", preflight.state);
    const credentialReference = request.connection.credentialReference;
    if (!credentialReference) fail("WRITE_PREFLIGHT_NOT_CONFIGURED", "NOT_CONFIGURED");

    const identity = createMetaExecutionJournalIdentity(request);
    const startedAt = current.toISOString();
    await this.journal.claim(identity, startedAt);
    let objectId: string | null = null;

    const complete = async (input: {
      state: Exclude<MetaExecutionJournalState, "PENDING">;
      requestOutcome: MetaExecutionReceipt["requestOutcome"];
      readBackResult: MetaExecutionReceipt["readBackResult"];
      errorCategory: string | null;
      requestId: string | null;
      traceId: string | null;
      platformError?: MetaExecutionReceipt["platformError"];
    }): Promise<MetaExecutionReceipt> => {
      const completedAt = this.now().toISOString();
      const receipt = buildReceipt({ request, objectId, startedAt, completedAt, ...input });
      const evidence: MetaExecutionJournalEvidence = {
        metaObjectId: objectId,
        parentObjectId: parentObjectId(request),
        receiptHashSha256: sha256(receipt),
        requestOutcome: receipt.requestOutcome,
        readBackResult: receipt.readBackResult,
        platformRequestId: receipt.platformRequestId,
        errorCategory: receipt.errorCategory,
        ...(receipt.internalCampaignId ? { internalCampaignId: receipt.internalCampaignId } : {}),
        ...(receipt.internalAdSetId ? { internalAdSetId: receipt.internalAdSetId } : {}),
        ...(receipt.platformError ? { platformError: receipt.platformError } : {}),
      };
      await this.journal.complete(identity, input.state, evidence, completedAt);
      return receipt;
    };

    let createResponse: MetaTransportResponse;
    try {
      createResponse = await this.transport.create({
        connectionId: request.connection.connectionId,
        credentialReference,
        graphVersion: request.connection.graphVersion,
        accountId: request.connection.adAccountId,
        method: "POST",
        path: endpointFor(request),
        body: request.payload,
        fields: [],
      });
      assertCredentialFree(createResponse.body, "TRANSPORT_CREDENTIAL_EXPOSURE");
    } catch (error) {
      const failure = safeFailure(error, "UNCERTAIN");
      return complete({
        state: failure.outcome === "REJECTED" ? "FAILED" : "UNCERTAIN",
        requestOutcome: failure.outcome === "REJECTED" ? "REJECTED" : "UNKNOWN",
        readBackResult: "NOT_COMPLETED",
        errorCategory: failure.code,
        requestId: failure.requestId,
        traceId: failure.traceId,
      });
    }

    if (createResponse.httpStatus < 200 || createResponse.httpStatus >= 300) {
      return complete({ state: "FAILED", requestOutcome: "REJECTED", readBackResult: "NOT_COMPLETED", errorCategory: "PLATFORM_WRITE_REJECTED", requestId: safePlatformReference(createResponse.requestId), traceId: safePlatformReference(createResponse.traceId), platformError: platformErrorEvidence(createResponse) });
    }
    objectId = metaId(createResponse.body.id);
    if (!objectId) {
      return complete({ state: "UNCERTAIN", requestOutcome: "UNKNOWN", readBackResult: "NOT_COMPLETED", errorCategory: "WRITE_RESPONSE_ID_MISSING", requestId: safePlatformReference(createResponse.requestId), traceId: safePlatformReference(createResponse.traceId) });
    }

    const readCommand: MetaTransportCommand = {
      connectionId: request.connection.connectionId,
      credentialReference,
      graphVersion: request.connection.graphVersion,
      accountId: request.connection.adAccountId,
      method: "GET",
      path: objectId,
      body: null,
      fields: readBackFields(request),
    };
    let readResponse: MetaTransportResponse;
    try {
      readResponse = await this.transport.readBack(readCommand);
      assertCredentialFree(readResponse.body, "TRANSPORT_CREDENTIAL_EXPOSURE");
    } catch (error) {
      const failure = safeFailure(error, "UNCERTAIN");
      return complete({ state: "UNCERTAIN", requestOutcome: "ACCEPTED", readBackResult: "NOT_COMPLETED", errorCategory: failure.code, requestId: failure.requestId ?? safePlatformReference(createResponse.requestId), traceId: failure.traceId ?? safePlatformReference(createResponse.traceId) });
    }
    if (readResponse.httpStatus < 200 || readResponse.httpStatus >= 300) {
      return complete({ state: "UNCERTAIN", requestOutcome: "ACCEPTED", readBackResult: "NOT_COMPLETED", errorCategory: "READBACK_FAILED", requestId: safePlatformReference(readResponse.requestId) ?? safePlatformReference(createResponse.requestId), traceId: safePlatformReference(readResponse.traceId) ?? safePlatformReference(createResponse.traceId), platformError: platformErrorEvidence(readResponse) });
    }
    // READBACK-RETRY (Owner 2026-11-09): Meta may need a moment after the create (11/09: the Ad Set was created
    // and read back fine later, but the immediate read-back did not verify). On a mismatch, GET again up to 3 times
    // over about 30 seconds. GET only: no POST, no write count; the comparison rules are unchanged. An extra GET that
    // fails is handled exactly like a failed first read-back (UNCERTAIN), never as VERIFIED.
    const delays = this.options.readBackRetryDelaysMs ?? META_READBACK_RETRY_DELAYS_MS;
    const sleep = this.options.sleep ?? ((milliseconds: number) => new Promise<void>(resolve => setTimeout(resolve, milliseconds)));
    const log = this.options.log ?? ((line: string) => console.warn(line));
    for (let attempt = 0; !verifyMetaExecutionReadBack(request, objectId, readResponse.body); attempt += 1) {
      log(`META_READBACK_MISMATCH ACTION=${request.action} ATTEMPT=${attempt + 1}/${delays.length + 1} FIELDS=${metaReadBackMismatchFields(request, objectId, readResponse.body).join(",")}`);
      if (attempt >= delays.length) return complete({ state: "UNVERIFIED", requestOutcome: "ACCEPTED", readBackResult: "MISMATCH", errorCategory: "READBACK_VERIFICATION_FAILED", requestId: safePlatformReference(readResponse.requestId) ?? safePlatformReference(createResponse.requestId), traceId: safePlatformReference(readResponse.traceId) ?? safePlatformReference(createResponse.traceId) });
      await sleep(delays[attempt]!);
      let retried: MetaTransportResponse;
      try {
        retried = await this.transport.readBack(readCommand);
        assertCredentialFree(retried.body, "TRANSPORT_CREDENTIAL_EXPOSURE");
      } catch (error) {
        const failure = safeFailure(error, "UNCERTAIN");
        return complete({ state: "UNCERTAIN", requestOutcome: "ACCEPTED", readBackResult: "NOT_COMPLETED", errorCategory: failure.code, requestId: failure.requestId ?? safePlatformReference(createResponse.requestId), traceId: failure.traceId ?? safePlatformReference(createResponse.traceId) });
      }
      if (retried.httpStatus < 200 || retried.httpStatus >= 300) {
        return complete({ state: "UNCERTAIN", requestOutcome: "ACCEPTED", readBackResult: "NOT_COMPLETED", errorCategory: "READBACK_FAILED", requestId: safePlatformReference(retried.requestId) ?? safePlatformReference(createResponse.requestId), traceId: safePlatformReference(retried.traceId) ?? safePlatformReference(createResponse.traceId), platformError: platformErrorEvidence(retried) });
      }
      readResponse = retried;
    }
    return complete({ state: "VERIFIED", requestOutcome: "ACCEPTED", readBackResult: "VERIFIED", errorCategory: null, requestId: safePlatformReference(readResponse.requestId) ?? safePlatformReference(createResponse.requestId), traceId: safePlatformReference(readResponse.traceId) ?? safePlatformReference(createResponse.traceId) });
  }
}

abstract class ExactActionExecutor {
  constructor(private readonly core: GenericMetaWriteExecutionCore, private readonly action: MetaCreateAction) {}
  execute(request: MetaExecutionRequest): Promise<MetaExecutionReceipt> {
    if (request.action !== this.action) fail("EXECUTOR_ACTION_MISMATCH");
    return this.core.execute(request);
  }
}

export class CampaignMetaExecutor extends ExactActionExecutor {
  constructor(core: GenericMetaWriteExecutionCore) { super(core, "CAMPAIGN_CREATE"); }
}

export class AdSetMetaExecutor extends ExactActionExecutor {
  constructor(core: GenericMetaWriteExecutionCore) { super(core, "ADSET_CREATE"); }
}

export class CreativeMetaExecutor extends ExactActionExecutor {
  constructor(core: GenericMetaWriteExecutionCore) { super(core, "CREATIVE_CREATE"); }
}

export class AdMetaExecutor extends ExactActionExecutor {
  constructor(core: GenericMetaWriteExecutionCore) { super(core, "AD_CREATE"); }
}

/** Contract surface only. Activation remains impossible in this phase even when
 * a correctly bound launch authorization is supplied. */
export class PublishActivateMetaExecutor {
  constructor(private readonly core: GenericMetaWriteExecutionCore) {}
  execute(request: MetaExecutionRequest): Promise<MetaExecutionReceipt> {
    if (request.action !== "PUBLISH_ACTIVATE") fail("EXECUTOR_ACTION_MISMATCH");
    return this.core.execute(request);
  }
}

export { MetaExecutionContractError, MetaExecutionJournalError };
