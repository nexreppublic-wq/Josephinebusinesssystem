import { createHash, randomUUID } from "node:crypto";

import { createCompanyBrainRuntime } from "ai-sales-consultant-master/company-brain-runtime";
import {
  deriveStudentWorkflowConfiguration,
  validateStudentWorkflowConfiguration,
} from "ai-sales-consultant-master/workflow";
import { z } from "zod";

import type { ApplicationDatabase, SqlExecutor } from "../../database/database.js";
import type { PortableJsonValue } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { canonicalizeJson } from "../../schemas/company-brain/portable/v1/canonical-json.js";
import { SalesStudentRuntimeAdapter } from "./student-runtime-adapter.js";
import {
  buildSalesCoreRuntimeDocument,
  SalesCoreRuntimeDocumentSchema,
  type SalesCoreRuntimeDocument,
} from "./sales-projection-compatibility-bridge.js";

export const SALES_WORKFLOW_CONFIGURATION_VERSION = "1.0.0" as const;

export const MANDATORY_HANDOFF_SIGNALS = [
  "PURCHASE_INTENT",
  "PAYMENT",
  "DISCOUNT",
  "COMPLAINT",
  "STRONG_EMOTION",
  "HIGH_RISK_COMMITMENT",
  "UNSUPPORTED_BUSINESS_FACT",
  "HUMAN_REQUEST",
  "UNKNOWN",
] as const;

const WorkflowActionSchema = z.enum([
  "COMPANY_BRAIN_DEFINED_STEP",
  "SEND_COMPANY_BRAIN_PRODUCT_SUMMARY",
  "SEND_COMPANY_BRAIN_NEAREST_SCHEDULES",
  "ASK_CUSTOMER_TO_CHOOSE_DATE",
  "QUALIFY_INTEREST",
  "REGISTRATION_NEXT_STEP",
  "COMPANY_BRAIN_GROUNDED_ANSWER",
  "NEEDS_DISCOVERY",
  "OBJECTION_HANDLING",
  "SCHEDULE_FOLLOW_UP",
  "HUMAN_HANDOFF",
]);

const WorkflowConditionSchema = z.enum([
  "DATE_SELECTED",
  "PRODUCT_QUESTION",
  "CONCERN_EXPRESSED",
  "NO_REPLY",
  "MANDATORY_HUMAN_SIGNAL",
]);

export const SalesWorkflowDefinitionSchema = z.object({
  schemaVersion: z.literal(SALES_WORKFLOW_CONFIGURATION_VERSION),
  steps: z.array(z.object({
    stepId: z.string().trim().min(1).max(80),
    label: z.string().trim().min(1).max(200),
    action: WorkflowActionSchema,
  }).strict()).min(1).max(30),
  branches: z.array(z.object({
    branchId: z.string().trim().min(1).max(80),
    label: z.string().trim().min(1).max(200),
    when: WorkflowConditionSchema,
    actions: z.array(WorkflowActionSchema).min(1).max(10),
    returnToStepId: z.string().trim().min(1).max(80).nullable(),
  }).strict()).min(1).max(20),
  conversionAction: z.object({
    source: z.literal("COMPANY_BRAIN"),
    actionId: z.string().trim().min(1),
  }).strict(),
  qualification: z.object({
    source: z.literal("COMPANY_BRAIN"),
    sourceFactId: z.string().trim().min(1),
    orderedCriteria: z.array(z.string().trim().min(1)).min(1),
  }).strict(),
  followUp: z.object({
    source: z.literal("COMPANY_BRAIN"),
    behavior: z.literal("ACCORDING_TO_APPROVED_POLICY"),
  }).strict(),
  handoff: z.object({
    mandatorySignals: z.array(z.enum(MANDATORY_HANDOFF_SIGNALS))
      .length(MANDATORY_HANDOFF_SIGNALS.length)
      .refine((items) => new Set(items).size === MANDATORY_HANDOFF_SIGNALS.length),
    aiStopRequired: z.literal(true),
    humanTakeoverRequired: z.literal(true),
    returnToAiRequiresResolvedSignal: z.literal(true),
  }).strict(),
}).strict().superRefine((definition, context) => {
  const stepIds = definition.steps.map((step) => step.stepId);
  if (new Set(stepIds).size !== stepIds.length) {
    context.addIssue({ code: "custom", path: ["steps"], message: "Workflow step IDs must be unique." });
  }
  const branchIds = definition.branches.map((branch) => branch.branchId);
  if (new Set(branchIds).size !== branchIds.length) {
    context.addIssue({ code: "custom", path: ["branches"], message: "Workflow branch IDs must be unique." });
  }
  for (const branch of definition.branches) {
    if (branch.returnToStepId !== null && !stepIds.includes(branch.returnToStepId)) {
      context.addIssue({ code: "custom", path: ["branches", branch.branchId], message: "Branch return step is unknown." });
    }
  }
  if (!definition.branches.some((branch) => branch.when === "MANDATORY_HUMAN_SIGNAL"
    && branch.actions.includes("HUMAN_HANDOFF"))) {
    context.addIssue({ code: "custom", path: ["branches"], message: "Mandatory Human Handoff branch is required." });
  }
});

export type SalesWorkflowDefinition = z.infer<typeof SalesWorkflowDefinitionSchema>;
export type SalesWorkflowStatus = "DRAFT" | "PREVIEWED" | "HUMAN_APPROVED" | "ACTIVE" | "SUPERSEDED";

export interface SalesWorkflowRecord {
  workflowId: string;
  companyId: string;
  version: number;
  name: string;
  source: "CUSTOM";
  status: SalesWorkflowStatus;
  naturalLanguageIntent: string;
  definition: SalesWorkflowDefinition;
  sourceCompanyBrainVersionId: string;
  sourceCompanyBrainDigest: string;
  configurationDigest: string;
  createdBy: string;
  createdAt: string;
  previewedAt: string | null;
  approvedAt: string | null;
  activatedAt: string | null;
  supersededAt: string | null;
}

interface WorkflowContext {
  companyId: string;
  sourceCompanyBrainVersionId: string;
  sourceCompanyBrainDigest: string;
  profile: any;
  defaultFrozenConfiguration: any;
  defaultDefinition: SalesWorkflowDefinition;
  defaultDigest: string;
}

export interface ResolvedSalesWorkflow {
  source: "COMPANY_BRAIN_DEFAULT" | "CUSTOM";
  workflowId: string;
  version: number | null;
  name: string;
  configurationDigest: string;
  sourceCompanyBrainVersionId: string;
  sourceCompanyBrainDigest: string;
  definition: SalesWorkflowDefinition;
  frozenConfiguration: any;
  /**
   * Set when an ACTIVE custom workflow was built on an older Company Brain version
   * (the brain was re-imported or edited and activated since). The Company Brain
   * default flow of the current brain is used instead; the custom workflow stays in
   * history and nothing is written. The Owner rebuilds or restores it on the new brain.
   */
  fallback?: { reason: "COMPANY_BRAIN_CHANGED"; workflowId: string; version: number; name: string };
}

/**
 * Creates the Frozen Core compatibility view for an ACTIVE custom execution
 * sequence. It never writes Company Brain and changes only SALES_PROCESS in the
 * ephemeral runtime document; every business-fact value remains byte-equivalent.
 */
export function applyResolvedSalesWorkflowToRuntimeDocument(
  document: SalesCoreRuntimeDocument,
  workflow: ResolvedSalesWorkflow,
): SalesCoreRuntimeDocument {
  if (workflow.source === "COMPANY_BRAIN_DEFAULT") return structuredClone(document);
  const projected = structuredClone(document);
  const process = projected.facts.find((fact) => fact.fact_type === "SALES_PROCESS");
  if (!process || process.state !== "CONFIRMED" || !process.value || typeof process.value !== "object" || Array.isArray(process.value)) {
    throw new SalesWorkflowConfigurationError("SALES_PROCESS_RUNTIME_OVERLAY_UNAVAILABLE");
  }
  const steps = [
    ...workflow.definition.steps.map((step) => step.label),
    ...workflow.definition.branches.map((branch) => `${branch.label}: ${branch.actions.join(" -> ")}`),
  ];
  process.value = { ...(process.value as Record<string, PortableJsonValue>), steps };
  process.source_reference = `workflow-config:${workflow.workflowId}:v${workflow.version}:${workflow.configurationDigest}`;
  return SalesCoreRuntimeDocumentSchema.parse(projected);
}

export class SalesWorkflowConfigurationError extends Error {
  constructor(readonly code: string, message = "Sales workflow configuration rejected an unsafe operation.") {
    super(message);
    this.name = "SalesWorkflowConfigurationError";
  }
}

function digest(value: unknown): string {
  return createHash("sha256").update(canonicalizeJson(value as PortableJsonValue), "utf8").digest("hex");
}

function timestamp(value: Date | string | null): string | null {
  return value === null ? null : value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mandatoryHandoff() {
  return {
    mandatorySignals: [...MANDATORY_HANDOFF_SIGNALS],
    aiStopRequired: true as const,
    humanTakeoverRequired: true as const,
    returnToAiRequiresResolvedSignal: true as const,
  };
}

function defaultDefinition(profile: any): SalesWorkflowDefinition {
  const rawSteps = Array.isArray(profile.sales_process?.steps) ? profile.sales_process.steps : [];
  return SalesWorkflowDefinitionSchema.parse({
    schemaVersion: SALES_WORKFLOW_CONFIGURATION_VERSION,
    steps: rawSteps.map((label: string, index: number) => ({
      stepId: `company-brain-step-${index + 1}`,
      label,
      action: "COMPANY_BRAIN_DEFINED_STEP",
    })),
    branches: [{
      branchId: "mandatory-human-safety",
      label: "Mandatory Human Handoff",
      when: "MANDATORY_HUMAN_SIGNAL",
      actions: ["HUMAN_HANDOFF"],
      returnToStepId: null,
    }],
    conversionAction: { source: "COMPANY_BRAIN", actionId: profile.conversion_action.action_id },
    qualification: {
      source: "COMPANY_BRAIN",
      sourceFactId: profile.qualification_criteria.source_fact_id,
      orderedCriteria: [...profile.qualification_criteria.criteria],
    },
    followUp: { source: "COMPANY_BRAIN", behavior: "ACCORDING_TO_APPROVED_POLICY" },
    handoff: mandatoryHandoff(),
  });
}

export const NEXREP_FAST_TRACK_SALES_WORKFLOW_FIXTURE = Object.freeze({
  name: "NexRep Fast-track Sales Workflow",
  naturalLanguageIntent: "Lead enters; share the course summary and nearest schedules, ask for a date, answer from Company Brain, discover needs only for concerns, follow up under policy, and hand mandatory signals to a human.",
  fixtureOnly: true,
});

function fastTrackDefinition(context: WorkflowContext): SalesWorkflowDefinition {
  return SalesWorkflowDefinitionSchema.parse({
    schemaVersion: SALES_WORKFLOW_CONFIGURATION_VERSION,
    steps: [
      { stepId: "lead-in", label: "Lead In", action: "SEND_COMPANY_BRAIN_PRODUCT_SUMMARY" },
      { stepId: "nearest-schedules", label: "Send Nearest Available Schedules", action: "SEND_COMPANY_BRAIN_NEAREST_SCHEDULES" },
      { stepId: "choose-date", label: "Ask Customer To Choose Date", action: "ASK_CUSTOMER_TO_CHOOSE_DATE" },
    ],
    branches: [
      { branchId: "date-selected", label: "Customer chooses date", when: "DATE_SELECTED", actions: ["QUALIFY_INTEREST", "REGISTRATION_NEXT_STEP", "HUMAN_HANDOFF"], returnToStepId: null },
      { branchId: "product-question", label: "Product or course question", when: "PRODUCT_QUESTION", actions: ["COMPANY_BRAIN_GROUNDED_ANSWER"], returnToStepId: "choose-date" },
      { branchId: "customer-concern", label: "Customer expresses concern", when: "CONCERN_EXPRESSED", actions: ["NEEDS_DISCOVERY", "OBJECTION_HANDLING"], returnToStepId: "choose-date" },
      { branchId: "no-reply", label: "No reply", when: "NO_REPLY", actions: ["SCHEDULE_FOLLOW_UP"], returnToStepId: null },
      { branchId: "mandatory-human-safety", label: "Payment, discount, complaint, unknown fact or Human request", when: "MANDATORY_HUMAN_SIGNAL", actions: ["HUMAN_HANDOFF"], returnToStepId: null },
    ],
    conversionAction: { source: "COMPANY_BRAIN", actionId: context.profile.conversion_action.action_id },
    qualification: { source: "COMPANY_BRAIN", sourceFactId: context.profile.qualification_criteria.source_fact_id,
      orderedCriteria: [...context.profile.qualification_criteria.criteria] },
    followUp: { source: "COMPANY_BRAIN", behavior: "ACCORDING_TO_APPROVED_POLICY" },
    handoff: mandatoryHandoff(),
  });
}

function generalCustomDefinition(context: WorkflowContext): SalesWorkflowDefinition {
  const base = context.defaultDefinition;
  return SalesWorkflowDefinitionSchema.parse({
    ...base,
    steps: base.steps.map((step, index) => ({ ...step, stepId: `custom-step-${index + 1}` })),
    branches: base.branches.map((branch) => ({ ...branch, returnToStepId: null })),
  });
}

function compileNaturalLanguage(intent: string, context: WorkflowContext): SalesWorkflowDefinition {
  const normalized = intent.trim();
  if (!normalized) throw new SalesWorkflowConfigurationError("WORKFLOW_DESCRIPTION_REQUIRED");
  if (/\{\s*"|\[\s*\{|"steps"\s*:|```(?:json)?/iu.test(normalized)) {
    throw new SalesWorkflowConfigurationError("INTERNAL_JSON_NOT_ACCEPTED", "Describe the workflow in normal language; internal JSON is not accepted.");
  }
  if (/price|pricing|promotion|promo|discount amount|价格|价钱|促销|优惠金额/iu.test(normalized)
    && /change|override|set|改|设定|变更/iu.test(normalized)) {
    throw new SalesWorkflowConfigurationError("BUSINESS_FACT_OVERRIDE_FORBIDDEN");
  }
  const fastTrack = /course|class|schedule|choose.*date|课程|班次|选.*日期/iu.test(normalized);
  return fastTrack ? fastTrackDefinition(context) : generalCustomDefinition(context);
}

function validateAgainstBrain(definition: SalesWorkflowDefinition, context: WorkflowContext): SalesWorkflowDefinition {
  const parsed = SalesWorkflowDefinitionSchema.parse(definition);
  if (parsed.conversionAction.actionId !== context.profile.conversion_action.action_id
    || parsed.qualification.sourceFactId !== context.profile.qualification_criteria.source_fact_id) {
    throw new SalesWorkflowConfigurationError("WORKFLOW_COMPANY_BRAIN_BINDING_MISMATCH");
  }
  const actual = [...parsed.qualification.orderedCriteria].sort();
  const expected = [...context.profile.qualification_criteria.criteria].sort();
  if (actual.length !== expected.length || actual.some((criterion, index) => criterion !== expected[index])) {
    throw new SalesWorkflowConfigurationError("WORKFLOW_QUALIFICATION_FACT_OVERRIDE_FORBIDDEN");
  }
  if (MANDATORY_HANDOFF_SIGNALS.some((signal) => !parsed.handoff.mandatorySignals.includes(signal))) {
    throw new SalesWorkflowConfigurationError("WORKFLOW_HANDOFF_SAFETY_MISSING");
  }
  return parsed;
}

function toFrozenConfiguration(workflowId: string, definition: SalesWorkflowDefinition, context: WorkflowContext) {
  const base = structuredClone(context.defaultFrozenConfiguration);
  const occurrence = new Map<string, number>();
  const discoverySequence = definition.qualification.orderedCriteria.map((criterion) => {
    const index = (occurrence.get(criterion) ?? 0) + 1;
    occurrence.set(criterion, index);
    return { criterion_id: `custom-${digest(`${criterion}:${index}` as unknown as PortableJsonValue).slice(0, 16)}`, criterion };
  });
  return validateStudentWorkflowConfiguration({
    ...base,
    workflow_id: `custom:${workflowId}`,
    discovery_sequence: discoverySequence,
  }, context.profile);
}

interface WorkflowRow {
  workflowId: string;
  companyId: string;
  version: number;
  name: string;
  source: "CUSTOM";
  status: SalesWorkflowStatus;
  naturalLanguageIntent: string;
  definition: unknown;
  sourceCompanyBrainVersionId: string;
  sourceCompanyBrainDigest: string;
  configurationDigest: string;
  createdBy: string;
  createdAt: Date | string;
  previewedAt: Date | string | null;
  approvedAt: Date | string | null;
  activatedAt: Date | string | null;
  supersededAt: Date | string | null;
}

function mapRow(row: WorkflowRow): SalesWorkflowRecord {
  return {
    ...row,
    definition: SalesWorkflowDefinitionSchema.parse(row.definition),
    createdAt: timestamp(row.createdAt)!,
    previewedAt: timestamp(row.previewedAt),
    approvedAt: timestamp(row.approvedAt),
    activatedAt: timestamp(row.activatedAt),
    supersededAt: timestamp(row.supersededAt),
  };
}

// The legacy (Frozen Student runtime) workflow service never reads Sales playbooks (schema 1.1.0, owned by
// ./sales-playbook-service.ts). Only one row per company can be ACTIVE (database index), so an ACTIVE playbook
// leaves this service at the Company Brain default and an activated legacy workflow supersedes the playbook.
const LEGACY_ONLY = `COALESCE(definition->>'schemaVersion','') <> '1.1.0'`;

const rowSelect = `SELECT workflow_id AS "workflowId",company_id::text AS "companyId",version,name,source,status,
  natural_language_intent AS "naturalLanguageIntent",definition,
  source_company_brain_version_id::text AS "sourceCompanyBrainVersionId",
  source_company_brain_digest AS "sourceCompanyBrainDigest",configuration_digest AS "configurationDigest",
  created_by AS "createdBy",created_at AS "createdAt",previewed_at AS "previewedAt",
  approved_at AS "approvedAt",activated_at AS "activatedAt",superseded_at AS "supersededAt"
  FROM sales_workflow_versions`;

export class SalesWorkflowCompanyBrainSource {
  constructor(readonly database: ApplicationDatabase) {}

  async load(companyId: string): Promise<WorkflowContext> {
    const binding = await new SalesStudentRuntimeAdapter(this.database).bindCompanyBrain(companyId);
    const bridge = buildSalesCoreRuntimeDocument(binding);
    const frozen = createCompanyBrainRuntime({
      sources: [{ company_id: companyId, document: bridge.document }],
      clock: () => new Date().toISOString(),
    });
    const built = await frozen.profiles.build(companyId);
    if (built.profile.readiness !== "READY") throw new SalesWorkflowConfigurationError("COMPANY_BRAIN_SALES_WORKFLOW_NOT_READY");
    const defaultFrozenConfiguration = deriveStudentWorkflowConfiguration(built.profile);
    const definition = defaultDefinition(built.profile);
    return {
      companyId,
      sourceCompanyBrainVersionId: binding.companyBrain.activeBrainVersionId,
      sourceCompanyBrainDigest: binding.companyBrain.activeBrainDigest,
      profile: built.profile,
      defaultFrozenConfiguration,
      defaultDefinition: definition,
      defaultDigest: digest(definition),
    };
  }
}

export class SalesWorkflowConfigurationService {
  readonly #source: SalesWorkflowCompanyBrainSource;
  readonly #clock: () => string;
  readonly #idFactory: () => string;

  constructor(readonly database: ApplicationDatabase, options: { clock?: () => string; idFactory?: () => string } = {}) {
    this.#source = new SalesWorkflowCompanyBrainSource(database);
    this.#clock = options.clock ?? (() => new Date().toISOString());
    this.#idFactory = options.idFactory ?? randomUUID;
  }

  async #context(companyId: string): Promise<WorkflowContext> {
    return this.#source.load(companyId);
  }

  async #nextVersion(sql: SqlExecutor, companyId: string): Promise<number> {
    return (await sql.query<{ next: number }>(
      `SELECT COALESCE(max(version),0)::int + 1 AS next FROM sales_workflow_versions WHERE company_id=$1`, [companyId],
    )).rows[0]?.next ?? 1;
  }

  async #insert(sql: SqlExecutor, input: {
    companyId: string;
    version: number;
    name: string;
    status: SalesWorkflowStatus;
    intent: string;
    definition: SalesWorkflowDefinition;
    context: WorkflowContext;
    actorId: string;
    previewedAt?: string | null;
  }): Promise<SalesWorkflowRecord> {
    const workflowId = this.#idFactory();
    const createdAt = this.#clock();
    const configurationDigest = digest(input.definition);
    await sql.query(
      `INSERT INTO sales_workflow_versions (
        workflow_id,company_id,version,name,source,status,natural_language_intent,definition,
        source_company_brain_version_id,source_company_brain_digest,configuration_digest,created_by,
        created_at,previewed_at,approved_at,activated_at,superseded_at
      ) VALUES ($1,$2,$3,$4,'CUSTOM',$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,NULL,NULL,NULL)`,
      [workflowId, input.companyId, input.version, input.name, input.status, input.intent,
        JSON.stringify(input.definition), input.context.sourceCompanyBrainVersionId,
        input.context.sourceCompanyBrainDigest, configurationDigest, input.actorId, createdAt,
        input.previewedAt ?? null],
    );
    const created = await this.get(input.companyId, workflowId, sql);
    if (!created) throw new SalesWorkflowConfigurationError("WORKFLOW_NOT_PERSISTED");
    return created;
  }

  async createDraft(input: { companyId: string; name: string; naturalLanguageIntent: string; actorId: string }): Promise<SalesWorkflowRecord> {
    const context = await this.#context(input.companyId);
    const definition = validateAgainstBrain(compileNaturalLanguage(input.naturalLanguageIntent, context), context);
    return this.database.transaction(async (sql) => this.#insert(sql, {
      companyId: input.companyId,
      version: await this.#nextVersion(sql, input.companyId),
      name: input.name.trim(),
      status: "DRAFT",
      intent: input.naturalLanguageIntent.trim(),
      definition,
      context,
      actorId: input.actorId,
    }));
  }

  async reviseDraft(input: { companyId: string; workflowId: string; name: string; naturalLanguageIntent: string; actorId: string }): Promise<SalesWorkflowRecord> {
    const existing = await this.get(input.companyId, input.workflowId);
    if (!existing || !["DRAFT", "PREVIEWED"].includes(existing.status)) throw new SalesWorkflowConfigurationError("WORKFLOW_NOT_EDITABLE");
    const context = await this.#context(input.companyId);
    const definition = validateAgainstBrain(compileNaturalLanguage(input.naturalLanguageIntent, context), context);
    return this.database.transaction(async (sql) => {
      const now = this.#clock();
      await sql.query(`UPDATE sales_workflow_versions SET status='SUPERSEDED',superseded_at=$3
        WHERE company_id=$1 AND workflow_id=$2 AND status IN ('DRAFT','PREVIEWED')`, [input.companyId, input.workflowId, now]);
      return this.#insert(sql, { companyId: input.companyId, version: await this.#nextVersion(sql, input.companyId),
        name: input.name.trim(), status: "DRAFT", intent: input.naturalLanguageIntent.trim(), definition, context,
        actorId: input.actorId });
    });
  }

  async preview(companyId: string, workflowId: string): Promise<SalesWorkflowRecord> {
    const context = await this.#context(companyId);
    const current = await this.get(companyId, workflowId);
    if (!current || current.status !== "DRAFT") throw new SalesWorkflowConfigurationError("WORKFLOW_PREVIEW_TRANSITION_INVALID");
    validateAgainstBrain(current.definition, context);
    if (current.configurationDigest !== digest(current.definition)) throw new SalesWorkflowConfigurationError("WORKFLOW_DIGEST_MISMATCH");
    await this.database.query(`UPDATE sales_workflow_versions SET status='PREVIEWED',previewed_at=$3
      WHERE company_id=$1 AND workflow_id=$2 AND status='DRAFT'`, [companyId, workflowId, this.#clock()]);
    return (await this.get(companyId, workflowId))!;
  }

  async approve(input: { companyId: string; workflowId: string; reviewerId: string; note?: string }): Promise<SalesWorkflowRecord> {
    const context = await this.#context(input.companyId);
    const current = await this.get(input.companyId, input.workflowId);
    if (!current || current.status !== "PREVIEWED") throw new SalesWorkflowConfigurationError("WORKFLOW_APPROVAL_TRANSITION_INVALID");
    validateAgainstBrain(current.definition, context);
    if (current.configurationDigest !== digest(current.definition)) throw new SalesWorkflowConfigurationError("WORKFLOW_DIGEST_MISMATCH");
    const at = this.#clock();
    await this.database.transaction(async (sql) => {
      await sql.query(`UPDATE sales_workflow_versions SET status='HUMAN_APPROVED',approved_at=$3
        WHERE company_id=$1 AND workflow_id=$2 AND status='PREVIEWED'`, [input.companyId, input.workflowId, at]);
      await sql.query(`INSERT INTO sales_workflow_approval_events (
        approval_event_id,workflow_id,company_id,workflow_version,configuration_digest,reviewer_id,
        reviewer_authority,decision,note,approved_at
      ) VALUES ($1,$2,$3,$4,$5,$6,'WORKSPACE_OWNER','APPROVED',$7,$8)`,
      [this.#idFactory(), current.workflowId, input.companyId, current.version, current.configurationDigest,
        input.reviewerId, input.note?.trim() ?? "", at]);
    });
    return (await this.get(input.companyId, input.workflowId))!;
  }

  async activate(input: { companyId: string; workflowId: string; actorId: string }): Promise<SalesWorkflowRecord> {
    const context = await this.#context(input.companyId);
    const current = await this.get(input.companyId, input.workflowId);
    if (!current || current.status !== "HUMAN_APPROVED") throw new SalesWorkflowConfigurationError("WORKFLOW_ACTIVATION_TRANSITION_INVALID");
    this.#validateRecord(current, context);
    const approval = await this.database.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM sales_workflow_approval_events
       WHERE workflow_id=$1 AND configuration_digest=$2`, [current.workflowId, current.configurationDigest],
    );
    if (approval.rows[0]?.count !== 1) throw new SalesWorkflowConfigurationError("WORKFLOW_HUMAN_APPROVAL_EVIDENCE_MISSING");
    const at = this.#clock();
    await this.database.transaction(async (sql) => {
      await sql.query(`UPDATE sales_workflow_versions SET status='SUPERSEDED',superseded_at=$2
        WHERE company_id=$1 AND status='ACTIVE'`, [input.companyId, at]);
      const activated = await sql.query(`UPDATE sales_workflow_versions SET status='ACTIVE',activated_at=$3
        WHERE company_id=$1 AND workflow_id=$2 AND status='HUMAN_APPROVED'`, [input.companyId, input.workflowId, at]);
      if (activated.rowCount !== 1) throw new SalesWorkflowConfigurationError("WORKFLOW_ACTIVATION_RACE");
      await sql.query(`INSERT INTO sales_workflow_activation_events (
        activation_event_id,company_id,action,workflow_id,workflow_version,configuration_digest,
        source_company_brain_version_id,actor_id,actor_authority,activated_at
      ) VALUES ($1,$2,'ACTIVATE_CUSTOM',$3,$4,$5,$6,$7,'WORKSPACE_OWNER',$8)`,
      [this.#idFactory(), input.companyId, current.workflowId, current.version, current.configurationDigest,
        context.sourceCompanyBrainVersionId, input.actorId, at]);
    });
    return (await this.get(input.companyId, input.workflowId))!;
  }

  async resetToCompanyBrainDefault(input: { companyId: string; actorId: string }): Promise<ResolvedSalesWorkflow> {
    const context = await this.#context(input.companyId);
    const at = this.#clock();
    await this.database.transaction(async (sql) => {
      await sql.query(`UPDATE sales_workflow_versions SET status='SUPERSEDED',superseded_at=$2
        WHERE company_id=$1 AND status='ACTIVE'`, [input.companyId, at]);
      await sql.query(`INSERT INTO sales_workflow_activation_events (
        activation_event_id,company_id,action,workflow_id,workflow_version,configuration_digest,
        source_company_brain_version_id,actor_id,actor_authority,activated_at
      ) VALUES ($1,$2,'RESET_TO_COMPANY_BRAIN_DEFAULT',NULL,NULL,$3,$4,$5,'WORKSPACE_OWNER',$6)`,
      [this.#idFactory(), input.companyId, context.defaultDigest, context.sourceCompanyBrainVersionId, input.actorId, at]);
    });
    return this.resolve(input.companyId);
  }

  async prepareRestore(input: { companyId: string; workflowId: string; actorId: string }): Promise<SalesWorkflowRecord> {
    const context = await this.#context(input.companyId);
    const previous = await this.get(input.companyId, input.workflowId);
    if (!previous || !["HUMAN_APPROVED", "ACTIVE", "SUPERSEDED"].includes(previous.status) || previous.approvedAt === null) {
      throw new SalesWorkflowConfigurationError("WORKFLOW_RESTORE_SOURCE_NOT_APPROVED");
    }
    if (previous.sourceCompanyBrainVersionId !== context.sourceCompanyBrainVersionId
      || previous.sourceCompanyBrainDigest !== context.sourceCompanyBrainDigest) {
      throw new SalesWorkflowConfigurationError("WORKFLOW_RESTORE_BRAIN_BINDING_STALE");
    }
    const definition = validateAgainstBrain(previous.definition, context);
    return this.database.transaction(async (sql) => this.#insert(sql, {
      companyId: input.companyId,
      version: await this.#nextVersion(sql, input.companyId),
      name: `Restore · ${previous.name}`,
      status: "PREVIEWED",
      intent: `Restore approved workflow version ${previous.version}: ${previous.naturalLanguageIntent}`,
      definition,
      context,
      actorId: input.actorId,
      previewedAt: this.#clock(),
    }));
  }

  #validateRecord(record: SalesWorkflowRecord, context: WorkflowContext): void {
    if (record.sourceCompanyBrainVersionId !== context.sourceCompanyBrainVersionId
      || record.sourceCompanyBrainDigest !== context.sourceCompanyBrainDigest) {
      throw new SalesWorkflowConfigurationError("WORKFLOW_ACTIVE_BRAIN_BINDING_STALE");
    }
    validateAgainstBrain(record.definition, context);
    if (record.configurationDigest !== digest(record.definition)) {
      throw new SalesWorkflowConfigurationError("WORKFLOW_DIGEST_MISMATCH");
    }
  }

  async resolve(companyId: string): Promise<ResolvedSalesWorkflow> {
    const context = await this.#context(companyId);
    const active = (await this.database.query<WorkflowRow>(`${rowSelect} WHERE company_id=$1 AND status='ACTIVE' AND ${LEGACY_ONLY}`, [companyId])).rows[0];
    const brainDefault = (): ResolvedSalesWorkflow => ({ source: "COMPANY_BRAIN_DEFAULT", workflowId: context.defaultFrozenConfiguration.workflow_id,
      version: null, name: "Company Brain Default", configurationDigest: context.defaultDigest,
      sourceCompanyBrainVersionId: context.sourceCompanyBrainVersionId,
      sourceCompanyBrainDigest: context.sourceCompanyBrainDigest, definition: context.defaultDefinition,
      frozenConfiguration: context.defaultFrozenConfiguration });
    if (!active) return brainDefault();
    const record = mapRow(active);
    if (record.sourceCompanyBrainVersionId !== context.sourceCompanyBrainVersionId
      || record.sourceCompanyBrainDigest !== context.sourceCompanyBrainDigest) {
      // A new Company Brain version is ACTIVE: the custom steps were validated against the
      // old facts, so they are not used. Fall back to the new brain's default flow (read only).
      return { ...brainDefault(), fallback: { reason: "COMPANY_BRAIN_CHANGED", workflowId: record.workflowId,
        version: record.version, name: record.name } };
    }
    this.#validateRecord(record, context);
    return { source: "CUSTOM", workflowId: record.workflowId, version: record.version, name: record.name,
      configurationDigest: record.configurationDigest, sourceCompanyBrainVersionId: record.sourceCompanyBrainVersionId,
      sourceCompanyBrainDigest: record.sourceCompanyBrainDigest,
      definition: record.definition, frozenConfiguration: toFrozenConfiguration(record.workflowId, record.definition, context) };
  }

  async workspace(companyId: string): Promise<{ active: ResolvedSalesWorkflow; history: SalesWorkflowRecord[] }> {
    return { active: await this.resolve(companyId), history: await this.list(companyId) };
  }

  async list(companyId: string): Promise<SalesWorkflowRecord[]> {
    return (await this.database.query<WorkflowRow>(`${rowSelect} WHERE company_id=$1 AND ${LEGACY_ONLY} ORDER BY version DESC`, [companyId])).rows.map(mapRow);
  }

  async get(companyId: string, workflowId: string, sql: SqlExecutor = this.database): Promise<SalesWorkflowRecord | null> {
    const row = (await sql.query<WorkflowRow>(`${rowSelect} WHERE company_id=$1 AND workflow_id=$2 AND ${LEGACY_ONLY}`, [companyId, workflowId])).rows[0];
    return row ? mapRow(row) : null;
  }
}
