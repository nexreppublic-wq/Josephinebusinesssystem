import { createHash } from "node:crypto";

import mappingSpecification from "../../../schemas/company-brain/portable/v1/mapping-spec.v1.json" with { type: "json" };
import roleProjectionSpecification from "../../../schemas/company-brain/portable/v1/role-projection-spec.v1.json" with { type: "json" };
import salesFactSpecification from "../../../schemas/company-brain/portable/v1/sales-fact-mapping-spec.v1.json" with { type: "json" };
import type { ApplicationDatabase } from "../../../database/database.js";
import {
  canonicalizeJson,
  verifyPortableCompanyBrainPackageDigest,
} from "../../../schemas/company-brain/portable/v1/canonical-json.js";
import {
  PortableCompanyBrainPackageV1Schema,
  type PortableCompanyBrainPackageV1,
  type PortableJsonValue,
} from "../../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { CompanyBrainContentV1Schema } from "../../../schemas/company-brain/v1/company-brain-version.schema.js";
import { detectPortableCompanyBrainSecurityFindings } from "../import/portable-company-brain-security.js";

export type PortableCompanyBrainProjectionRole = "marketing" | "brand" | "ads" | "sales";
export type PortableCompanyBrainProjectionState =
  | "CONFIRMED"
  | "UNMAPPED"
  | "ASK_HUMAN"
  | "FRESHNESS_REVIEW"
  | "SOURCE_CONFLICT";

type MappingMode = "DIRECT" | "NORMALIZE" | "TRANSFORM" | "DERIVE" | "UNMAPPED" | "RESTRICTED" | "ASK_HUMAN";
type MappingGroup = { questionIds: string[]; mapping: MappingMode; targets: string[]; roles: PortableCompanyBrainProjectionRole[] };
type ProjectionSpecRole = {
  employeeId: string;
  allowModules: string[];
  restrictedQuestionRefs: string[];
  freshnessRequiredMappings: string[];
};
type SalesFactSpec = {
  factType: string;
  requiredForReadiness: boolean;
  mapping: "TRANSFORM" | "DERIVE" | "ASK_HUMAN";
  sourceRefs: string[];
  valueShape: string[];
  freshnessRequired?: boolean;
  derivationConstraint?: string;
};
type MappingFinding = { code: string; sourceRefs: string[]; requiresHumanReview: boolean; detail: string };
type SourceAnswer = PortableCompanyBrainPackageV1["modules"][number]["answers"][number] & { moduleId: string };

export type PortableCompanyBrainProjectionBinding = {
  companyId: string;
  packageId: string;
  packageDigest: string;
  brainRevision: string;
  contractVersion: "1.0.0";
  runtimeVersion: number;
  activeBrainVersionId: string;
  activeBrainDigest: string;
};

export type PortableCompanyBrainProjectedSource = PortableCompanyBrainProjectionBinding & {
  moduleId: string;
  questionId: string;
  sourceRef: string;
  knowledgeType: "long_term" | "operating";
  structuredValue: PortableJsonValue;
};

export type PortableCompanyBrainProjectedFactSource = PortableCompanyBrainProjectedSource & {
  verification: "HUMAN_ANSWER";
};

export type PortableCompanyBrainProjectedKnowledge = {
  source: PortableCompanyBrainProjectedSource;
  mapping: MappingMode;
  targets: string[];
  state: PortableCompanyBrainProjectionState;
  value: PortableJsonValue;
};

export type PortableCompanyBrainRestrictedBoundary = {
  source: Omit<PortableCompanyBrainProjectedSource, "structuredValue">;
  valueOmitted: true;
  boundaryRule: "DATA_CLASSIFICATION_BOUNDARY" | "EXTERNAL_CONFIGURATION_BOUNDARY" | "RESTRICTED_KNOWLEDGE_BOUNDARY";
};

export type PortableCompanyBrainProjectedFinding = {
  code: string;
  sourceRefs: string[];
  requiresHumanReview: boolean;
  detail: string;
};

export type PortableCompanyBrainSalesFact = {
  factType: string;
  requiredForReadiness: boolean;
  mapping: "TRANSFORM" | "DERIVE" | "ASK_HUMAN";
  state: PortableCompanyBrainProjectionState | "CONFIGURATION_GAP";
  valueShape: string[];
  value: Record<string, PortableJsonValue>;
  sourceReferences: PortableCompanyBrainProjectedFactSource[];
  derivationConstraint?: string;
};

export type PortableCompanyBrainRoleProjection = {
  projectionContractVersion: "1.0.0";
  role: PortableCompanyBrainProjectionRole;
  employeeId: string;
  binding: PortableCompanyBrainProjectionBinding;
  projectionSpecDigest: string;
  salesFactSpecDigest?: string;
  authorityEvidence: {
    enabledEmployeePackageIntent: boolean;
    producerReadinessEvidence: "READY" | "NOT_READY" | "NOT_APPLICABLE" | "NOT_PROVIDED";
    studentRuntimeStatus: "NOT_EVALUATED";
    externalConnectionStatus: "NOT_EVALUATED";
  };
  knowledge: PortableCompanyBrainProjectedKnowledge[];
  restrictedBoundaries: PortableCompanyBrainRestrictedBoundary[];
  findings: PortableCompanyBrainProjectedFinding[];
  salesFacts?: PortableCompanyBrainSalesFact[];
  salesConfigurationGaps?: string[];
  projectionDigest: string;
};

export type PortableCompanyBrainRoleProjectionSet = Record<PortableCompanyBrainProjectionRole, PortableCompanyBrainRoleProjection>;

export type PortableCompanyBrainRoleProjectionErrorCode =
  | "WAITING_FOR_ACTIVE_BRAIN"
  | "ACTIVE_SOURCE_CONFLICT"
  | "ACTIVE_SOURCE_INTEGRITY_FAILURE"
  | "SOURCE_SECURITY_VIOLATION";

export class PortableCompanyBrainRoleProjectionError extends Error {
  constructor(readonly code: PortableCompanyBrainRoleProjectionErrorCode, message: string) {
    super(message);
    this.name = "PortableCompanyBrainRoleProjectionError";
  }
}

type ActiveSourceRow = {
  activeBrainVersionId: string;
  runtimeVersion: number;
  versionStatus: "ACTIVE";
  content: unknown;
  companyId: string;
  packageId: string;
  packageDigest: string;
  brainRevision: string;
  contractVersion: "1.0.0";
  sourceSnapshot: unknown;
  findings: unknown;
  activationBrainDigest: string;
  activationPackageDigest: string;
  activationResultingVersionId: string;
};

const projectionSpec = roleProjectionSpecification as typeof roleProjectionSpecification & {
  roles: Record<PortableCompanyBrainProjectionRole, ProjectionSpecRole>;
};
const salesSpec = salesFactSpecification as typeof salesFactSpecification & { facts: SalesFactSpec[] };
const mappingSpec = mappingSpecification as typeof mappingSpecification & {
  modules: Array<{ moduleId: string; groups: MappingGroup[] }>;
};

const mappingIndex = new Map<string, MappingGroup>();
for (const module of mappingSpec.modules) {
  for (const group of module.groups) {
    for (const questionId of group.questionIds) mappingIndex.set(`${module.moduleId}.${questionId}`, group);
  }
}

function digest(value: PortableJsonValue): string {
  return createHash("sha256").update(canonicalizeJson(value), "utf8").digest("hex");
}

function findings(value: unknown): MappingFinding[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const candidate = entry as Partial<MappingFinding>;
    if (typeof candidate.code !== "string" || !Array.isArray(candidate.sourceRefs)
      || candidate.sourceRefs.some((source) => typeof source !== "string")
      || typeof candidate.detail !== "string" || candidate.requiresHumanReview !== true) return [];
    return [{ code: candidate.code, sourceRefs: [...candidate.sourceRefs].sort(), requiresHumanReview: true, detail: candidate.detail }];
  }).sort((left, right) => `${left.code}:${left.sourceRefs.join(",")}`.localeCompare(`${right.code}:${right.sourceRefs.join(",")}`));
}

function answerIndex(value: PortableCompanyBrainPackageV1): Map<string, SourceAnswer> {
  return new Map(value.modules.flatMap((module) => module.answers.map((answer) => [
    `${module.moduleId}.${answer.questionId}`,
    { ...answer, moduleId: module.moduleId },
  ] as const)));
}

// Owner decision 2026-11-07 (v2.3.3): a field the Owner or student filled in is current truth once its version
// passed the normal Human review and activation, so "operating" knowledge is no longer held at FRESHNESS_REVIEW.
// An empty field goes to a human. Unchanged: SOURCE_CONFLICT, UNMAPPED and the ASK_HUMAN mapping, except
// opening hours and capacity once filled; promotions and discount authority keep their review rules.
const FILLED_ASK_HUMAN_RELEASED_REFS: ReadonlySet<string> = new Set(["operations.operating_hours", "operations.capacity_limits"]);
const FRESHNESS_REVIEW_KEPT_REFS: ReadonlySet<string> = new Set(["pricing.promotion", "pricing.promotion_validity", "pricing.discount_authority"]);

/** True when the answer carries content: a non-blank string, a number or boolean, or a list/object holding one. */
export function filledAnswer(value: PortableJsonValue): boolean {
  if (value === null) return false;
  if (typeof value === "string") return value.trim().length > 0;
  if (typeof value === "number" || typeof value === "boolean") return true;
  if (Array.isArray(value)) return value.some(filledAnswer);
  return Object.values(value).some(filledAnswer);
}

function projectionState(sourceRef: string, answer: SourceAnswer, mapping: MappingMode, importFindings: MappingFinding[]): PortableCompanyBrainProjectionState {
  if (importFindings.some((finding) => finding.code === "SOURCE_CONFLICT" && finding.sourceRefs.includes(sourceRef))) return "SOURCE_CONFLICT";
  if (mapping === "ASK_HUMAN" && !FILLED_ASK_HUMAN_RELEASED_REFS.has(sourceRef)) return "ASK_HUMAN";
  if (mapping === "UNMAPPED") return "UNMAPPED";
  if (!filledAnswer(answer.structuredAnswer)) return "ASK_HUMAN";
  if (answer.knowledgeType === "operating" && FRESHNESS_REVIEW_KEPT_REFS.has(sourceRef)) return "FRESHNESS_REVIEW";
  return "CONFIRMED";
}

function source(binding: PortableCompanyBrainProjectionBinding, answer: SourceAnswer): PortableCompanyBrainProjectedSource {
  return {
    ...binding,
    moduleId: answer.moduleId,
    questionId: answer.questionId,
    sourceRef: `${answer.moduleId}.${answer.questionId}`,
    knowledgeType: answer.knowledgeType,
    structuredValue: answer.structuredAnswer,
  };
}

function factSource(
  binding: PortableCompanyBrainProjectionBinding,
  answer: SourceAnswer,
): PortableCompanyBrainProjectedFactSource {
  return { ...source(binding, answer), verification: answer.verification };
}

function restrictedRule(sourceRef: string): PortableCompanyBrainRestrictedBoundary["boundaryRule"] {
  if (sourceRef === "permissions.private_info" || sourceRef === "permissions.restricted_people_data") return "DATA_CLASSIFICATION_BOUNDARY";
  if (sourceRef === "ads.ad_accounts") return "EXTERNAL_CONFIGURATION_BOUNDARY";
  return "RESTRICTED_KNOWLEDGE_BOUNDARY";
}

function restrictedSource(
  binding: PortableCompanyBrainProjectionBinding,
  answer: SourceAnswer,
): PortableCompanyBrainRestrictedBoundary["source"] {
  const { structuredValue: _structuredValue, ...metadata } = source(binding, answer);
  return metadata;
}

function sourceValue(answers: Map<string, SourceAnswer>, reference: string): PortableJsonValue | undefined {
  return answers.get(reference)?.structuredAnswer;
}

function values(answers: Map<string, SourceAnswer>, references: string[]): PortableJsonValue[] {
  return references.flatMap((reference) => {
    const value = sourceValue(answers, reference);
    return value === undefined ? [] : [value];
  });
}

function normalizedStringLeaves(value: PortableJsonValue): string[] | null {
  if (typeof value === "string") {
    const normalized = value.trim();
    return normalized.length > 0 ? [normalized] : [];
  }
  if (!Array.isArray(value)) return null;
  const result: string[] = [];
  for (const entry of value) {
    const leaves = normalizedStringLeaves(entry);
    if (leaves === null) return null;
    result.push(...leaves);
  }
  return result;
}

function qualificationCriteria(
  answers: Map<string, SourceAnswer>,
  references: string[],
): PortableJsonValue {
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const value of values(answers, references)) {
    const leaves = normalizedStringLeaves(value);
    if (leaves === null) return null;
    for (const criterion of leaves) {
      if (seen.has(criterion)) continue;
      seen.add(criterion);
      normalized.push(criterion);
    }
  }
  return normalized;
}

function publicString(value: PortableJsonValue | undefined): string | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim();
  return normalized.length > 0 ? normalized : null;
}

function publicStringList(value: PortableJsonValue | undefined): string[] | null {
  if (value === undefined) return null;
  const leaves = normalizedStringLeaves(value);
  if (leaves === null) return null;
  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const leaf of leaves) {
    if (!leaf || seen.has(leaf)) continue;
    seen.add(leaf);
    normalized.push(leaf);
  }
  return normalized.length > 0 ? normalized : null;
}

function publicFaqEntries(answers: Map<string, SourceAnswer>, references: string[]): PortableJsonValue {
  const entries: Array<{ question: string; answer: string }> = [];
  for (const reference of references) {
    const value = sourceValue(answers, reference);
    if (value === undefined) continue;
    if (!Array.isArray(value)) return null;
    for (const item of value) {
      if (!item || typeof item !== "object" || Array.isArray(item)) return null;
      const question = publicString(item.question);
      const answer = publicString(item.answer);
      if (!question || !answer) return null;
      entries.push({ question, answer });
    }
  }
  return entries.length > 0 ? entries : null;
}

function one(answers: Map<string, SourceAnswer>, reference: string): PortableJsonValue {
  return sourceValue(answers, reference) ?? null;
}

function salesFactValue(factType: string, answers: Map<string, SourceAnswer>, sources: string[]): Record<string, PortableJsonValue> {
  switch (factType) {
    case "COMPANY_IDENTITY": return { name: one(answers, "foundation.business_name"), description: one(answers, "foundation.business_intro"), industry: one(answers, "foundation.industry"), legalName: one(answers, "foundation.legal_name") };
    case "PRODUCT_SERVICE_INFO": {
      const variants = publicStringList(sourceValue(answers, "products.product_variants"));
      const deliverables = publicStringList(sourceValue(answers, "products.offer_includes"));
      return {
        name: publicString(sourceValue(answers, "products.main_offer")),
        ...(variants ? { variants } : {}),
        ...(deliverables ? { deliverables } : {}),
      };
    }
    case "PRICING": return { currency: publicString(sourceValue(answers, "pricing.currency")), amount: one(answers, "pricing.price") };
    case "AVAILABILITY": return { availability: values(answers, sources), reviewedAt: null };
    case "SALES_PROCESS": return { steps: one(answers, "sales.sales_steps"), channels: one(answers, "sales.sales_channels"), ownership: one(answers, "sales.sales_owner"), handoffRules: values(answers, ["sales.sales_handoff", "emp_sales.s_handoff", "emp_sales.s_opening", "emp_sales.s_first_questions"]) };
    case "PAYMENT_POLICY": return { methods: one(answers, "pricing.payment_rules"), depositRules: one(answers, "pricing.deposit_rules"), fees: one(answers, "pricing.taxes_fees"), boundary: one(answers, "permissions.payment_boundary") };
    case "REFUND_POLICY": return { policy: one(answers, "pricing.refund_policy"), approvalRequired: values(answers, ["permissions.human_approval", "permissions.payment_boundary"]) };
    case "PROMOTION": return { offers: one(answers, "pricing.promotion"), validity: one(answers, "pricing.promotion_validity"), authority: values(answers, ["pricing.discount_authority", "emp_sales.s_quote_boundary"]) };
    case "GUARANTEE": return { offered: null, approvedStatements: one(answers, "claims.approved_claims"), prohibitedStatements: one(answers, "claims.prohibited_claims") };
    case "ELIGIBILITY": return {
      criteria: qualificationCriteria(answers, ["customers.primary_customer", "sales.qualified_lead", "emp_sales.s_qualification"]),
      exclusions: qualificationCriteria(answers, ["customers.not_customer", "sales.unqualified_lead"]),
      recommendationRules: one(answers, "emp_sales.s_recommendation_rules"),
    };
    case "COMPANY_POLICY": return { policies: values(answers, ["operations.key_sop", "operations.exceptions", "permissions.ai_can_do"]), approvalRules: one(answers, "permissions.human_approval"), askHumanRules: one(answers, "permissions.ask_human") };
    case "DELIVERY_FULFILMENT": return { mode: one(answers, "products.delivery_method"), duration: one(answers, "products.delivery_duration"), preparation: one(answers, "products.customer_preparation"), onboarding: one(answers, "journey.onboarding"), afterSales: one(answers, "journey.after_sales") };
    case "CUSTOMER_SEGMENTS": return { segments: values(answers, ["customers.primary_customer", "customers.priority_segments"]), traits: one(answers, "customers.customer_traits"), stages: one(answers, "customers.customer_stage"), values: one(answers, "customers.customer_values") };
    case "FAQ": return {
      entries: publicFaqEntries(answers, ["faq.top_faq", "faq.price_faq", "faq.result_faq", "faq.process_faq"]),
      objections: one(answers, "faq.objections"),
      unanswerable: one(answers, "faq.cannot_answer"),
    };
    case "BRAND_TONE": return { tone: values(answers, ["brand.brand_voice", "emp_brand.b_voice_rules"]), languages: one(answers, "brand.content_languages"), prohibitedLanguage: one(answers, "brand.forbidden_words"), styleRules: one(answers, "brand.writing_style") };
    case "CONVERSION_ACTION": {
      const chosen = ["emp_ads.a_conversion_event", "pricing.payment_rules", "emp_brand.b_cta", "sales.sales_steps"].find((reference) => answers.has(reference));
      return { action_id: chosen ?? null, description: chosen ? one(answers, chosen) : null };
    }
    case "QUALIFICATION_CRITERIA": return { criteria: qualificationCriteria(answers, sources) };
    case "FOLLOW_UP_POLICY": {
      const explicit = sources.map((reference) => sourceValue(answers, reference)).find((value) => value !== null && typeof value === "object" && !Array.isArray(value)) as Record<string, PortableJsonValue> | undefined;
      return {
        enabled: explicit?.enabled ?? null,
        intervals_minutes: explicit?.intervals_minutes ?? null,
        max_attempts: explicit?.max_attempts ?? null,
        stop_lead_stages: explicit?.stop_lead_stages ?? null,
        reset_attempts_on_customer_message: explicit?.reset_attempts_on_customer_message ?? null,
      };
    }
    default: return Object.fromEntries(sources.map((reference) => [reference, one(answers, reference)]));
  }
}

function completeFact(factType: string, value: Record<string, PortableJsonValue>): boolean {
  if (factType === "PRODUCT_SERVICE_INFO") return typeof value.name === "string" && value.name.length > 0;
  if (factType === "PRICING") return typeof value.currency === "string" && value.currency.length > 0
    && typeof value.amount === "number" && Number.isFinite(value.amount) && value.amount >= 0;
  if (factType === "CONVERSION_ACTION") return value.action_id !== null && value.description !== null;
  if (factType === "SALES_PROCESS") return value.steps !== null;
  if (factType === "QUALIFICATION_CRITERIA") return Array.isArray(value.criteria) && value.criteria.length > 0;
  if (factType === "FOLLOW_UP_POLICY") return ["enabled", "intervals_minutes", "max_attempts", "stop_lead_stages", "reset_attempts_on_customer_message"].every((key) => value[key] !== null);
  return true;
}

function factState(specification: SalesFactSpec, sourceAnswers: SourceAnswer[], importFindings: MappingFinding[], complete: boolean): PortableCompanyBrainSalesFact["state"] {
  if (!complete) return "CONFIGURATION_GAP";
  if (sourceAnswers.some((answer) => importFindings.some((finding) => finding.code === "SOURCE_CONFLICT" && finding.sourceRefs.includes(`${answer.moduleId}.${answer.questionId}`)))) return "SOURCE_CONFLICT";
  if (specification.mapping === "ASK_HUMAN") return "ASK_HUMAN";
  if (!sourceAnswers.some((answer) => filledAnswer(answer.structuredAnswer))) return "ASK_HUMAN";
  if (specification.freshnessRequired || sourceAnswers.some((answer) => answer.knowledgeType === "operating"
    && FRESHNESS_REVIEW_KEPT_REFS.has(`${answer.moduleId}.${answer.questionId}`))) return "FRESHNESS_REVIEW";
  return "CONFIRMED";
}

export class PortableCompanyBrainRoleProjectionService {
  constructor(readonly database: ApplicationDatabase, readonly sensitiveValues: readonly string[] = []) {}

  async project(companyId: string): Promise<PortableCompanyBrainRoleProjectionSet> {
    const result = await this.database.query<ActiveSourceRow>(
      `SELECT v.id AS "activeBrainVersionId",v.version_number AS "runtimeVersion",v.status AS "versionStatus",v.content,
        i.company_id AS "companyId",i.package_id AS "packageId",i.package_digest AS "packageDigest",
        i.brain_revision AS "brainRevision",i.contract_version AS "contractVersion",i.source_snapshot AS "sourceSnapshot",i.findings,
        a.brain_digest AS "activationBrainDigest",a.package_digest AS "activationPackageDigest",
        a.resulting_active_version_id AS "activationResultingVersionId"
       FROM company_brain_versions v
       JOIN portable_company_brain_imports i ON i.company_brain_version_id=v.id
       JOIN portable_company_brain_activations a ON a.brain_version_id=v.id
       WHERE v.company_brain_id=$1 AND v.status='ACTIVE'`,
      [companyId],
    );
    if (result.rowCount === 0) {
      throw new PortableCompanyBrainRoleProjectionError("WAITING_FOR_ACTIVE_BRAIN", "No exact ACTIVE Portable Company Brain is available.");
    }
    if (result.rowCount !== 1) {
      throw new PortableCompanyBrainRoleProjectionError("ACTIVE_SOURCE_CONFLICT", "Projection requires exactly one ACTIVE Portable Company Brain.");
    }
    return this.#project(result.rows[0]!);
  }

  #project(row: ActiveSourceRow): PortableCompanyBrainRoleProjectionSet {
    const packageValue = PortableCompanyBrainPackageV1Schema.safeParse(row.sourceSnapshot);
    if (!packageValue.success) {
      throw new PortableCompanyBrainRoleProjectionError("ACTIVE_SOURCE_INTEGRITY_FAILURE", "ACTIVE source package no longer satisfies the Frozen V1 schema.");
    }
    const securityFindings = detectPortableCompanyBrainSecurityFindings(packageValue.data, this.sensitiveValues);
    if (securityFindings.length > 0) {
      throw new PortableCompanyBrainRoleProjectionError("SOURCE_SECURITY_VIOLATION", "ACTIVE source package contains prohibited actual sensitive data.");
    }
    const content = CompanyBrainContentV1Schema.safeParse(row.content);
    const activeDigest = content.success ? digest(content.data as PortableJsonValue) : "";
    if (!content.success || !verifyPortableCompanyBrainPackageDigest(row.sourceSnapshot as PortableCompanyBrainPackageV1)
      || packageValue.data.companyId !== row.companyId || packageValue.data.packageId !== row.packageId
      || packageValue.data.brainRevision !== row.brainRevision || packageValue.data.contractVersion !== row.contractVersion
      || packageValue.data.integrity.digest !== row.packageDigest || row.packageDigest !== row.activationPackageDigest
      || row.activeBrainVersionId !== row.activationResultingVersionId || activeDigest !== row.activationBrainDigest) {
      throw new PortableCompanyBrainRoleProjectionError("ACTIVE_SOURCE_INTEGRITY_FAILURE", "ACTIVE version, digest, package provenance, and activation evidence do not match.");
    }

    const binding: PortableCompanyBrainProjectionBinding = {
      companyId: row.companyId,
      packageId: row.packageId,
      packageDigest: row.packageDigest,
      brainRevision: row.brainRevision,
      contractVersion: row.contractVersion,
      runtimeVersion: row.runtimeVersion,
      activeBrainVersionId: row.activeBrainVersionId,
      activeBrainDigest: row.activationBrainDigest,
    };
    const importFindings = findings(row.findings);
    const answers = answerIndex(packageValue.data);
    return {
      marketing: this.#role("marketing", packageValue.data, answers, binding, importFindings),
      brand: this.#role("brand", packageValue.data, answers, binding, importFindings),
      ads: this.#role("ads", packageValue.data, answers, binding, importFindings),
      sales: this.#role("sales", packageValue.data, answers, binding, importFindings),
    };
  }

  #role(
    role: PortableCompanyBrainProjectionRole,
    packageValue: PortableCompanyBrainPackageV1,
    answers: Map<string, SourceAnswer>,
    binding: PortableCompanyBrainProjectionBinding,
    importFindings: MappingFinding[],
  ): PortableCompanyBrainRoleProjection {
    const roleSpec = projectionSpec.roles[role];
    const knowledge: PortableCompanyBrainProjectedKnowledge[] = [];
    const restrictedBoundaries: PortableCompanyBrainRestrictedBoundary[] = [];
    for (const [sourceRef, answer] of [...answers.entries()].sort(([left], [right]) => left.localeCompare(right))) {
      const group = mappingIndex.get(sourceRef);
      if (!group || !roleSpec.allowModules.includes(answer.moduleId) || !group.roles.includes(role)) continue;
      const projectedSource = source(binding, answer);
      if (group.mapping === "RESTRICTED" || roleSpec.restrictedQuestionRefs.includes(sourceRef)) {
        restrictedBoundaries.push({ source: restrictedSource(binding, answer), valueOmitted: true, boundaryRule: restrictedRule(sourceRef) });
        continue;
      }
      knowledge.push({
        source: projectedSource,
        mapping: group.mapping,
        targets: [...group.targets].sort(),
        state: projectionState(sourceRef, answer, group.mapping, importFindings),
        value: answer.structuredAnswer,
      });
    }

    const sourceRefs = new Set([...knowledge.map((entry) => entry.source.sourceRef), ...restrictedBoundaries.map((entry) => entry.source.sourceRef)]);
    const relevantFindings = importFindings.filter((finding) => finding.sourceRefs.some((reference) => sourceRefs.has(reference)));
    const base = {
      projectionContractVersion: "1.0.0" as const,
      role,
      employeeId: roleSpec.employeeId,
      binding,
      projectionSpecDigest: digest(projectionSpec as unknown as PortableJsonValue),
      ...(role === "sales" ? { salesFactSpecDigest: digest(salesSpec as unknown as PortableJsonValue) } : {}),
      authorityEvidence: {
        enabledEmployeePackageIntent: packageValue.enabledEmployees[role],
        producerReadinessEvidence: packageValue.employeeReadiness?.[role] ?? "NOT_PROVIDED" as const,
        studentRuntimeStatus: "NOT_EVALUATED" as const,
        externalConnectionStatus: "NOT_EVALUATED" as const,
      },
      knowledge,
      restrictedBoundaries,
      findings: relevantFindings,
      ...(role === "sales" ? this.#salesFacts(answers, binding, importFindings) : {}),
    };
    return { ...base, projectionDigest: digest(base as unknown as PortableJsonValue) };
  }

  #salesFacts(
    answers: Map<string, SourceAnswer>,
    binding: PortableCompanyBrainProjectionBinding,
    importFindings: MappingFinding[],
  ): Pick<PortableCompanyBrainRoleProjection, "salesFacts" | "salesConfigurationGaps"> {
    const facts: PortableCompanyBrainSalesFact[] = [];
    const gaps: string[] = [];
    for (const specification of salesSpec.facts) {
      const available = specification.sourceRefs.filter((reference) => answers.has(reference));
      if (available.length === 0) {
        if (specification.requiredForReadiness) gaps.push(specification.factType);
        continue;
      }
      const sourceAnswers = available.map((reference) => answers.get(reference)!);
      const value = salesFactValue(specification.factType, answers, available);
      const complete = completeFact(specification.factType, value);
      if (!complete) gaps.push(specification.factType);
      facts.push({
        factType: specification.factType,
        requiredForReadiness: specification.requiredForReadiness,
        mapping: specification.mapping,
        state: factState(specification, sourceAnswers, importFindings, complete),
        valueShape: [...specification.valueShape],
        value,
        sourceReferences: sourceAnswers.map((answer) => factSource(binding, answer)),
        ...(specification.derivationConstraint ? { derivationConstraint: specification.derivationConstraint } : {}),
      });
    }
    return { salesFacts: facts, salesConfigurationGaps: [...new Set(gaps)].sort() };
  }
}
