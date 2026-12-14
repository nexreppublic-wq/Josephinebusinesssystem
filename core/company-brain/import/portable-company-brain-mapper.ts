import mappingSpecification from "../../../schemas/company-brain/portable/v1/mapping-spec.v1.json" with { type: "json" };
import type {
  PortableCompanyBrainPackageV1,
  PortableJsonValue,
} from "../../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import {
  CompanyBrainContentV1Schema,
  type CompanyBrainContentV1,
} from "../../../schemas/company-brain/v1/company-brain-version.schema.js";

export type FrozenMappingMode =
  | "DIRECT"
  | "NORMALIZE"
  | "TRANSFORM"
  | "DERIVE"
  | "UNMAPPED"
  | "RESTRICTED"
  | "ASK_HUMAN";

type FrozenMappingGroup = {
  questionIds: string[];
  mapping: FrozenMappingMode;
  targets: string[];
  roles: string[];
};

type SourceAnswer = PortableCompanyBrainPackageV1["modules"][number]["answers"][number] & {
  moduleId: string;
};

export type PortableCompanyBrainMappingFinding = {
  code: "UNMAPPED_KNOWLEDGE" | "RESTRICTED_KNOWLEDGE" | "ASK_HUMAN" | "FRESHNESS_REVIEW" | "SOURCE_CONFLICT";
  sourceRefs: string[];
  requiresHumanReview: true;
  detail: string;
};

export type PortableCompanyBrainMappedKnowledge = {
  sourceRef: string;
  mapping: FrozenMappingMode;
  targets: string[];
  roles: string[];
  knowledgeType: "long_term" | "operating";
  value: PortableJsonValue;
};

export type PortableCompanyBrainMappingResult = {
  mappingContractVersion: "1.0.0";
  mappingKey: "moduleId+questionId";
  processedQuestionCount: number;
  mappingCounts: Record<FrozenMappingMode, number>;
  mappedKnowledge: PortableCompanyBrainMappedKnowledge[];
  unmappedKnowledge: PortableCompanyBrainMappedKnowledge[];
  restrictedKnowledge: PortableCompanyBrainMappedKnowledge[];
  askHumanKnowledge: PortableCompanyBrainMappedKnowledge[];
  conflicts: PortableCompanyBrainMappingFinding[];
  freshnessFindings: PortableCompanyBrainMappingFinding[];
};

export type PortableCompanyBrainDraftMapping = {
  content: CompanyBrainContentV1;
  result: PortableCompanyBrainMappingResult;
  findings: PortableCompanyBrainMappingFinding[];
};

export class PortableCompanyBrainMappingError extends Error {
  constructor(
    readonly code: "UNKNOWN_QUESTION_ID" | "MAPPING_REQUIRED_FIELD_MISSING",
    message: string,
    // Source references only (e.g. "foundation.industry"); never answer values.
    readonly fields: readonly string[] | null = null,
  ) {
    super(message);
    this.name = "PortableCompanyBrainMappingError";
  }
}

const spec = mappingSpecification as {
  contractVersion: "1.0.0";
  mappingKey: "moduleId+questionId";
  modules: Array<{ moduleId: string; groups: FrozenMappingGroup[] }>;
};

const mappingIndex = new Map<string, FrozenMappingGroup>();
for (const module of spec.modules) {
  for (const group of module.groups) {
    for (const questionId of group.questionIds) {
      mappingIndex.set(`${module.moduleId}.${questionId}`, group);
    }
  }
}

function strings(value: PortableJsonValue): string[] {
  if (typeof value === "string") {
    return value
      .split(/\r?\n/)
      .map((entry) => entry.replace(/^[-*•]\s*/, "").trim())
      .filter(Boolean);
  }
  if (typeof value === "number" || typeof value === "boolean") return [String(value)];
  if (value === null) return [];
  if (Array.isArray(value)) return value.flatMap(strings);
  return Object.entries(value).flatMap(([key, entry]) => strings(entry).map((text) => `${key}: ${text}`));
}

function limited(values: string[], maximum = 200): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))]
    .slice(0, maximum)
    .map((value) => value.slice(0, 10_000));
}

function policyComparable(value: PortableJsonValue): string[] {
  return limited(strings(value).map((entry) => entry.toLocaleLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim())).sort();
}

function equalPolicy(left: PortableJsonValue, right: PortableJsonValue): boolean {
  return JSON.stringify(policyComparable(left)) === JSON.stringify(policyComparable(right));
}

function first(answers: Map<string, SourceAnswer>, reference: string): string | undefined {
  return strings(answers.get(reference)?.structuredAnswer ?? null)[0];
}

function collectByTarget(
  mapped: PortableCompanyBrainMappedKnowledge[],
  target: string,
): string[] {
  return limited(mapped.filter((entry) => entry.targets.includes(target)).flatMap((entry) => strings(entry.value)));
}

function productContent(answers: Map<string, SourceAnswer>) {
  const name = first(answers, "products.main_offer");
  if (!name) return [];
  const description = first(answers, "products.offer_summary")
    ?? first(answers, "products.offer_includes")
    ?? name;
  const pricingRefs = ["pricing.currency", "pricing.price", "pricing.price_packages", "pricing.taxes_fees"];
  const deliveryRefs = ["products.delivery_method", "products.delivery_duration", "products.customer_preparation"];
  const render = (references: string[]) => limited(references.flatMap((reference) => {
    const answer = answers.get(reference);
    return answer ? strings(answer.structuredAnswer).map((value) => `${reference}: ${value}`) : [];
  })).join("; ");
  return [{
    name: name.slice(0, 10_000),
    description: description.slice(0, 10_000),
    pricing: render(pricingRefs).slice(0, 10_000) || null,
    delivery: render(deliveryRefs).slice(0, 10_000) || null,
  }];
}

function faqContent(answers: Map<string, SourceAnswer>) {
  const references = ["faq.top_faq", "faq.price_faq", "faq.result_faq", "faq.process_faq"];
  return references.flatMap((reference) => {
    const answer = answers.get(reference);
    if (!answer) return [];
    return strings(answer.structuredAnswer).slice(0, 125).map((value) => ({
      question: reference,
      answer: value.slice(0, 10_000),
    }));
  }).slice(0, 500);
}

function sourceConflictFindings(
  value: PortableCompanyBrainPackageV1,
  answers: Map<string, SourceAnswer>,
): PortableCompanyBrainMappingFinding[] {
  if (!value.permissions) return [];
  const pairs: Array<[keyof typeof value.permissions, string]> = [
    ["askHuman", "permissions.ask_human"],
    ["humanApproval", "permissions.human_approval"],
    ["privateInformation", "permissions.private_info"],
  ];
  return pairs.flatMap(([packageKey, sourceRef]) => {
    const answer = answers.get(sourceRef);
    if (!answer || equalPolicy(value.permissions![packageKey], answer.structuredAnswer)) return [];
    return [{
      code: "SOURCE_CONFLICT" as const,
      sourceRefs: [`package.permissions.${packageKey}`, sourceRef],
      requiresHumanReview: true as const,
      detail: "Canonical permission sources disagree; neither value was silently selected.",
    }];
  });
}

export function mapPortableCompanyBrainPackageToDraft(
  value: PortableCompanyBrainPackageV1,
): PortableCompanyBrainDraftMapping {
  const answers = new Map<string, SourceAnswer>();
  const mappedKnowledge: PortableCompanyBrainMappedKnowledge[] = [];
  const mappingCounts: Record<FrozenMappingMode, number> = {
    DIRECT: 0, NORMALIZE: 0, TRANSFORM: 0, DERIVE: 0, UNMAPPED: 0, RESTRICTED: 0, ASK_HUMAN: 0,
  };

  for (const module of value.modules) {
    for (const answer of module.answers) {
      const sourceRef = `${module.moduleId}.${answer.questionId}`;
      const group = mappingIndex.get(sourceRef);
      if (!group) {
        throw new PortableCompanyBrainMappingError("UNKNOWN_QUESTION_ID", `Unknown frozen mapping key: ${sourceRef}`);
      }
      const sourceAnswer: SourceAnswer = { ...answer, moduleId: module.moduleId };
      answers.set(sourceRef, sourceAnswer);
      mappingCounts[group.mapping] += 1;
      mappedKnowledge.push({
        sourceRef,
        mapping: group.mapping,
        targets: [...group.targets],
        roles: [...group.roles],
        knowledgeType: answer.knowledgeType,
        value: answer.structuredAnswer,
      });
    }
  }

  const name = first(answers, "foundation.business_name");
  const description = first(answers, "foundation.business_intro");
  const industry = first(answers, "foundation.industry");
  const missing = [
    ["foundation.business_name", name],
    ["foundation.business_intro", description],
    ["foundation.industry", industry],
  ].filter(([, answer]) => !answer).map(([reference]) => reference);
  if (missing.length > 0) {
    throw new PortableCompanyBrainMappingError(
      "MAPPING_REQUIRED_FIELD_MISSING",
      `Student Company Brain draft requires confirmed source fields: ${missing.join(", ")}`,
      missing.map(String),
    );
  }

  const conflicts = sourceConflictFindings(value, answers);
  const freshnessFindings = mappedKnowledge
    .filter((entry) => entry.knowledgeType === "operating" || entry.mapping === "ASK_HUMAN")
    .map((entry) => ({
      code: entry.mapping === "ASK_HUMAN" ? "ASK_HUMAN" as const : "FRESHNESS_REVIEW" as const,
      sourceRefs: [entry.sourceRef],
      requiresHumanReview: true as const,
      detail: entry.mapping === "ASK_HUMAN"
        ? "Frozen mapping requires Human Review before future activation."
        : "Operating knowledge requires freshness review before future activation.",
    }));
  const unmappedKnowledge = mappedKnowledge.filter((entry) => entry.mapping === "UNMAPPED");
  const restrictedKnowledge = mappedKnowledge.filter((entry) => entry.mapping === "RESTRICTED");
  const askHumanKnowledge = mappedKnowledge.filter((entry) => entry.mapping === "ASK_HUMAN");
  const classificationFindings: PortableCompanyBrainMappingFinding[] = [
    ...unmappedKnowledge.map((entry) => ({
      code: "UNMAPPED_KNOWLEDGE" as const,
      sourceRefs: [entry.sourceRef],
      requiresHumanReview: true as const,
      detail: "Knowledge is preserved in import provenance and is not dropped.",
    })),
    ...restrictedKnowledge.map((entry) => ({
      code: "RESTRICTED_KNOWLEDGE" as const,
      sourceRefs: [entry.sourceRef],
      requiresHumanReview: true as const,
      detail: "Restricted policy knowledge is preserved outside the active runtime projection.",
    })),
  ];

  const content = CompanyBrainContentV1Schema.parse({
    identity: { name, description },
    industry,
    markets: collectByTarget(mappedKnowledge, "studentBrain.markets"),
    productsAndServices: productContent(answers),
    targetCustomers: collectByTarget(mappedKnowledge, "studentBrain.targetCustomers"),
    customerProblems: collectByTarget(mappedKnowledge, "studentBrain.customerProblems"),
    desiredResults: collectByTarget(mappedKnowledge, "studentBrain.desiredResults"),
    commonObjections: collectByTarget(mappedKnowledge, "studentBrain.commonObjections"),
    sellingPoints: collectByTarget(mappedKnowledge, "studentBrain.sellingPoints"),
    evidenceAndProof: collectByTarget(mappedKnowledge, "studentBrain.evidenceAndProof"),
    faq: faqContent(answers),
    brandVoice: {
      tone: collectByTarget(mappedKnowledge, "studentBrain.brandVoice.tone"),
      preferredLanguage: collectByTarget(mappedKnowledge, "studentBrain.brandVoice.preferredLanguage"),
      prohibitedLanguage: collectByTarget(mappedKnowledge, "studentBrain.brandVoice.prohibitedLanguage"),
    },
    languages: limited([value.language, ...collectByTarget(mappedKnowledge, "studentBrain.languages")]),
    marketingPlatforms: collectByTarget(mappedKnowledge, "studentBrain.marketingPlatforms"),
    businessGoals: collectByTarget(mappedKnowledge, "studentBrain.businessGoals"),
    callsToAction: collectByTarget(mappedKnowledge, "studentBrain.callsToAction"),
    restrictions: collectByTarget(mappedKnowledge, "studentBrain.restrictions"),
    pendingInformation: limited([
      ...conflicts.flatMap((finding) => finding.sourceRefs.map((reference) => `Source conflict: ${reference}`)),
      ...freshnessFindings.flatMap((finding) => finding.sourceRefs.map((reference) => `Human review required: ${reference}`)),
      ...classificationFindings.flatMap((finding) => finding.sourceRefs.map((reference) => `${finding.code}: ${reference}`)),
    ]),
  });

  const result: PortableCompanyBrainMappingResult = {
    mappingContractVersion: "1.0.0",
    mappingKey: "moduleId+questionId",
    processedQuestionCount: mappedKnowledge.length,
    mappingCounts,
    mappedKnowledge,
    unmappedKnowledge,
    restrictedKnowledge,
    askHumanKnowledge,
    conflicts,
    freshnessFindings,
  };
  return { content, result, findings: [...conflicts, ...freshnessFindings, ...classificationFindings] };
}
