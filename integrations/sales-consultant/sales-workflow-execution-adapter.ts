import { createHash, randomUUID } from "node:crypto";

import { createLocalCatalogs } from "ai-sales-consultant-master/presentation";
import { isWorkflowStageEligibleForFollowUp } from "ai-sales-consultant-master/workflow";
import { z } from "zod";

import { EmployeeRuntimeProjectionBindingGate } from "../../core/company-brain/binding/employee-runtime-projection-binding-gate.js";
import type { ApplicationDatabase, SqlExecutor } from "../../database/database.js";
import { canonicalizeJson } from "../../schemas/company-brain/portable/v1/canonical-json.js";
import type { PortableJsonValue } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { buildSalesCoreRuntimeDocument, type FrozenSalesFactType } from "./sales-projection-compatibility-bridge.js";
import {
  SalesWorkflowConfigurationService,
  type ResolvedSalesWorkflow,
} from "./sales-workflow-configuration.js";

export const SALES_WORKFLOW_EXECUTION_ADAPTER_VERSION = "1.0.0" as const;

export const SALES_WORKFLOW_STEP_TYPES = [
  "SEND_INFORMATION",
  "SEND_CURRENT_AVAILABILITY",
  "ASK_QUESTION",
  "WAIT_FOR_CUSTOMER",
  "NEED_DISCOVERY",
  "QUALIFY",
  "DETECT_INTENT",
  "HANDLE_OBJECTION",
  "FOLLOW_UP",
  "SET_LEAD_STATUS",
  "SET_NEXT_ACTION",
  "HUMAN_HANDOFF",
  "END_WORKFLOW",
] as const;

export const SALES_WORKFLOW_CONDITIONS = [
  "STEP_COMPLETED",
  "customer_reply_received",
  "date_selected",
  "question_detected",
  "objection_detected",
  "purchase_intent",
  "payment_intent",
  "discount_request",
  "complaint",
  "strong_emotion",
  "high_risk_commitment",
  "unknown_fact",
  "explicit_human_request",
  "no_reply",
  "human_resolved",
  "return_to_ai",
] as const;

const StepTypeSchema = z.enum(SALES_WORKFLOW_STEP_TYPES);
const ConditionSchema = z.enum(SALES_WORKFLOW_CONDITIONS);
const LeadStageSchema = z.enum(["NEW", "ENGAGED", "DISCOVERY", "QUALIFIED", "SALES_READY", "NURTURE", "CONVERTED", "CLOSED_LOST"]);
const FactSourceSchema = z.object({
  kind: z.literal("ACTIVE_COMPANY_BRAIN_FACT"),
  factType: z.enum(["PRODUCT_SERVICE_INFO", "AVAILABILITY"]),
}).strict();
const CopySourceSchema = z.object({
  kind: z.literal("APPROVED_WORKFLOW_COPY"),
  copyKey: z.enum(["CHOOSE_DATE", "DISCOVERY", "OBJECTION", "FOLLOW_UP"]),
}).strict();
const CapabilitySourceSchema = z.object({
  kind: z.literal("FROZEN_SALES_CAPABILITY"),
  capability: z.enum(["NEED_DISCOVERY", "QUALIFY", "DETECT_INTENT", "HANDLE_OBJECTION", "FOLLOW_UP", "HUMAN_HANDOFF"]),
}).strict();
const StateSourceSchema = z.object({
  kind: z.literal("WORKFLOW_STATE"),
  value: z.string().trim().min(1).max(200),
}).strict();
const NoneSourceSchema = z.object({ kind: z.literal("NONE") }).strict();

export const SalesWorkflowExecutionStepSchema = z.object({
  stepId: z.string().trim().min(1).max(80),
  type: StepTypeSchema,
  source: z.discriminatedUnion("kind", [FactSourceSchema, CopySourceSchema, CapabilitySourceSchema, StateSourceSchema, NoneSourceSchema]),
  transitions: z.array(z.object({
    condition: ConditionSchema,
    targetStepId: z.string().trim().min(1).max(80).nullable(),
  }).strict()).max(20),
  failCondition: z.enum(["FAIL_CLOSED", "ASK_HUMAN"]),
  humanBoundary: z.enum(["NONE", "HUMAN_HANDOFF_REQUIRED", "AI_STOP_REQUIRED"]),
}).strict();

export const SalesWorkflowExecutionPlanSchema = z.object({
  schemaVersion: z.literal(SALES_WORKFLOW_EXECUTION_ADAPTER_VERSION),
  workflowSource: z.enum(["COMPANY_BRAIN_DEFAULT", "CUSTOM"]),
  workflowId: z.string().trim().min(1),
  workflowVersion: z.number().int().positive().nullable(),
  workflowName: z.string().trim().min(1),
  workflowConfigurationDigest: z.string().regex(/^[0-9a-f]{64}$/),
  sourceCompanyBrainVersionId: z.string().uuid(),
  sourceCompanyBrainDigest: z.string().regex(/^[0-9a-f]{64}$/),
  initialStepId: z.string().trim().min(1),
  humanHandoffStepId: z.string().trim().min(1),
  returnToAiStepId: z.string().trim().min(1),
  followUpEligibleStages: z.array(LeadStageSchema)
    .refine((stages) => new Set(stages).size === stages.length, "Duplicate follow-up stage"),
  steps: z.array(SalesWorkflowExecutionStepSchema).min(1).max(50),
}).strict().superRefine((plan, context) => {
  const ids = plan.steps.map((step) => step.stepId);
  const unique = new Set(ids);
  if (unique.size !== ids.length) context.addIssue({ code: "custom", path: ["steps"], message: "Workflow execution step IDs must be unique." });
  for (const id of [plan.initialStepId, plan.humanHandoffStepId, plan.returnToAiStepId]) {
    if (!unique.has(id)) context.addIssue({ code: "custom", path: ["steps"], message: `Unknown required step: ${id}` });
  }
  for (const step of plan.steps) {
    for (const transition of step.transitions) {
      if (transition.targetStepId !== null && !unique.has(transition.targetStepId)) {
        context.addIssue({ code: "custom", path: ["steps", step.stepId], message: `Unknown transition target: ${transition.targetStepId}` });
      }
    }
  }
  const handoff = plan.steps.find((step) => step.stepId === plan.humanHandoffStepId);
  if (handoff?.type !== "HUMAN_HANDOFF" || handoff.humanBoundary !== "AI_STOP_REQUIRED") {
    context.addIssue({ code: "custom", path: ["humanHandoffStepId"], message: "Human Handoff must enforce AI STOP." });
  }
});

export type SalesWorkflowCondition = z.infer<typeof ConditionSchema>;
export type SalesWorkflowExecutionStep = z.infer<typeof SalesWorkflowExecutionStepSchema>;
export type SalesWorkflowExecutionPlan = z.infer<typeof SalesWorkflowExecutionPlanSchema>;
export type SalesWorkflowOwnerMode = "AI" | "WAITING_HUMAN" | "HUMAN";
export type SalesWorkflowExecutionStatus = "RUNNING" | "WAITING_FOR_CUSTOMER" | "WAITING_HUMAN" | "HUMAN_OWNED" | "COMPLETED" | "FAILED_CLOSED";

export interface SalesWorkflowCapabilityResult {
  outcome: "COMPLETED" | "HANDOFF_REQUIRED";
  outboundText?: string;
  factType?: "PRODUCT_SERVICE_INFO" | "AVAILABILITY";
  factId?: string;
  sourceReference?: string;
  leadStatus?: string;
  nextAction?: string;
  handoffReason?: string;
}

export interface SalesWorkflowCapabilityPort {
  assertAuthority(plan: SalesWorkflowExecutionPlan): Promise<void>;
  execute(step: SalesWorkflowExecutionStep, language: "zh" | "en", context: {
    plan: SalesWorkflowExecutionPlan;
    leadStatus: string;
    observationCondition: SalesWorkflowCondition | null;
  }): Promise<SalesWorkflowCapabilityResult>;
}

export interface SalesWorkflowExecutionRecord {
  executionId: string;
  companyId: string;
  externalContactId: string;
  plan: SalesWorkflowExecutionPlan;
  currentStepId: string;
  lastTransition: string;
  nextExpectedAction: string;
  ownerMode: SalesWorkflowOwnerMode;
  status: SalesWorkflowExecutionStatus;
  leadStatus: string;
  nextAction: string | null;
  handoffState: null | {
    handoffId: string;
    signalId: string;
    signalType: string;
    triggeringMessageId: string;
    state: "OPEN" | "HUMAN_OWNED" | "RESOLVED_BY_HUMAN" | "RETURNED_TO_AI";
    resolvedBy: string | null;
    resolutionReason: string | null;
    resolvedAt: string | null;
  };
  state: {
    language: "zh" | "en";
    outputs: Array<{ stepId: string; text: string; factType: string | null; factId: string | null; sourceReference: string | null }>;
  };
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface SalesWorkflowTransitionEvent {
  transitionEventId: string;
  executionId: string;
  sequence: number;
  eventType: string;
  fromStepId: string | null;
  toStepId: string | null;
  condition: string;
  ownerBefore: SalesWorkflowOwnerMode;
  ownerAfter: SalesWorkflowOwnerMode;
  evidence: Record<string, unknown>;
  occurredAt: string;
}

export class SalesWorkflowExecutionError extends Error {
  constructor(readonly code: string, message = "Sales Workflow Execution Adapter failed closed.") {
    super(message);
    this.name = "SalesWorkflowExecutionError";
  }
}

const mandatoryHumanConditions = new Set<SalesWorkflowCondition>([
  "purchase_intent", "payment_intent", "discount_request", "complaint", "strong_emotion",
  "high_risk_commitment", "unknown_fact", "explicit_human_request",
]);

const copy = {
  CHOOSE_DATE: { zh: "你比较方便哪一天？", en: "Which day works better for you?" },
  DISCOVERY: { zh: "请告诉我你目前最在意的需求或顾虑。", en: "Please tell me the need or concern that matters most to you." },
  OBJECTION: { zh: "我理解你的顾虑，我们先根据已确认资料逐项了解。", en: "I understand your concern. Let us review it using confirmed information." },
  FOLLOW_UP: { zh: "想跟进一下；如果你仍有兴趣，我可以继续协助。", en: "Following up in case you would still like help." },
} as const;

type FrozenPresenter = (fact: { fact_id: string; fact_type: string; value: unknown }, catalog: unknown) => { text?: string };

function valueDigest(value: unknown): string {
  return createHash("sha256").update(canonicalizeJson(value as PortableJsonValue), "utf8").digest("hex");
}

export interface SalesCurrentAvailabilityAuthority {
  authorityId: string;
  companyId: string;
  sourceCompanyBrainVersionId: string;
  sourceCompanyBrainDigest: string;
  sourceReference: string;
  availabilityValueDigest: string;
  approvedBy: string;
  approvalReason: string;
  approvedAt: string;
  expiresAt: string;
}

interface AvailabilityAuthorityRow {
  authorityId: string;
  companyId: string;
  sourceCompanyBrainVersionId: string;
  sourceCompanyBrainDigest: string;
  sourceReference: string;
  availabilityValueDigest: string;
  approvedBy: string;
  approvalReason: string;
  approvedAt: Date | string;
  expiresAt: Date | string;
}

const selectAvailabilityAuthority = `SELECT authority_id AS "authorityId",company_id::text AS "companyId",
  source_company_brain_version_id::text AS "sourceCompanyBrainVersionId",source_company_brain_digest AS "sourceCompanyBrainDigest",
  source_reference AS "sourceReference",availability_value_digest AS "availabilityValueDigest",approved_by AS "approvedBy",
  approval_reason AS "approvalReason",approved_at AS "approvedAt",expires_at AS "expiresAt"
  FROM sales_current_availability_authorities`;

function mapAvailabilityAuthority(row: AvailabilityAuthorityRow): SalesCurrentAvailabilityAuthority {
  return { ...row, approvedAt: iso(row.approvedAt), expiresAt: iso(row.expiresAt) };
}

/**
 * Records a time-bounded Human confirmation of the current availability value
 * in the ACTIVE Company Brain. Only the digest and source binding are stored;
 * the business value remains owned by Company Brain.
 */
export class SalesCurrentAvailabilityAuthorityService {
  readonly #clock: () => string;
  readonly #idFactory: () => string;

  constructor(readonly database: ApplicationDatabase, options: { clock?: () => string; idFactory?: () => string } = {}) {
    this.#clock = options.clock ?? (() => new Date().toISOString());
    this.#idFactory = options.idFactory ?? randomUUID;
  }

  async approve(input: { companyId: string; approvedBy: string; approvalReason: string; expiresAt: string }): Promise<SalesCurrentAvailabilityAuthority> {
    const approvedAt = this.#clock();
    if (Date.parse(input.expiresAt) <= Date.parse(approvedAt)) throw new SalesWorkflowExecutionError("CURRENT_AVAILABILITY_EXPIRY_INVALID");
    const binding = await new EmployeeRuntimeProjectionBindingGate(this.database).bind("sales-consultant", input.companyId);
    const projected = binding.projection.salesFacts?.find((fact) => fact.factType === "AVAILABILITY");
    if (!projected || projected.state === "SOURCE_CONFLICT" || projected.state === "CONFIGURATION_GAP"
      || projected.sourceReferences.length !== 1) throw new SalesWorkflowExecutionError("CURRENT_AVAILABILITY_AUTHORITY_AMBIGUOUS");
    normalizedAvailability(projected.value);
    const sourceReference = projected.sourceReferences[0]!.sourceRef;
    const authorityId = this.#idFactory();
    await this.database.query(`INSERT INTO sales_current_availability_authorities(authority_id,company_id,
      source_company_brain_version_id,source_company_brain_digest,source_reference,availability_value_digest,
      approved_by,approval_reason,approved_at,expires_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [authorityId, input.companyId, binding.companyBrain.activeBrainVersionId, binding.companyBrain.activeBrainDigest,
      sourceReference, valueDigest(projected.value), input.approvedBy.trim(), input.approvalReason.trim(), approvedAt, input.expiresAt]);
    return (await this.get(authorityId))!;
  }

  async get(authorityId: string): Promise<SalesCurrentAvailabilityAuthority | null> {
    const result = await this.database.query<AvailabilityAuthorityRow>(`${selectAvailabilityAuthority} WHERE authority_id=$1`, [authorityId]);
    return result.rows[0] ? mapAvailabilityAuthority(result.rows[0]) : null;
  }

  async requireCurrent(input: { companyId: string; sourceCompanyBrainVersionId: string; sourceCompanyBrainDigest: string;
    sourceReference: string; availabilityValue: unknown }): Promise<SalesCurrentAvailabilityAuthority> {
    const result = await this.database.query<AvailabilityAuthorityRow>(`${selectAvailabilityAuthority}
      WHERE company_id=$1 AND source_company_brain_version_id=$2 AND source_company_brain_digest=$3
        AND source_reference=$4 AND availability_value_digest=$5 AND expires_at>$6
      ORDER BY approved_at DESC LIMIT 1`, [input.companyId, input.sourceCompanyBrainVersionId,
      input.sourceCompanyBrainDigest, input.sourceReference, valueDigest(input.availabilityValue), this.#clock()]);
    if (!result.rows[0]) throw new SalesWorkflowExecutionError("CURRENT_AVAILABILITY_HUMAN_CONFIRMATION_REQUIRED");
    return mapAvailabilityAuthority(result.rows[0]);
  }
}

async function frozenPresenter(): Promise<FrozenPresenter> {
  const entry = import.meta.resolve("ai-sales-consultant-master");
  const module = await import(new URL("../response-runtime/public-facts.mjs", entry).href) as { presentFact?: FrozenPresenter };
  if (typeof module.presentFact !== "function") throw new SalesWorkflowExecutionError("FROZEN_PRESENTER_UNAVAILABLE");
  return module.presentFact;
}

function normalizedAvailability(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new SalesWorkflowExecutionError("CURRENT_AVAILABILITY_NOT_PRESENTABLE");
  const candidates = (value as Record<string, unknown>).availability;
  if (!Array.isArray(candidates) || candidates.length !== 1) throw new SalesWorkflowExecutionError("CURRENT_AVAILABILITY_AMBIGUOUS");
  const current = candidates[0];
  if (!current || typeof current !== "object" || Array.isArray(current)) throw new SalesWorkflowExecutionError("CURRENT_AVAILABILITY_NOT_PRESENTABLE");
  return current;
}

export class FrozenSalesWorkflowCapabilityAdapter implements SalesWorkflowCapabilityPort {
  readonly availabilityAuthorities: SalesCurrentAvailabilityAuthorityService;

  constructor(readonly database: ApplicationDatabase, readonly companyId: string,
    options: { availabilityAuthorities?: SalesCurrentAvailabilityAuthorityService } = {}) {
    this.availabilityAuthorities = options.availabilityAuthorities ?? new SalesCurrentAvailabilityAuthorityService(database);
  }

  async #bridge(plan: SalesWorkflowExecutionPlan) {
    const binding = await new EmployeeRuntimeProjectionBindingGate(this.database).bind("sales-consultant", this.companyId);
    if (binding.companyBrain.activeBrainVersionId !== plan.sourceCompanyBrainVersionId
      || binding.companyBrain.activeBrainDigest !== plan.sourceCompanyBrainDigest) {
      throw new SalesWorkflowExecutionError("WORKFLOW_ACTIVE_COMPANY_BRAIN_BINDING_STALE");
    }
    return { binding, bridge: buildSalesCoreRuntimeDocument(binding) };
  }

  async assertAuthority(plan: SalesWorkflowExecutionPlan): Promise<void> {
    await this.#bridge(plan);
  }

  async #present(plan: SalesWorkflowExecutionPlan, factType: "PRODUCT_SERVICE_INFO" | "AVAILABILITY", language: "zh" | "en") {
    const { binding, bridge } = await this.#bridge(plan);
    const fact = bridge.document.facts.find((candidate) => candidate.fact_type === factType);
    if (!fact) throw new SalesWorkflowExecutionError(`WORKFLOW_${factType}_NOT_CONFIRMED`);
    let value: unknown = fact.value;
    let sourceReference = fact.source_reference;
    if (factType === "AVAILABILITY") {
      const projected = binding.projection.salesFacts?.find((candidate) => candidate.factType === "AVAILABILITY");
      if (!projected || projected.sourceReferences.length !== 1) throw new SalesWorkflowExecutionError("CURRENT_AVAILABILITY_AUTHORITY_AMBIGUOUS");
      const authority = await this.availabilityAuthorities.requireCurrent({ companyId: this.companyId,
        sourceCompanyBrainVersionId: plan.sourceCompanyBrainVersionId, sourceCompanyBrainDigest: plan.sourceCompanyBrainDigest,
        sourceReference: projected.sourceReferences[0]!.sourceRef, availabilityValue: projected.value });
      value = normalizedAvailability(projected.value);
      sourceReference = `${fact.source_reference}:availability-authority:${authority.authorityId}`;
    } else if (fact.state !== "CONFIRMED") {
      throw new SalesWorkflowExecutionError(`WORKFLOW_${factType}_NOT_CONFIRMED`);
    }
    const catalogs = createLocalCatalogs() as Record<string, unknown>;
    const catalog = catalogs[language];
    if (!catalog) throw new SalesWorkflowExecutionError("FROZEN_PRESENTATION_LANGUAGE_UNAVAILABLE");
    let rendered: { text?: string };
    try { rendered = (await frozenPresenter())({ fact_id: fact.fact_id, fact_type: fact.fact_type, value }, catalog); }
    catch (error) {
      if (error instanceof SalesWorkflowExecutionError) throw error;
      throw new SalesWorkflowExecutionError("FROZEN_FACT_PRESENTATION_REJECTED");
    }
    if (typeof rendered.text !== "string" || !rendered.text.trim()) throw new SalesWorkflowExecutionError("FROZEN_FACT_PRESENTATION_EMPTY");
    return { text: rendered.text, fact: { ...fact, source_reference: sourceReference } };
  }

  async execute(step: SalesWorkflowExecutionStep, language: "zh" | "en", context: {
    plan: SalesWorkflowExecutionPlan;
    leadStatus: string;
    observationCondition: SalesWorkflowCondition | null;
  }): Promise<SalesWorkflowCapabilityResult> {
    if (step.type === "SEND_INFORMATION" || step.type === "SEND_CURRENT_AVAILABILITY") {
      if (step.source.kind !== "ACTIVE_COMPANY_BRAIN_FACT") throw new SalesWorkflowExecutionError("WORKFLOW_FACT_SOURCE_REQUIRED");
      const plan = this.#activePlan;
      if (!plan) throw new SalesWorkflowExecutionError("WORKFLOW_CAPABILITY_PLAN_NOT_BOUND");
      const presented = await this.#present(plan, step.source.factType, language);
      return { outcome: "COMPLETED", outboundText: presented.text, factType: step.source.factType,
        factId: presented.fact.fact_id, sourceReference: presented.fact.source_reference };
    }
    if (step.type === "ASK_QUESTION") {
      if (step.source.kind !== "APPROVED_WORKFLOW_COPY") throw new SalesWorkflowExecutionError("WORKFLOW_COPY_SOURCE_REQUIRED");
      return { outcome: "COMPLETED", outboundText: copy[step.source.copyKey][language] };
    }
    if (step.type === "NEED_DISCOVERY" || step.type === "HANDLE_OBJECTION" || step.type === "FOLLOW_UP") {
      if (step.source.kind !== "FROZEN_SALES_CAPABILITY" || step.source.capability !== step.type) {
        throw new SalesWorkflowExecutionError("WORKFLOW_FROZEN_CAPABILITY_SOURCE_REQUIRED");
      }
      if (step.type === "FOLLOW_UP") {
        const frozenWorkflowView = { follow_up_eligible_stages: context.plan.followUpEligibleStages };
        if (context.observationCondition !== "no_reply"
          || !isWorkflowStageEligibleForFollowUp(frozenWorkflowView, context.leadStatus)) {
          throw new SalesWorkflowExecutionError("WORKFLOW_FROZEN_FOLLOW_UP_POLICY_REJECTED");
        }
      }
      const key = step.type === "NEED_DISCOVERY" ? "DISCOVERY" : step.type === "HANDLE_OBJECTION" ? "OBJECTION" : "FOLLOW_UP";
      return { outcome: "COMPLETED", outboundText: copy[key][language] };
    }
    if (step.type === "QUALIFY" || step.type === "DETECT_INTENT") {
      if (step.source.kind !== "FROZEN_SALES_CAPABILITY" || step.source.capability !== step.type) {
        throw new SalesWorkflowExecutionError("WORKFLOW_FROZEN_CAPABILITY_SOURCE_REQUIRED");
      }
      return { outcome: "COMPLETED" };
    }
    if (step.type === "SET_LEAD_STATUS") {
      if (step.source.kind !== "WORKFLOW_STATE") throw new SalesWorkflowExecutionError("WORKFLOW_STATE_SOURCE_REQUIRED");
      return { outcome: "COMPLETED", leadStatus: step.source.value };
    }
    if (step.type === "SET_NEXT_ACTION") {
      if (step.source.kind !== "WORKFLOW_STATE") throw new SalesWorkflowExecutionError("WORKFLOW_STATE_SOURCE_REQUIRED");
      return { outcome: "COMPLETED", nextAction: step.source.value };
    }
    if (step.type === "HUMAN_HANDOFF") {
      if (step.source.kind !== "FROZEN_SALES_CAPABILITY" || step.source.capability !== "HUMAN_HANDOFF") {
        throw new SalesWorkflowExecutionError("WORKFLOW_FROZEN_CAPABILITY_SOURCE_REQUIRED");
      }
      return { outcome: "HANDOFF_REQUIRED", handoffReason: "MANDATORY_HUMAN_SIGNAL" };
    }
    return { outcome: "COMPLETED" };
  }

  #activePlan: SalesWorkflowExecutionPlan | null = null;
  bind(plan: SalesWorkflowExecutionPlan): this { this.#activePlan = plan; return this; }
}

const step = (stepId: string, type: typeof SALES_WORKFLOW_STEP_TYPES[number], source: SalesWorkflowExecutionStep["source"],
  transitions: SalesWorkflowExecutionStep["transitions"], humanBoundary: SalesWorkflowExecutionStep["humanBoundary"] = "NONE") =>
  SalesWorkflowExecutionStepSchema.parse({ stepId, type, source, transitions, failCondition: "FAIL_CLOSED", humanBoundary });

export function buildNexRepFastTrackExecutionPlan(workflow: ResolvedSalesWorkflow): SalesWorkflowExecutionPlan {
  const completed = (targetStepId: string | null) => [{ condition: "STEP_COMPLETED" as const, targetStepId }];
  const waitTransitions = [
    { condition: "date_selected" as const, targetStepId: "qualify-interest" },
    { condition: "question_detected" as const, targetStepId: "answer-product-question" },
    { condition: "objection_detected" as const, targetStepId: "discover-concern" },
    { condition: "no_reply" as const, targetStepId: "follow-up" },
    { condition: "customer_reply_received" as const, targetStepId: "detect-intent" },
    ...["purchase_intent", "payment_intent", "discount_request", "complaint", "strong_emotion", "high_risk_commitment", "unknown_fact", "explicit_human_request"]
      .map((condition) => ({ condition: condition as SalesWorkflowCondition, targetStepId: "human-handoff" })),
  ];
  return SalesWorkflowExecutionPlanSchema.parse({
    schemaVersion: SALES_WORKFLOW_EXECUTION_ADAPTER_VERSION,
    workflowSource: workflow.source,
    workflowId: workflow.workflowId,
    workflowVersion: workflow.version,
    workflowName: workflow.name,
    workflowConfigurationDigest: workflow.configurationDigest,
    sourceCompanyBrainVersionId: workflow.sourceCompanyBrainVersionId,
    sourceCompanyBrainDigest: workflow.sourceCompanyBrainDigest,
    initialStepId: "lead-in",
    humanHandoffStepId: "human-handoff",
    returnToAiStepId: "post-human-wait",
    followUpEligibleStages: workflow.frozenConfiguration.follow_up_eligible_stages,
    steps: [
      step("lead-in", "SEND_INFORMATION", { kind: "ACTIVE_COMPANY_BRAIN_FACT", factType: "PRODUCT_SERVICE_INFO" }, completed("current-availability")),
      step("current-availability", "SEND_CURRENT_AVAILABILITY", { kind: "ACTIVE_COMPANY_BRAIN_FACT", factType: "AVAILABILITY" }, completed("choose-date")),
      step("choose-date", "ASK_QUESTION", { kind: "APPROVED_WORKFLOW_COPY", copyKey: "CHOOSE_DATE" }, completed("wait-for-date")),
      step("wait-for-date", "WAIT_FOR_CUSTOMER", { kind: "NONE" }, waitTransitions),
      step("detect-intent", "DETECT_INTENT", { kind: "FROZEN_SALES_CAPABILITY", capability: "DETECT_INTENT" }, completed("wait-for-date")),
      step("answer-product-question", "SEND_INFORMATION", { kind: "ACTIVE_COMPANY_BRAIN_FACT", factType: "PRODUCT_SERVICE_INFO" }, completed("choose-date")),
      step("discover-concern", "NEED_DISCOVERY", { kind: "FROZEN_SALES_CAPABILITY", capability: "NEED_DISCOVERY" }, completed("handle-objection")),
      step("handle-objection", "HANDLE_OBJECTION", { kind: "FROZEN_SALES_CAPABILITY", capability: "HANDLE_OBJECTION" }, completed("choose-date")),
      step("follow-up", "FOLLOW_UP", { kind: "FROZEN_SALES_CAPABILITY", capability: "FOLLOW_UP" }, completed("wait-for-date")),
      step("qualify-interest", "QUALIFY", { kind: "FROZEN_SALES_CAPABILITY", capability: "QUALIFY" }, completed("set-interested")),
      step("set-interested", "SET_LEAD_STATUS", { kind: "WORKFLOW_STATE", value: "ENGAGED" }, completed("registration-next-action")),
      step("registration-next-action", "SET_NEXT_ACTION", { kind: "WORKFLOW_STATE", value: "CONTINUE_REGISTRATION_PATH" }, completed("wait-registration")),
      step("wait-registration", "WAIT_FOR_CUSTOMER", { kind: "NONE" }, waitTransitions),
      step("human-handoff", "HUMAN_HANDOFF", { kind: "FROZEN_SALES_CAPABILITY", capability: "HUMAN_HANDOFF" }, [], "AI_STOP_REQUIRED"),
      step("post-human-wait", "WAIT_FOR_CUSTOMER", { kind: "NONE" }, waitTransitions),
      step("end-workflow", "END_WORKFLOW", { kind: "NONE" }, []),
    ],
  });
}

interface ExecutionRow {
  executionId: string;
  companyId: string;
  externalContactId: string;
  executionPlan: unknown;
  currentStepId: string;
  lastTransition: string;
  nextExpectedAction: string;
  ownerMode: SalesWorkflowOwnerMode;
  status: SalesWorkflowExecutionStatus;
  leadStatus: string;
  nextAction: string | null;
  handoffState: unknown;
  state: unknown;
  revision: number;
  createdAt: Date | string;
  updatedAt: Date | string;
}

const selectExecution = `SELECT execution_id AS "executionId",company_id::text AS "companyId",external_contact_id AS "externalContactId",
  execution_plan AS "executionPlan",current_step_id AS "currentStepId",last_transition AS "lastTransition",
  next_expected_action AS "nextExpectedAction",owner_mode AS "ownerMode",status,lead_status AS "leadStatus",
  next_action AS "nextAction",handoff_state AS "handoffState",state,revision,created_at AS "createdAt",updated_at AS "updatedAt"
  FROM sales_workflow_executions`;

function iso(value: Date | string): string { return value instanceof Date ? value.toISOString() : new Date(value).toISOString(); }

function mapExecution(row: ExecutionRow): SalesWorkflowExecutionRecord {
  const state = row.state as SalesWorkflowExecutionRecord["state"];
  if (!state || !["zh", "en"].includes(state.language) || !Array.isArray(state.outputs)) throw new SalesWorkflowExecutionError("WORKFLOW_EXECUTION_STATE_CORRUPT");
  return { executionId: row.executionId, companyId: row.companyId, externalContactId: row.externalContactId,
    plan: SalesWorkflowExecutionPlanSchema.parse(row.executionPlan), currentStepId: row.currentStepId,
    lastTransition: row.lastTransition, nextExpectedAction: row.nextExpectedAction, ownerMode: row.ownerMode,
    status: row.status, leadStatus: row.leadStatus, nextAction: row.nextAction,
    handoffState: row.handoffState as SalesWorkflowExecutionRecord["handoffState"], state, revision: row.revision,
    createdAt: iso(row.createdAt), updatedAt: iso(row.updatedAt) };
}

function targetFor(stepValue: SalesWorkflowExecutionStep, condition: SalesWorkflowCondition): string | null | undefined {
  return stepValue.transitions.find((transition) => transition.condition === condition)?.targetStepId;
}

export class SalesWorkflowExecutionAdapter {
  readonly #clock: () => string;
  readonly #idFactory: () => string;

  constructor(readonly database: ApplicationDatabase, readonly companyId: string,
    readonly capabilities: SalesWorkflowCapabilityPort,
    options: { clock?: () => string; idFactory?: () => string } = {}) {
    this.#clock = options.clock ?? (() => new Date().toISOString());
    this.#idFactory = options.idFactory ?? randomUUID;
  }

  async getByContact(externalContactId: string, sql: SqlExecutor = this.database): Promise<SalesWorkflowExecutionRecord | null> {
    const result = await sql.query<ExecutionRow>(`${selectExecution} WHERE company_id=$1 AND external_contact_id=$2`, [this.companyId, externalContactId]);
    return result.rows[0] ? mapExecution(result.rows[0]) : null;
  }

  async get(executionId: string, sql: SqlExecutor = this.database): Promise<SalesWorkflowExecutionRecord> {
    const result = await sql.query<ExecutionRow>(`${selectExecution} WHERE company_id=$1 AND execution_id=$2`, [this.companyId, executionId]);
    if (!result.rows[0]) throw new SalesWorkflowExecutionError("WORKFLOW_EXECUTION_NOT_FOUND");
    return mapExecution(result.rows[0]);
  }

  async list(): Promise<SalesWorkflowExecutionRecord[]> {
    const result = await this.database.query<ExecutionRow>(`${selectExecution} WHERE company_id=$1 ORDER BY updated_at DESC`, [this.companyId]);
    return result.rows.map(mapExecution);
  }

  async events(executionId: string): Promise<SalesWorkflowTransitionEvent[]> {
    const result = await this.database.query<any>(`SELECT transition_event_id AS "transitionEventId",execution_id AS "executionId",sequence,
      event_type AS "eventType",from_step_id AS "fromStepId",to_step_id AS "toStepId",condition,
      owner_before AS "ownerBefore",owner_after AS "ownerAfter",evidence,occurred_at AS "occurredAt"
      FROM sales_workflow_transition_events WHERE company_id=$1 AND execution_id=$2 ORDER BY sequence`, [this.companyId, executionId]);
    return result.rows.map((row: any) => ({ ...row, occurredAt: iso(row.occurredAt) }));
  }

  async start(input: { externalContactId: string; language: "zh" | "en" }): Promise<SalesWorkflowExecutionRecord> {
    const existing = await this.getByContact(input.externalContactId);
    if (existing) return this.resume(existing.executionId);
    const workflow = await new SalesWorkflowConfigurationService(this.database).resolve(this.companyId);
    const plan = buildNexRepFastTrackExecutionPlan(workflow);
    if (this.capabilities instanceof FrozenSalesWorkflowCapabilityAdapter) this.capabilities.bind(plan);
    await this.capabilities.assertAuthority(plan);
    const now = this.#clock();
    const executionId = this.#idFactory();
    await this.database.transaction(async (sql) => {
      await sql.query(`INSERT INTO sales_workflow_executions(execution_id,company_id,external_contact_id,workflow_source,workflow_id,
        workflow_version,workflow_name,workflow_configuration_digest,source_company_brain_version_id,source_company_brain_digest,
        execution_plan,current_step_id,last_transition,next_expected_action,owner_mode,status,lead_status,next_action,handoff_state,state,
        revision,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,$13,$14,'AI','RUNNING','NEW',NULL,NULL,$15::jsonb,0,$16,$16)`,
      [executionId, this.companyId, input.externalContactId, plan.workflowSource, plan.workflowId, plan.workflowVersion,
        plan.workflowName, plan.workflowConfigurationDigest, plan.sourceCompanyBrainVersionId, plan.sourceCompanyBrainDigest,
        JSON.stringify(plan), plan.initialStepId, "WORKFLOW_STARTED", plan.initialStepId,
        JSON.stringify({ language: input.language, outputs: [] }), now]);
      await this.#append(sql, { executionId, sequence: 1, eventType: "WORKFLOW_STARTED", fromStepId: null,
        toStepId: plan.initialStepId, condition: "START", ownerBefore: "AI", ownerAfter: "AI",
        evidence: { workflowId: plan.workflowId, workflowVersion: plan.workflowVersion, workflowConfigurationDigest: plan.workflowConfigurationDigest }, occurredAt: now });
    });
    return this.#runAutomatic(await this.get(executionId));
  }

  async resume(executionId: string): Promise<SalesWorkflowExecutionRecord> {
    const current = await this.get(executionId);
    if (this.capabilities instanceof FrozenSalesWorkflowCapabilityAdapter) this.capabilities.bind(current.plan);
    await this.capabilities.assertAuthority(current.plan);
    return current.status === "RUNNING" ? this.#runAutomatic(current) : current;
  }

  async observe(executionId: string, input: { condition: string; messageId: string }): Promise<SalesWorkflowExecutionRecord> {
    const current = await this.get(executionId);
    if (this.capabilities instanceof FrozenSalesWorkflowCapabilityAdapter) this.capabilities.bind(current.plan);
    await this.capabilities.assertAuthority(current.plan);
    const parsed = ConditionSchema.safeParse(input.condition);
    if (!parsed.success) {
      await this.#failClosed(current, "UNKNOWN_TRANSITION", input.messageId);
      throw new SalesWorkflowExecutionError("UNKNOWN_TRANSITION");
    }
    if (current.ownerMode !== "AI") throw new SalesWorkflowExecutionError("AI_STOPPED_HUMAN_OWNS");
    if (current.status !== "WAITING_FOR_CUSTOMER") throw new SalesWorkflowExecutionError("WORKFLOW_NOT_WAITING_FOR_CUSTOMER");
    const stepValue = current.plan.steps.find((candidate) => candidate.stepId === current.currentStepId);
    if (!stepValue || stepValue.type !== "WAIT_FOR_CUSTOMER") throw new SalesWorkflowExecutionError("WORKFLOW_CURRENT_STEP_INVALID");
    const condition = parsed.data;
    const target = mandatoryHumanConditions.has(condition)
      ? current.plan.humanHandoffStepId
      : targetFor(stepValue, condition);
    if (target === undefined || target === null) {
      await this.#failClosed(current, "UNMAPPED_TRANSITION", input.messageId);
      throw new SalesWorkflowExecutionError("UNMAPPED_TRANSITION");
    }
    const advanced = await this.#transition(current, { eventType: "CUSTOMER_OBSERVATION", condition,
      targetStepId: target, ownerAfter: "AI", status: "RUNNING", nextExpectedAction: target,
      evidence: { messageId: input.messageId, mandatoryHumanSignal: mandatoryHumanConditions.has(condition) } });
    return this.#runAutomatic(advanced, { condition, messageId: input.messageId });
  }

  async acceptHumanTakeover(executionId: string, actorId: string): Promise<SalesWorkflowExecutionRecord> {
    const current = await this.get(executionId);
    if (current.ownerMode !== "WAITING_HUMAN" || current.handoffState?.state !== "OPEN") {
      throw new SalesWorkflowExecutionError("WORKFLOW_HANDOFF_NOT_WAITING");
    }
    return this.#transition(current, { eventType: "HUMAN_TAKEOVER", condition: "HUMAN_TAKEOVER", targetStepId: current.currentStepId,
      ownerAfter: "HUMAN", status: "HUMAN_OWNED", nextExpectedAction: "HUMAN_RESOLUTION",
      handoffState: { ...current.handoffState, state: "HUMAN_OWNED" }, evidence: { actorId, handoffId: current.handoffState.handoffId } });
  }

  async resolveHumanHandoff(executionId: string, input: { actorId: string; reason: string; signalId: string }): Promise<SalesWorkflowExecutionRecord> {
    const current = await this.get(executionId);
    if (current.ownerMode !== "HUMAN" || current.handoffState?.state !== "HUMAN_OWNED"
      || current.handoffState.signalId !== input.signalId) throw new SalesWorkflowExecutionError("WORKFLOW_HUMAN_RESOLUTION_BINDING_REJECTED");
    const now = this.#clock();
    return this.#transition(current, { eventType: "RESOLVED_BY_HUMAN", condition: "human_resolved", targetStepId: current.currentStepId,
      ownerAfter: "HUMAN", status: "HUMAN_OWNED", nextExpectedAction: "RETURN_TO_AI",
      handoffState: { ...current.handoffState, state: "RESOLVED_BY_HUMAN", resolvedBy: input.actorId,
        resolutionReason: input.reason, resolvedAt: now }, evidence: { actorId: input.actorId, signalId: input.signalId, reason: input.reason } });
  }

  async returnToAi(executionId: string, actorId: string): Promise<SalesWorkflowExecutionRecord> {
    const current = await this.get(executionId);
    if (current.ownerMode !== "HUMAN" || current.handoffState?.state !== "RESOLVED_BY_HUMAN") {
      throw new SalesWorkflowExecutionError("WORKFLOW_RESOLVED_SIGNAL_REQUIRED");
    }
    const resumed = await this.#transition(current, { eventType: "RETURN_TO_AI", condition: "return_to_ai",
      targetStepId: current.plan.returnToAiStepId, ownerAfter: "AI", status: "RUNNING",
      nextExpectedAction: current.plan.returnToAiStepId,
      handoffState: { ...current.handoffState, state: "RETURNED_TO_AI" },
      evidence: { actorId, signalId: current.handoffState.signalId, handoffId: current.handoffState.handoffId } });
    return this.#runAutomatic(resumed);
  }

  async #runAutomatic(initial: SalesWorkflowExecutionRecord, observation: { condition: SalesWorkflowCondition; messageId: string } | null = null) {
    let current = initial;
    for (let count = 0; count < 50; count += 1) {
      if (current.ownerMode !== "AI") return current;
      const stepValue = current.plan.steps.find((candidate) => candidate.stepId === current.currentStepId);
      if (!stepValue) {
        await this.#failClosed(current, "WORKFLOW_STEP_NOT_FOUND", observation?.messageId ?? "none");
        throw new SalesWorkflowExecutionError("WORKFLOW_STEP_NOT_FOUND");
      }
      if (stepValue.type === "WAIT_FOR_CUSTOMER") {
        current = await this.#transition(current, { eventType: "WAIT_FOR_CUSTOMER", condition: "STEP_COMPLETED",
          targetStepId: stepValue.stepId, ownerAfter: "AI", status: "WAITING_FOR_CUSTOMER",
          nextExpectedAction: "CUSTOMER_REPLY_OR_FOLLOW_UP", evidence: {} });
        return current;
      }
      if (stepValue.type === "END_WORKFLOW") {
        current = await this.#transition(current, { eventType: "WORKFLOW_COMPLETED", condition: "STEP_COMPLETED",
          targetStepId: stepValue.stepId, ownerAfter: "AI", status: "COMPLETED", nextExpectedAction: "NONE", evidence: {} });
        return current;
      }
      let result: SalesWorkflowCapabilityResult;
      try { result = await this.capabilities.execute(stepValue, current.state.language, {
        plan: current.plan,
        leadStatus: current.leadStatus,
        observationCondition: observation?.condition ?? null,
      }); }
      catch (error) {
        await this.#failClosed(current, error instanceof SalesWorkflowExecutionError ? error.code : "WORKFLOW_CAPABILITY_FAILED", observation?.messageId ?? "none");
        throw error;
      }
      if (stepValue.type === "HUMAN_HANDOFF" || result.outcome === "HANDOFF_REQUIRED") {
        const handoffId = this.#idFactory();
        const signalId = this.#idFactory();
        current = await this.#transition(current, { eventType: "HUMAN_HANDOFF", condition: observation?.condition ?? "STEP_COMPLETED",
          targetStepId: stepValue.stepId, ownerAfter: "WAITING_HUMAN", status: "WAITING_HUMAN", nextExpectedAction: "HUMAN_TAKEOVER",
          handoffState: { handoffId, signalId, signalType: observation?.condition ?? "MANDATORY_HUMAN_SIGNAL",
            triggeringMessageId: observation?.messageId ?? "workflow", state: "OPEN", resolvedBy: null, resolutionReason: null, resolvedAt: null },
          evidence: { handoffId, signalId, signalType: observation?.condition ?? "MANDATORY_HUMAN_SIGNAL", aiStop: true } });
        return current;
      }
      const target = targetFor(stepValue, "STEP_COMPLETED");
      if (target === undefined) {
        await this.#failClosed(current, "WORKFLOW_STEP_TRANSITION_MISSING", observation?.messageId ?? "none");
        throw new SalesWorkflowExecutionError("WORKFLOW_STEP_TRANSITION_MISSING");
      }
      const outputs = result.outboundText ? [...current.state.outputs, { stepId: stepValue.stepId, text: result.outboundText,
        factType: result.factType ?? null, factId: result.factId ?? null, sourceReference: result.sourceReference ?? null }] : current.state.outputs;
      current = await this.#transition(current, { eventType: "STEP_COMPLETED", condition: "STEP_COMPLETED", targetStepId: target ?? current.currentStepId,
        ownerAfter: "AI", status: target === null ? "COMPLETED" : "RUNNING", nextExpectedAction: target ?? "NONE",
        ...(result.leadStatus === undefined ? {} : { leadStatus: result.leadStatus }),
        ...(result.nextAction === undefined ? {} : { nextAction: result.nextAction }),
        state: { ...current.state, outputs },
        evidence: { stepType: stepValue.type, factType: result.factType ?? null, factId: result.factId ?? null,
          sourceReference: result.sourceReference ?? null, outboundRecorded: Boolean(result.outboundText) } });
      if (target === null) return current;
    }
    await this.#failClosed(current, "WORKFLOW_LOOP_LIMIT_EXCEEDED", observation?.messageId ?? "none");
    throw new SalesWorkflowExecutionError("WORKFLOW_LOOP_LIMIT_EXCEEDED");
  }

  async #failClosed(current: SalesWorkflowExecutionRecord, reason: string, messageId: string): Promise<void> {
    await this.#transition(current, { eventType: "FAIL_CLOSED", condition: reason, targetStepId: current.currentStepId,
      ownerAfter: current.ownerMode, status: "FAILED_CLOSED", nextExpectedAction: "ASK_HUMAN",
      evidence: { reason, messageId, askHuman: true } });
  }

  async #transition(current: SalesWorkflowExecutionRecord, change: {
    eventType: string;
    condition: string;
    targetStepId: string;
    ownerAfter: SalesWorkflowOwnerMode;
    status: SalesWorkflowExecutionStatus;
    nextExpectedAction: string;
    evidence: Record<string, unknown>;
    leadStatus?: string;
    nextAction?: string;
    handoffState?: SalesWorkflowExecutionRecord["handoffState"];
    state?: SalesWorkflowExecutionRecord["state"];
  }): Promise<SalesWorkflowExecutionRecord> {
    const now = this.#clock();
    await this.database.transaction(async (sql) => {
      const updated = await sql.query(`UPDATE sales_workflow_executions SET current_step_id=$3,last_transition=$4,
        next_expected_action=$5,owner_mode=$6,status=$7,lead_status=$8,next_action=$9,handoff_state=$10::jsonb,
        state=$11::jsonb,revision=revision+1,updated_at=$12 WHERE execution_id=$1 AND revision=$2 RETURNING execution_id`,
      [current.executionId, current.revision, change.targetStepId, change.eventType, change.nextExpectedAction,
        change.ownerAfter, change.status, change.leadStatus ?? current.leadStatus, change.nextAction ?? current.nextAction,
        JSON.stringify(change.handoffState === undefined ? current.handoffState : change.handoffState),
        JSON.stringify(change.state ?? current.state), now]);
      if (updated.rowCount !== 1) throw new SalesWorkflowExecutionError("WORKFLOW_EXECUTION_REVISION_CONFLICT");
      await this.#append(sql, { executionId: current.executionId, sequence: current.revision + 2,
        eventType: change.eventType, fromStepId: current.currentStepId, toStepId: change.targetStepId,
        condition: change.condition, ownerBefore: current.ownerMode, ownerAfter: change.ownerAfter,
        evidence: change.evidence, occurredAt: now });
    });
    return this.get(current.executionId);
  }

  async #append(sql: SqlExecutor, event: Omit<SalesWorkflowTransitionEvent, "transitionEventId">): Promise<void> {
    await sql.query(`INSERT INTO sales_workflow_transition_events(transition_event_id,execution_id,company_id,sequence,event_type,
      from_step_id,to_step_id,condition,owner_before,owner_after,evidence,occurred_at)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12)`,
    [this.#idFactory(), event.executionId, this.companyId, event.sequence, event.eventType, event.fromStepId,
      event.toStepId, event.condition, event.ownerBefore, event.ownerAfter, JSON.stringify(event.evidence), event.occurredAt]);
  }
}
