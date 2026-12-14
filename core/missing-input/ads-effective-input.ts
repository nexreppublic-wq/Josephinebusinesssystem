import { createHash } from "node:crypto";

import { z } from "zod";

import { JsonValueSchema, TimestampSchema, UuidSchema, type JsonValue } from "../../schemas/common/v1/common.schema.js";
import { canonicalizeJson } from "../../schemas/company-brain/portable/v1/canonical-json.js";
import type { AgentRuntimeContextV1 } from "../context-builder/context.schema.js";
import {
  AdsAuthorizedHumanResolutionsV1Schema,
  AdsHumanInputFieldSchema,
  isDefinitiveAdsHumanFieldConflict,
  type AdsAuthorizedHumanResolutionsV1,
  type AdsHumanInputField,
} from "./ads-human-input-authority.js";

const DigestSchema = z.string().regex(/^[0-9a-f]{64}$/);
const SUPERSEDED_BY_HUMAN = "SUPERSEDED_BY_AUTHORIZED_HUMAN_RESOLUTION";

export const AdsHistoricalEvidenceReferenceV1Schema = z.object({
  field: AdsHumanInputFieldSchema,
  sourceOutputId: UuidSchema,
  outputType: z.string().min(1),
  sourcePath: z.string().min(1),
  classification: z.enum(["OLDER_PENDING_OR_MISSING", "CONFIRMED_CONTRADICTION"]),
  evidenceDigestSha256: DigestSchema,
  superseded: z.boolean(),
}).strict();

const AdsEffectiveFieldV1Schema = z.object({
  field: AdsHumanInputFieldSchema,
  effectiveValue: JsonValueSchema.nullable(),
  deterministicStatus: z.enum(["RESOLVED_BY_HUMAN", "CONFLICT", "MISSING", "OUT_OF_SCOPE"]),
  source: z.object({
    kind: z.enum(["TASK_LEVEL_AUTHORIZED_HUMAN_RESOLUTION", "ORIGINAL_MISSING_REQUEST"]),
    sourceTaskId: UuidSchema,
    sourceRunId: UuidSchema,
    resolutionEvidenceId: UuidSchema.nullable(),
  }).strict(),
  humanAuthority: z.object({
    evidenceId: UuidSchema,
    authorizedBy: z.string().min(1),
    authorizedAt: TimestampSchema,
  }).strict().nullable(),
  applicableScope: z.string().min(1).nullable(),
  limitations: z.array(z.string().min(1)),
  conflictReferences: z.array(AdsHistoricalEvidenceReferenceV1Schema),
  current: z.literal(true),
}).strict();

export const CurrentEffectiveAdsTaskInputV1Schema = z.object({
  schemaVersion: z.literal("1.0.0"),
  sourceTaskId: UuidSchema,
  authorityDigest: DigestSchema,
  authorityEvidenceId: UuidSchema,
  activeBrainVersionId: UuidSchema,
  projectionDigest: DigestSchema,
  fields: z.array(AdsEffectiveFieldV1Schema),
  allowedUnresolvedFields: z.array(AdsHumanInputFieldSchema),
  historicalEvidenceReferences: z.array(AdsHistoricalEvidenceReferenceV1Schema),
}).strict();
export type CurrentEffectiveAdsTaskInputV1 = z.infer<typeof CurrentEffectiveAdsTaskInputV1Schema>;

function digest(value: JsonValue): string {
  return createHash("sha256").update(canonicalizeJson(value), "utf8").digest("hex");
}

function reference(
  field: AdsHumanInputField,
  evidence: AdsAuthorizedHumanResolutionsV1["entries"][number]["supersededPendingEvidence"][number],
  superseded: boolean,
) {
  return AdsHistoricalEvidenceReferenceV1Schema.parse({
    field,
    sourceOutputId: evidence.sourceOutputId,
    outputType: evidence.outputType,
    sourcePath: evidence.sourcePath,
    classification: evidence.classification,
    evidenceDigestSha256: digest(evidence.value),
    superseded,
  });
}

export function buildCurrentEffectiveAdsTaskInput(input: {
  authority: AdsAuthorizedHumanResolutionsV1;
  taskAnswers: unknown;
  activeBrainVersionId: string;
  projectionDigest: string;
}): CurrentEffectiveAdsTaskInputV1 {
  const authority = AdsAuthorizedHumanResolutionsV1Schema.parse(input.authority);
  const answers = JsonValueSchema.parse(input.taskAnswers) as Record<string, JsonValue>;
  const entryByField = new Map(authority.entries.map((entry) => [entry.field, entry]));
  const fields = [...new Set([
    ...authority.originalMissingRequest.fields,
    ...authority.outOfScopeFields,
  ])].map((field) => {
    const entry = entryByField.get(field);
    const outOfScope = authority.outOfScopeFields.includes(field);
    const status = outOfScope ? "OUT_OF_SCOPE" as const
      : entry?.state ?? "MISSING" as const;
    return {
      field,
      effectiveValue: entry?.value ?? answers[field] ?? null,
      deterministicStatus: status,
      source: {
        kind: entry ? "TASK_LEVEL_AUTHORIZED_HUMAN_RESOLUTION" as const : "ORIGINAL_MISSING_REQUEST" as const,
        sourceTaskId: authority.sourceTaskId,
        sourceRunId: authority.originalMissingRequest.sourceRunId,
        resolutionEvidenceId: entry?.resolutionEvidenceId ?? null,
      },
      humanAuthority: entry ? {
        evidenceId: entry.resolutionEvidenceId,
        authorizedBy: entry.authorizedBy,
        authorizedAt: entry.authorizedAt,
      } : null,
      applicableScope: entry?.applicableScope ?? null,
      limitations: entry?.remainingLimitations ?? [],
      conflictReferences: entry?.conflictingEvidence.map((item) => reference(field, item, false)) ?? [],
      current: true as const,
    };
  });
  const historicalEvidenceReferences = authority.entries.flatMap((entry) => [
    ...entry.supersededPendingEvidence.map((item) => reference(entry.field, item, true)),
    ...entry.conflictingEvidence.map((item) => reference(entry.field, item, false)),
  ]);
  const authorityDigest = digest(JsonValueSchema.parse(authority));
  const authorityEvidenceId = authority.entries[0]!.resolutionEvidenceId;
  return CurrentEffectiveAdsTaskInputV1Schema.parse({
    schemaVersion: "1.0.0",
    sourceTaskId: authority.sourceTaskId,
    authorityDigest,
    authorityEvidenceId,
    activeBrainVersionId: input.activeBrainVersionId,
    projectionDigest: input.projectionDigest,
    fields,
    allowedUnresolvedFields: authority.unresolvedRequestedFields,
    historicalEvidenceReferences,
  });
}

function replaceHistoricalValue(current: JsonValue, historical: JsonValue, replacement: JsonValue): JsonValue {
  if (canonicalizeJson(current) === canonicalizeJson(historical)) return replacement;
  if (Array.isArray(current)) {
    const historicalItems = Array.isArray(historical) ? historical : [historical];
    const historicalDigests = new Set(historicalItems.map((item) => digest(item)));
    let replaced = false;
    const kept = current.filter((item) => {
      if (!historicalDigests.has(digest(item))) return true;
      replaced = true;
      return false;
    });
    return replaced ? [...kept, replacement] : current;
  }
  return current;
}

function replaceAtPath(payload: JsonValue, path: string, historical: JsonValue, replacement: JsonValue): JsonValue {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return payload;
  const [head, ...tail] = path.split(".");
  if (!head || !(head in payload)) return payload;
  const result = { ...payload };
  result[head] = tail.length
    ? replaceAtPath(result[head]!, tail.join("."), historical, replacement)
    : replaceHistoricalValue(result[head]!, historical, replacement);
  return result;
}

const pendingNarrative = /\b(?:draft|pending|missing|unverified|not verified|not confirmed|not supplied|not provided|awaiting confirmation)\b|待确认|未确认|未核实|未提供|尚未|尚无|未经确认|暂不|不适用/i;
const fieldNarrative = {
  cta_destination: /\b(?:cta|destination|landing[ _-]?page|website|url)\b|行动号召|目的地|落地页|网址/i,
  creative_paid_ads_authorization: /\b(?:creative|asset|media|rights?|authori[sz]ation|logo|image|video)\b|素材|授权|图片|视频|照片/i,
} as const;

function supersedePendingNarrative(value: JsonValue, field: "cta_destination"|"creative_paid_ads_authorization",
  humanValue: JsonValue, path = ""): JsonValue {
  if (typeof value === "string") {
    const evidence = `${path} ${value}`;
    return pendingNarrative.test(evidence) && fieldNarrative[field].test(evidence)
      && !isDefinitiveAdsHumanFieldConflict(field,humanValue,value)
      ? `${SUPERSEDED_BY_HUMAN}:${field}`
      : value;
  }
  if (Array.isArray(value)) return value.map((item,index)=>supersedePendingNarrative(item,field,humanValue,`${path}.${index}`));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key,item])=>[
    key,
    supersedePendingNarrative(item,field,humanValue,path?`${path}.${key}`:key),
  ])) as JsonValue;
}

export function providerCurrentDecisionContext(context: AgentRuntimeContextV1): AgentRuntimeContextV1 {
  const effective = context.task.currentEffectiveAdsTaskInput;
  const authority = context.task.authorizedHumanResolutions;
  if (!effective || !authority) return context;

  const taskInput = structuredClone(context.task.input) as Record<string, JsonValue>;
  const confirmed = taskInput.confirmedTaskFacts;
  if (confirmed && typeof confirmed === "object" && !Array.isArray(confirmed)) {
    const withoutHumanInputs = { ...confirmed };
    delete withoutHumanInputs.humanProvidedInputs;
    taskInput.confirmedTaskFacts = withoutHumanInputs;
  }

  let upstream = structuredClone(context.approvedUpstreamOutputs);
  for (const entry of authority.entries) {
    for (const evidence of entry.supersededPendingEvidence) {
      const safeReference: JsonValue = {
        field: entry.field,
        status: "SUPERSEDED_BY_AUTHORIZED_HUMAN_RESOLUTION",
        sourceOutputId: evidence.sourceOutputId,
        sourcePath: evidence.sourcePath,
        evidenceDigestSha256: digest(evidence.value),
      };
      upstream = upstream.map((output) => output.id === evidence.sourceOutputId
        ? { ...output, payload: replaceAtPath(output.payload, evidence.sourcePath, evidence.value, safeReference) }
        : output);
    }
    const resolvedField=entry.field;
    if(entry.state==="RESOLVED_BY_HUMAN"
      &&(resolvedField==="cta_destination"||resolvedField==="creative_paid_ads_authorization")){
      upstream=upstream.map(output=>({...output,payload:supersedePendingNarrative(
        output.payload,resolvedField,entry.value,
      )}));
    }
  }

  const {authorizedHumanResolutions:_historicalAuthority,...providerTask}=context.task;
  return {
    ...context,
    task: {
      ...providerTask,
      input: taskInput,
      currentEffectiveAdsTaskInput: effective,
    },
    approvedUpstreamOutputs: upstream,
  };
}
