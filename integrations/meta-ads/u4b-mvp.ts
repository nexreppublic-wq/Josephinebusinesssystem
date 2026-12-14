import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, readdir, realpath, rename } from "node:fs/promises";
import { dirname, join } from "node:path";

import { z } from "zod";

import { AdsSetupPackagePayloadV1Schema, type AdsSetupPackagePayloadV1 } from "../../agents/ads-specialist/output-schema/v1/ads-setup-package.schema.js";
import { assertCredentialFree, canonicalJson, computeMetaExecutionConfigurationDigest,
  type MetaExecutionConfigurationInput, type MetaExecutionRequest } from "./write-execution/contracts.js";

const META_ID = z.string().regex(/^\d{1,40}$/);
const SAFE_TEXT = z.string().trim().min(1).max(255);
const ISO = z.string().datetime({ offset: true });
const IMMUTABLE_FORBIDDEN_CLAIMS = [
  "保证赚钱", "保证收入", "稳赚", "零风险赚钱", "guaranteed income", "guaranteed profit", "make money guaranteed",
] as const;

export const MetaAdAccountAssetSchema = z.object({ id: META_ID, name: SAFE_TEXT }).strict();
export type MetaAdAccountAsset = z.infer<typeof MetaAdAccountAssetSchema>;

const LocationSchema = z.object({
  key: z.string().regex(/^[a-z0-9][a-z0-9-]{0,49}$/),
  label: SAFE_TEXT,
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  radiusKm: z.number().int().min(1).max(80),
}).strict();

export const AccountAdSettingsInputSchema = z.object({
  adAccountId: META_ID,
  currency: z.literal("MYR"),
  conversionLocation: z.literal("WEBSITE_PIXEL_LEAD"),
  destinationUrl: z.string().url().refine(value => value.startsWith("https://")),
  pixel: MetaAdAccountAssetSchema,
  locations: z.array(LocationSchema).min(1).max(20),
  ageMin: z.number().int().min(18).max(65),
  ageMax: z.number().int().min(18).max(65),
  genders: z.array(z.enum(["ALL", "MALE", "FEMALE"])).length(1),
  includedAudiences: z.array(MetaAdAccountAssetSchema).max(50),
  excludedAudiences: z.array(MetaAdAccountAssetSchema).max(50),
  creativeZh: MetaAdAccountAssetSchema,
  creativeEn: MetaAdAccountAssetSchema,
  namingTemplate: z.string().trim().min(1).max(160),
  forbiddenCopyTerms: z.array(z.string().trim().min(1).max(80)).max(100),
  formalDailyBudgetMyr: z.number().int().min(1).max(100_000),
  accountHardCapMyr: z.number().int().min(1).max(100_000),
  // REGIONAL-ID: the Meta verified identity of the advertiser (beneficiary) and of the payer. Optional here only so
  // revisions saved before REGIONAL-ID still read; a new save and every new draft require both.
  advertiserIdentityId: META_ID.optional(),
  payerIdentityId: META_ID.optional(),
}).strict().superRefine((value, context) => {
  // v2.3.3: each message is a fixed reason code, shown on the settings page and in Deploy Logs.
  if (value.ageMax < value.ageMin) context.addIssue({ code: "custom", path: ["ageMax"], message: "AGE_MAX_BELOW_AGE_MIN" });
  if (value.formalDailyBudgetMyr > value.accountHardCapMyr) context.addIssue({ code: "custom", path: ["formalDailyBudgetMyr"], message: "BUDGET_ABOVE_HARD_CAP" });
  for (const [required, reason] of [["{language}", "NAMING_TEMPLATE_NEEDS_LANGUAGE"], ["{object}", "NAMING_TEMPLATE_NEEDS_OBJECT"]] as const) {
    if (!value.namingTemplate.includes(required)) context.addIssue({ code: "custom", path: ["namingTemplate"], message: reason });
  }
  const include = new Set(value.includedAudiences.map(asset => asset.id));
  if (value.excludedAudiences.some(asset => include.has(asset.id))) context.addIssue({ code: "custom", path: ["excludedAudiences"], message: "AUDIENCE_INCLUDED_AND_EXCLUDED" });
});

export type AccountAdSettingsInput = z.infer<typeof AccountAdSettingsInputSchema>;

/**
 * REGIONAL-ID: U4b supports Malaysian audiences only (Meta category MALAYSIA_UNIVERSAL). A coarse check of each
 * location centre against Peninsular Malaysia and Sabah/Sarawak boxes; it blocks clearly foreign locations only.
 * Border areas (Singapore, southern Thailand, Brunei, the Sumatra coast) are not told apart.
 */
const MALAYSIA_BOXES = [
  { latMin: 1.2, latMax: 6.8, lonMin: 99.5, lonMax: 104.7 },
  { latMin: 0.8, latMax: 7.5, lonMin: 109.5, lonMax: 119.4 },
] as const;
export function u4bLocationInMalaysia(location: { latitude: number; longitude: number }): boolean {
  return MALAYSIA_BOXES.some(box => location.latitude >= box.latMin && location.latitude <= box.latMax
    && location.longitude >= box.lonMin && location.longitude <= box.lonMax);
}
export type U4bRegionalIdentitySuggestion = { beneficiaryId: string; payerId: string; adSetCount: number };
/** REGIONAL-ID: drafts made before REGIONAL-ID (no Malaysia advertiser / payer) are never approved or staged. */
export function u4bDraftHasRegionalIdentity(draft: { adSet: { regionalRegulation?: { categories: string[];
  identities: { universal_beneficiary: string; universal_payer: string } } } }): boolean {
  const value = draft.adSet.regionalRegulation;
  return !!value && value.categories.length === 2 && value.categories[0] === "MALAYSIA_UNIVERSAL"
    && value.categories[1] === "VOLUNTARY_VERIFICATION"
    && /^\d{1,40}$/.test(value.identities?.universal_beneficiary ?? "") && /^\d{1,40}$/.test(value.identities?.universal_payer ?? "");
}
export type VerifiedAssetKind = "PIXEL" | "CUSTOM_AUDIENCE" | "CREATIVE";
export type U4bAccountBindingEvidence = {
  workspaceId: string; companyId: string; activeVersionId: string; connectionId: string;
  adAccountId: string; graphApiVersion: string; expectedCurrency: "MYR"; actualCurrency: "MYR";
  httpMethod: "GET"; verifiedAt: string; evidenceSha256: string;
};
export type U4bCreativeEvidence = {
  destinationUrl: string; cta: string; copySha256: string; creativeFieldsSha256: string;
};
export type MetaAssetVerificationEvidence = {
  kind: VerifiedAssetKind;
  assetId: string;
  assetName: string;
  adAccountId: string;
  httpMethod: "GET";
  verifiedAt: string;
  evidenceSha256: string;
  accountEvidenceSha256: string;
  creative: U4bCreativeEvidence | null;
};

export interface MetaAdAccountAssetVerifier {
  context(input: { adAccountId: string; expectedCurrency: "MYR" }): Promise<U4bAccountBindingEvidence>;
  verify(input: { adAccountId: string; kind: VerifiedAssetKind; asset: MetaAdAccountAsset;
    forbiddenCopyTerms: readonly string[]; expectedDestinationUrl?: string; expectedCta?: string }): Promise<MetaAssetVerificationEvidence>;
  /** REGIONAL-ID: read-only GET of the Malaysia advertiser / payer already used by this account's Ad Sets (suggestions only). */
  regionalIdentitySuggestions?(input: { adAccountId: string }): Promise<U4bRegionalIdentitySuggestion[]>;
  /**
   * PAGE-CHECK: read-only GET of each Creative's page_id and of me/accounts?fields=id,tasks. Throws when it cannot tell
   * (GET failed, page list too long); the caller then only warns.
   */
  pageAdvertiseAccess?(input: { creativeIds: readonly string[] }): Promise<U4bPageAdvertiseAccess[]>;
  /**
   * TOKEN-SCOPE: read-only GET of me/permissions (and me?fields=id,name for who the Token belongs to). Throws when
   * me/permissions cannot be read; a failed me GET only leaves id / name null.
   */
  tokenPageAccess?(): Promise<U4bTokenPageAccess>;
  /** TOKEN-SCOPE: read-only GET me?fields=id,name, shown on the settings page. Throws when unknown. */
  tokenOwner?(): Promise<{ id: string | null; name: string | null }>;
}
export type U4bPageAdvertiseAccess = { creativeId: string; pageId: string; advertise: boolean };
/** TOKEN-SCOPE (Owner 2026-11-10): the page scopes an Ad on a Page needs; checked before the page list is read. */
export const U4B_PAGE_TOKEN_SCOPES = ["pages_show_list", "pages_read_engagement", "pages_manage_ads"] as const;
export type U4bTokenPageAccess = { id: string | null; name: string | null; missingScopes: string[] };
/** PAGE-CHECK result: SCOPE_MISSING and MISSING block (nothing saved / staged); UNAVAILABLE only warns. */
export type U4bPageAdvertiseCheck = { state: "OK" }
  | { state: "SCOPE_MISSING"; missingScopes: string[]; tokenId: string | null; tokenName: string | null }
  | { state: "MISSING"; field: string; creativeId: string; pageId: string }
  | { state: "UNAVAILABLE"; reason: string };
/** TOKEN-SCOPE: "name（ID id）" for the settings page; null when Meta did not say. */
export function u4bTokenOwnerLabel(id: string | null, name: string | null): string | null {
  if (!id && !name) return null;
  return `${name ?? "?"}（ID ${id ?? "?"}）`;
}

export type AccountAdSettingsRevision = {
  contractVersion: "1.0.0";
  revisionId: string;
  revision: number;
  savedAt: string;
  settings: AccountAdSettingsInput;
  accountBinding: U4bAccountBindingEvidence;
  systemForbiddenCopyTerms: readonly string[];
  assetEvidence: MetaAssetVerificationEvidence[];
  settingsSha256: string;
};

export type U4bLanguage = "zh" | "en";
export type U4bDraft = {
  contractVersion: "1.0.0";
  draftId: string;
  taskId: string;
  adsOutputId: string;
  adsPlanApprovalId: string;
  language: U4bLanguage;
  conversionLocation: "WEBSITE_PIXEL_LEAD";
  settingRevision: number;
  settingsSha256: string;
  accountBinding: U4bAccountBindingEvidence;
  idempotencyKey: string;
  createdAt: string;
  effectiveDailyBudgetMinorUnits: number;
  budgetLimitsMinorUnits: { account: number; control: number; approvedRun: number };
  packageDigestSha256: string;
  destinationUrl: string;
  schedule: { startAt: string; endAt: string };
  campaign: {
    name: string; objective: "OUTCOME_LEADS"; status: "PAUSED"; dailyBudgetMinorUnits: number;
    // FIX7: false (CBO never sends the ABO-only budget-sharing parameter). Drafts made before FIX7 stored true.
    specialAdCategories: string[]; isAdSetBudgetSharingEnabled: boolean;
    // CBO-BID: the explicit uncapped CBO bid strategy. Drafts made before CBO-BID have no value and must be regenerated.
    bidStrategy?: "LOWEST_COST_WITHOUT_CAP";
  };
  adSet: {
    // NO-DEST: destination_type is not sent (the Owner's manual LEAD Ad Sets read back UNDEFINED). Older drafts stored "WEBSITE"; it is ignored.
    name: string; status: "PAUSED"; destinationType?: "WEBSITE"; optimizationGoal: "OFFSITE_CONVERSIONS";
    billingEvent: "IMPRESSIONS"; bidStrategy: "LOWEST_COST_WITHOUT_CAP";
    promotedObject: { pixel_id: string; custom_event_type: "LEAD" };
    targeting: {
      custom_locations: Array<{ latitude: number; longitude: number; radius: number; distance_unit: "kilometer" }>;
      age_min: number; age_max: number; genders: number[];
      custom_audiences: Array<{ id: string }>;
      excluded_custom_audiences: Array<{ id: string }>;
      publisher_platforms: ["facebook", "instagram"];
      facebook_positions: ["feed"];
      instagram_positions: ["stream"];
      device_platforms: ["mobile", "desktop"];
      targeting_automation: { advantage_audience: 0 };
    };
    campaignBudgetInherited: true;
    // REGIONAL-ID: the Malaysia advertiser and payer. Drafts made before REGIONAL-ID have none and must be regenerated.
    regionalRegulation?: {
      categories: ["MALAYSIA_UNIVERSAL", "VOLUNTARY_VERIFICATION"];
      identities: { universal_beneficiary: string; universal_payer: string };
    };
  };
  ad: { name: string; status: "PAUSED"; existingCreativeId: string; creativeEvidence: U4bCreativeEvidence };
  immutableSafety: {
    pausedOnly: true; externalWriteRequiresPerObjectOwnerApproval: true; automaticRetryAllowed: false;
    emergencyOffRequired: true; mediaUploadAllowed: false; creativeCreateAllowed: false;
    immutableForbiddenCopyTerms: readonly string[];
  };
};

export type U4bDraftSet = {
  contractVersion: "1.0.0";
  draftSetId: string;
  taskId: string;
  adsOutputId: string;
  adsPlanApprovalId: string;
  settingRevision: number;
  settingsSha256: string;
  accountBinding: U4bAccountBindingEvidence;
  createdAt: string;
  drafts: [U4bDraft, U4bDraft];
  externalWriteCount: 6;
  state: "OWNER_REVIEW_REQUIRED";
};

export const U4B_REQUEST_ACTIONS = ["CAMPAIGN_CREATE", "ADSET_CREATE", "AD_CREATE"] as const;
export type U4bRequestAction = typeof U4B_REQUEST_ACTIONS[number];
// Parent IDs are unknown when the bilingual drafts are approved. Templates carry these
// fixed placeholders, which are replaced only by verified same-language lineage IDs.
export const U4B_TEMPLATE_PARENT_CAMPAIGN_ID = "999999999999999901";
export const U4B_TEMPLATE_PARENT_ADSET_ID = "999999999999999902";
export type U4bRequestTemplate = { language: U4bLanguage; action: U4bRequestAction; configuration: MetaExecutionConfigurationInput };
/** One immutable authorization per {draftSetId, language, action}; frozen at draft approval. */
export type U4bRequestAuthorization = {
  draftSetId: string; language: U4bLanguage; action: U4bRequestAction; idempotencyKey: string;
  templateSha256: string; template: MetaExecutionConfigurationInput; authorizationSha256: string;
};
export type U4bLineageResolver = (taskId: string, adsOutputId: string, draftIdempotencyKey: string) =>
  Promise<{ campaignId: string | null; adSetId: string | null }>;
/**
 * Authoritative source of the six request templates: the immutable draft set plus its original
 * human-approved Ads plan (database), materialized by the single U4b materializer. The stored
 * authorization record is only ever compared against this rebuild; it never vouches for itself.
 */
export type U4bTemplateRebuilder = (set: U4bDraftSet) => Promise<U4bRequestTemplate[]>;
/**
 * Database trust root of an Owner draft approval (stored in the Owner-approved Ads plan approval record).
 * It pins the digest of the full draft set and of its six authoritative request authorizations, so a draft
 * set, approval file and authorization record that were all rewritten and re-sealed still cannot match.
 */
export type U4bDraftApprovalAnchor = {
  version: 1; draftSetId: string; draftSetSha256: string; requestAuthorizationsSha256: string;
  approvedBy: string; approvedAt: string;
};
export type U4bApprovalAnchorStore = {
  read(set: U4bDraftSet): Promise<U4bDraftApprovalAnchor | null>;
  record(set: U4bDraftSet, anchor: U4bDraftApprovalAnchor): Promise<void>;
};

/**
 * Database record of one verified U4b write: the actual Meta object ID with its own language, action
 * (template position) and the draft approval anchor it executed under. Insert-only; it is the only
 * source of the parent chain. The private result.json receipt is a reference that must match it.
 */
export type U4bExecutionAnchor = {
  version: 1; draftSetId: string; language: U4bLanguage; action: U4bRequestAction; idempotencyKey: string;
  proposalId: string; requestSha256: string; metaObjectId: string;
  parentObjectIds: { campaignId: string | null; adSetId: string | null };
  approvalAnchorSha256: string; verifiedAt: string;
};
export type U4bExecutionAnchorStore = {
  /** All execution anchors of this draft set, keyed `<language>:<action>`. */
  read(set: U4bDraftSet): Promise<Record<string, U4bExecutionAnchor>>;
  record(set: U4bDraftSet, anchor: U4bExecutionAnchor): Promise<void>;
};
export type U4bExecutionAnchorView = { proposalId: string; requestSha256: string; idempotencyKey: string; metaObjectId: string };

/** Unchanged version-1 draft approval record (draft-approvals/<draftSetId>.json). */
export type U4bDraftApproval = {
  version: 1; draftSetId: string; taskId: string; settingRevision: number; settingsSha256: string;
  workspaceId: string; connectionId: string; adAccountId: string; draftSetSha256: string;
  approvedBy: string; approvedAt: string; state: "APPROVED"; recordSha256: string;
};
/**
 * Additive record (draft-request-authorizations/<draftSetId>.json) written with the approval.
 * It never rewrites the approval record; an approval without it cannot execute until re-approved.
 */
export type U4bRequestAuthorizationRecord = {
  version: 1; draftSetId: string; draftSetSha256: string; approvalRecordSha256: string;
  requestAuthorizations: U4bRequestAuthorization[]; recordedBy: string; recordedAt: string; recordSha256: string;
};

export class U4bMvpError extends Error {
  constructor(readonly code: string) { super("U4b MVP operation rejected by a deterministic safety contract."); this.name = "U4bMvpError"; }
}
function fail(code: string): never { throw new U4bMvpError(code); }

/** v2.3.3: a rejected account-settings save. It names the fixed check (`step`) and the form fields that failed,
 * with fixed reason codes only. `actual` is the asset name, URL or CTA that Meta returned, for the Owner page only;
 * it never holds a token, a key or an error message. */
export type U4bSettingsIssue = { field: string; reason: string };
export class U4bSettingsCheckError extends U4bMvpError {
  constructor(code: string, readonly step: string, readonly issues: readonly U4bSettingsIssue[] = [],
    readonly reason: string | null = null, readonly actual: string | null = null) {
    super(code); this.message = code;
  }
}
const SETTINGS_TOKEN = /^[A-Za-z0-9_.:-]{1,80}$/;
const SETTINGS_ERROR_CODE = /^[A-Z][A-Z0-9_]{2,99}$/;
function settingsToken(value: unknown): string | null { return typeof value === "string" && SETTINGS_TOKEN.test(value) ? value : null; }
function settingsFieldError(error: z.ZodError): U4bSettingsCheckError {
  const issues = error.issues.slice(0, 20).map(issue => ({
    field: settingsToken(issue.path.map(String).join(".")) ?? "form",
    reason: issue.code === "custom" ? settingsToken(issue.message) ?? "CUSTOM" : issue.code.toUpperCase() }));
  return new U4bSettingsCheckError("U4B_SETTINGS_FIELD_INVALID", "FORM", issues);
}
function settingsCheckError(error: unknown, step: string): U4bSettingsCheckError {
  if (error instanceof U4bSettingsCheckError) return error;
  const value = (error !== null && typeof error === "object" ? error : {}) as
    { code?: unknown; message?: unknown; detail?: unknown; actual?: unknown; name?: unknown; cause?: unknown };
  const coded = error instanceof U4bMvpError ? error.code
    : typeof value.code === "string" && SETTINGS_ERROR_CODE.test(value.code) ? value.code
      : typeof value.message === "string" ? value.message : "";
  if (SETTINGS_ERROR_CODE.test(coded)) {
    return new U4bSettingsCheckError(coded, step, [], settingsToken(value.detail),
      typeof value.actual === "string" ? value.actual.slice(0, 255) : null);
  }
  // Uncoded (for example a network failure): only the error class name and the fixed cause code, never the message.
  const cause = value.cause !== null && typeof value.cause === "object" ? (value.cause as { code?: unknown }).code : undefined;
  const reason = [settingsToken(value.name), typeof cause === "string" && SETTINGS_ERROR_CODE.test(cause) ? cause : null]
    .filter(Boolean).join(":");
  return new U4bSettingsCheckError("U4B_SETTINGS_CHECK_UNEXPECTED_ERROR", step, [], reason || null);
}
async function settingsStep<T>(step: string, run: () => Promise<T>): Promise<T> {
  try { return await run(); } catch (error) { throw settingsCheckError(error, step); }
}
export function u4bDigest(value: unknown): string { return createHash("sha256").update(canonicalJson(value)).digest("hex"); }
const digest = u4bDigest;
function exactBudget(value: number, code: string) {
  if (!Number.isSafeInteger(value) || value < 100 || value > 10_000_000) fail(code);
  return value;
}
function safeSegment(value: string) { if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value)) fail("U4B_SAFE_ID_REQUIRED"); return value; }

async function directory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const status = await lstat(path);
  if (!status.isDirectory() || status.isSymbolicLink() || await realpath(path) !== path) fail("U4B_PRIVATE_DIRECTORY_INVALID");
  await chmod(path, 0o700);
}
async function atomicJson(path: string, value: unknown) {
  assertCredentialFree(value); await directory(dirname(path));
  const temporary = `${path}.${randomUUID()}.tmp`; const handle = await open(temporary, "wx", 0o600);
  try { await handle.writeFile(`${canonicalJson(value)}\n`, "utf8"); await handle.sync(); } finally { await handle.close(); }
  await rename(temporary, path); await chmod(path, 0o600);
}
async function immutableJson(path: string, value: unknown) {
  assertCredentialFree(value); await directory(dirname(path));
  let handle;
  try { handle = await open(path, "wx", 0o600); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") fail("U4B_IMMUTABLE_RECORD_EXISTS"); throw error; }
  try { await handle.writeFile(`${canonicalJson(value)}\n`, "utf8"); await handle.sync(); } finally { await handle.close(); }
}
async function readJson<T>(path: string): Promise<T> {
  const status = await lstat(path).catch(() => { fail("U4B_RECORD_MISSING"); });
  if (!status.isFile() || status.isSymbolicLink() || status.nlink !== 1) fail("U4B_RECORD_INVALID");
  try { return JSON.parse(await readFile(path, "utf8")) as T; } catch { fail("U4B_RECORD_INVALID"); }
}

function naming(template: string, language: U4bLanguage, locationLabel: string, suffix: "Campaign" | "AdSet" | "Ad") {
  const date = new Date().toISOString().slice(0, 10).replaceAll("-", "");
  const rendered = template.replaceAll("{date}", date).replaceAll("{location}", locationLabel)
    .replaceAll("{language}", language.toUpperCase()).replaceAll("{conversion}", "WEBSITE").replaceAll("{object}", suffix).trim();
  if (!rendered || rendered.length > 255 || /\{[^}]+\}/.test(rendered)) fail("U4B_NAMING_TEMPLATE_INVALID");
  return rendered;
}
function genderTargeting(value: "ALL" | "MALE" | "FEMALE"): number[] { return value === "ALL" ? [] : value === "MALE" ? [1] : [2]; }

const quotedId = (value: string) => JSON.stringify(value);
function placeholderCount(text: string, placeholder: string) { return text.split(quotedId(placeholder)).length - 1; }

/**
 * Freezes the exact request configuration for every {language, action} of an approved draft set.
 * Any template that does not belong to its own language draft, action, task, account or parent
 * placeholder rule is rejected, so a draft approval can never authorize a cross-language request.
 */
export function u4bRequestAuthorizations(set: U4bDraftSet, templates: readonly U4bRequestTemplate[]): U4bRequestAuthorization[] {
  const expectedPairs = set.drafts.flatMap(draft => U4B_REQUEST_ACTIONS.map(action => `${draft.language}:${action}`));
  const pairs = templates.map(value => `${value.language}:${value.action}`);
  if (templates.length !== 6 || new Set(pairs).size !== 6 || pairs.some(pair => !expectedPairs.includes(pair))) {
    fail("U4B_REQUEST_TEMPLATE_SET_INVALID");
  }
  return expectedPairs.map(pair => {
    const template = templates.find(value => `${value.language}:${value.action}` === pair)!;
    const draft = set.drafts.find(value => value.language === template.language)!;
    const configuration = template.configuration, payload = configuration.payload, text = canonicalJson(configuration);
    const campaignPlaceholders = placeholderCount(text, U4B_TEMPLATE_PARENT_CAMPAIGN_ID);
    const adSetPlaceholders = placeholderCount(text, U4B_TEMPLATE_PARENT_ADSET_ID);
    const parentsValid = template.action === "CAMPAIGN_CREATE"
      ? configuration.parentObjectIds.campaignId === null && configuration.parentObjectIds.adSetId === null
        && configuration.parentObjectIds.creativeId === null && campaignPlaceholders === 0 && adSetPlaceholders === 0
      : template.action === "ADSET_CREATE"
        ? configuration.parentObjectIds.campaignId === U4B_TEMPLATE_PARENT_CAMPAIGN_ID && configuration.parentObjectIds.adSetId === null
          && configuration.parentObjectIds.creativeId === null && campaignPlaceholders > 0 && adSetPlaceholders === 0
        : configuration.parentObjectIds.campaignId === U4B_TEMPLATE_PARENT_CAMPAIGN_ID
          && configuration.parentObjectIds.adSetId === U4B_TEMPLATE_PARENT_ADSET_ID
          && configuration.parentObjectIds.creativeId === draft.ad.existingCreativeId && campaignPlaceholders > 0 && adSetPlaceholders > 0;
    const expectedName = template.action === "CAMPAIGN_CREATE" ? draft.campaign.name
      : template.action === "ADSET_CREATE" ? draft.adSet.name : draft.ad.name;
    if (configuration.action !== template.action || configuration.taskId !== set.taskId || configuration.adsOutput.id !== set.adsOutputId
      || configuration.connection.connectionId !== set.accountBinding.connectionId
      || configuration.connection.adAccountId !== set.accountBinding.adAccountId
      || configuration.connection.graphVersion !== set.accountBinding.graphApiVersion
      || configuration.destination !== draft.destinationUrl || payload.status !== "PAUSED" || payload.name !== expectedName
      || (template.action === "CAMPAIGN_CREATE" && Number(payload.daily_budget) !== draft.effectiveDailyBudgetMinorUnits)
      || (template.action !== "CAMPAIGN_CREATE" && (Object.hasOwn(payload, "daily_budget") || Object.hasOwn(payload, "lifetime_budget")))
      || !parentsValid) {
      fail("U4B_REQUEST_TEMPLATE_DRAFT_MISMATCH");
    }
    const idempotencyKey = `${draft.idempotencyKey}:${template.action}`;
    const templateSha256 = computeMetaExecutionConfigurationDigest(configuration);
    const authorizationSha256 = digest({ draftSetId: set.draftSetId, language: draft.language, action: template.action,
      idempotencyKey, templateSha256 });
    return { draftSetId: set.draftSetId, language: draft.language, action: template.action, idempotencyKey,
      templateSha256, template: structuredClone(configuration), authorizationSha256 };
  });
}

function instantiateU4bTemplate(template: MetaExecutionConfigurationInput,
  parents: { campaignId: string | null; adSetId: string | null }): MetaExecutionConfigurationInput {
  let text = canonicalJson(template);
  for (const [placeholder, value] of [[U4B_TEMPLATE_PARENT_CAMPAIGN_ID, parents.campaignId],
    [U4B_TEMPLATE_PARENT_ADSET_ID, parents.adSetId]] as const) {
    if (placeholderCount(text, placeholder) === 0) continue;
    if (value === null || !/^\d{1,40}$/.test(value) || value === U4B_TEMPLATE_PARENT_CAMPAIGN_ID || value === U4B_TEMPLATE_PARENT_ADSET_ID) {
      fail("U4B_VERIFIED_PARENT_REQUIRED");
    }
    text = text.split(quotedId(placeholder)).join(quotedId(value));
  }
  return JSON.parse(text) as MetaExecutionConfigurationInput;
}

export class U4bMvpManager {
  readonly root: string;
  private settingsAdmissionQueue: Promise<void> = Promise.resolve();
  private lineageResolver: U4bLineageResolver | null = null;
  private templateRebuilder: U4bTemplateRebuilder | null = null;
  private approvalAnchors: U4bApprovalAnchorStore | null = null;
  private executionAnchors: U4bExecutionAnchorStore | null = null;
  constructor(controlRoot: string, readonly verifier: MetaAdAccountAssetVerifier, readonly now: () => Date = () => new Date()) {
    this.root = join(controlRoot, "u4b-mvp-v1");
  }

  /** Verified same-language Campaign / Ad Set IDs; required to check Ad Set and Ad requests exactly. */
  setLineageResolver(value: U4bLineageResolver) { this.lineageResolver = value; }
  /** Required for draft approval and for every U4b admission; absent means fail closed. */
  setTemplateRebuilder(value: U4bTemplateRebuilder) { this.templateRebuilder = value; }

  /** Required for draft approval and for every U4b admission; absent means fail closed. */
  setApprovalAnchorStore(value: U4bApprovalAnchorStore) { this.approvalAnchors = value; }

  /** Required to record a verified write and to resolve any parent; absent means fail closed. */
  setExecutionAnchorStore(value: U4bExecutionAnchorStore) { this.executionAnchors = value; }

  /** The database anchor of this draft set's Owner approval; the private files are never the trust root. */
  private async assertApprovalAnchor(set: U4bDraftSet, authoritative: readonly U4bRequestAuthorization[]) {
    if (!this.approvalAnchors) fail("U4B_APPROVAL_ANCHOR_UNAVAILABLE");
    const anchor = await this.approvalAnchors.read(set);
    if (!anchor) fail("U4B_DRAFT_APPROVAL_ANCHOR_MISSING");
    if (anchor.draftSetId !== set.draftSetId || anchor.draftSetSha256 !== digest(set)
      || anchor.requestAuthorizationsSha256 !== digest(authoritative)) fail("U4B_DRAFT_APPROVAL_ANCHOR_MISMATCH");
    return anchor;
  }

  /** Owner draft approval exists only when its database anchor matches this exact draft set. */
  async draftApprovalAnchored(draftSetId: string): Promise<boolean> {
    try {
      const set = await this.draftSet(draftSetId);
      await this.assertApprovalAnchor(set, await this.authoritativeAuthorizations(set));
      return true;
    } catch { return false; }
  }

  /** The six authorizations rebuilt from the immutable draft set and the original approved plan. */
  private async authoritativeAuthorizations(set: U4bDraftSet): Promise<U4bRequestAuthorization[]> {
    if (!this.templateRebuilder) fail("U4B_TEMPLATE_REBUILDER_UNAVAILABLE");
    return u4bRequestAuthorizations(set, await this.templateRebuilder(set));
  }

  private async acquireSettingsAdmission(): Promise<() => void> {
    const previous = this.settingsAdmissionQueue;
    let release!: () => void;
    this.settingsAdmissionQueue = new Promise<void>(resolve => { release = resolve; });
    await previous;
    let released = false;
    return () => { if (!released) { released = true; release(); } };
  }

  private async withSettingsAdmission<T>(operation: () => Promise<T>): Promise<T> {
    const release = await this.acquireSettingsAdmission();
    try { return await operation(); }
    finally { release(); }
  }

  async initialize() {
    for (const part of ["settings/revisions", "drafts", "draft-approvals", "external-objects", "audit"]) await directory(join(this.root, part));
    return this.status();
  }

  async status(): Promise<{ state: "NOT_CONFIGURED" | "CONFIGURED"; currentRevision: number | null; privateRootVersion: 1; schemaMigration: false }> {
    try {
      const active = await readJson<{ revision: number }>(join(this.root, "settings", "active.json"));
      return { state: "CONFIGURED", currentRevision: active.revision, privateRootVersion: 1, schemaMigration: false };
    } catch (error) {
      if (error instanceof U4bMvpError && error.code === "U4B_RECORD_MISSING") return { state: "NOT_CONFIGURED", currentRevision: null, privateRootVersion: 1, schemaMigration: false };
      throw error;
    }
  }

  async blankExport() {
    return { contractVersion: "1.0.0", state: "NOT_CONFIGURED", settings: null, revisions: [], ownerDataIncluded: false,
      writeCapability: false, schemaMigration: false } as const;
  }

  /**
   * PAGE-CHECK (Owner 2026-11-10): does the system user have ADVERTISE on each Creative's page? Read-only GET, nothing
   * stored. A missing method or any GET failure is UNAVAILABLE (warn, never block).
   */
  async pageAdvertiseCheck(creatives: ReadonlyArray<{ field: string; creativeId: string }>): Promise<U4bPageAdvertiseCheck> {
    const verifier = this.verifier;
    if (!verifier.pageAdvertiseAccess || !verifier.tokenPageAccess) return { state: "UNAVAILABLE", reason: "PAGE_CHECK_NOT_SUPPORTED" };
    try {
      // TOKEN-SCOPE: scopes first. Without pages_show_list, me/accounts lists no page, which would otherwise read as
      // "page not assigned to the system user".
      const token = await verifier.tokenPageAccess();
      if (token.missingScopes.length) {
        return { state: "SCOPE_MISSING", missingScopes: [...token.missingScopes], tokenId: token.id, tokenName: token.name };
      }
      const access = await verifier.pageAdvertiseAccess({ creativeIds: creatives.map(item => item.creativeId) });
      for (const item of creatives) {
        const found = access.find(value => value.creativeId === item.creativeId);
        if (!found) return { state: "UNAVAILABLE", reason: "PAGE_CHECK_INCOMPLETE" };
        if (!found.advertise) return { state: "MISSING", field: item.field, creativeId: item.creativeId, pageId: found.pageId };
      }
      return { state: "OK" };
    } catch (error) {
      const value = (error !== null && typeof error === "object" ? error : {}) as { detail?: unknown; message?: unknown };
      const reason = [value.detail, value.message].find(item => typeof item === "string" && /^[A-Z][A-Z0-9_]{2,79}$/.test(item));
      return { state: "UNAVAILABLE", reason: (reason as string | undefined) ?? "PAGE_CHECK_UNEXPECTED_ERROR" };
    }
  }

  /** TOKEN-SCOPE: the settings page's read-only "check Token" button. Nothing is saved. */
  async tokenCheck(): Promise<U4bTokenPageAccess> {
    const verifier = this.verifier;
    if (!verifier.tokenPageAccess) throw new U4bSettingsCheckError("U4B_TOKEN_CHECK_UNAVAILABLE", "TOKEN_CHECK");
    return settingsStep("TOKEN_CHECK", () => verifier.tokenPageAccess!());
  }

  /**
   * TOKEN-SCOPE (Owner 2026-11-10): "name（ID id）" of the system user the vault Token belongs to, for the settings page.
   * undefined: this verifier cannot tell; null: the read-only GET failed (or Meta READ is not connected). Never throws.
   */
  async tokenOwnerLabel(): Promise<string | null | undefined> {
    const verifier = this.verifier;
    if (!verifier.tokenOwner) return undefined;
    try { const owner = await verifier.tokenOwner(); return u4bTokenOwnerLabel(owner.id, owner.name); } catch { return null; }
  }

  async saveSettings(raw: unknown): Promise<AccountAdSettingsRevision> {
    return (await this.saveSettingsChecked(raw)).revision;
  }

  /** PAGE-CHECK: saveSettings plus the page result, so the settings page can warn when the check could not run. */
  async saveSettingsChecked(raw: unknown): Promise<{ revision: AccountAdSettingsRevision; pageCheck: U4bPageAdvertiseCheck }> {
    // v2.3.3: every rejection names its fixed check (FORM, ACCOUNT, PIXEL, AUDIENCE_*, CREATIVE_ZH/EN, PAGE_ADVERTISE, SAVE).
    const parsed = AccountAdSettingsInputSchema.safeParse(raw);
    if (!parsed.success) throw settingsFieldError(parsed.error);
    const settings = parsed.data;
    // REGIONAL-ID: a new revision must name the Malaysia advertiser and payer, and every location must be in Malaysia.
    const regionalIssues: U4bSettingsIssue[] = [
      ...(settings.advertiserIdentityId ? [] : [{ field: "advertiserIdentityId", reason: "REGIONAL_IDENTITY_REQUIRED" }]),
      ...(settings.payerIdentityId ? [] : [{ field: "payerIdentityId", reason: "REGIONAL_IDENTITY_REQUIRED" }]),
      ...settings.locations.flatMap((location, index) => u4bLocationInMalaysia(location) ? []
        : [{ field: `locations.${index}`, reason: "LOCATION_NOT_MALAYSIA" }]),
    ];
    if (regionalIssues.length) throw new U4bSettingsCheckError("U4B_SETTINGS_FIELD_INVALID", "FORM", regionalIssues);
    const accountBinding = await settingsStep("ACCOUNT",
      () => this.verifier.context({ adAccountId: settings.adAccountId, expectedCurrency: "MYR" }));
    if (accountBinding.adAccountId !== settings.adAccountId || accountBinding.actualCurrency !== "MYR"
      || accountBinding.expectedCurrency !== "MYR" || !/^[a-f0-9]{64}$/.test(accountBinding.evidenceSha256)) {
      throw new U4bSettingsCheckError("U4B_META_ACCOUNT_CURRENCY_MISMATCH", "ACCOUNT", [], "ACCOUNT_EVIDENCE_INVALID");
    }
    const assets: Array<{ step: string; kind: VerifiedAssetKind; asset: MetaAdAccountAsset }> = [
      { step: "PIXEL", kind: "PIXEL", asset: settings.pixel },
      ...settings.includedAudiences.map((asset, index) => ({ step: `AUDIENCE_INCLUDED_${index + 1}`, kind: "CUSTOM_AUDIENCE" as const, asset })),
      ...settings.excludedAudiences.map((asset, index) => ({ step: `AUDIENCE_EXCLUDED_${index + 1}`, kind: "CUSTOM_AUDIENCE" as const, asset })),
      { step: "CREATIVE_ZH", kind: "CREATIVE", asset: settings.creativeZh }, { step: "CREATIVE_EN", kind: "CREATIVE", asset: settings.creativeEn },
    ];
    const evidence: MetaAssetVerificationEvidence[] = [];
    for (const { step, ...item } of assets) {
      const value = await settingsStep(step, () => this.verifier.verify({ adAccountId: settings.adAccountId, ...item,
        forbiddenCopyTerms: settings.forbiddenCopyTerms,
        ...(item.kind === "CREATIVE" ? { expectedDestinationUrl: settings.destinationUrl, expectedCta: "LEARN_MORE" } : {}) }));
      if (value.kind !== item.kind || value.assetId !== item.asset.id || value.assetName !== item.asset.name
        || value.adAccountId !== settings.adAccountId || value.httpMethod !== "GET"
        || value.accountEvidenceSha256 !== accountBinding.evidenceSha256
        || !/^[a-f0-9]{64}$/.test(value.evidenceSha256)
        || (item.kind === "CREATIVE" && (!value.creative || value.creative.destinationUrl !== settings.destinationUrl
          || value.creative.cta !== "LEARN_MORE"))) {
        throw new U4bSettingsCheckError("U4B_META_ASSET_ACCOUNT_MISMATCH", step, [], "ASSET_EVIDENCE_INVALID");
      }
      evidence.push(value);
    }
    // PAGE-CHECK: a Creative whose page lacks ADVERTISE would make Meta reject the Ad (1885499); say so before saving.
    const pageCheck = await this.pageAdvertiseCheck([{ field: "creativeZh.id", creativeId: settings.creativeZh.id },
      { field: "creativeEn.id", creativeId: settings.creativeEn.id }]);
    if (pageCheck.state === "SCOPE_MISSING") {
      throw new U4bSettingsCheckError("U4B_TOKEN_PAGE_SCOPE_REQUIRED", "TOKEN_SCOPE",
        pageCheck.missingScopes.map(scope => ({ field: scope, reason: "SCOPE_NOT_GRANTED" })), "TOKEN_PAGE_SCOPE_MISSING",
        u4bTokenOwnerLabel(pageCheck.tokenId, pageCheck.tokenName));
    }
    if (pageCheck.state === "MISSING") {
      throw new U4bSettingsCheckError("U4B_PAGE_ADVERTISE_PERMISSION_REQUIRED", "PAGE_ADVERTISE",
        [{ field: pageCheck.field, reason: "PAGE_ADVERTISE_MISSING" }], "PAGE_ADVERTISE_MISSING", pageCheck.pageId);
    }
    const revision = await settingsStep("SAVE", () => this.withSettingsAdmission(async () => {
      const previous = await this.status(); const revision = (previous.currentRevision ?? 0) + 1;
      const savedAt = this.now().toISOString();
      const body = { contractVersion: "1.0.0" as const, revisionId: randomUUID(), revision, savedAt, settings, accountBinding,
        systemForbiddenCopyTerms: IMMUTABLE_FORBIDDEN_CLAIMS, assetEvidence: evidence };
      const record: AccountAdSettingsRevision = { ...body, settingsSha256: digest(body) };
      await immutableJson(join(this.root, "settings", "revisions", `${String(revision).padStart(8, "0")}.json`), record);
      await atomicJson(join(this.root, "settings", "active.json"), { version: 1, revision, revisionId: record.revisionId,
        settingsSha256: record.settingsSha256, updatedAt: savedAt });
      return record;
    }));
    return { revision, pageCheck };
  }

  /**
   * REGIONAL-ID: the Malaysia advertiser / payer pairs this ad account's Ad Sets already use (read-only GET).
   * Suggestions for the settings form only; nothing is saved or applied here.
   */
  async suggestRegionalIdentities(adAccountId: unknown): Promise<U4bRegionalIdentitySuggestion[]> {
    const parsed = META_ID.safeParse(adAccountId);
    if (!parsed.success) {
      throw new U4bSettingsCheckError("U4B_SETTINGS_FIELD_INVALID", "FORM", [{ field: "adAccountId", reason: "INVALID_STRING" }]);
    }
    const verifier = this.verifier;
    if (!verifier.regionalIdentitySuggestions) throw new U4bSettingsCheckError("U4B_IDENTITY_SUGGESTION_UNAVAILABLE", "IDENTITY_SUGGEST");
    return settingsStep("IDENTITY_SUGGEST", async () => {
      const suggestions = await verifier.regionalIdentitySuggestions!({ adAccountId: parsed.data });
      if (!suggestions.length) throw new U4bSettingsCheckError("U4B_IDENTITY_SUGGESTION_NONE", "IDENTITY_SUGGEST", [], "NO_MALAYSIA_IDENTITY_FOUND");
      return suggestions;
    });
  }

  async currentSettings(): Promise<AccountAdSettingsRevision> {
    const active = await readJson<{ revision: number; revisionId: string; settingsSha256: string }>(join(this.root, "settings", "active.json"));
    const record = await readJson<AccountAdSettingsRevision>(join(this.root, "settings", "revisions", `${String(active.revision).padStart(8, "0")}.json`));
    const { settingsSha256, ...body } = record;
    if (record.revisionId !== active.revisionId || settingsSha256 !== active.settingsSha256 || digest(body) !== settingsSha256) fail("U4B_SETTINGS_INTEGRITY_FAILED");
    AccountAdSettingsInputSchema.parse(record.settings);
    if (record.accountBinding.adAccountId !== record.settings.adAccountId || record.accountBinding.actualCurrency !== "MYR"
      || !/^[a-f0-9]{64}$/.test(record.accountBinding.evidenceSha256)) fail("U4B_SETTINGS_INTEGRITY_FAILED");
    return record;
  }

  async draftSets(): Promise<U4bDraftSet[]> {
    const root = join(this.root, "drafts"); await directory(root); const result: U4bDraftSet[] = [];
    for (const task of await readdir(root)) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(task)) continue;
      const taskRoot = join(root, task); const status = await lstat(taskRoot);
      if (!status.isDirectory() || status.isSymbolicLink()) fail("U4B_PRIVATE_DIRECTORY_INVALID");
      for (const name of await readdir(taskRoot)) {
        if (!/^[a-f0-9]{64}\.set\.json$/.test(name)) continue;
        result.push(await readJson<U4bDraftSet>(join(taskRoot, name)));
      }
    }
    return result.sort((left, right) => right.createdAt.localeCompare(left.createdAt));
  }

  async draftSet(draftSetId: string): Promise<U4bDraftSet> {
    safeSegment(draftSetId);
    const match = (await this.draftSets()).find(value => value.draftSetId === draftSetId);
    if (!match) fail("U4B_DRAFT_SET_NOT_FOUND");
    return match;
  }

  /**
   * Approves the bilingual draft set and freezes the exact request template of each of its six writes.
   * The version-1 approval record keeps its exact format; the templates go to a separate additive
   * record. An earlier approval that has no template record cannot execute until it is approved again,
   * which only adds the template record and never rewrites the existing approval file.
   * Templates are never accepted from the caller: they are rebuilt here from the immutable draft
   * set and its original approved plan, before any file is written.
   * The approval exists only once its digest is anchored in the database Owner approval record (written
   * last, insert-only); an existing anchor is never replaced, so re-approval can only re-confirm it.
   */
  async approveDraftSet(draftSetId: string, approvedBy: string, confirmation: string) {
    safeSegment(approvedBy);
    if (confirmation !== `APPROVE BILINGUAL PAUSED DRAFTS ${draftSetId}`) fail("U4B_DRAFT_APPROVAL_CONFIRMATION_REQUIRED");
    const set = await this.draftSet(draftSetId); const approvedAt = this.now().toISOString();
    // FIX7: a draft made before FIX7 carries the rejected budget-sharing flag; it must be regenerated, never approved.
    if (set.drafts.some(draft => draft.campaign.isAdSetBudgetSharingEnabled !== false)) fail("U4B_DRAFT_REGENERATE_REQUIRED_FIX7");
    // CBO-BID: a draft made before CBO-BID has no explicit Campaign bid strategy; it must be regenerated, never approved.
    if (set.drafts.some(draft => draft.campaign.bidStrategy !== "LOWEST_COST_WITHOUT_CAP")) fail("U4B_DRAFT_REGENERATE_REQUIRED_CBO_BID");
    // REGIONAL-ID: a draft made before REGIONAL-ID has no Malaysia advertiser / payer; it must be regenerated, never approved.
    if (set.drafts.some(draft => !u4bDraftHasRegionalIdentity(draft))) fail("U4B_DRAFT_REGENERATE_REQUIRED_REGIONAL_ID");
    const requestAuthorizations = await this.authoritativeAuthorizations(set);
    if (!this.approvalAnchors) fail("U4B_APPROVAL_ANCHOR_UNAVAILABLE");
    const existingAnchor = await this.approvalAnchors.read(set);
    if (existingAnchor && (existingAnchor.draftSetSha256 !== digest(set)
      || existingAnchor.requestAuthorizationsSha256 !== digest(requestAuthorizations))) fail("U4B_DRAFT_APPROVAL_ANCHOR_MISMATCH");
    let approval = await this.draftApproval(draftSetId);
    if (!approval) {
      const body = { version: 1 as const, draftSetId, taskId: set.taskId, settingRevision: set.settingRevision,
        settingsSha256: set.settingsSha256, workspaceId: set.accountBinding.workspaceId,
        connectionId: set.accountBinding.connectionId, adAccountId: set.accountBinding.adAccountId,
        draftSetSha256: digest(set), approvedBy, approvedAt, state: "APPROVED" as const };
      await immutableJson(join(this.root, "draft-approvals", `${draftSetId}.json`), { ...body, recordSha256: digest(body) });
      approval = await this.draftApproval(draftSetId);
    }
    this.assertApprovalBinding(set, approval);
    const existingRecord = await this.requestAuthorizationRecord(draftSetId);
    if (existingRecord) {
      // A record already on disk is kept only if it is exactly the authoritative one; it is never rewritten.
      if (existingRecord.draftSetId !== draftSetId || existingRecord.draftSetSha256 !== digest(set)
        || existingRecord.approvalRecordSha256 !== approval!.recordSha256
        || canonicalJson(existingRecord.requestAuthorizations) !== canonicalJson(requestAuthorizations)) {
        fail("U4B_REQUEST_AUTHORIZATION_NOT_AUTHORITATIVE");
      }
    } else {
      const record = { version: 1 as const, draftSetId, draftSetSha256: digest(set), approvalRecordSha256: approval!.recordSha256,
        requestAuthorizations, recordedBy: approvedBy, recordedAt: approvedAt };
      await immutableJson(join(this.root, "draft-request-authorizations", `${draftSetId}.json`), { ...record, recordSha256: digest(record) });
    }
    if (!existingAnchor) {
      await this.approvalAnchors.record(set, { version: 1, draftSetId, draftSetSha256: digest(set),
        requestAuthorizationsSha256: digest(requestAuthorizations), approvedBy, approvedAt });
    }
    return { ...approval!, requestAuthorizations };
  }

  async draftApproval(draftSetId: string): Promise<U4bDraftApproval | null> {
    try {
      const value = await readJson<Record<string, unknown>>(join(this.root, "draft-approvals", `${safeSegment(draftSetId)}.json`));
      const { recordSha256, ...body } = value;
      const requiredStrings = [body.draftSetId, body.taskId, body.settingsSha256, body.workspaceId, body.connectionId,
        body.adAccountId, body.draftSetSha256, body.approvedBy, body.approvedAt];
      if (body.version !== 1 || body.state !== "APPROVED" || typeof body.settingRevision !== "number"
        || Object.keys(value).length !== 13 || requiredStrings.some(item => typeof item !== "string" || !item)
        || typeof recordSha256 !== "string" || !/^[a-f0-9]{64}$/.test(recordSha256)
        || !/^[a-f0-9]{64}$/.test(String(body.settingsSha256)) || !/^[a-f0-9]{64}$/.test(String(body.draftSetSha256))
        || digest(body) !== recordSha256) fail("U4B_DRAFT_APPROVAL_INVALID");
      return value as U4bDraftApproval;
    } catch (error) {
      if (error instanceof U4bMvpError && error.code === "U4B_RECORD_MISSING") return null;
      throw error;
    }
  }

  async requestAuthorizationRecord(draftSetId: string): Promise<U4bRequestAuthorizationRecord | null> {
    try {
      const value = await readJson<Record<string, unknown>>(join(this.root, "draft-request-authorizations", `${safeSegment(draftSetId)}.json`));
      const { recordSha256, ...body } = value;
      if (body.version !== 1 || Object.keys(value).length !== 8 || typeof body.draftSetId !== "string"
        || !/^[a-f0-9]{64}$/.test(String(body.draftSetSha256)) || !/^[a-f0-9]{64}$/.test(String(body.approvalRecordSha256))
        || !Array.isArray(body.requestAuthorizations) || body.requestAuthorizations.length !== 6
        || typeof body.recordedBy !== "string" || typeof body.recordedAt !== "string"
        || typeof recordSha256 !== "string" || digest(body) !== recordSha256) fail("U4B_REQUEST_AUTHORIZATION_INVALID");
      return value as U4bRequestAuthorizationRecord;
    } catch (error) {
      if (error instanceof U4bMvpError && error.code === "U4B_RECORD_MISSING") return null;
      throw error;
    }
  }

  assertApprovalBinding(set: U4bDraftSet, approval: U4bDraftApproval | null): void {
    if (!approval || approval.draftSetId !== set.draftSetId || approval.taskId !== set.taskId
      || approval.settingRevision !== set.settingRevision || approval.settingsSha256 !== set.settingsSha256
      || approval.workspaceId !== set.accountBinding.workspaceId || approval.connectionId !== set.accountBinding.connectionId
      || approval.adAccountId !== set.accountBinding.adAccountId || approval.draftSetSha256 !== digest(set)) {
      fail("U4B_DRAFT_APPROVAL_BINDING_MISMATCH");
    }
  }

  /**
   * The six frozen authorizations must exist, bind to this exact set and approval, and equal byte-for-byte
   * the six rebuilt from the immutable draft set and its original approved plan. A record whose templates
   * and digests were all re-sealed still differs from that rebuild, so it can never authorize itself.
   * Returns the rebuilt authorizations, which are the only ones admission uses.
   */
  async assertRequestAuthorizations(set: U4bDraftSet, approval: U4bDraftApproval,
    record: U4bRequestAuthorizationRecord | null): Promise<U4bRequestAuthorization[]> {
    // Database trust root first: the draft set itself must be the one the Owner approved.
    const authoritative = await this.authoritativeAuthorizations(set);
    await this.assertApprovalAnchor(set, authoritative);
    if (!record) fail("U4B_REQUEST_AUTHORIZATION_MISSING");
    if (record.draftSetId !== set.draftSetId || record.draftSetSha256 !== digest(set)
      || record.approvalRecordSha256 !== approval.recordSha256) fail("U4B_REQUEST_AUTHORIZATION_BINDING_MISMATCH");
    if (canonicalJson(authoritative) !== canonicalJson(record.requestAuthorizations)) fail("U4B_REQUEST_AUTHORIZATION_NOT_AUTHORITATIVE");
    return authoritative;
  }

  async revalidateDraft(input: { set: U4bDraftSet; draft: U4bDraft; currentControlMaximumDailyMinorUnits: number }) {
    const revision = await this.currentSettings();
    if (revision.revision !== input.set.settingRevision || revision.settingsSha256 !== input.set.settingsSha256
      || canonicalJson(revision.accountBinding) !== canonicalJson(input.set.accountBinding)
      || input.draft.settingsSha256 !== input.set.settingsSha256
      || canonicalJson(input.draft.accountBinding) !== canonicalJson(input.set.accountBinding)) {
      fail("U4B_CURRENT_SETTINGS_OR_ACCOUNT_DRIFT");
    }
    const currentContext = await this.verifier.context({ adAccountId: revision.settings.adAccountId, expectedCurrency: "MYR" });
    const stableContext = (value: U4bAccountBindingEvidence) => ({ workspaceId: value.workspaceId, companyId: value.companyId,
      activeVersionId: value.activeVersionId, connectionId: value.connectionId, adAccountId: value.adAccountId,
      graphApiVersion: value.graphApiVersion, expectedCurrency: value.expectedCurrency, actualCurrency: value.actualCurrency,
      httpMethod: value.httpMethod, evidenceSha256: value.evidenceSha256 });
    if (canonicalJson(stableContext(currentContext)) !== canonicalJson(stableContext(revision.accountBinding))) {
      fail("U4B_CURRENT_ACCOUNT_BINDING_DRIFT");
    }
    const limit = Math.min(revision.settings.accountHardCapMyr * 100,
      exactBudget(input.currentControlMaximumDailyMinorUnits, "U4B_CONTROL_BUDGET_INVALID"),
      input.draft.budgetLimitsMinorUnits.approvedRun);
    if (input.draft.effectiveDailyBudgetMinorUnits > limit) fail("U4B_BUDGET_THREE_GATE_EXCEEDED");
    const assets: Array<{ kind: VerifiedAssetKind; asset: MetaAdAccountAsset }> = [
      { kind: "PIXEL", asset: revision.settings.pixel },
      ...revision.settings.includedAudiences.map(asset => ({ kind: "CUSTOM_AUDIENCE" as const, asset })),
      ...revision.settings.excludedAudiences.map(asset => ({ kind: "CUSTOM_AUDIENCE" as const, asset })),
      { kind: "CREATIVE", asset: input.draft.language === "zh" ? revision.settings.creativeZh : revision.settings.creativeEn },
    ];
    for (const item of assets) {
      const evidence = await this.verifier.verify({ adAccountId: revision.settings.adAccountId, ...item,
        forbiddenCopyTerms: revision.settings.forbiddenCopyTerms,
        ...(item.kind === "CREATIVE" ? { expectedDestinationUrl: input.draft.destinationUrl, expectedCta: "LEARN_MORE" } : {}) });
      if (evidence.accountEvidenceSha256 !== currentContext.evidenceSha256
        || evidence.assetId !== item.asset.id || evidence.assetName !== item.asset.name
        || (item.kind === "CREATIVE" && canonicalJson(evidence.creative) !== canonicalJson(input.draft.ad.creativeEvidence))) {
        fail("U4B_META_ASSET_OWNERSHIP_DRIFT");
      }
    }
    return revision;
  }

  private async executionDraft(request: MetaExecutionRequest): Promise<{ set: U4bDraftSet; draft: U4bDraft; authorizations: U4bRequestAuthorization[] }> {
    const match = /^([a-f0-9]{64}):(CAMPAIGN_CREATE|ADSET_CREATE|AD_CREATE)$/.exec(request.executionAuthorization.idempotencyKey);
    // Student Meta Write is U4B_ONLY: a non-U4b request is never "not applicable"; it is rejected.
    if (!match) fail("OWNER_META_U4B_LEGACY_PROPOSAL_PROHIBITED");
    // The idempotency suffix is part of the authorization: it must name this request's own action.
    if (match[2] !== request.action || request.executionAuthorization.action !== request.action) fail("U4B_EXECUTION_ACTION_SUFFIX_MISMATCH");
    return this.draftForKey(match[1]!);
  }

  /** The approved, database-anchored draft whose draft-level idempotency key is `key`. */
  private async draftForKey(key: string): Promise<{ set: U4bDraftSet; draft: U4bDraft; authorizations: U4bRequestAuthorization[] }> {
    if (!/^[a-f0-9]{64}$/.test(key)) fail("U4B_EXECUTION_BINDING_REQUIRED");
    let found: { set: U4bDraftSet; draft: U4bDraft } | null = null;
    for (const set of await this.draftSets()) {
      const draft = set.drafts.find(value => value.idempotencyKey === key);
      if (!draft) continue;
      if (found) fail("U4B_EXECUTION_DRAFT_AMBIGUOUS");
      found = { set, draft };
    }
    if (!found) fail("U4B_EXECUTION_DRAFT_NOT_FOUND");
    const approval = await this.draftApproval(found.set.draftSetId);
    this.assertApprovalBinding(found.set, approval);
    const authorizations = await this.assertRequestAuthorizations(found.set, approval!,
      await this.requestAuthorizationRecord(found.set.draftSetId));
    return { ...found, authorizations };
  }

  /**
   * The verified objects of one language chain, read only from the database execution anchors.
   * Every anchor must carry its own `<key>:<action>`, the current draft approval anchor, and a parent
   * chain made of the same language's anchored objects; an object ID may appear only once in the set.
   */
  async verifiedExecutionAnchors(draftIdempotencyKey: string): Promise<Partial<Record<U4bRequestAction, U4bExecutionAnchorView>>> {
    if (!this.executionAnchors) fail("U4B_EXECUTION_ANCHOR_STORE_UNAVAILABLE");
    const found = await this.draftForKey(draftIdempotencyKey);
    const approvalAnchor = await this.assertApprovalAnchor(found.set, found.authorizations);
    const all = await this.executionAnchors.read(found.set);
    const ids = Object.values(all).map(value => value.metaObjectId);
    if (new Set(ids).size !== ids.length) fail("U4B_EXECUTION_ANCHOR_OBJECT_REUSED");
    const chain: Partial<Record<U4bRequestAction, U4bExecutionAnchor>> = {};
    for (const action of U4B_REQUEST_ACTIONS) {
      const anchor = all[`${found.draft.language}:${action}`];
      if (!anchor) continue;
      if (anchor.draftSetId !== found.set.draftSetId || anchor.language !== found.draft.language || anchor.action !== action
        || anchor.idempotencyKey !== `${draftIdempotencyKey}:${action}` || anchor.approvalAnchorSha256 !== digest(approvalAnchor)) {
        fail("U4B_EXECUTION_ANCHOR_MISMATCH");
      }
      chain[action] = anchor;
    }
    const campaign = chain.CAMPAIGN_CREATE, adSet = chain.ADSET_CREATE, ad = chain.AD_CREATE;
    if (campaign && (campaign.parentObjectIds.campaignId !== null || campaign.parentObjectIds.adSetId !== null)) fail("U4B_EXECUTION_ANCHOR_CHAIN_BROKEN");
    if (adSet && (!campaign || adSet.parentObjectIds.campaignId !== campaign.metaObjectId || adSet.parentObjectIds.adSetId !== null)) {
      fail("U4B_EXECUTION_ANCHOR_CHAIN_BROKEN");
    }
    if (ad && (!campaign || !adSet || ad.parentObjectIds.campaignId !== campaign.metaObjectId
      || ad.parentObjectIds.adSetId !== adSet.metaObjectId)) fail("U4B_EXECUTION_ANCHOR_CHAIN_BROKEN");
    return Object.fromEntries(Object.entries(chain).map(([action, value]) => [action, { proposalId: value.proposalId,
      requestSha256: value.requestSha256, idempotencyKey: value.idempotencyKey, metaObjectId: value.metaObjectId }]));
  }

  /**
   * Records, insert-only in the database, the actual Meta object of one verified U4b write together with its
   * language, action and the draft approval anchor. Its parents must already be this language's anchored objects.
   */
  async recordVerifiedExecution(request: MetaExecutionRequest,
    evidence: { proposalId: string; requestSha256: string; metaObjectId: string | null }): Promise<void> {
    if (!this.executionAnchors) fail("U4B_EXECUTION_ANCHOR_STORE_UNAVAILABLE");
    const found = await this.executionDraft(request);
    const approvalAnchor = await this.assertApprovalAnchor(found.set, found.authorizations);
    const metaObjectId = evidence.metaObjectId;
    if (metaObjectId === null || !/^\d{1,40}$/.test(metaObjectId)) fail("U4B_EXECUTION_OBJECT_ID_INVALID");
    if (!/^[a-f0-9-]{36}$/.test(evidence.proposalId) || !/^[a-f0-9]{64}$/.test(evidence.requestSha256)) fail("U4B_EXECUTION_EVIDENCE_INVALID");
    const chain = await this.verifiedExecutionAnchors(found.draft.idempotencyKey);
    const parents = { campaignId: request.parentObjectIds.campaignId ?? null, adSetId: request.parentObjectIds.adSetId ?? null };
    const expectedParents = request.action === "CAMPAIGN_CREATE" ? { campaignId: null, adSetId: null }
      : request.action === "ADSET_CREATE" ? { campaignId: chain.CAMPAIGN_CREATE?.metaObjectId ?? null, adSetId: null }
        : { campaignId: chain.CAMPAIGN_CREATE?.metaObjectId ?? null, adSetId: chain.ADSET_CREATE?.metaObjectId ?? null };
    if ((request.action !== "CAMPAIGN_CREATE" && expectedParents.campaignId === null)
      || (request.action === "AD_CREATE" && expectedParents.adSetId === null)
      || canonicalJson(parents) !== canonicalJson(expectedParents)) fail("U4B_EXECUTION_PARENT_NOT_ANCHORED");
    await this.executionAnchors.record(found.set, { version: 1, draftSetId: found.set.draftSetId, language: found.draft.language,
      action: request.action as U4bRequestAction, idempotencyKey: request.executionAuthorization.idempotencyKey,
      proposalId: evidence.proposalId, requestSha256: evidence.requestSha256, metaObjectId, parentObjectIds: parents,
      approvalAnchorSha256: digest(approvalAnchor), verifiedAt: this.now().toISOString() });
  }

  /**
   * Exact admission for a U4b request: the request must be byte-for-byte the configuration frozen
   * for its own {draftSetId, language, action} at draft approval, with parents taken only from the
   * verified lineage of that same language chain. Comparing a prefix, budget, account or URL is not enough.
   */
  async assertApprovedRequestExact(request: MetaExecutionRequest): Promise<{ set: U4bDraftSet; draft: U4bDraft }> {
    const found = await this.executionDraft(request);
    const entries = found.authorizations.filter(entry => entry.idempotencyKey === request.executionAuthorization.idempotencyKey);
    if (entries.length !== 1) fail("U4B_REQUEST_AUTHORIZATION_NOT_FOUND");
    const entry = entries[0]!;
    if (entry.draftSetId !== found.set.draftSetId || entry.language !== found.draft.language || entry.action !== request.action) {
      fail("U4B_REQUEST_AUTHORIZATION_MISMATCH");
    }
    let parents: { campaignId: string | null; adSetId: string | null } = { campaignId: null, adSetId: null };
    if (request.action !== "CAMPAIGN_CREATE") {
      if (!this.lineageResolver) fail("U4B_LINEAGE_RESOLVER_UNAVAILABLE");
      const lineage = await this.lineageResolver(found.draft.taskId, found.draft.adsOutputId, found.draft.idempotencyKey);
      parents = { campaignId: lineage.campaignId, adSetId: request.action === "AD_CREATE" ? lineage.adSetId : null };
    }
    const expected = instantiateU4bTemplate(entry.template, parents);
    const expectedDigest = computeMetaExecutionConfigurationDigest(expected);
    if (request.configurationDigestSha256 !== expectedDigest
      || request.executionAuthorization.configurationDigestSha256 !== expectedDigest
      || computeMetaExecutionConfigurationDigest(request) !== expectedDigest
      || canonicalJson(request.parentObjectIds) !== canonicalJson(expected.parentObjectIds)) {
      fail("U4B_REQUEST_TEMPLATE_MISMATCH");
    }
    return { set: found.set, draft: found.draft };
  }

  private assertExecutionBinding(request: MetaExecutionRequest, draft: U4bDraft): void {
    if (request.taskId !== draft.taskId || request.adsOutput.id !== draft.adsOutputId
      || request.connection.connectionId !== draft.accountBinding.connectionId
      || request.connection.adAccountId !== draft.accountBinding.adAccountId
      || request.connection.graphVersion !== draft.accountBinding.graphApiVersion
      || request.destination !== draft.destinationUrl || request.cta !== "LEARN_MORE"
      || (request.budgetBoundary?.currency ?? "MYR") !== "MYR") fail("U4B_EXECUTION_BINDING_DRIFT");
    const budget = request.action === "CAMPAIGN_CREATE" ? Number(request.payload.daily_budget ?? Number.NaN) : 0;
    if (request.action === "CAMPAIGN_CREATE" && budget !== draft.effectiveDailyBudgetMinorUnits) fail("U4B_EXECUTION_BUDGET_DRIFT");
    if (request.action === "ADSET_CREATE" && (Object.hasOwn(request.payload, "daily_budget")
      || Object.hasOwn(request.payload, "lifetime_budget"))) fail("U4B_CBO_ADSET_BUDGET_PROHIBITED");
    if (request.action === "AD_CREATE" && request.parentObjectIds.creativeId !== draft.ad.existingCreativeId) {
      fail("U4B_CREATIVE_BINDING_DRIFT");
    }
    // REGIONAL-ID: the Ad Set carries exactly the draft's Malaysia advertiser / payer.
    if (request.action === "ADSET_CREATE" && (!draft.adSet.regionalRegulation
      || canonicalJson(request.payload.regional_regulated_categories ?? null) !== canonicalJson(draft.adSet.regionalRegulation.categories)
      || canonicalJson(request.payload.regional_regulation_identities ?? null) !== canonicalJson(draft.adSet.regionalRegulation.identities))) {
      fail("U4B_REGIONAL_IDENTITY_DRIFT");
    }
  }

  private async assertCurrentSettingsAtPostBoundary(input: {
    set: U4bDraftSet; draft: U4bDraft; currentControlMaximumDailyMinorUnits: number;
  }): Promise<void> {
    const revision = await this.currentSettings();
    if (revision.revision !== input.set.settingRevision || revision.settingsSha256 !== input.set.settingsSha256
      || canonicalJson(revision.accountBinding) !== canonicalJson(input.set.accountBinding)
      || input.draft.settingsSha256 !== input.set.settingsSha256
      || canonicalJson(input.draft.accountBinding) !== canonicalJson(input.set.accountBinding)) {
      fail("U4B_CURRENT_SETTINGS_OR_ACCOUNT_DRIFT");
    }
    const limit = Math.min(revision.settings.accountHardCapMyr * 100,
      exactBudget(input.currentControlMaximumDailyMinorUnits, "U4B_CONTROL_BUDGET_INVALID"),
      input.draft.budgetLimitsMinorUnits.approvedRun);
    if (input.draft.effectiveDailyBudgetMinorUnits > limit) fail("U4B_BUDGET_THREE_GATE_EXCEEDED");
  }

  async acquireFinalPostAdmission(request: MetaExecutionRequest,
    currentControlMaximumDailyMinorUnits: number): Promise<() => void> {
    const release = await this.acquireSettingsAdmission();
    try {
      const found = await this.assertApprovedRequestExact(request);
      await this.assertCurrentSettingsAtPostBoundary({ ...found, currentControlMaximumDailyMinorUnits });
      this.assertExecutionBinding(request, found.draft);
      return release;
    } catch (error) {
      release();
      throw error;
    }
  }

  async revalidateBeforePost(request: MetaExecutionRequest, currentControlMaximumDailyMinorUnits: number) {
    const found = await this.assertApprovedRequestExact(request);
    await this.revalidateDraft({ ...found, currentControlMaximumDailyMinorUnits });
    this.assertExecutionBinding(request, found.draft);
  }

  async generateDrafts(input: {
    taskId: string; adsOutputId: string; adsPlanApprovalId: string; package: AdsSetupPackagePayloadV1;
    controlMaximumDailyMinorUnits: number; approvedRunMaximumDailyMinorUnits: number;
    startAt: string; endAt: string;
  }): Promise<U4bDraftSet> {
    for (const value of [input.taskId, input.adsOutputId, input.adsPlanApprovalId]) safeSegment(value);
    const adsPackage = AdsSetupPackagePayloadV1Schema.parse(input.package);
    if (adsPackage.launchPreparation.readiness !== "READY_FOR_HUMAN_REVIEW"
      || adsPackage.launchPreparation.checklist.some(item => item.status === "BLOCKED")
      || adsPackage.approvalGate.status !== "REQUIRED") fail("U4B_APPROVED_PACKAGE_NOT_READY");
    const revision = await this.currentSettings(); const settings = revision.settings;
    // REGIONAL-ID: a revision saved before REGIONAL-ID has no advertiser / payer; save a new revision first.
    const advertiserIdentityId = settings.advertiserIdentityId, payerIdentityId = settings.payerIdentityId;
    if (!advertiserIdentityId || !payerIdentityId) fail("U4B_SETTINGS_REGIONAL_IDENTITY_REQUIRED");
    if (!settings.locations.every(u4bLocationInMalaysia)) fail("U4B_LOCATION_NOT_MALAYSIA");
    const limits = { account: settings.accountHardCapMyr * 100,
      control: exactBudget(input.controlMaximumDailyMinorUnits, "U4B_CONTROL_BUDGET_INVALID"),
      approvedRun: exactBudget(input.approvedRunMaximumDailyMinorUnits, "U4B_RUN_BUDGET_INVALID") };
    const requested = settings.formalDailyBudgetMyr * 100;
    const effective = Math.min(requested, limits.account, limits.control, limits.approvedRun);
    if (effective !== requested) fail("U4B_BUDGET_THREE_GATE_EXCEEDED");
    const packageDigestSha256 = digest(adsPackage); const locationLabel = settings.locations.map(value => value.label).join("+");
    const createdAt = this.now().toISOString();
    const startAt = ISO.parse(input.startAt), endAt = ISO.parse(input.endAt);
    if (Date.parse(startAt) <= this.now().getTime() || Date.parse(endAt) <= Date.parse(startAt)) fail("U4B_SCHEDULE_INVALID");
    const make = (language: U4bLanguage, creativeId: string): U4bDraft => {
      const creativeEvidence = revision.assetEvidence.find(item => item.kind === "CREATIVE" && item.assetId === creativeId)?.creative;
      if (!creativeEvidence || creativeEvidence.destinationUrl !== settings.destinationUrl || creativeEvidence.cta !== "LEARN_MORE") {
        fail("U4B_CREATIVE_DESTINATION_CTA_MISMATCH");
      }
      const idempotencyKey = digest({ taskId: input.taskId, language, conversionLocation: settings.conversionLocation,
        settingRevision: revision.revision });
      const campaignName = naming(settings.namingTemplate, language, locationLabel, "Campaign");
      const adSetName = naming(settings.namingTemplate, language, locationLabel, "AdSet");
      const adName = naming(settings.namingTemplate, language, locationLabel, "Ad");
      return { contractVersion: "1.0.0", draftId: randomUUID(), taskId: input.taskId, adsOutputId: input.adsOutputId,
        adsPlanApprovalId: input.adsPlanApprovalId, language, conversionLocation: "WEBSITE_PIXEL_LEAD",
        settingRevision: revision.revision, settingsSha256: revision.settingsSha256,
        accountBinding: structuredClone(revision.accountBinding), idempotencyKey, createdAt, effectiveDailyBudgetMinorUnits: effective,
        budgetLimitsMinorUnits: limits, packageDigestSha256, destinationUrl: settings.destinationUrl, schedule: { startAt, endAt },
        campaign: { name: campaignName, objective: "OUTCOME_LEADS", status: "PAUSED", dailyBudgetMinorUnits: effective,
          specialAdCategories: [], isAdSetBudgetSharingEnabled: false, bidStrategy: "LOWEST_COST_WITHOUT_CAP" },
        adSet: { name: adSetName, status: "PAUSED", optimizationGoal: "OFFSITE_CONVERSIONS",
          billingEvent: "IMPRESSIONS", bidStrategy: "LOWEST_COST_WITHOUT_CAP",
          promotedObject: { pixel_id: settings.pixel.id, custom_event_type: "LEAD" },
          targeting: { custom_locations: settings.locations.map(location => ({ latitude: location.latitude, longitude: location.longitude,
              radius: location.radiusKm, distance_unit: "kilometer" as const })), age_min: settings.ageMin, age_max: settings.ageMax,
            genders: genderTargeting(settings.genders[0]!), custom_audiences: settings.includedAudiences.map(asset => ({ id: asset.id })),
            excluded_custom_audiences: settings.excludedAudiences.map(asset => ({ id: asset.id })),
            publisher_platforms: ["facebook", "instagram"], facebook_positions: ["feed"], instagram_positions: ["stream"],
            device_platforms: ["mobile", "desktop"], targeting_automation: { advantage_audience: 0 } }, campaignBudgetInherited: true,
          regionalRegulation: { categories: ["MALAYSIA_UNIVERSAL", "VOLUNTARY_VERIFICATION"],
            identities: { universal_beneficiary: advertiserIdentityId, universal_payer: payerIdentityId } } },
        ad: { name: adName, status: "PAUSED", existingCreativeId: creativeId, creativeEvidence: structuredClone(creativeEvidence) },
        immutableSafety: { pausedOnly: true, externalWriteRequiresPerObjectOwnerApproval: true, automaticRetryAllowed: false,
          emergencyOffRequired: true, mediaUploadAllowed: false, creativeCreateAllowed: false,
          immutableForbiddenCopyTerms: IMMUTABLE_FORBIDDEN_CLAIMS } };
    };
    const drafts: [U4bDraft, U4bDraft] = [make("zh", settings.creativeZh.id), make("en", settings.creativeEn.id)];
    const existingPath = join(this.root, "drafts", safeSegment(input.taskId), `${drafts[0].idempotencyKey}.set.json`);
    try {
      const existing = await readJson<U4bDraftSet>(existingPath);
      const comparable = (value: U4bDraftSet) => ({ taskId: value.taskId, adsOutputId: value.adsOutputId,
        adsPlanApprovalId: value.adsPlanApprovalId, settingRevision: value.settingRevision,
        settingsSha256: value.settingsSha256, accountBinding: value.accountBinding,
        drafts: value.drafts.map(draft => ({ ...draft, draftId: null, createdAt: null })) });
      const candidate: U4bDraftSet = { contractVersion: "1.0.0", draftSetId: randomUUID(), taskId: input.taskId,
        adsOutputId: input.adsOutputId, adsPlanApprovalId: input.adsPlanApprovalId, settingRevision: revision.revision,
        settingsSha256: revision.settingsSha256, accountBinding: structuredClone(revision.accountBinding),
        createdAt, drafts, externalWriteCount: 6, state: "OWNER_REVIEW_REQUIRED" };
      if (canonicalJson(comparable(existing)) !== canonicalJson(comparable(candidate))) fail("U4B_IDEMPOTENCY_DRIFT");
      return existing;
    } catch (error) {
      if (!(error instanceof U4bMvpError && error.code === "U4B_RECORD_MISSING")) throw error;
    }
    const set: U4bDraftSet = { contractVersion: "1.0.0", draftSetId: randomUUID(), taskId: input.taskId,
      adsOutputId: input.adsOutputId, adsPlanApprovalId: input.adsPlanApprovalId, settingRevision: revision.revision,
      settingsSha256: revision.settingsSha256, accountBinding: structuredClone(revision.accountBinding),
      createdAt, drafts, externalWriteCount: 6, state: "OWNER_REVIEW_REQUIRED" };
    await immutableJson(existingPath, set); return set;
  }
}

export function containsForbiddenClaim(value: unknown, accountTerms: readonly string[]): boolean {
  const text = canonicalJson(value).normalize("NFKC").toLocaleLowerCase("en");
  const compact = text.replace(/[\s\p{P}\p{S}_]+/gu, "");
  const termHit = [...IMMUTABLE_FORBIDDEN_CLAIMS, ...accountTerms].some(term =>
    compact.includes(term.normalize("NFKC").toLocaleLowerCase("en").replace(/[\s\p{P}\p{S}_]+/gu, "")));
  if (termHit) return true;
  return /保证.{0,12}(?:月入|日入|每天赚|每日赚|收入|赚钱|盈利|获利)/u.test(compact)
    || /(?:每天|每日|一天|月入|日赚).{0,8}(?:赚|收入|盈利|获利).{0,12}(?:rm|myr|令吉|马币|元|\d|[一二三四五六七八九十百千万])/u.test(compact)
    || /earn(?:rm|myr|usd|\$)?\d+(?:\.\d+)?(?:everyday|daily|perday)/u.test(compact)
    || /guarantee(?:d)?(?:income|profit|earnings?)/u.test(compact);
}

export async function initializeU4bIsolated(manager: U4bMvpManager): Promise<{
  manager: U4bMvpManager | null; diagnostic: null | { state: "UNAVAILABLE"; code: string };
}> {
  try { await manager.initialize(); return { manager, diagnostic: null }; }
  catch (error) {
    const code = error instanceof U4bMvpError ? error.code : "U4B_INITIALIZATION_FAILED";
    return { manager: null, diagnostic: { state: "UNAVAILABLE", code } };
  }
}

export const U4B_PRIVATE_FORMAT_VERSION = 1 as const;
export const U4B_SCHEMA_MIGRATIONS_ADDED = 0 as const;
