import type {
  EmployeeRuntimeProjectionBinding,
} from "./employee-runtime-projection-binding-gate.js";
import type { PortableJsonValue } from "../../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";

export type BoundKnowledgeRequirement =
  | { kind: "KNOWLEDGE"; sourceRef: string; required: boolean }
  | { kind: "SALES_FACT"; factType: string; required: boolean };

export type BoundKnowledgeStatus =
  | "KNOWN"
  | "UNKNOWN"
  | "NEEDS_REVIEW"
  | "CONFLICT"
  | "CONFIGURATION_GAP";

export type BoundKnowledgeDecision =
  | "PROCEED"
  | "ASK_HUMAN"
  | "NEEDS_REVIEW"
  | "CONFLICT"
  | "CONFIGURATION_REQUIRED";

export type BoundKnowledgeAssessmentItem = {
  requirement: BoundKnowledgeRequirement;
  status: BoundKnowledgeStatus;
  decision: BoundKnowledgeDecision;
  message:
    | "KNOWN"
    | "ASK HUMAN / OWNER DECISION REQUIRED"
    | "DATA EXISTS / CURRENT VALIDITY REVIEW REQUIRED"
    | "FLAG CONFLICT / ASK HUMAN"
    | "CONFIGURATION REQUIRED / FAIL CLOSED";
  sourceReferences: string[];
  usableValue?: PortableJsonValue;
};

export type BoundKnowledgeAssessment = {
  assessmentVersion: "1.0.0";
  agentId: EmployeeRuntimeProjectionBinding["agentId"];
  role: EmployeeRuntimeProjectionBinding["role"];
  bindingDigest: string;
  projectionDigest: string;
  decision: BoundKnowledgeDecision;
  providerInvocationAllowed: boolean;
  items: BoundKnowledgeAssessmentItem[];
};

const decisionPriority: Record<BoundKnowledgeDecision, number> = {
  PROCEED: 0,
  NEEDS_REVIEW: 1,
  ASK_HUMAN: 2,
  CONFLICT: 3,
  CONFIGURATION_REQUIRED: 4,
};

function stopped(
  requirement: BoundKnowledgeRequirement,
  status: Exclude<BoundKnowledgeStatus, "KNOWN">,
  decision: Exclude<BoundKnowledgeDecision, "PROCEED">,
  message: Exclude<BoundKnowledgeAssessmentItem["message"], "KNOWN">,
  sourceReferences: string[],
): BoundKnowledgeAssessmentItem {
  return { requirement, status, decision, message, sourceReferences: [...new Set(sourceReferences)].sort() };
}

function missing(requirement: BoundKnowledgeRequirement): BoundKnowledgeAssessmentItem {
  return requirement.required
    ? stopped(requirement, "CONFIGURATION_GAP", "CONFIGURATION_REQUIRED", "CONFIGURATION REQUIRED / FAIL CLOSED", [])
    : stopped(requirement, "UNKNOWN", "ASK_HUMAN", "ASK HUMAN / OWNER DECISION REQUIRED", []);
}

function sourceReferencesFor(
  binding: EmployeeRuntimeProjectionBinding,
  sourceRef: string,
): string[] {
  const conflictReferences = binding.projection.findings
    .filter((finding) => finding.code === "SOURCE_CONFLICT" && finding.sourceRefs.includes(sourceRef))
    .flatMap((finding) => finding.sourceRefs);
  return conflictReferences.length > 0 ? conflictReferences : [sourceRef];
}

function assessKnowledge(
  binding: EmployeeRuntimeProjectionBinding,
  requirement: Extract<BoundKnowledgeRequirement, { kind: "KNOWLEDGE" }>,
): BoundKnowledgeAssessmentItem {
  const knowledge = binding.projection.knowledge.find((item) => item.source.sourceRef === requirement.sourceRef);
  if (!knowledge) {
    const restricted = binding.projection.restrictedBoundaries.some((item) => item.source.sourceRef === requirement.sourceRef);
    return restricted
      ? stopped(requirement, "UNKNOWN", "ASK_HUMAN", "ASK HUMAN / OWNER DECISION REQUIRED", [requirement.sourceRef])
      : missing(requirement);
  }
  const references = sourceReferencesFor(binding, requirement.sourceRef);
  switch (knowledge.state) {
    case "CONFIRMED":
      return { requirement, status: "KNOWN", decision: "PROCEED", message: "KNOWN", sourceReferences: references,
        usableValue: knowledge.value };
    case "FRESHNESS_REVIEW":
      return stopped(requirement, "NEEDS_REVIEW", "NEEDS_REVIEW", "DATA EXISTS / CURRENT VALIDITY REVIEW REQUIRED", references);
    case "SOURCE_CONFLICT":
      return stopped(requirement, "CONFLICT", "CONFLICT", "FLAG CONFLICT / ASK HUMAN", references);
    case "ASK_HUMAN":
    case "UNMAPPED":
      return stopped(requirement, "UNKNOWN", "ASK_HUMAN", "ASK HUMAN / OWNER DECISION REQUIRED", references);
  }
}

function assessSalesFact(
  binding: EmployeeRuntimeProjectionBinding,
  requirement: Extract<BoundKnowledgeRequirement, { kind: "SALES_FACT" }>,
): BoundKnowledgeAssessmentItem {
  if (binding.role !== "sales") return missing(requirement);
  const fact = binding.projection.salesFacts?.find((item) => item.factType === requirement.factType);
  if (!fact || fact.state === "CONFIGURATION_GAP") return missing(requirement);
  const references = fact.sourceReferences.map((source) => source.sourceRef);
  switch (fact.state) {
    case "CONFIRMED":
      return { requirement, status: "KNOWN", decision: "PROCEED", message: "KNOWN",
        sourceReferences: [...new Set(references)].sort(), usableValue: fact.value };
    case "FRESHNESS_REVIEW":
      return stopped(requirement, "NEEDS_REVIEW", "NEEDS_REVIEW", "DATA EXISTS / CURRENT VALIDITY REVIEW REQUIRED", references);
    case "SOURCE_CONFLICT":
      return stopped(requirement, "CONFLICT", "CONFLICT", "FLAG CONFLICT / ASK HUMAN", references);
    case "ASK_HUMAN":
    case "UNMAPPED":
      return stopped(requirement, "UNKNOWN", "ASK_HUMAN", "ASK HUMAN / OWNER DECISION REQUIRED", references);
  }
}

/**
 * Pure, deterministic pre-provider gate for an already verified Employee Runtime binding.
 * It never invents a fact and never exposes a non-confirmed value as usable knowledge.
 */
export class EmployeeRuntimeKnowledgeStateGate {
  evaluate(
    binding: EmployeeRuntimeProjectionBinding,
    requirements: readonly BoundKnowledgeRequirement[],
  ): BoundKnowledgeAssessment {
    const items = requirements.map((requirement) => requirement.kind === "KNOWLEDGE"
      ? assessKnowledge(binding, requirement)
      : assessSalesFact(binding, requirement));
    const decision = items.reduce<BoundKnowledgeDecision>(
      (current, item) => decisionPriority[item.decision] > decisionPriority[current] ? item.decision : current,
      "PROCEED",
    );
    return {
      assessmentVersion: "1.0.0",
      agentId: binding.agentId,
      role: binding.role,
      bindingDigest: binding.bindingDigest,
      projectionDigest: binding.projectionDigest,
      decision,
      providerInvocationAllowed: decision === "PROCEED",
      items,
    };
  }
}
