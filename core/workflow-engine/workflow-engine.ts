import { randomUUID } from "node:crypto";

import { z } from "zod";
import {OpenAIProviderError} from '../agent-runtime/providers/openai-responses-provider.adapter.js';
import {validRecordedRevision} from './revision-state.js';
import {attachFormalWorkflowFailure,enrichFormalWorkflowFailure,formalWorkflowFailureDiagnostic} from '../collaboration/formal-workflow-failure.js';
import {formatAdsValidationLog,safePersistedAdsValidationFailure} from '../diagnostics/ads-validation-diagnostic.js';

import type { ApplicationDatabase, SqlExecutor } from "../../database/database.js";
import {
  SqlWorkflowStore,
  type CampaignRecord,
  type CampaignStageRecord,
  type TaskRecord,
} from "../../database/repositories/workflow-store.js";
import { SqlAgentOutputService } from "../agent-runtime/services/sql-agent-output.service.js";
import { SqlAgentRegistryService } from "../agent-runtime/services/sql-agent-registry.service.js";
import { SqlAgentRunService } from "../agent-runtime/services/sql-agent-run.service.js";
import { loadAdsCapabilityWrapper } from "../agent-runtime/capabilities/ads-specialist-capability-wrapper.js";
import type { AgentAdapter } from "../agent-runtime/adapters/agent-adapter.js";
import {
  assertAgentActionAllowed,
  assertAgentOutputType,
  validateAgentOutputPayload,
} from "../agent-runtime/role-policy.js";
import { SqlApprovalService } from "../approvals/services/sql-approval.service.js";
import { SqlCampaignService } from "../campaigns/services/sql-campaign.service.js";
import { SqlCompanyBrainService } from "../company-brain/services/sql-company-brain.service.js";
import { SqlHandoffService } from "../handoffs/services/sql-handoff.service.js";
import { SqlActivityEventService } from "../orchestrator/services/sql-activity-event.service.js";
import { SqlTaskService } from "../tasks/services/sql-task.service.js";
import { ActivityEventV1Schema } from "../../schemas/activity/v1/activity-event.schema.js";
import { AgentOutputV1Schema } from "../../schemas/agent/v1/agent-output.schema.js";
import { AgentRunV1Schema } from "../../schemas/agent/v1/agent-run.schema.js";
import { ApprovalV1Schema } from "../../schemas/approval/v1/approval.schema.js";
import { CampaignStageV1Schema } from "../../schemas/campaign/v1/campaign-stage.schema.js";
import { CampaignV1Schema } from "../../schemas/campaign/v1/campaign.schema.js";
import { HandoffV1Schema } from "../../schemas/handoff/v1/handoff.schema.js";
import { TaskV1Schema } from "../../schemas/task/v1/task.schema.js";

import {
  ApprovalGateError,
  DuplicateWorkflowActionError,
  InvalidStateTransitionError,
  WorkflowAuthorizationError,
  WorkflowNotFoundError,
} from "./errors.js";
import {
  assertCampaignStageTransition,
  assertTaskTransition,
} from "./state-machine.js";
import {
  PHASE_ORDER,
  WORKFLOW_PHASES,
  phaseForStageKey,
  type WorkflowPhase,
  type WorkflowPhaseDefinition,
} from "./workflow-definition.js";

const CreateCampaignInputSchema = z
  .object({
    companyBrainId: z.uuid(),
    name: z.string().trim().min(1).max(250),
    objective: z.string().trim().min(1).max(5_000),
  })
  .strict();

export interface WorkflowEngineOptions {
  generateId?: () => string;
  now?: () => string;
}

export interface CampaignCreationResult {
  campaignId: string;
  stageIds: Record<WorkflowPhase, string>;
}

export interface AgentExecutionResult {
  taskId: string;
  runId: string;
  outputId: string;
  approvalId: string;
}

const safeAdsValidationCodes=new Set([
  "ADS_HUMAN_INPUT_UPSTREAM_CONFLICT","HUMAN_INPUT_CONFLICT","HUMAN_INPUT_OUT_OF_SCOPE","HUMAN_INPUT_UNRESOLVED",
  "RESOLVED_FIELD_REPORTED_MISSING","UNAUTHORIZED_UNRESOLVED_FIELD","INVALID_CONFLICT_EVIDENCE","NEW_SEMANTIC_CONFLICT_REQUIRES_HUMAN",
]);
const safeAdsFieldKeys=new Set([
  "cta_destination","campaign_schedule","creative_paid_ads_authorization","tracking_configuration",
]);
const SafeAdsDomainValidationDetailsSchema=z.object({
  validator:z.literal("ADS_SETUP_PACKAGE_DOMAIN_SCHEMA"),
  reasonCode:z.enum(["READY_CHECKLIST_METADATA_INVALID","ADS_CHECKLIST_VARIANT_INVALID","ADS_OUTPUT_SCHEMA_INVALID"]),
  checklistFindings:z.array(z.object({
    checklistIndex:z.number().int().min(0).max(29),
    normalizedFieldKey:z.enum(["cta_destination","campaign_schedule","creative_paid_ads_authorization","tracking_configuration"]).nullable(),
    candidateReasonCode:z.enum(["MISSING_REQUIRED_INPUT","NEW_SEMANTIC_CONFLICT"]).nullable(),
    invalidMetadataKeys:z.array(z.enum(["fieldKey","reasonCode","evidenceReference"])).min(1).max(3),
  }).strict()).max(30),
  providerOutputValidated:z.literal(false),
}).strict();

function safeAdsValidationDetails(error:unknown,taskId:string,runId:string):Record<string,unknown>|null {
  if(!error||typeof error!=="object")return null;
  const candidate=error as Record<string,unknown>;
  if(candidate.name!=="AdsHumanInputAuthorityError"||candidate.validator!=="ADS_EFFECTIVE_INPUT_CONTRACT"
    ||typeof candidate.code!=="string"||!safeAdsValidationCodes.has(candidate.code))return null;
  const normalizedFields=Array.isArray(candidate.fields)
    ? [...new Set(candidate.fields.filter((field):field is string=>typeof field==="string"&&safeAdsFieldKeys.has(field)))]
    : [];
  const authorityEvidenceId=typeof candidate.authorityEvidenceId==="string"&&z.uuid().safeParse(candidate.authorityEvidenceId).success
    ? candidate.authorityEvidenceId:null;
  const authorityDigest=typeof candidate.authorityDigest==="string"&&/^[0-9a-f]{64}$/.test(candidate.authorityDigest)
    ? candidate.authorityDigest:null;
  return {validator:candidate.validator,reasonCode:candidate.code,normalizedFields,taskId,runId,
    authorityEvidenceId,authorityDigest,providerOutputValidated:false};
}

function safeAdsDomainValidationDetails(error:unknown,taskId:string,runId:string):Record<string,unknown>|null {
  if(!(error instanceof z.ZodError))return null;
  const parsed=SafeAdsDomainValidationDetailsSchema.safeParse(
    (error as z.ZodError&{adsSafeDomainValidation?:unknown}).adsSafeDomainValidation,
  );
  return parsed.success?{...parsed.data,taskId,runId}:null;
}

export interface ApprovalDecisionResult {
  approvalId: string;
  decision: "APPROVED" | "REJECTED" | "REQUEST_REVISION";
  handoffId: string | null;
  nextTaskId: string | null;
}

interface WorkflowServices {
  store: SqlWorkflowStore;
  campaigns: SqlCampaignService;
  tasks: SqlTaskService;
  registry: SqlAgentRegistryService;
  runs: SqlAgentRunService;
  outputs: SqlAgentOutputService;
  approvals: SqlApprovalService;
  handoffs: SqlHandoffService;
  activity: SqlActivityEventService;
}

export class WorkflowEngineV1 {
  readonly #database: ApplicationDatabase;
  readonly #generateId: () => string;
  readonly #now: () => string;

  constructor(database: ApplicationDatabase, options: WorkflowEngineOptions = {}) {
    this.#database = database;
    this.#generateId = options.generateId ?? randomUUID;
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  #services(sql: SqlExecutor): WorkflowServices {
    return {
      store: new SqlWorkflowStore(sql),
      campaigns: new SqlCampaignService(sql),
      tasks: new SqlTaskService(sql),
      registry: new SqlAgentRegistryService(sql),
      runs: new SqlAgentRunService(sql),
      outputs: new SqlAgentOutputService(sql),
      approvals: new SqlApprovalService(sql),
      handoffs: new SqlHandoffService(sql),
      activity: new SqlActivityEventService(sql),
    };
  }

  async #recordEvent(
    services: WorkflowServices,
    campaignId: string,
    eventType: string,
    actor: { type: "HUMAN" | "AGENT" | "SYSTEM"; id?: string },
    payload: Record<string, string | number | boolean | null>,
  ): Promise<void> {
    await services.activity.record(
      ActivityEventV1Schema.parse({
        schemaVersion: "1.0.0",
        id: this.#generateId(),
        aggregateType: "campaign",
        aggregateId: campaignId,
        eventType,
        actor,
        payload,
        occurredAt: this.#now(),
      }),
    );
  }

  async createCampaign(input: unknown): Promise<CampaignCreationResult> {
    const validated = CreateCampaignInputSchema.parse(input);

    return this.#database.transaction(async (transaction) => {
      const services = this.#services(transaction);
      const companyBrain = new SqlCompanyBrainService(transaction);
      if (!(await companyBrain.exists(validated.companyBrainId))) {
        throw new WorkflowNotFoundError("Company Brain", validated.companyBrainId);
      }

      const now = this.#now();
      const campaignId = this.#generateId();
      const stageIds = {
        MARKETING: this.#generateId(),
        BRAND: this.#generateId(),
        ADS: this.#generateId(),
      } satisfies Record<WorkflowPhase, string>;

      await services.campaigns.create(
        CampaignV1Schema.parse({
          schemaVersion: "1.0.0",
          id: campaignId,
          companyBrainId: validated.companyBrainId,
          name: validated.name,
          objective: validated.objective,
          status: "DRAFT",
          currentStageId: null,
          metadata: {},
          createdAt: now,
          updatedAt: now,
        }),
      );

      for (const [position, phaseName] of PHASE_ORDER.entries()) {
        const phase = WORKFLOW_PHASES[phaseName];
        await services.campaigns.createStage(
          CampaignStageV1Schema.parse({
            schemaVersion: "1.0.0",
            id: stageIds[phaseName],
            campaignId,
            stageKey: phase.stageKey,
            name: phase.stageName,
            kind: "WORK",
            position,
            status: phaseName === "MARKETING" ? "READY" : "PENDING",
            assignedAgentId: phase.agentId,
            requiresApproval: true,
            startedAt: null,
            completedAt: null,
            metadata: {},
            createdAt: now,
            updatedAt: now,
          }),
        );
      }

      await services.store.setCampaignCurrentStage(campaignId, stageIds.MARKETING, now);
      await this.#recordEvent(services, campaignId, "CAMPAIGN_CREATED", { type: "HUMAN" }, {
        campaignId,
      });

      return { campaignId, stageIds };
    });
  }

  async createMarketingTask(campaignId: string): Promise<string> {
    return this.#database.transaction(async (transaction) => {
      const services = this.#services(transaction);
      const campaign = await services.campaigns.get(campaignId);
      const phase = WORKFLOW_PHASES.MARKETING;
      const stage = await this.#stageForPhase(services, campaignId, phase);
      if (await services.store.findTaskByStage(stage.id)) {
        throw new DuplicateWorkflowActionError("Marketing task already exists.");
      }
      if (stage.status !== "READY") {
        throw new InvalidStateTransitionError("Campaign Stage", stage.status, "READY");
      }

      const taskId = await this.#createTaskForPhase(services, campaign, stage, phase);
      await services.store.setCampaignStatus(campaignId, "ACTIVE", this.#now());
      await this.#recordEvent(services, campaignId, "TASK_CREATED", { type: "SYSTEM" }, {
        taskId,
        agentId: phase.agentId,
        stageKey: phase.stageKey,
      });
      return taskId;
    });
  }

  async #stageForPhase(
    services: WorkflowServices,
    campaignId: string,
    phase: WorkflowPhaseDefinition,
  ): Promise<CampaignStageRecord> {
    const stage = await services.store.getCampaignStageByKey(campaignId, phase.stageKey);
    if (!stage) throw new WorkflowNotFoundError("Campaign Stage", phase.stageKey);
    return stage;
  }

  async #createTaskForPhase(
    services: WorkflowServices,
    campaign: CampaignRecord,
    stage: CampaignStageRecord,
    phase: WorkflowPhaseDefinition,
  ): Promise<string> {
    await services.registry.assertExecutable(phase.agentId);
    if(phase.agentId==='ads-specialist'){
      const prepared=await services.store.findTaskByStage(stage.id);
      if(prepared){
        const row=(await services.store.sql.query<any>("SELECT metadata FROM tasks WHERE id=$1",[prepared.id])).rows[0];
        if(row?.metadata.preparedFromContentLibrary===true&&prepared.status==='BLOCKED'){
          await services.tasks.transition(prepared.id,'READY',this.#now());return prepared.id;
        }
        throw new DuplicateWorkflowActionError('Ads Task already exists.');
      }
    }
    const now = this.#now();
    const taskId = this.#generateId();
    await services.tasks.create(
      TaskV1Schema.parse({
        schemaVersion: "1.0.0",
        id: taskId,
        campaignId: campaign.id,
        campaignStageId: stage.id,
        assignedAgentId: phase.agentId,
        title: phase.taskTitle,
        description: null,
        status: "READY",
        priority: "NORMAL",
        input: {
          phase: phase.phase,
          taskType: phase.outputType,
          request: campaign.objective,
          confirmedTaskFacts: {},
        },
        dueAt: null,
        completedAt: null,
        metadata: {},
        createdAt: now,
        updatedAt: now,
      }),
    );
    return taskId;
  }

  async runAgentTask(taskId: string, adapter: AgentAdapter): Promise<AgentExecutionResult> {
    let runId: string | null = null;
    let campaignId: string | null = null;
    let stageId: string | null = null;

    try {
      const started = await this.#database.transaction(async (transaction) => {
        const services = this.#services(transaction);
        const task = await services.tasks.assertOwnedBy(taskId, adapter.agentId);
        const campaign = await services.campaigns.get(task.campaignId);
        await services.registry.assertExecutable(adapter.agentId);
        if (!task.campaignStageId) {
          throw new WorkflowNotFoundError("Campaign Stage", "missing-task-stage");
        }
        const stage = await services.campaigns.getStage(task.campaignStageId);
        const phase = phaseForStageKey(stage.stageKey);
        if (!phase || phase.agentId !== adapter.agentId) {
          throw new WorkflowAuthorizationError("Agent does not own this Workflow phase.");
        }
        assertAgentActionAllowed(adapter.agentId, phase.primaryAction);

        if (task.status === "READY") {
          await services.tasks.transition(task.id, "IN_PROGRESS", this.#now());
        } else if (task.status !== "IN_PROGRESS") {
          throw new InvalidStateTransitionError("Task", task.status, "IN_PROGRESS");
        }

        if (stage.status === "READY") {
          assertCampaignStageTransition(stage.status, "IN_PROGRESS");
          await services.store.setCampaignStageStatus(stage.id, "IN_PROGRESS", this.#now());
        } else if (stage.status !== "IN_PROGRESS") {
          throw new InvalidStateTransitionError("Campaign Stage", stage.status, "IN_PROGRESS");
        }

        const createdRunId = this.#generateId();
        const attempt = await services.store.nextAgentRunAttempt(task.id);
        const now = this.#now();
        await services.runs.start(
          AgentRunV1Schema.parse({
            schemaVersion: "1.0.0",
            id: createdRunId,
            agentId: adapter.agentId,
            campaignId: campaign.id,
            taskId: task.id,
            status: "RUNNING",
            attempt,
            idempotencyKey: `${task.id}:${createdRunId}`,
            input: { taskId: task.id },
            contextReference: null,
            startedAt: now,
            finishedAt: null,
            error: null,
            metadata: { adapter: adapter.constructor.name },
            createdAt: now,
          }),
        );
        await this.#recordEvent(services, campaign.id, "AGENT_STARTED", {
          type: "AGENT",
          id: adapter.agentId,
        }, {
          taskId: task.id,
          runId: createdRunId,
        });

        return {
          runId: createdRunId,
          campaignId: campaign.id,
          stageId: stage.id,
          phase,
          task,
          campaign,
          attempt,
        };
      });

      runId = started.runId;
      campaignId = started.campaignId;
      stageId = started.stageId;

      const adapterResult = await adapter.run({
        agentRunId: started.runId,
        campaignId: started.campaign.id,
        campaignName: started.campaign.name,
        campaignObjective: started.campaign.objective,
        taskId: started.task.id,
        taskTitle: started.task.title,
        attempt: started.attempt,
      });
      let payload: unknown;
      try {
        assertAgentOutputType(adapter.agentId, adapterResult.outputType);
        payload = validateAgentOutputPayload(adapter.agentId, adapterResult.payload);
      } catch (error) {
        throw enrichFormalWorkflowFailure(attachFormalWorkflowFailure(error, {
          stage: "OUTPUT_SCHEMA_VALIDATION",
          code: "WORKFLOW_OUTPUT_SCHEMA_VALIDATION_FAILED",
        }),adapter.safeFailureEvidence?.()??{});
      }

      try {
        return await this.#database.transaction(async (transaction) => {
        const services = this.#services(transaction);
        const task = await services.tasks.assertOwnedBy(taskId, adapter.agentId);
        if (task.status !== "IN_PROGRESS") {
          throw new InvalidStateTransitionError("Task", task.status, "AWAITING_APPROVAL");
        }
        if (!task.campaignStageId) {
          throw new WorkflowNotFoundError("Campaign Stage", "missing-task-stage");
        }
        const stage = await services.campaigns.getStage(task.campaignStageId);
        if (stage.status !== "IN_PROGRESS") {
          throw new InvalidStateTransitionError(
            "Campaign Stage",
            stage.status,
            "AWAITING_APPROVAL",
          );
        }

        const now = this.#now();
        const outputId = this.#generateId();
        const approvalId = this.#generateId();
        await services.outputs.create(
          AgentOutputV1Schema.parse({
            schemaVersion: "1.0.0",
            id: outputId,
            agentRunId: started.runId,
            agentId: adapter.agentId,
            campaignId: started.campaign.id,
            taskId,
            outputType: adapterResult.outputType,
            payload,
            summary: adapterResult.summary,
            assetReferenceIds: [],
            metadata: { adapter: adapter.constructor.name },
            createdAt: now,
          }),
        );
        await services.runs.finish(started.runId, "SUCCEEDED", now, null);
        await services.tasks.transition(taskId, "AWAITING_APPROVAL", now);
        assertCampaignStageTransition(stage.status, "AWAITING_APPROVAL");
        await services.store.setCampaignStageStatus(stage.id, "AWAITING_APPROVAL", now);

        await services.approvals.request(
          ApprovalV1Schema.parse({
            schemaVersion: "1.0.0",
            id: approvalId,
            campaignId: started.campaign.id,
            subject: { type: "AGENT_OUTPUT", id: outputId },
            status: "PENDING",
            requestedBy: { type: "AGENT", id: adapter.agentId },
            requestedAt: now,
            decidedBy: null,
            decidedAt: null,
            decisionNote: null,
            evidence: {},
          }),
        );

        await this.#recordEvent(services, started.campaign.id, "AGENT_OUTPUT_CREATED", {
          type: "AGENT",
          id: adapter.agentId,
        }, {
          taskId,
          runId: started.runId,
          outputId,
          outputType: adapterResult.outputType,
        });
        await this.#recordEvent(services, started.campaign.id, "APPROVAL_REQUESTED", {
          type: "AGENT",
          id: adapter.agentId,
        }, {
          approvalId,
          outputId,
          taskId,
        });
        await this.#recordEvent(services, started.campaign.id, "WORKFLOW_BLOCKED", {
          type: "SYSTEM",
        }, {
          reason: "HUMAN_APPROVAL_REQUIRED",
          approvalId,
          taskId,
        });

        return { taskId, runId: started.runId, outputId, approvalId };
        });
      } catch (error) {
        throw enrichFormalWorkflowFailure(attachFormalWorkflowFailure(error, {
          stage: "WORKFLOW_PERSISTENCE",
          code: "WORKFLOW_PERSISTENCE_FAILED",
        }),adapter.safeFailureEvidence?.()??{});
      }
    } catch (error) {
      if (runId && campaignId && stageId) {
        await this.#markFailedRun(runId, taskId, campaignId, stageId, error).catch(
          () => undefined,
        );
      }
      throw error;
    }
  }

  async #markFailedRun(
    runId: string,
    taskId: string,
    campaignId: string,
    stageId: string,
    error: unknown,
  ): Promise<void> {
    await this.#database.transaction(async (transaction) => {
      const services = this.#services(transaction);
      const run = await services.runs.get(runId);
      if (run.status !== "RUNNING") return;

      const now = this.#now();
      const message = error instanceof Error ? error.message : String(error);
      const formalFailure=formalWorkflowFailureDiagnostic(error);
      const adsValidation=safeAdsValidationDetails(error,taskId,runId);
      const adsDomainValidation=safeAdsDomainValidationDetails(error,taskId,runId);
      await services.runs.finish(runId, "FAILED", now, {
        code: formalFailure?.code ?? (error instanceof z.ZodError ? "SCHEMA_VALIDATION_FAILED" : "AGENT_EXECUTION_FAILED"),
        message,
        details: {
          ...(formalFailure ? { formalWorkflowFailure: formalFailure } : {}),
          ...(error instanceof OpenAIProviderError && error.transportDiagnostics
            ? { providerTransport: { ...error.transportDiagnostics } } : {}),
          ...(adsValidation ? { adsValidation } : adsDomainValidation ? { adsDomainValidation } : {}),
        },
      });
      const safeAdsFailure=safePersistedAdsValidationFailure({adsValidation,adsDomainValidation});
      if(safeAdsFailure)console.error(formatAdsValidationLog(safeAdsFailure,{taskId,runId}));
      await this.#recordEvent(services, campaignId, "AGENT_RUN_FAILED", { type: "SYSTEM" }, {
        runId,
        taskId,
        reason: formalFailure?.code ?? (error instanceof z.ZodError ? "SCHEMA_VALIDATION_FAILED" : "AGENT_EXECUTION_FAILED"),
      });

      const task = await services.tasks.get(taskId);
      const revisionMetadata=(await transaction.query<any>('SELECT metadata FROM tasks WHERE id=$1',[taskId])).rows[0]?.metadata;
      const recoverableRevision=error instanceof OpenAIProviderError&&error.retryable&&!revisionMetadata?.missingInputRequest&&await validRecordedRevision(transaction,taskId,revisionMetadata?.revision);
      if (task.status === "IN_PROGRESS") {
        await services.tasks.transition(taskId, recoverableRevision?'READY':"BLOCKED", now);
      }
      const stage = await services.campaigns.getStage(stageId);
      if (stage.status === "IN_PROGRESS") {
        assertCampaignStageTransition(stage.status, recoverableRevision?'READY':"BLOCKED");
        await services.store.setCampaignStageStatus(stageId, recoverableRevision?'READY':"BLOCKED", now);
      }
      if(recoverableRevision){
        await transaction.query('UPDATE tasks SET metadata=metadata||$2::jsonb WHERE id=$1',[taskId,JSON.stringify({revisionRetry:{failedRunId:runId,errorCode:error.code,requiresExplicitHumanRun:true}})]);
        return;
      }
      await this.#recordEvent(services, campaignId, "WORKFLOW_BLOCKED", { type: "SYSTEM" }, {
        reason: "AGENT_RUN_FAILED",
        runId,
        taskId,
      });
    });
  }

  async resumeBlockedTask(taskId: string, humanId: string): Promise<void> {
    await this.#database.transaction(async (transaction) => {
      const services = this.#services(transaction);
      const task = await services.tasks.get(taskId);
      if (task.status !== "BLOCKED") {
        throw new InvalidStateTransitionError("Task", task.status, "READY");
      }
      if (!task.campaignStageId) {
        throw new WorkflowNotFoundError("Campaign Stage", "missing-task-stage");
      }
      const stage = await services.campaigns.getStage(task.campaignStageId);
      if (stage.status !== "BLOCKED") {
        throw new InvalidStateTransitionError("Campaign Stage", stage.status, "READY");
      }
      const now = this.#now();
      await services.tasks.transition(taskId, "READY", now);
      assertCampaignStageTransition(stage.status, "READY");
      await services.store.setCampaignStageStatus(stage.id, "READY", now);
      await this.#recordEvent(services, task.campaignId, "WORKFLOW_RESUMED", {
        type: "HUMAN",
        id: humanId,
      }, {
        taskId,
        reason: "RETRY_AUTHORIZED",
      });
    });
  }

  async decideApproval(
    approvalId: string,
    decision: "APPROVED" | "REJECTED" | "REQUEST_REVISION",
    humanId: string,
    decisionNote: string | null = null,
  ): Promise<ApprovalDecisionResult> {
    return this.#database.transaction(async (transaction) => {
      const services = this.#services(transaction);
      const approval = await services.approvals.get(approvalId);
      if (approval.status !== "PENDING") {
        throw new DuplicateWorkflowActionError(
          `Approval ${approvalId} has already been decided.`,
        );
      }
      if (approval.subjectType !== "AGENT_OUTPUT") {
        throw new ApprovalGateError("Workflow approval must target an Agent Output.");
      }
      const output = await services.outputs.get(approval.subjectId);
      if (output.campaignId !== approval.campaignId || !output.taskId) {
        throw new ApprovalGateError("Approval targets the wrong Agent Output.");
      }
      const task = await services.tasks.get(output.taskId);
      if (
        task.campaignId !== approval.campaignId ||
        task.assignedAgentId !== output.agentId ||
        task.status !== "AWAITING_APPROVAL"
      ) {
        throw new ApprovalGateError("Approval output does not match the waiting Task.");
      }
      if (!task.campaignStageId) {
        throw new WorkflowNotFoundError("Campaign Stage", "missing-task-stage");
      }
      const stage = await services.campaigns.getStage(task.campaignStageId);
      if (stage.status !== "AWAITING_APPROVAL") {
        throw new ApprovalGateError("Campaign Stage is not waiting for approval.");
      }
      const phase = phaseForStageKey(stage.stageKey);
      if (!phase || phase.agentId !== output.agentId || phase.outputType !== output.outputType) {
        throw new ApprovalGateError("Approval output does not match the Workflow phase.");
      }

      const now = this.#now();
      await services.store.setApprovalDecision(
        approvalId,
        decision,
        { type: "HUMAN", id: humanId },
        now,
        decisionNote,
      );

      if (decision === "REJECTED") {
        await services.tasks.transition(task.id,'CANCELLED',now);
        await services.store.setCampaignStageStatus(stage.id,'CANCELLED',now);
        await transaction.query('UPDATE tasks SET metadata=metadata||$2::jsonb WHERE id=$1',[task.id,JSON.stringify({workflowDecision:'REJECTED'})]);
        await this.#recordEvent(services, approval.campaignId, "APPROVAL_REJECTED", {
          type: "HUMAN",
          id: humanId,
        }, {
          approvalId,
          outputId: output.id,
          taskId: task.id,
        });
        return {approvalId,decision,handoffId:null,nextTaskId:null};
      }
      if(decision==='REQUEST_REVISION'){
        if(!decisionNote?.trim())throw new ApprovalGateError('Human revision instructions are required.');
        await services.tasks.transition(task.id,'READY',now);
        assertCampaignStageTransition(stage.status,'READY');
        await services.store.setCampaignStageStatus(stage.id,'READY',now);
        await transaction.query('UPDATE tasks SET metadata=metadata||$2::jsonb WHERE id=$1',[task.id,JSON.stringify({revision:{state:'REVISION_REQUESTED',approvalId,previousOutputId:output.id,instruction:decisionNote,requestedAt:now}})]);
        await this.#recordEvent(services, approval.campaignId, "REVISION_REQUESTED", {
          type: "HUMAN",
          id: humanId,
        }, {
          approvalId,
          taskId: task.id,
        });
        return { approvalId, decision, handoffId: null, nextTaskId: null };
      }

      await this.#recordEvent(services, approval.campaignId, "APPROVAL_APPROVED", {
        type: "HUMAN",
        id: humanId,
      }, {
        approvalId,
        outputId: output.id,
        taskId: task.id,
      });
      await services.tasks.completeAfterApproval(task.id, output.agentId, approvalId, now);
      assertCampaignStageTransition(stage.status, "APPROVED");
      await services.store.setCampaignStageStatus(stage.id, "APPROVED", now);

      if (phase.nextPhase === null) {
        await this.#recordEvent(services, approval.campaignId, "WORKFLOW_PAUSED", {
          type: "SYSTEM",
        }, {
          reason: "META_EXECUTION_NOT_ENABLED_AFTER_HUMAN_APPROVAL",
          approvalId,
        });
        return { approvalId, decision, handoffId: null, nextTaskId: null };
      }

      if (!phase.automaticNextTask) {
        await this.#recordEvent(services, approval.campaignId, "WORKFLOW_PAUSED", {
          type: "SYSTEM",
        }, {
          reason: "ADS_HANDOFF_REQUIRES_SEPARATE_FUTURE_AUTHORIZATION",
          approvalId,
          taskId: task.id,
        });
        return { approvalId, decision, handoffId: null, nextTaskId: null };
      }

      const nextPhase = WORKFLOW_PHASES[phase.nextPhase];
      await services.registry.assertExecutable(nextPhase.agentId);
      const nextStage = await this.#stageForPhase(
        services,
        approval.campaignId,
        nextPhase,
      );
      if (nextStage.status !== "PENDING") {
        throw new DuplicateWorkflowActionError(
          `Next stage ${nextStage.stageKey} is already ${nextStage.status}.`,
        );
      }
      const existingNextTask=await services.store.findTaskByStage(nextStage.id);
      if(existingNextTask){
        const row=(await transaction.query<any>('SELECT metadata FROM tasks WHERE id=$1',[existingNextTask.id])).rows[0];
        if(nextPhase.agentId!=='ads-specialist'||existingNextTask.status!=='BLOCKED'||row?.metadata.preparedFromContentLibrary!==true)throw new DuplicateWorkflowActionError('Next Task already exists.');
      }

      const handoffId = this.#generateId();
      await services.handoffs.create(
        HandoffV1Schema.parse({
          schemaVersion: "1.0.0",
          id: handoffId,
          campaignId: approval.campaignId,
          campaignStageId: stage.id,
          taskId: task.id,
          fromAgentId: phase.agentId,
          toAgentId: nextPhase.agentId,
          sourceAgentOutputId: output.id,
          approvalId,
          contract: {
            name: `${phase.stageKey}-to-${nextPhase.stageKey}`,
            version: "1.0.0",
          },
          payload: { sourceOutputId: output.id, approvalId },
          status: "ACCEPTED",
          acceptedAt: now,
          completedAt: null,
          metadata: {},
          createdAt: now,
        }),
      );
      await this.#recordEvent(services, approval.campaignId, "HANDOFF_CREATED", {
        type: "SYSTEM",
      }, {
        handoffId,
        fromAgentId: phase.agentId,
        toAgentId: nextPhase.agentId,
      });
      await this.#recordEvent(services, approval.campaignId, "HANDOFF_RECEIVED", {
        type: "AGENT",
        id: nextPhase.agentId,
      }, {
        handoffId,
        sourceOutputId: output.id,
      });

      assertCampaignStageTransition("APPROVED", "COMPLETED");
      await services.store.setCampaignStageStatus(stage.id, "COMPLETED", now);
      assertCampaignStageTransition(nextStage.status, "READY");
      await services.store.setCampaignStageStatus(nextStage.id, "READY", now);

      const campaign = await services.campaigns.get(approval.campaignId);
      const nextTaskId = await this.#createTaskForPhase(
        services,
        campaign,
        { ...nextStage, status: "READY" },
        nextPhase,
      );
      await services.store.setCampaignCurrentStage(approval.campaignId, nextStage.id, now);
      await this.#recordEvent(services, approval.campaignId, "TASK_CREATED", {
        type: "SYSTEM",
      }, {
        taskId: nextTaskId,
        agentId: nextPhase.agentId,
        stageKey: nextPhase.stageKey,
      });
      await this.#recordEvent(services, approval.campaignId, "NEXT_TASK_CREATED", {
        type: "SYSTEM",
      }, {
        taskId: nextTaskId,
        handoffId,
      });
      await this.#recordEvent(services, approval.campaignId, "WORKFLOW_RESUMED", {
        type: "SYSTEM",
      }, {
        taskId: nextTaskId,
        reason: "APPROVAL_GATE_PASSED",
      });

      return { approvalId, decision, handoffId, nextTaskId };
    });
  }

  async assertAdsLaunchAllowed(campaignId: string): Promise<void> {
    const services = this.#services(this.#database);
    await services.campaigns.get(campaignId);
    const stage = await this.#stageForPhase(services, campaignId, WORKFLOW_PHASES.ADS);
    if (stage.status !== "APPROVED") {
      throw new ApprovalGateError("Ads Launch remains blocked until Human Approval.");
    }
    const result = await this.#database.query<{ status: string }>(
      `SELECT approvals.status
       FROM approvals
       JOIN agent_outputs ON agent_outputs.id = approvals.subject_id
       JOIN tasks ON tasks.id = agent_outputs.task_id
       WHERE approvals.subject_type = 'AGENT_OUTPUT'
         AND tasks.campaign_stage_id = $1
       ORDER BY approvals.requested_at DESC
       LIMIT 1`,
      [stage.id],
    );
    if (result.rows[0]?.status !== "APPROVED") {
      throw new ApprovalGateError("Ads Launch Approval is not approved.");
    }
    const capabilities = await loadAdsCapabilityWrapper();
    const launch = capabilities.manifest.capabilities.find((item) => item.name === "meta-launch");
    if (!launch?.executable) {
      throw new ApprovalGateError("Meta Launch runtime is not enabled in Ads Package 1.0.0.");
    }
  }
}
