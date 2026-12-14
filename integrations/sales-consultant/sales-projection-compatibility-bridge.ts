import { createHash } from "node:crypto";

import { z } from "zod";

import type { EmployeeRuntimeProjectionBinding } from "../../core/company-brain/binding/employee-runtime-projection-binding-gate.js";
import type { PortableJsonValue } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";

export const FROZEN_SALES_FACT_TYPES = [
  "COMPANY_IDENTITY", "PRODUCT_SERVICE_INFO", "PRICING", "AVAILABILITY",
  "SALES_PROCESS", "PAYMENT_POLICY", "REFUND_POLICY", "PROMOTION", "GUARANTEE",
  "ELIGIBILITY", "COMPANY_POLICY", "DELIVERY_FULFILMENT", "CUSTOMER_SEGMENTS",
  "FAQ", "BRAND_TONE", "CONVERSION_ACTION", "QUALIFICATION_CRITERIA", "FOLLOW_UP_POLICY",
] as const;

export type FrozenSalesFactType = (typeof FROZEN_SALES_FACT_TYPES)[number];
export const REQUIRED_SALES_FACT_TYPES = [
  "CONVERSION_ACTION", "SALES_PROCESS", "QUALIFICATION_CRITERIA", "FOLLOW_UP_POLICY",
] as const satisfies readonly FrozenSalesFactType[];

const SourceEvidenceSchema = z.object({
  factType: z.enum(FROZEN_SALES_FACT_TYPES),
  projectionState: z.enum(["CONFIRMED", "UNMAPPED", "ASK_HUMAN", "FRESHNESS_REVIEW", "SOURCE_CONFLICT", "CONFIGURATION_GAP", "UNKNOWN"]),
  runtimeState: z.enum(["CONFIRMED", "PENDING", "CONFLICT"]),
  sourceReferences: z.array(z.string().min(1)).min(1),
}).strict();

export const SalesCoreRuntimeDocumentSchema = z.object({
  fixture_only: z.literal(true),
  company_id: z.string().min(1),
  source_brain_version: z.string().min(1),
  facts: z.array(z.object({
    fact_id: z.string().min(1),
    fact_type: z.enum(FROZEN_SALES_FACT_TYPES),
    state: z.enum(["CONFIRMED", "PENDING", "CONFLICT"]),
    value: z.unknown(),
    source_reference: z.string().min(1),
  }).strict()).length(FROZEN_SALES_FACT_TYPES.length),
}).strict();

export type SalesCoreRuntimeDocument = z.infer<typeof SalesCoreRuntimeDocumentSchema>;
export type SalesFactSourceEvidence = z.infer<typeof SourceEvidenceSchema>;

export interface SalesProjectionCompatibilityBridgeResult {
  document: SalesCoreRuntimeDocument;
  evidence: SalesFactSourceEvidence[];
  requiredFactsReady: true;
}

const FrozenLeadStageSchema = z.enum([
  "NEW", "ENGAGED", "DISCOVERY", "QUALIFIED", "SALES_READY", "NURTURE", "CONVERTED", "CLOSED_LOST",
]);
const NonEmptyRuntimeStringSchema = z.string().trim().min(1);
const NonEmptyRuntimeStringListSchema = z.array(NonEmptyRuntimeStringSchema).min(1);
const ConversionActionValueSchema = z.object({
  action_id: NonEmptyRuntimeStringSchema,
  description: NonEmptyRuntimeStringSchema,
}).passthrough();
const SalesProcessValueSchema = z.object({
  steps: NonEmptyRuntimeStringListSchema,
}).passthrough();
const QualificationCriteriaValueSchema = z.object({
  criteria: NonEmptyRuntimeStringListSchema,
}).passthrough();
const FollowUpPolicyValueSchema = z.object({
  enabled: z.boolean(),
  intervals_minutes: z.array(z.number().int().positive()),
  max_attempts: z.number().int().nonnegative(),
  stop_lead_stages: z.array(FrozenLeadStageSchema)
    .refine((stages) => new Set(stages).size === stages.length, "Duplicate stop lead stage")
    .refine((stages) => stages.includes("CONVERTED") && stages.includes("CLOSED_LOST"),
      "Terminal stop lead stages are required"),
  reset_attempts_on_customer_message: z.boolean(),
}).passthrough().superRefine((policy, context) => {
  if (policy.intervals_minutes.some((interval, index) => index > 0 && interval <= policy.intervals_minutes[index - 1]!)) {
    context.addIssue({ code: "custom", path: ["intervals_minutes"], message: "Intervals must be strictly increasing" });
  }
  if (policy.max_attempts > policy.intervals_minutes.length) {
    context.addIssue({ code: "custom", path: ["max_attempts"], message: "Attempts exceed intervals" });
  }
  if (policy.enabled && (policy.intervals_minutes.length === 0 || policy.max_attempts < 1)) {
    context.addIssue({ code: "custom", message: "Enabled follow-up requires intervals and attempts" });
  }
});

function frozenProfileValueCompatible(factType: FrozenSalesFactType, value: unknown): boolean {
  switch (factType) {
    case "CONVERSION_ACTION": return ConversionActionValueSchema.safeParse(value).success;
    case "SALES_PROCESS": return SalesProcessValueSchema.safeParse(value).success;
    case "QUALIFICATION_CRITERIA": return QualificationCriteriaValueSchema.safeParse(value).success;
    case "FOLLOW_UP_POLICY": return FollowUpPolicyValueSchema.safeParse(value).success;
    default: return true;
  }
}

export class SalesProjectionCompatibilityError extends Error {
  constructor(readonly code: "SALES_CONFIGURATION_GAP" | "INVALID_SALES_BINDING", message: string) {
    super(message);
    this.name = "SalesProjectionCompatibilityError";
  }
}

function shortDigest(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 24);
}

function runtimeState(state: string): "CONFIRMED" | "PENDING" | "CONFLICT" {
  if (state === "CONFIRMED") return "CONFIRMED";
  if (state === "SOURCE_CONFLICT") return "CONFLICT";
  return "PENDING";
}

/**
 * Compatibility-only document for the Frozen v0.3.1 local runtime. The upstream
 * package schema deliberately marks this document fixture_only=true; it is never
 * an alternate Company Brain authority and is valid only for the local,
 * non-production Student runtime composed from an exact ACTIVE binding.
 */
export function buildSalesCoreRuntimeDocument(
  binding: EmployeeRuntimeProjectionBinding,
): SalesProjectionCompatibilityBridgeResult {
  if (binding.agentId !== "sales-consultant" || binding.role !== "sales") {
    throw new SalesProjectionCompatibilityError("INVALID_SALES_BINDING", "Sales compatibility requires an exact Sales Runtime binding.");
  }
  const projected = new Map((binding.projection.salesFacts ?? []).map((fact) => [fact.factType, fact]));
  const facts: SalesCoreRuntimeDocument["facts"] = [];
  const evidence: SalesFactSourceEvidence[] = [];

  for (const factType of FROZEN_SALES_FACT_TYPES) {
    const fact = projected.get(factType);
    const projectionState = fact?.state ?? "UNKNOWN";
    const state = runtimeState(projectionState);
    const sourceReferences = fact?.sourceReferences.map((source) => source.sourceRef).sort() ?? [`missing:${factType}`];
    const sourceReference = `portable-v1:${binding.companyBrain.activeBrainVersionId}:${factType}:${shortDigest(sourceReferences.join("|"))}`;
    facts.push({
      fact_id: `student-${factType.toLowerCase().replaceAll("_", "-")}-${shortDigest(`${binding.projectionDigest}:${factType}`)}`,
      fact_type: factType,
      state,
      value: state === "CONFIRMED" ? fact!.value as PortableJsonValue : null,
      source_reference: sourceReference,
    });
    evidence.push(SourceEvidenceSchema.parse({ factType, projectionState, runtimeState: state, sourceReferences }));
  }

  const gaps = REQUIRED_SALES_FACT_TYPES.filter((type) => {
    const fact = facts.find((candidate) => candidate.fact_type === type);
    return fact?.state !== "CONFIRMED" || !frozenProfileValueCompatible(type, fact.value);
  });
  if (gaps.length > 0) {
    throw new SalesProjectionCompatibilityError(
      "SALES_CONFIGURATION_GAP",
      `Required Sales facts are not confirmed: ${gaps.join(", ")}`,
    );
  }

  const document = SalesCoreRuntimeDocumentSchema.parse({
    fixture_only: true,
    company_id: binding.companyBrain.companyId,
    source_brain_version: `student-active-${binding.companyBrain.runtimeVersion}-${binding.companyBrain.activeBrainDigest}`,
    facts,
  });
  return { document, evidence, requiredFactsReady: true };
}
