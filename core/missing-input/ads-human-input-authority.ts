import { createHash, randomUUID } from "node:crypto";

import { z } from "zod";

import { JsonValueSchema, TimestampSchema, UuidSchema } from "../../schemas/common/v1/common.schema.js";
import { canonicalizeJson } from "../../schemas/company-brain/portable/v1/canonical-json.js";

export const AdsHumanInputFieldSchema = z.enum([
  "cta_destination",
  "campaign_schedule",
  "creative_paid_ads_authorization",
  "tracking_configuration",
]);
export type AdsHumanInputField = z.infer<typeof AdsHumanInputFieldSchema>;

export const MissingInputRequestIdentityV1Schema = z.object({
  schemaVersion: z.literal("1.0.0"),
  reason: z.literal("BLOCKED_MISSING_INPUT"),
  fields: z.array(AdsHumanInputFieldSchema).min(1),
  sourceRunId: UuidSchema,
  resolved: z.boolean(),
}).strict();

export const AdsHumanInputResolutionEvidenceV1Schema = z.object({
  schemaVersion: z.literal("1.0.0"),
  evidenceId: UuidSchema,
  sourceTaskId: UuidSchema,
  originalMissingRequest: MissingInputRequestIdentityV1Schema.extend({ resolved: z.literal(false) }),
  answersDigestSha256: z.string().regex(/^[0-9a-f]{64}$/),
  resolvedAt: TimestampSchema,
  authorizationStatus: z.enum(["WAITING_FOR_AUTHORIZATION", "AUTHORIZED"]),
  authorizedBy: z.string().trim().min(1).nullable(),
  authorizedAt: TimestampSchema.nullable(),
}).strict();
export type AdsHumanInputResolutionEvidenceV1 = z.infer<typeof AdsHumanInputResolutionEvidenceV1Schema>;

const PendingEvidenceSchema = z.object({
  sourceOutputId: UuidSchema,
  outputType: z.string().min(1),
  sourcePath: z.string().min(1),
  classification: z.enum(["OLDER_PENDING_OR_MISSING", "CONFIRMED_CONTRADICTION"]),
  value: JsonValueSchema,
}).strict();

const ResolutionEntrySchema = z.object({
  field: AdsHumanInputFieldSchema,
  state: z.enum(["RESOLVED_BY_HUMAN", "CONFLICT"]),
  value: JsonValueSchema,
  humanAuthorized: z.literal(true),
  sourceTaskId: UuidSchema,
  sourceRunId: UuidSchema,
  resolutionEvidenceId: UuidSchema,
  resolvedAt: TimestampSchema,
  authorizedBy: z.string().min(1),
  authorizedAt: TimestampSchema,
  applicableScope: z.string().min(1),
  resolves: z.literal("EXACT_PRIOR_MISSING_REQUEST"),
  supersededPendingEvidence: z.array(PendingEvidenceSchema),
  conflictingEvidence: z.array(PendingEvidenceSchema),
  remainingLimitations: z.array(z.string().min(1)).min(1),
}).strict();

export const AdsAuthorizedHumanResolutionsV1Schema = z.object({
  schemaVersion: z.literal("1.0.0"),
  authorityType: z.literal("TASK_LEVEL_AUTHORIZED_HUMAN_RESOLUTION"),
  sourceTaskId: UuidSchema,
  originalMissingRequest: MissingInputRequestIdentityV1Schema.extend({ resolved: z.literal(false) }),
  answersDigestSha256: z.string().regex(/^[0-9a-f]{64}$/),
  entries: z.array(ResolutionEntrySchema).min(1),
  unresolvedRequestedFields: z.array(AdsHumanInputFieldSchema),
  outOfScopeFields: z.array(AdsHumanInputFieldSchema),
  conflictFields: z.array(AdsHumanInputFieldSchema),
}).strict();
export type AdsAuthorizedHumanResolutionsV1 = z.infer<typeof AdsAuthorizedHumanResolutionsV1Schema>;

type UpstreamOutput = { id: string; outputType: string; payload: unknown };

const semantics: Record<AdsHumanInputField, { scope: string; limitations: string[] }> = {
  cta_destination: {
    scope: "THIS_ADS_TASK_DESTINATION_ONLY",
    limitations: [
      "Does not prove destination ownership or availability.",
      "Does not prove tracking readiness, Meta connection, launch, publication, or spend authorization.",
    ],
  },
  campaign_schedule: {
    scope: "THIS_ADS_TASK_CAMPAIGN_SCHEDULE_ONLY",
    limitations: [
      "Does not approve budget, launch, publication, or spend.",
      "Any platform timezone compatibility remains an external configuration check.",
    ],
  },
  tracking_configuration: {
    scope: "THIS_ADS_TASK_TRACKING_REQUIREMENT_ONLY",
    limitations: [
      "Preserve any stated absence of a live tracking connector.",
      "Does not prove that tracking is connected, reachable, verified, or LIVE.",
    ],
  },
  creative_paid_ads_authorization: {
    scope: "EXACT_REFERENCED_ASSETS_AND_HUMAN_STATED_SCOPE_ONLY",
    limitations: [
      "Does not grant unrestricted Brand rights or authorize every creative asset.",
      "Does not authorize production, Meta publication, launch, or spend.",
    ],
  },
};

function digest(value: unknown): string {
  return createHash("sha256")
    .update(canonicalizeJson(JsonValueSchema.parse(value)), "utf8")
    .digest("hex");
}

export function adsHumanInputAnswersDigest(value: unknown): string {
  return digest(value);
}

export function createAdsHumanInputResolutionEvidence(input: {
  taskId: string;
  request: z.infer<typeof MissingInputRequestIdentityV1Schema>;
  answers: unknown;
  resolvedAt: string;
}): AdsHumanInputResolutionEvidenceV1 {
  return AdsHumanInputResolutionEvidenceV1Schema.parse({
    schemaVersion: "1.0.0",
    evidenceId: randomUUID(),
    sourceTaskId: input.taskId,
    originalMissingRequest: { ...input.request, resolved: false },
    answersDigestSha256: adsHumanInputAnswersDigest(input.answers),
    resolvedAt: input.resolvedAt,
    authorizationStatus: "WAITING_FOR_AUTHORIZATION",
    authorizedBy: null,
    authorizedAt: null,
  });
}

function pathValue(payload: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((current, key) =>
    current && typeof current === "object" && !Array.isArray(current)
      ? (current as Record<string, unknown>)[key]
      : undefined, payload);
}

function candidates(field: AdsHumanInputField, outputs: readonly UpstreamOutput[]) {
  const definitions: Record<AdsHumanInputField, Array<{ outputType: string; path: string }>> = {
    cta_destination: [{ outputType: "campaign-brief", path: "cta_destination" }],
    campaign_schedule: [{ outputType: "campaign-brief", path: "schedule" }],
    tracking_configuration: [{ outputType: "campaign-brief", path: "dependencies" }],
    creative_paid_ads_authorization: [
      { outputType: "campaign-brief", path: "asset_authorization" },
      { outputType: "creative-package", path: "rightsAndConsent" },
    ],
  };
  return definitions[field].flatMap((definition) => outputs
    .filter((output) => output.outputType === definition.outputType)
    .flatMap((output) => {
      const value = pathValue(output.payload, definition.path);
      if (value === undefined) return [];
      if (field === "tracking_configuration" && Array.isArray(value)) {
        // A row with any structured tracking key (type, Pixel or event, e.g. an event-only
        // {conversionEvent}) is always kept, so the text match below cannot drop it before
        // structuredTracking() compares it.
        const matching = value.filter((item) => hasStructuredTrackingKey(item)
          || /tracking|attribution|pixel|lead.form|追踪|归因/i.test(JSON.stringify(item)));
        if (matching.length === 0) return [];
        return [{ output, sourcePath: definition.path, value: matching }];
      }
      return [{ output, sourcePath: definition.path, value }];
    }));
}

function hasStructuredPendingState(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasStructuredPendingState);
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, candidate]) => {
    const normalizedKey = key.replace(/[^a-z0-9]/gi, "").toLowerCase();
    if (typeof candidate === "boolean" && candidate === true
      && ["askhuman", "ownerdecisionrequired", "confirmationrequired", "approvalrequired", "unresolved", "pending"].includes(normalizedKey)) {
      return true;
    }
    if (typeof candidate === "string"
      && ["status", "state", "readiness", "verification", "decision", "resolution"].includes(normalizedKey)
      && /^(?:pending|unknown|unresolved|ask[_ -]?human|owner[_ -]?decision[_ -]?required|confirmation[_ -]?required|needs[_ -]?human[_ -]?confirmation|awaiting[_ -]?owner[_ -]?confirmation|not[_ -]?confirmed)$/i.test(candidate.trim())) {
      return true;
    }
    return hasStructuredPendingState(candidate);
  });
}

function textualValues(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap(textualValues);
  if (value && typeof value === "object") return Object.values(value).flatMap(textualValues);
  return [];
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function textValue(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function normalizedReference(value: string): string {
  const digits = value.match(/\d{6,}/g)?.join("");
  const text = value.normalize("NFKC").toLowerCase();
  // Without a long numeric ID the key keeps every Unicode letter and digit, so
  // 春季Hero and 夏季Hero stay two different assets (only spacing, punctuation
  // and case are ignored). A name with no letter or digit keeps its own text.
  return digits ?? (text.replace(/[^\p{L}\p{N}]+/gu, "") || text.replace(/\s+/g, ""));
}

function normalizedDestination(value: string): string {
  const compact = value.trim();
  if (/^https?:\/\//i.test(compact)) {
    try {
      const parsed = new URL(compact);
      parsed.hash = "";
      return parsed.toString().replace(/\/$/, "").toLowerCase();
    } catch { return compact.toLowerCase(); }
  }
  return compact.replace(/[^0-9+]/g, "");
}

function comparableDestination(value: string): { kind: "URL" | "PHONE"; value: string } | null {
  const compact = value.trim();
  // The whole value must be one URL; a URL inside a sentence is free text (reference only).
  if (/^https?:\/\/\S+$/i.test(compact)) return { kind: "URL", value: normalizedDestination(compact) };
  if (/^\+?[0-9 ()-]{7,25}$/.test(compact)) return { kind: "PHONE", value: normalizedDestination(compact) };
  return null;
}

function directText(value: unknown, keys: readonly string[]): string | null {
  if (typeof value === "string") return textValue(value);
  const row = object(value);
  if (!row) return null;
  for (const key of keys) {
    const candidate = textValue(row[key]);
    if (candidate) return candidate;
  }
  return null;
}

function exactSchedule(value: unknown): { start: number; end: number } | null {
  const row = object(value);
  if (!row) return null;
  const pairs = [
    ["start", "end"], ["startAt", "endAt"], ["start_at", "end_at"],
    ["startDateTime", "endDateTime"], ["start_datetime", "end_datetime"],
  ] as const;
  for (const [startKey, endKey] of pairs) {
    const start = textValue(row[startKey]), end = textValue(row[endKey]);
    if (!start || !end) continue;
    const startMs = Date.parse(start), endMs = Date.parse(end);
    if (Number.isFinite(startMs) && Number.isFinite(endMs)) return { start: startMs, end: endMs };
  }
  for (const key of ["schedule", "date_or_not_applicable"] as const) {
    const nested = exactSchedule(row[key]);
    if (nested) return nested;
  }
  return null;
}

function referenceValues(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [normalizedReference(value)] : [];
  if (Array.isArray(value)) return value.flatMap(referenceValues);
  const row = object(value);
  if (!row) return [];
  for (const key of ["referenceId", "assetId", "creativeId", "id"] as const) {
    const candidate = textValue(row[key]);
    if (candidate) return [normalizedReference(candidate)];
  }
  return [];
}

// Owner decision 2026-11-07 (v2.3.3 design change): the Owner's hand-filled
// creative authorization (confirmed + assetReferences + scope) is final.
// Marketing asset_authorization and Brand rightsAndConsent prose is reference
// only and is never parsed for refusals or IDs. Only structured fields count:
//  - a structured asset ID the upstream plan uses that is not in the Owner list;
//  - a structured whole-value rejection status on an asset ID in the Owner list.
// A rejection of an asset outside the Owner list is reference only.
const structuredAssetCollectionKeys = new Set(["assets", "assetreferences", "mediareferences", "creatives"]);
const structuredStatusKeys = new Set(["status", "rightsstatus", "authorizationstatus", "decision", "state"]);
const structuredRejectionStatuses = new Set([
  "DENIED", "REJECTED", "NOT_AUTHORIZED", "UNAUTHORIZED", "REVOKED", "RIGHTS_EXPIRED", "EXPIRED",
]);
const normalizedKey = (key: string) => key.replace(/[^a-z0-9]/gi, "").toLowerCase();

function structuredRejectionStatus(row: Record<string, unknown>): string | null {
  for (const [key, value] of Object.entries(row)) {
    if (!structuredStatusKeys.has(normalizedKey(key)) || typeof value !== "string") continue;
    const token = value.trim().toUpperCase().replace(/[\s-]+/g, "_");
    if (structuredRejectionStatuses.has(token)) return token;
  }
  return null;
}

/** `reference` is the normalized matching key; `label` is the upstream text shown to the Owner. */
type StructuredAssetUse = { reference: string; label: string; rejection: string | null };

function structuredAssetIdentity(item: unknown): { reference: string; label: string } | null {
  const label = typeof item === "string" ? textValue(item)
    : (["referenceId", "assetId", "creativeId", "id"] as const).map(key => textValue(object(item)?.[key])).find(Boolean) ?? null;
  return label ? { reference: normalizedReference(label), label } : null;
}

/** Structured entries only: a string item, or an object item with an ID key,
 * inside an assets / assetReferences / mediaReferences / creatives list. A
 * parent object's whole-value rejection status applies to the entries it lists. */
function structuredAssetUses(value: unknown, inheritedRejection: string | null = null): StructuredAssetUse[] {
  if (Array.isArray(value)) return value.flatMap(item => structuredAssetUses(item, inheritedRejection));
  const row = object(value);
  if (!row) return [];
  const rejection = structuredRejectionStatus(row) ?? inheritedRejection;
  return Object.entries(row).flatMap(([key, candidate]): StructuredAssetUse[] => {
    if (!structuredAssetCollectionKeys.has(normalizedKey(key))) return structuredAssetUses(candidate, rejection);
    if (!Array.isArray(candidate)) return [];
    return candidate.flatMap((item): StructuredAssetUse[] => {
      const identity = structuredAssetIdentity(item);
      if (!identity) return [];
      const entry = object(item);
      return [{ ...identity, rejection: (entry ? structuredRejectionStatus(entry) : null) ?? rejection }];
    });
  });
}

function creativeAuthorizationIssues(human: unknown, upstream: unknown): AdsHumanConflictTrigger[] {
  const humanRow = object(human);
  const authorized = new Set(humanRow ? referenceValues(humanRow.assetReferences) : []);
  if (!authorized.size) return [];
  const issues = new Map<string, AdsHumanConflictTrigger>();
  for (const use of structuredAssetUses(upstream)) {
    if (use.rejection) {
      if (authorized.has(use.reference)) issues.set(`R:${use.reference}:${use.rejection}`, { kind: "STRUCTURED_REJECTION",
        text: triggerText(`${use.label}: ${use.rejection}`), reference: triggerText(use.label), status: use.rejection });
    } else if (!authorized.has(use.reference)) {
      issues.set(`U:${use.reference}`, { kind: "UNAUTHORIZED_REFERENCE", text: triggerText(use.label), reference: triggerText(use.label) });
    }
  }
  return [...issues.values()];
}

function trackingPixelIds(value:unknown):string[] {
  return textualValues(value).flatMap(text=>[...text.matchAll(/(?:meta\s+|facebook\s+)?pixel(?:\s+id)?[^0-9]{0,20}(\d{6,})|像素(?:编号|id)?[^0-9]{0,20}(\d{6,})/gi)]
    .flatMap(match=>match[1]??match[2]??[]));
}

function trackingEvents(value:unknown):string[] {
  const text=textualValues(value).join(" ");
  return [...new Set([
    [/\blead\b|潜在客户/i,"LEAD"],
    [/\bpurchase\b|购买/i,"PURCHASE"],
    [/\bcomplete[_ -]?registration\b|完成注册/i,"COMPLETE_REGISTRATION"],
    [/\bview[_ -]?content\b|浏览内容/i,"VIEW_CONTENT"],
  ].flatMap(([pattern,event])=>(pattern as RegExp).test(text)?[event as string]:[]))];
}

function trackingType(value: unknown): "META_PIXEL" | "LEAD_FORM" | "WHATSAPP" | null {
  const text = textualValues(value).join(" ");
  if (/meta[_ -]?pixel|facebook[_ -]?pixel|website purchase pixel|\bpixel\b/i.test(text)) return "META_PIXEL";
  if (/lead[_ -]?form|instant[_ -]?form|潜在客户表单|表单/i.test(text)) return "LEAD_FORM";
  if (/whats\s*app|wa\.me/i.test(text)) return "WHATSAPP";
  return null;
}

// Owner decision 2026-11-08 (v2.3.3): the 2026-11-07 creative rule now covers every
// missing-input field (tracking, CTA, schedule, creative). The Owner's answer is
// final. Upstream free text (Campaign Brief dependencies, notes, reminders, a
// sentence that mentions a URL, Pixel, form or date) is reference only and is
// never a conflict source. Only a structured, explicit upstream value that
// contradicts the answer blocks; a structured value marked pending is not explicit.
type StructuredTracking = { types: string[]; pixels: string[]; events: string[] };
const trackingTypeKeys = new Set(["trackingtype", "trackingmethod", "conversiontracking"]);
const trackingPixelKeys = new Set(["pixelid", "metapixelid", "facebookpixelid", "datasetid", "pixel"]);
const trackingEventKeys = new Set(["event", "conversionevent", "optimizationevent", "pixelevent", "trackingevent"]);
const trackingTypeTokens: Record<string, "META_PIXEL" | "LEAD_FORM" | "WHATSAPP"> = {
  META_PIXEL: "META_PIXEL", PIXEL: "META_PIXEL", FACEBOOK_PIXEL: "META_PIXEL",
  LEAD_FORM: "LEAD_FORM", META_LEAD_FORM: "LEAD_FORM", INSTANT_FORM: "LEAD_FORM", WHATSAPP: "WHATSAPP",
};
const trackingEventTokens = new Set(["LEAD", "PURCHASE", "COMPLETE_REGISTRATION", "VIEW_CONTENT"]);
const fixedToken = (value: string) => value.trim().toUpperCase().replace(/[\s-]+/g, "_");

/** True when an object (at any depth) has a structured tracking type, Pixel or event key. */
function hasStructuredTrackingKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasStructuredTrackingKey);
  const row = object(value);
  if (!row) return false;
  return Object.entries(row).some(([key, candidate]) => {
    const name = normalizedKey(key);
    return trackingTypeKeys.has(name) || trackingPixelKeys.has(name) || trackingEventKeys.has(name)
      || hasStructuredTrackingKey(candidate);
  });
}

/** Structured keys only; a string (a sentence) is free text and yields nothing. */
function structuredTracking(value: unknown, output: StructuredTracking = { types: [], pixels: [], events: [] }): StructuredTracking {
  if (Array.isArray(value)) { for (const item of value) structuredTracking(item, output); return output; }
  const row = object(value);
  if (!row || hasStructuredPendingState(row)) return output;
  for (const [key, candidate] of Object.entries(row)) {
    const name = normalizedKey(key);
    const type = typeof candidate === "string" ? trackingTypeTokens[fixedToken(candidate)] : undefined;
    if (trackingTypeKeys.has(name) && type) output.types.push(type);
    else if (trackingPixelKeys.has(name) && (typeof candidate === "string" || typeof candidate === "number")
      && /^\d{6,40}$/.test(String(candidate).trim())) output.pixels.push(String(candidate).trim());
    else if (trackingEventKeys.has(name) && typeof candidate === "string" && trackingEventTokens.has(fixedToken(candidate))) {
      output.events.push(fixedToken(candidate));
    } else if (candidate && typeof candidate === "object") structuredTracking(candidate, output);
  }
  return output;
}

/** The Owner's own answer: the selected type, and the Pixel IDs and events the Owner wrote. */
function humanTracking(value: unknown): StructuredTracking {
  const row = object(value);
  const type = (typeof row?.type === "string" ? trackingTypeTokens[fixedToken(row.type)] : undefined) ?? trackingType(value);
  const details = typeof row?.details === "string" ? row.details : textualValues(value).join(" ");
  const pixels = [...trackingPixelIds(value), ...(type === "META_PIXEL" ? details.match(/\d{6,40}/g) ?? [] : [])];
  return { types: type ? [type] : [], pixels: [...new Set(pixels)], events: trackingEvents(details) };
}

function trackingIssues(human: unknown, upstream: unknown): AdsHumanConflictTrigger[] {
  const owner = humanTracking(human), plan = structuredTracking(upstream);
  const differing = (ownerValues: string[], planValues: string[]) =>
    ownerValues.length ? [...new Set(planValues)].filter(value => !ownerValues.includes(value)) : [];
  return [...differing(owner.types, plan.types), ...differing(owner.pixels, plan.pixels), ...differing(owner.events, plan.events)]
    .map(text => ({ kind: "DIFFERENT_VALUE" as const, text }));
}

/** A CTA value conflicts only when the upstream value as a whole is one URL or phone number of the same kind. */
function ctaIssues(human: unknown, upstream: unknown): AdsHumanConflictTrigger[] {
  if (hasStructuredPendingState(upstream)) return [];
  const humanValue = directText(human, ["value", "destination", "url", "phone"]);
  const upstreamValue = directText(upstream, ["value", "destination", "url", "phone", "cta_destination"]);
  const owner = humanValue ? comparableDestination(humanValue) : null;
  const plan = upstreamValue ? comparableDestination(upstreamValue) : null;
  return owner && plan && owner.kind === plan.kind && owner.value !== plan.value
    ? [{ kind: "DIFFERENT_VALUE", text: triggerText(upstreamValue!) }] : [];
}

/** A schedule conflicts only on structured start/end timestamps. */
function scheduleIssues(human: unknown, upstream: unknown): AdsHumanConflictTrigger[] {
  if (hasStructuredPendingState(upstream)) return [];
  const owner = exactSchedule(human), plan = exactSchedule(upstream);
  return owner && plan && (owner.start !== plan.start || owner.end !== plan.end)
    ? [{ kind: "DIFFERENT_VALUE", text: `${new Date(plan.start).toISOString()} – ${new Date(plan.end).toISOString()}` }] : [];
}

function fieldIssues(field: AdsHumanInputField, human: unknown, upstream: unknown): AdsHumanConflictTrigger[] {
  if (field === "cta_destination") return ctaIssues(human, upstream);
  if (field === "campaign_schedule") return scheduleIssues(human, upstream);
  if (field === "tracking_configuration") return trackingIssues(human, upstream);
  return creativeAuthorizationIssues(human, upstream);
}

/** Only a structured, explicit upstream value may override the Owner-authorized answer. */
export function isDefinitiveAdsHumanFieldConflict(
  field: AdsHumanInputField,
  human: unknown,
  upstream: unknown,
): boolean {
  return fieldIssues(field, human, upstream).length > 0;
}

export interface AdsHumanConflictTrigger {
  kind: "STRUCTURED_REJECTION" | "UNAUTHORIZED_REFERENCE" | "DIFFERENT_VALUE";
  text: string;
  /** Asset ID as written upstream, for creative authorization reasons only. */
  reference?: string;
  /** Structured rejection status, for STRUCTURED_REJECTION only. */
  status?: string;
}

const triggerText = (value: string) => value.length > 240 ? `${value.slice(0, 239)}…` : value;

/** Explains, for display only, which upstream value makes a field conflict.
 * It never decides a conflict; the classifier above does. */
export function adsHumanFieldConflictTriggers(
  field: AdsHumanInputField,
  human: unknown,
  upstream: unknown,
): AdsHumanConflictTrigger[] {
  const triggers = fieldIssues(field, human, upstream);
  if (!triggers.length) {
    const summary = textualValues(upstream).join(" ").replace(/\s+/g, " ").trim();
    if (summary) triggers.push({ kind: "DIFFERENT_VALUE", text: triggerText(summary) });
  }
  return triggers;
}

export function definitiveAdsHumanResolutionConflicts(input: {
  authorizedHumanResolutions: AdsAuthorizedHumanResolutionsV1;
  approvedUpstreamOutputs: readonly UpstreamOutput[];
}): AdsHumanInputField[] {
  return [...new Set(input.authorizedHumanResolutions.entries
    .filter(entry => entry.state === "RESOLVED_BY_HUMAN")
    .filter(entry => candidates(entry.field, input.approvedUpstreamOutputs)
      .some(item => isDefinitiveAdsHumanFieldConflict(entry.field, entry.value, item.value)))
    .map(entry => entry.field))];
}

export function buildAdsAuthorizedHumanResolutions(input: {
  taskId: string;
  answers: unknown;
  evidence: unknown;
  approvedUpstreamOutputs: readonly UpstreamOutput[];
}): AdsAuthorizedHumanResolutionsV1 | null {
  const evidence = AdsHumanInputResolutionEvidenceV1Schema.safeParse(input.evidence);
  if (!evidence.success || evidence.data.authorizationStatus !== "AUTHORIZED") return null;
  if (evidence.data.sourceTaskId !== input.taskId || evidence.data.answersDigestSha256 !== adsHumanInputAnswersDigest(input.answers)) {
    throw new Error("Authorized Ads Human input evidence does not bind to the exact Task answers.");
  }
  const answers = JsonValueSchema.parse(input.answers) as Record<string, unknown>;
  const requested = new Set(evidence.data.originalMissingRequest.fields);
  const presentFields = Object.keys(answers).flatMap((key) => {
    const parsed = AdsHumanInputFieldSchema.safeParse(key);
    return parsed.success ? [parsed.data] : [];
  });
  const entries = presentFields.filter((field) => requested.has(field)).map((field) => {
    const sourceEvidence = candidates(field, input.approvedUpstreamOutputs);
    // Upstream free text is reference only for every field (Owner decisions 2026-11-07
    // and 2026-11-08): each row without a structured, explicit contradiction is
    // superseded by the Owner answer, so the Provider cannot restore it as a conflict.
    const pending = sourceEvidence.filter((item) => !isDefinitiveAdsHumanFieldConflict(field, answers[field], item.value));
    const contradictory = sourceEvidence.filter((item) => isDefinitiveAdsHumanFieldConflict(field, answers[field], item.value));
    const evidenceRows = (items: typeof sourceEvidence, classification: "OLDER_PENDING_OR_MISSING" | "CONFIRMED_CONTRADICTION") =>
      items.map((item) => ({ sourceOutputId: item.output.id, outputType: item.output.outputType,
        sourcePath: item.sourcePath, classification, value: JsonValueSchema.parse(item.value) }));
    const fieldSemantics = semantics[field];
    const humanScope = field === "creative_paid_ads_authorization"
      && answers[field] && typeof answers[field] === "object" && !Array.isArray(answers[field])
      && typeof (answers[field] as Record<string, unknown>).scope === "string"
      ? `${fieldSemantics.scope}: ${(answers[field] as Record<string, unknown>).scope}`
      : fieldSemantics.scope;
    return {
      field,
      state: contradictory.length ? "CONFLICT" as const : "RESOLVED_BY_HUMAN" as const,
      value: JsonValueSchema.parse(answers[field]),
      humanAuthorized: true as const,
      sourceTaskId: input.taskId,
      sourceRunId: evidence.data.originalMissingRequest.sourceRunId,
      resolutionEvidenceId: evidence.data.evidenceId,
      resolvedAt: evidence.data.resolvedAt,
      authorizedBy: evidence.data.authorizedBy!,
      authorizedAt: evidence.data.authorizedAt!,
      applicableScope: humanScope,
      resolves: "EXACT_PRIOR_MISSING_REQUEST" as const,
      supersededPendingEvidence: evidenceRows(pending, "OLDER_PENDING_OR_MISSING"),
      conflictingEvidence: evidenceRows(contradictory, "CONFIRMED_CONTRADICTION"),
      remainingLimitations: fieldSemantics.limitations,
    };
  });
  const entryFields = new Set(entries.map((entry) => entry.field));
  return AdsAuthorizedHumanResolutionsV1Schema.parse({
    schemaVersion: "1.0.0",
    authorityType: "TASK_LEVEL_AUTHORIZED_HUMAN_RESOLUTION",
    sourceTaskId: input.taskId,
    originalMissingRequest: evidence.data.originalMissingRequest,
    answersDigestSha256: evidence.data.answersDigestSha256,
    entries,
    unresolvedRequestedFields: evidence.data.originalMissingRequest.fields.filter((field) => !entryFields.has(field)),
    outOfScopeFields: presentFields.filter((field) => !requested.has(field)),
    conflictFields: entries.filter((entry) => entry.state === "CONFLICT").map((entry) => entry.field),
  });
}
