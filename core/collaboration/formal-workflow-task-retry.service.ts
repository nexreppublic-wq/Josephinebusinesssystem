import { randomBytes } from "node:crypto";
import { z } from "zod";

import type { ApplicationDatabase } from "../../database/database.js";
import { resolveAuthoritativeActiveCompanyBrain } from "../company-brain/active-company-brain-resolver.js";
import type { OrchestratedAgentExecution, OrchestratedAgentExecutor } from "../orchestrator/services/configured-agent-executor.js";
import { WorkflowEngineV1 } from "../workflow-engine/workflow-engine.js";
import {
  formalWorkflowFailureDiagnostic,
  safePersistedFormalWorkflowFailure,
  type FormalWorkflowFailureDiagnostic,
} from "./formal-workflow-failure.js";

export const FormalWorkflowRetryConfirmationPhrase = "RETRY THIS BLOCKED FORMAL WORKFLOW TASK" as const;

// Student v2.3.3 extension of the Owner FIX6 retry: the retry is bound to the
// Campaign and Task only (no AI Team conversation is required), and the
// workspace is null when the active Brain was created in the Dashboard instead
// of imported as a portable package.
export const FormalWorkflowRetryBindingSchema = z.object({
  taskId: z.uuid(),
  campaignId: z.uuid(),
  workspaceId: z.uuid().nullable(),
}).strict();

export type FormalWorkflowRetryBinding = z.output<typeof FormalWorkflowRetryBindingSchema>;

export function exactSameOriginFormalRetry(input:{origin:unknown;host:unknown;secFetchSite:unknown}):boolean {
  if(typeof input.origin!=="string"||typeof input.host!=="string"||input.secFetchSite!=="same-origin")return false;
  try{
    const parsed=new URL(input.origin);
    return parsed.protocol==="https:"&&!parsed.username&&!parsed.password
      &&parsed.origin===new URL(`https://${input.host}`).origin;
  }catch{return false;}
}

export class FormalWorkflowRetryCsrfStore {
  readonly #records=new Map<string,{expiresAt:number;binding:FormalWorkflowRetryBinding}>();
  constructor(readonly now:()=>number=()=>Date.now(),readonly generate:()=>string=()=>randomBytes(32).toString("hex")){}
  issue(raw:unknown){
    const binding=FormalWorkflowRetryBindingSchema.parse(raw),now=this.now();
    for(const [token,record] of this.#records)if(record.expiresAt<=now)this.#records.delete(token);
    const token=this.generate();
    if(!/^[a-f0-9]{64}$/.test(token))throw new Error("FORMAL_TASK_RETRY_CSRF_GENERATOR_INVALID");
    this.#records.set(token,{expiresAt:now+5*60_000,binding});
    return {token,expiresInSeconds:300};
  }
  consume(token:unknown,header:unknown,rawBinding:unknown):boolean {
    if(typeof token!=="string"||header!==token||!/^[a-f0-9]{64}$/.test(token))return false;
    const record=this.#records.get(token);this.#records.delete(token);
    const parsed=FormalWorkflowRetryBindingSchema.safeParse(rawBinding);
    return Boolean(record&&record.expiresAt>this.now()&&parsed.success
      &&Object.keys(record.binding).every(key=>record.binding[key as keyof FormalWorkflowRetryBinding]===parsed.data[key as keyof FormalWorkflowRetryBinding]));
  }
}

const RetryInputSchema = FormalWorkflowRetryBindingSchema.extend({
  requestId: z.uuid(),
  confirmationPhrase: z.literal(FormalWorkflowRetryConfirmationPhrase),
}).strict();

type RetryMarker = {
  requestId?: unknown;
  state?: unknown;
  result?: unknown;
  failureCode?: unknown;
};

type RetryRow = {
  taskId: string;
  campaignId: string;
  companyBrainId: string;
  stageId: string | null;
  taskStatus: string;
  stageStatus: string | null;
  campaignStatus: string;
  assignedAgentId: string | null;
  taskMetadata: Record<string, unknown> | null;
  pendingApprovals: number;
  successfulRuns: number;
};

export class FormalWorkflowTaskRetryError extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = "FormalWorkflowTaskRetryError";
  }
}

const retryableFailures = new Set([
  "OUTPUT_SCHEMA_VALIDATION:WORKFLOW_OUTPUT_SCHEMA_VALIDATION_FAILED",
  // The token/cost preflight stops before HTTP. Runs recorded before the FIX6
  // classification was ported carry PROVIDER_CONFIGURATION for the same code.
  "PROVIDER_REQUEST:TASK_LIMIT_EXCEEDED",
  "PROVIDER_CONFIGURATION:TASK_LIMIT_EXCEEDED",
]);

// Only the formal workflow employees may be retried, and always as the employee
// the Task is already assigned to.
const retryableAgents = new Set(["marketing-manager", "brand-ambassador", "ads-specialist"]);

function isRetryableFailure(value: FormalWorkflowFailureDiagnostic | null): value is FormalWorkflowFailureDiagnostic {
  if (!value || !retryableFailures.has(`${value.stage}:${value.code}`)) return false;
  return value.code !== "TASK_LIMIT_EXCEEDED" || value.httpAttempted !== true;
}

function retryMarker(metadata: unknown): RetryMarker | null {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return null;
  const marker = (metadata as { formalWorkflowHumanRetry?: unknown }).formalWorkflowHumanRetry;
  return marker && typeof marker === "object" && !Array.isArray(marker) ? marker as RetryMarker : null;
}

function fixedFailureCode(error: unknown): string {
  if (error instanceof FormalWorkflowTaskRetryError) return error.code;
  if (error && typeof error === "object" && "code" in error
    && typeof (error as { code?: unknown }).code === "string"
    && /^[A-Z][A-Z0-9_]{2,79}$/.test((error as { code: string }).code)) {
    return (error as { code: string }).code;
  }
  return "FORMAL_TASK_RETRY_EXECUTION_FAILED";
}

export type FormalWorkflowRetryEligibility = {
  eligible: true;
  binding: FormalWorkflowRetryBinding;
  priorFailure: FormalWorkflowFailureDiagnostic;
  confirmationPhrase: typeof FormalWorkflowRetryConfirmationPhrase;
};

export class FormalWorkflowTaskRetryService {
  readonly #running = new Set<string>();

  constructor(
    readonly database: ApplicationDatabase,
    readonly executor: OrchestratedAgentExecutor | null,
    readonly now: () => string = () => new Date().toISOString(),
    readonly resolveWorkspace: () => Promise<{ workspaceId: string | null; companyId: string } | null> = async () => {
      const active = await resolveAuthoritativeActiveCompanyBrain(database, { includeContent: false });
      return active ? { workspaceId: active.workspaceId ?? null, companyId: active.companyId } : null;
    },
  ) {}

  async inspect(taskId: string): Promise<FormalWorkflowRetryEligibility> {
    const parsedTaskId = z.uuid().parse(taskId);
    const workspace = await this.resolveWorkspace();
    if (!workspace) throw new FormalWorkflowTaskRetryError("FORMAL_TASK_RETRY_WORKSPACE_UNAVAILABLE");
    const row = await this.#row(this.database, parsedTaskId);
    this.#assertBaseState(row, workspace);
    const priorFailure = await this.#priorFailure(this.database, parsedTaskId);
    if (!priorFailure) throw new FormalWorkflowTaskRetryError("PRIOR_FAILURE_DIAGNOSTIC_UNAVAILABLE");
    if (!isRetryableFailure(priorFailure)) throw new FormalWorkflowTaskRetryError("FORMAL_TASK_RETRY_FAILURE_NOT_ALLOWED");
    return {
      eligible: true,
      binding: FormalWorkflowRetryBindingSchema.parse({
        taskId: row.taskId,
        campaignId: row.campaignId,
        workspaceId: workspace.workspaceId,
      }),
      priorFailure,
      confirmationPhrase: FormalWorkflowRetryConfirmationPhrase,
    };
  }

  async retry(raw: unknown, humanId: string): Promise<{
    duplicate: boolean;
    taskId: string;
    campaignId: string;
    approvalId: string;
    outputId: string;
    runId: string;
  }> {
    const input = RetryInputSchema.parse(raw);
    if (!this.executor) throw new FormalWorkflowTaskRetryError("FORMAL_TASK_RETRY_RUNTIME_UNAVAILABLE");

    // Resolve before opening the transaction: the resolver reads through the
    // main database handle, which would wait on this transaction when the
    // database has a single connection (PGlite).
    const workspace = await this.resolveWorkspace();
    const claim = await this.database.transaction(async transaction => {
      if (!workspace || workspace.workspaceId !== input.workspaceId) {
        throw new FormalWorkflowTaskRetryError("FORMAL_TASK_RETRY_WORKSPACE_MISMATCH");
      }
      const row = await this.#row(transaction, input.taskId, true);
      this.#assertIdentityBinding(row, workspace, input);
      const marker = retryMarker(row.taskMetadata);
      if (marker) {
        if (marker.requestId !== input.requestId) throw new FormalWorkflowTaskRetryError("FORMAL_TASK_RETRY_ALREADY_CONSUMED");
        if (marker.state === "SUCCEEDED" && marker.result && typeof marker.result === "object") {
          const result = marker.result as Record<string, unknown>;
          return {kind:"REPLAY" as const,result:{
            taskId: input.taskId,
            campaignId: input.campaignId,
            approvalId: z.uuid().parse(result.approvalId),
            outputId: z.uuid().parse(result.outputId),
            runId: z.uuid().parse(result.runId),
          }};
        }
        throw new FormalWorkflowTaskRetryError(marker.state === "FAILED"
          ? "FORMAL_TASK_RETRY_PREVIOUSLY_FAILED" : "FORMAL_TASK_RETRY_IN_PROGRESS");
      }
      this.#assertExactBinding(row, workspace, input);
      const priorFailure = await this.#priorFailure(transaction, input.taskId);
      if (!priorFailure) throw new FormalWorkflowTaskRetryError("PRIOR_FAILURE_DIAGNOSTIC_UNAVAILABLE");
      if (!isRetryableFailure(priorFailure)) throw new FormalWorkflowTaskRetryError("FORMAL_TASK_RETRY_FAILURE_NOT_ALLOWED");
      const markerValue = {
        requestId: input.requestId,
        state: "CLAIMED",
        humanId,
        claimedAt: this.now(),
        priorFailure: {
          stage: priorFailure.stage,
          code: priorFailure.code,
          validationFieldPath: priorFailure.validationFieldPath,
        },
      };
      await transaction.query(
        "UPDATE tasks SET metadata=jsonb_set(metadata,'{formalWorkflowHumanRetry}',$2::jsonb,true),updated_at=$3 WHERE id=$1",
        [input.taskId, JSON.stringify(markerValue), this.now()],
      );
      return {kind:"CLAIMED" as const,agentId:row.assignedAgentId!};
    });
    if (claim.kind==="REPLAY") return { duplicate: true, ...claim.result };
    if (this.#running.has(input.taskId)) throw new FormalWorkflowTaskRetryError("FORMAL_TASK_RETRY_IN_PROGRESS");

    this.#running.add(input.taskId);
    try {
      await new WorkflowEngineV1(this.database, { now: this.now }).resumeBlockedTask(input.taskId, humanId);
      const execution = await this.executor.execute(claim.agentId, input.taskId);
      const verified = await this.#verifyHumanApproval(input, execution);
      await this.#finishMarker(input.taskId, {
        requestId: input.requestId,
        state: "SUCCEEDED",
        humanId,
        completedAt: this.now(),
        result: verified,
      });
      return { duplicate: false, ...verified };
    } catch (error) {
      const diagnostic=formalWorkflowFailureDiagnostic(error);
      await this.#finishMarker(input.taskId, {
        requestId: input.requestId,
        state: "FAILED",
        humanId,
        failedAt: this.now(),
        failureStage: diagnostic?.stage ?? "UNKNOWN",
        failureCode: diagnostic?.code ?? fixedFailureCode(error),
        validationFieldPath: diagnostic?.validationFieldPath ?? null,
      }).catch(() => undefined);
      if(diagnostic)throw new FormalWorkflowTaskRetryError(diagnostic.code);
      throw error;
    } finally {
      this.#running.delete(input.taskId);
    }
  }

  async #row(sql: { query: ApplicationDatabase["query"] }, taskId: string, lock = false): Promise<RetryRow> {
    const result = await sql.query<RetryRow>(
      `SELECT t.id::text AS "taskId",t.campaign_id::text AS "campaignId",c.company_brain_id::text AS "companyBrainId",
        t.campaign_stage_id::text AS "stageId",t.status AS "taskStatus",s.status AS "stageStatus",
        c.status AS "campaignStatus",t.assigned_agent_id AS "assignedAgentId",t.metadata AS "taskMetadata",
        (SELECT count(*)::int FROM approvals a WHERE a.campaign_id=c.id AND a.status='PENDING') AS "pendingApprovals",
        (SELECT count(*)::int FROM agent_runs r WHERE r.task_id=t.id AND r.status='SUCCEEDED') AS "successfulRuns"
       FROM tasks t JOIN campaigns c ON c.id=t.campaign_id
       LEFT JOIN campaign_stages s ON s.id=t.campaign_stage_id
       WHERE t.id=$1${lock ? " FOR UPDATE OF t" : ""}`,
      [taskId],
    );
    const row = result.rows[0];
    if (!row) throw new FormalWorkflowTaskRetryError("FORMAL_TASK_RETRY_TASK_NOT_FOUND");
    return row;
  }

  #assertBaseState(row: RetryRow, workspace: { workspaceId: string | null; companyId: string }) {
    if (row.companyBrainId !== workspace.companyId) throw new FormalWorkflowTaskRetryError("FORMAL_TASK_RETRY_WORKSPACE_MISMATCH");
    if (!retryableAgents.has(row.assignedAgentId ?? "")) throw new FormalWorkflowTaskRetryError("FORMAL_TASK_RETRY_AGENT_NOT_ALLOWED");
    if (row.campaignStatus !== "ACTIVE" || row.taskStatus !== "BLOCKED" || row.stageStatus !== "BLOCKED") {
      throw new FormalWorkflowTaskRetryError("FORMAL_TASK_RETRY_STATE_NOT_ALLOWED");
    }
    if (!row.stageId) {
      throw new FormalWorkflowTaskRetryError("FORMAL_TASK_RETRY_BINDING_INCOMPLETE");
    }
    if (Number(row.pendingApprovals) !== 0 || Number(row.successfulRuns) !== 0) {
      throw new FormalWorkflowTaskRetryError("FORMAL_TASK_RETRY_STATE_NOT_ALLOWED");
    }
    if (retryMarker(row.taskMetadata)) throw new FormalWorkflowTaskRetryError("FORMAL_TASK_RETRY_ALREADY_CONSUMED");
  }

  #assertExactBinding(row: RetryRow, workspace: { workspaceId: string | null; companyId: string }, input: z.output<typeof RetryInputSchema>) {
    this.#assertBaseState(row, workspace);
    this.#assertIdentityBinding(row,workspace,input);
  }

  #assertIdentityBinding(row: RetryRow, workspace: { workspaceId: string | null; companyId: string }, input: z.output<typeof RetryInputSchema>) {
    if(row.companyBrainId!==workspace.companyId||!retryableAgents.has(row.assignedAgentId??"")){
      throw new FormalWorkflowTaskRetryError("FORMAL_TASK_RETRY_BINDING_MISMATCH");
    }
    if (row.taskId !== input.taskId || row.campaignId !== input.campaignId
      || workspace.workspaceId !== input.workspaceId) {
      throw new FormalWorkflowTaskRetryError("FORMAL_TASK_RETRY_BINDING_MISMATCH");
    }
  }

  async #priorFailure(sql: { query: ApplicationDatabase["query"] }, taskId: string) {
    const value = (await sql.query<{ diagnostic: unknown }>(
      `SELECT error->'details'->'formalWorkflowFailure' AS diagnostic
       FROM agent_runs WHERE task_id=$1 AND status='FAILED'
       ORDER BY finished_at DESC NULLS LAST,attempt DESC,id DESC LIMIT 1`,
      [taskId],
    )).rows[0]?.diagnostic;
    return safePersistedFormalWorkflowFailure(value);
  }

  async #verifyHumanApproval(input: z.output<typeof RetryInputSchema>, execution: OrchestratedAgentExecution) {
    const state = (await this.database.query<{
      taskStatus: string;
      stageStatus: string;
      approvalStatus: string | null;
      approvalId: string | null;
    }>(
      `SELECT t.status AS "taskStatus",s.status AS "stageStatus",a.status AS "approvalStatus",a.id::text AS "approvalId"
       FROM tasks t JOIN campaign_stages s ON s.id=t.campaign_stage_id
       LEFT JOIN approvals a ON a.id=$2 AND a.campaign_id=t.campaign_id
       WHERE t.id=$1 AND t.campaign_id=$3`,
      [input.taskId, execution.approvalId, input.campaignId],
    )).rows[0];
    if (!state || state.taskStatus !== "AWAITING_APPROVAL" || state.stageStatus !== "AWAITING_APPROVAL"
      || state.approvalStatus !== "PENDING" || state.approvalId !== execution.approvalId) {
      throw new FormalWorkflowTaskRetryError("FORMAL_TASK_RETRY_HUMAN_APPROVAL_NOT_REACHED");
    }
    return {
      taskId: input.taskId,
      campaignId: input.campaignId,
      approvalId: execution.approvalId,
      outputId: execution.outputId,
      runId: execution.runId,
    };
  }

  async #finishMarker(taskId: string, marker: Record<string, unknown>) {
    await this.database.query(
      "UPDATE tasks SET metadata=jsonb_set(metadata,'{formalWorkflowHumanRetry}',$2::jsonb,true),updated_at=$3 WHERE id=$1",
      [taskId, JSON.stringify(marker), this.now()],
    );
  }
}
