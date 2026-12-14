import type { SqlExecutor } from "../database.js";
import {selectedAdvertisingAsset} from '../../core/assets/ads-asset-reference.js';
import type { ActivityEventV1 } from "../../schemas/activity/v1/activity-event.schema.js";
import type { AgentOutputV1 } from "../../schemas/agent/v1/agent-output.schema.js";
import type { AgentRunV1, AgentRunStatus } from "../../schemas/agent/v1/agent-run.schema.js";
import type {
  AgentRegistryEntryV1,
  AgentStatus,
} from "../../schemas/agent/v1/agent-registry.schema.js";
import type { ApprovalStatus, ApprovalV1 } from "../../schemas/approval/v1/approval.schema.js";
import type {
  CampaignStageStatus,
  CampaignStageV1,
} from "../../schemas/campaign/v1/campaign-stage.schema.js";
import type { CampaignStatus, CampaignV1 } from "../../schemas/campaign/v1/campaign.schema.js";
import type { CompanyBrainV1 } from "../../schemas/company-brain/v1/company-brain.schema.js";
import type { ConversationV1 } from "../../schemas/conversation/v1/conversation.schema.js";
import type { MessageV1 } from "../../schemas/conversation/v1/message.schema.js";
import type { HandoffV1 } from "../../schemas/handoff/v1/handoff.schema.js";
import type { TaskStatus, TaskV1 } from "../../schemas/task/v1/task.schema.js";

export interface CampaignRecord {
  id: string;
  companyBrainId: string;
  name: string;
  objective: string;
  status: CampaignStatus;
  currentStageId: string | null;
}

export interface CampaignStageRecord {
  id: string;
  campaignId: string;
  stageKey: string;
  status: CampaignStageStatus;
  assignedAgentId: string | null;
  requiresApproval: boolean;
}

export interface TaskRecord {
  id: string;
  campaignId: string;
  campaignStageId: string | null;
  assignedAgentId: string | null;
  title: string;
  status: TaskStatus;
}

export interface AgentRunRecord {
  id: string;
  agentId: string;
  campaignId: string;
  taskId: string | null;
  status: AgentRunStatus;
  attempt: number;
}

export interface AgentOutputRecord {
  id: string;
  agentRunId: string;
  agentId: string;
  campaignId: string;
  taskId: string | null;
  outputType: string;
}

export interface ApprovalRecord {
  id: string;
  campaignId: string;
  subjectType: string;
  subjectId: string;
  status: ApprovalStatus;
}

export interface HandoffRecord {
  id: string;
  campaignId: string;
  fromAgentId: string;
  toAgentId: string;
  sourceAgentOutputId: string | null;
  approvalId: string | null;
  status: string;
}

export class SqlWorkflowStore {
  constructor(readonly sql: SqlExecutor) {}

  async insertCompanyBrain(companyBrain: CompanyBrainV1): Promise<void> {
    await this.sql.query(
      `INSERT INTO company_brains (
        id, schema_version, display_name, default_locale, default_timezone,
        metadata, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8)`,
      [
        companyBrain.id,
        companyBrain.schemaVersion,
        companyBrain.displayName,
        companyBrain.defaultLocale,
        companyBrain.defaultTimezone,
        JSON.stringify(companyBrain.metadata),
        companyBrain.createdAt,
        companyBrain.updatedAt,
      ],
    );

    for (const entry of companyBrain.entries) {
      await this.sql.query(
        `INSERT INTO company_brain_entries (
          id, company_brain_id, entry_key, category, title, content, tags,
          metadata, created_at, updated_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10)`,
        [
          entry.id,
          companyBrain.id,
          entry.key,
          entry.category,
          entry.title,
          entry.content,
          JSON.stringify(entry.tags),
          JSON.stringify(entry.metadata),
          entry.createdAt,
          entry.updatedAt,
        ],
      );
    }
  }

  async companyBrainExists(companyBrainId: string): Promise<boolean> {
    const result = await this.sql.query<{ id: string }>(
      "SELECT id FROM company_brains WHERE id = $1",
      [companyBrainId],
    );
    return result.rowCount === 1;
  }

  async insertCampaign(campaign: CampaignV1): Promise<void> {
    await this.sql.query(
      `INSERT INTO campaigns (
        id, schema_version, company_brain_id, name, objective, status,
        current_stage_id, metadata, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)`,
      [
        campaign.id,
        campaign.schemaVersion,
        campaign.companyBrainId,
        campaign.name,
        campaign.objective,
        campaign.status,
        campaign.currentStageId,
        JSON.stringify(campaign.metadata),
        campaign.createdAt,
        campaign.updatedAt,
      ],
    );
  }

  async getCampaign(campaignId: string): Promise<CampaignRecord | null> {
    const result = await this.sql.query<CampaignRecord>(
      `SELECT
        id,
        company_brain_id AS "companyBrainId",
        name,
        objective,
        status,
        current_stage_id AS "currentStageId"
      FROM campaigns
      WHERE id = $1`,
      [campaignId],
    );
    return result.rows[0] ?? null;
  }

  async setCampaignCurrentStage(
    campaignId: string,
    stageId: string,
    updatedAt: string,
  ): Promise<void> {
    await this.sql.query(
      "UPDATE campaigns SET current_stage_id = $1, updated_at = $2 WHERE id = $3",
      [stageId, updatedAt, campaignId],
    );
  }

  async setCampaignStatus(
    campaignId: string,
    status: CampaignStatus,
    updatedAt: string,
  ): Promise<void> {
    await this.sql.query(
      "UPDATE campaigns SET status = $1, updated_at = $2 WHERE id = $3",
      [status, updatedAt, campaignId],
    );
  }

  async insertCampaignStage(stage: CampaignStageV1): Promise<void> {
    await this.sql.query(
      `INSERT INTO campaign_stages (
        id, schema_version, campaign_id, stage_key, name, kind, position, status,
        assigned_agent_id, requires_approval, started_at, completed_at, metadata,
        created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb, $14, $15
      )`,
      [
        stage.id,
        stage.schemaVersion,
        stage.campaignId,
        stage.stageKey,
        stage.name,
        stage.kind,
        stage.position,
        stage.status,
        stage.assignedAgentId,
        stage.requiresApproval,
        stage.startedAt,
        stage.completedAt,
        JSON.stringify(stage.metadata),
        stage.createdAt,
        stage.updatedAt,
      ],
    );
  }

  async getCampaignStage(stageId: string): Promise<CampaignStageRecord | null> {
    const result = await this.sql.query<CampaignStageRecord>(
      `SELECT
        id,
        campaign_id AS "campaignId",
        stage_key AS "stageKey",
        status,
        assigned_agent_id AS "assignedAgentId",
        requires_approval AS "requiresApproval"
      FROM campaign_stages
      WHERE id = $1`,
      [stageId],
    );
    return result.rows[0] ?? null;
  }

  async getCampaignStageByKey(
    campaignId: string,
    stageKey: string,
  ): Promise<CampaignStageRecord | null> {
    const result = await this.sql.query<CampaignStageRecord>(
      `SELECT
        id,
        campaign_id AS "campaignId",
        stage_key AS "stageKey",
        status,
        assigned_agent_id AS "assignedAgentId",
        requires_approval AS "requiresApproval"
      FROM campaign_stages
      WHERE campaign_id = $1 AND stage_key = $2`,
      [campaignId, stageKey],
    );
    return result.rows[0] ?? null;
  }

  async setCampaignStageStatus(
    stageId: string,
    status: CampaignStageStatus,
    updatedAt: string,
  ): Promise<void> {
    await this.sql.query(
      `UPDATE campaign_stages
       SET status = $1,
           started_at = CASE WHEN $1 = 'IN_PROGRESS' AND started_at IS NULL THEN $2 ELSE started_at END,
           completed_at = CASE WHEN $1 = 'COMPLETED' THEN $2 ELSE completed_at END,
           updated_at = $2
       WHERE id = $3`,
      [status, updatedAt, stageId],
    );
  }

  async insertTask(task: TaskV1): Promise<void> {
    await this.sql.query(
      `INSERT INTO tasks (
        id, schema_version, campaign_id, campaign_stage_id, assigned_agent_id,
        title, description, status, priority, input, due_at, completed_at,
        metadata, created_at, updated_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12, $13::jsonb, $14, $15
      )`,
      [
        task.id,
        task.schemaVersion,
        task.campaignId,
        task.campaignStageId,
        task.assignedAgentId,
        task.title,
        task.description,
        task.status,
        task.priority,
        JSON.stringify(task.input),
        task.dueAt,
        task.completedAt,
        JSON.stringify(task.metadata),
        task.createdAt,
        task.updatedAt,
      ],
    );
  }

  async getTask(taskId: string): Promise<TaskRecord | null> {
    const result = await this.sql.query<TaskRecord>(
      `SELECT
        id,
        campaign_id AS "campaignId",
        campaign_stage_id AS "campaignStageId",
        assigned_agent_id AS "assignedAgentId",
        title,
        status
      FROM tasks
      WHERE id = $1`,
      [taskId],
    );
    return result.rows[0] ?? null;
  }

  async findTaskByStage(stageId: string): Promise<TaskRecord | null> {
    const result = await this.sql.query<TaskRecord>(
      `SELECT
        id,
        campaign_id AS "campaignId",
        campaign_stage_id AS "campaignStageId",
        assigned_agent_id AS "assignedAgentId",
        title,
        status
      FROM tasks
      WHERE campaign_stage_id = $1`,
      [stageId],
    );
    return result.rows[0] ?? null;
  }

  async setTaskStatus(taskId: string, status: TaskStatus, updatedAt: string): Promise<void> {
    await this.sql.query(
      `UPDATE tasks
       SET status = $1,
           completed_at = CASE WHEN $1 = 'COMPLETED' THEN $2 ELSE completed_at END,
           updated_at = $2
       WHERE id = $3`,
      [status, updatedAt, taskId],
    );
  }

  async getAgent(agentId: string): Promise<AgentRegistryEntryV1 | null> {
    const result = await this.sql.query<{
      agentId: string;
      displayName: string;
      packageVersion: string;
      manifestSchemaVersion: "1.0.0";
      packagePath: string;
      status: AgentStatus;
      capabilities: string[];
      installedAt: Date | string | null;
    }>(
      `SELECT
        agent_id AS "agentId",
        display_name AS "displayName",
        package_version AS "packageVersion",
        manifest_schema_version AS "manifestSchemaVersion",
        package_path AS "packagePath",
        status,
        capabilities,
        installed_at AS "installedAt"
      FROM agent_registry
      WHERE agent_id = $1`,
      [agentId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      agentId: row.agentId,
      displayName: row.displayName,
      packageVersion: row.packageVersion,
      manifestSchemaVersion: row.manifestSchemaVersion,
      packagePath: row.packagePath,
      status: row.status,
      capabilities: row.capabilities,
      ...(row.installedAt
        ? {
            installedAt:
              row.installedAt instanceof Date
                ? row.installedAt.toISOString()
                : new Date(row.installedAt).toISOString(),
          }
        : {}),
    };
  }

  async insertAgentRun(run: AgentRunV1): Promise<void> {
    await this.sql.query(
      `INSERT INTO agent_runs (
        id, schema_version, agent_id, campaign_id, task_id, status, attempt,
        idempotency_key, input, context_reference, started_at, finished_at,
        error, metadata, created_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11, $12,
        $13::jsonb, $14::jsonb, $15
      )`,
      [
        run.id,
        run.schemaVersion,
        run.agentId,
        run.campaignId,
        run.taskId,
        run.status,
        run.attempt,
        run.idempotencyKey,
        JSON.stringify(run.input),
        run.contextReference,
        run.startedAt,
        run.finishedAt,
        run.error === null ? null : JSON.stringify(run.error),
        JSON.stringify(run.metadata),
        run.createdAt,
      ],
    );
  }

  async nextAgentRunAttempt(taskId: string): Promise<number> {
    const result = await this.sql.query<{ nextAttempt: number }>(
      `SELECT COALESCE(max(attempt), 0)::int + 1 AS "nextAttempt"
       FROM agent_runs WHERE task_id = $1`,
      [taskId],
    );
    return result.rows[0]?.nextAttempt ?? 1;
  }

  async getAgentRun(runId: string): Promise<AgentRunRecord | null> {
    const result = await this.sql.query<AgentRunRecord>(
      `SELECT id, agent_id AS "agentId", campaign_id AS "campaignId",
        task_id AS "taskId", status, attempt
       FROM agent_runs WHERE id = $1`,
      [runId],
    );
    return result.rows[0] ?? null;
  }

  async setAgentRunResult(
    runId: string,
    status: AgentRunStatus,
    finishedAt: string,
    error: Record<string, unknown> | null,
  ): Promise<void> {
    await this.sql.query(
      "UPDATE agent_runs SET status = $1, finished_at = $2, error = $3::jsonb WHERE id = $4",
      [status, finishedAt, error === null ? null : JSON.stringify(error), runId],
    );
  }

  async insertAgentOutput(output: AgentOutputV1): Promise<void> {
    const asset=output.agentId==='ads-specialist'&&output.taskId?await selectedAdvertisingAsset(this.sql,output.taskId,output.campaignId,true):null;
    await this.sql.query(
      `INSERT INTO agent_outputs (
        id, schema_version, agent_run_id, agent_id, campaign_id, task_id,
        output_type, payload, summary, metadata, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10::jsonb, $11)`,
      [
        output.id,
        output.schemaVersion,
        output.agentRunId,
        output.agentId,
        output.campaignId,
        output.taskId,
        output.outputType,
        JSON.stringify(output.payload),
        output.summary,
        JSON.stringify(asset?{...output.metadata,advertisingAsset:asset.selection}:output.metadata),
        output.createdAt,
      ],
    );
    if(asset)await this.sql.query('INSERT INTO agent_output_assets(agent_output_id,asset_reference_id) VALUES($1,$2)',[output.id,asset.reference.asset_version_id]);
  }

  async getAgentOutput(outputId: string): Promise<AgentOutputRecord | null> {
    const result = await this.sql.query<AgentOutputRecord>(
      `SELECT id, agent_run_id AS "agentRunId", agent_id AS "agentId",
        campaign_id AS "campaignId", task_id AS "taskId", output_type AS "outputType"
       FROM agent_outputs WHERE id = $1`,
      [outputId],
    );
    return result.rows[0] ?? null;
  }

  async insertApproval(approval: ApprovalV1): Promise<void> {
    await this.sql.query(
      `INSERT INTO approvals (
        id, schema_version, campaign_id, subject_type, subject_id, status,
        requested_by, requested_at, decided_by, decided_at, decision_note, evidence
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10, $11, $12::jsonb
      )`,
      [
        approval.id,
        approval.schemaVersion,
        approval.campaignId,
        approval.subject.type,
        approval.subject.id,
        approval.status,
        JSON.stringify(approval.requestedBy),
        approval.requestedAt,
        approval.decidedBy === null ? null : JSON.stringify(approval.decidedBy),
        approval.decidedAt,
        approval.decisionNote,
        JSON.stringify(approval.evidence),
      ],
    );
  }

  async getApproval(approvalId: string): Promise<ApprovalRecord | null> {
    const result = await this.sql.query<ApprovalRecord>(
      `SELECT id, campaign_id AS "campaignId", subject_type AS "subjectType",
        subject_id AS "subjectId", status
       FROM approvals WHERE id = $1`,
      [approvalId],
    );
    return result.rows[0] ?? null;
  }

  async setApprovalDecision(
    approvalId: string,
    status: Exclude<ApprovalStatus, "PENDING">,
    decidedBy: { type: "HUMAN"; id: string },
    decidedAt: string,
    decisionNote: string | null,
  ): Promise<void> {
    await this.sql.query(
      `UPDATE approvals
       SET status = $1, decided_by = $2::jsonb, decided_at = $3, decision_note = $4
       WHERE id = $5`,
      [status, JSON.stringify(decidedBy), decidedAt, decisionNote, approvalId],
    );
  }

  async insertHandoff(handoff: HandoffV1): Promise<void> {
    await this.sql.query(
      `INSERT INTO handoffs (
        id, schema_version, campaign_id, campaign_stage_id, task_id,
        from_agent_id, to_agent_id, source_agent_output_id, approval_id,
        contract_name, contract_version, payload, status, accepted_at,
        completed_at, metadata, created_at
      ) VALUES (
        $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11,
        $12::jsonb, $13, $14, $15, $16::jsonb, $17
      )`,
      [
        handoff.id,
        handoff.schemaVersion,
        handoff.campaignId,
        handoff.campaignStageId,
        handoff.taskId,
        handoff.fromAgentId,
        handoff.toAgentId,
        handoff.sourceAgentOutputId,
        handoff.approvalId,
        handoff.contract.name,
        handoff.contract.version,
        JSON.stringify(handoff.payload),
        handoff.status,
        handoff.acceptedAt,
        handoff.completedAt,
        JSON.stringify(handoff.metadata),
        handoff.createdAt,
      ],
    );
  }

  async getHandoff(handoffId: string): Promise<HandoffRecord | null> {
    const result = await this.sql.query<HandoffRecord>(
      `SELECT id, campaign_id AS "campaignId", from_agent_id AS "fromAgentId",
        to_agent_id AS "toAgentId", source_agent_output_id AS "sourceAgentOutputId",
        approval_id AS "approvalId", status
       FROM handoffs WHERE id = $1`,
      [handoffId],
    );
    return result.rows[0] ?? null;
  }

  async insertActivityEvent(event: ActivityEventV1): Promise<void> {
    await this.sql.query(
      `INSERT INTO activity_events (
        id, schema_version, aggregate_type, aggregate_id, event_type,
        actor, payload, occurred_at
      ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb, $8)`,
      [
        event.id,
        event.schemaVersion,
        event.aggregateType,
        event.aggregateId,
        event.eventType,
        JSON.stringify(event.actor),
        JSON.stringify(event.payload),
        event.occurredAt,
      ],
    );
  }

  async listActivityEvents(
    aggregateType: string,
    aggregateId: string,
  ): Promise<Array<{ eventType: string; payload: unknown }>> {
    const result = await this.sql.query<{ eventType: string; payload: unknown }>(
      `SELECT event_type AS "eventType", payload
       FROM activity_events
       WHERE aggregate_type = $1 AND aggregate_id = $2
       ORDER BY occurred_at, id`,
      [aggregateType, aggregateId],
    );
    return result.rows;
  }

  async insertConversation(conversation: ConversationV1): Promise<void> {
    await this.sql.query(
      `INSERT INTO conversations (
        id, schema_version, campaign_id, task_id, conversation_type, workspace_agent_id,
        title, status, metadata, created_at, updated_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)`,
      [
        conversation.id,
        conversation.schemaVersion,
        conversation.campaignId,
        conversation.taskId,
        conversation.conversationType,
        conversation.workspaceAgentId,
        conversation.title,
        conversation.status,
        JSON.stringify(conversation.metadata),
        conversation.createdAt,
        conversation.updatedAt,
      ],
    );
  }

  async insertMessage(message: MessageV1): Promise<void> {
    await this.sql.query(
      `INSERT INTO messages (
        id, schema_version, conversation_id, sender_type, sender_id,
        content, metadata, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8)`,
      [
        message.id,
        message.schemaVersion,
        message.conversationId,
        message.senderType,
        message.senderId,
        message.content,
        JSON.stringify(message.metadata),
        message.createdAt,
      ],
    );
  }

  async countRows(tableName: string): Promise<number> {
    const allowed = new Set([
      "campaigns",
      "campaign_stages",
      "tasks",
      "agent_outputs",
      "approvals",
      "handoffs",
      "activity_events",
      "agent_registry",
      "agent_runs",
      "conversations",
      "messages",
    ]);
    if (!allowed.has(tableName)) {
      throw new Error(`Table ${tableName} is not available for workflow verification.`);
    }
    const result = await this.sql.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM ${tableName}`,
    );
    return result.rows[0]?.count ?? 0;
  }
}
