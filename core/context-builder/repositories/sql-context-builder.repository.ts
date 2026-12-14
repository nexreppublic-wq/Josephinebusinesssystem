import type { SqlExecutor } from "../../../database/database.js";
import type { JsonValue } from "../../../schemas/common/v1/common.schema.js";
import type {
  ContextBuilderRepository,
  RevisionSource,
  RuntimeOutputSource,
  RuntimeTaskSource,
} from "./context-builder.repository.js";

export class SqlContextBuilderRepository implements ContextBuilderRepository {
  constructor(readonly sql: SqlExecutor) {}

  async getTaskSource(taskId: string): Promise<RuntimeTaskSource | null> {
    const result = await this.sql.query<RuntimeTaskSource>(
      `SELECT t.assigned_agent_id AS "agentId", t.id AS "taskId", t.title AS "taskTitle",
        t.input AS "taskInput", c.id AS "campaignId", c.name AS "campaignName",
        c.objective AS "campaignObjective", c.company_brain_id AS "companyBrainId",
        c.metadata AS "campaignMetadata", t.metadata AS "taskMetadata"
       FROM tasks t JOIN campaigns c ON c.id = t.campaign_id WHERE t.id = $1`,
      [taskId],
    );
    return result.rows[0] ?? null;
  }

  async listApprovedUpstreamOutputs(taskId: string): Promise<RuntimeOutputSource[]> {
    const result = await this.sql.query<{ id: string; outputType: string; payload: JsonValue }>(
      `SELECT DISTINCT ON (source_task.id) output.id, output.output_type AS "outputType", output.payload
       FROM tasks current_task
       JOIN campaign_stages current_stage ON current_stage.id = current_task.campaign_stage_id
       JOIN campaign_stages source_stage
         ON source_stage.campaign_id = current_task.campaign_id
        AND source_stage.position < current_stage.position
       JOIN tasks source_task ON source_task.campaign_stage_id = source_stage.id
       JOIN agent_outputs output ON output.task_id = source_task.id
       JOIN approvals approval
         ON approval.subject_type = 'AGENT_OUTPUT'
        AND approval.subject_id = output.id
        AND approval.status = 'APPROVED'
       WHERE current_task.id = $1
       ORDER BY source_task.id, output.created_at DESC
       LIMIT 100`,
      [taskId],
    );
    return result.rows;
  }

  async getLatestRejectedRevision(taskId: string): Promise<RevisionSource | null> {
    const result = await this.sql.query<{
      outputId: string;
      outputType: string;
      payload: JsonValue;
      approvalId: string;
      decisionNote: string | null;
    }>(
      `SELECT output.id AS "outputId", output.output_type AS "outputType", output.payload,
        approval.id AS "approvalId", approval.decision_note AS "decisionNote"
       FROM agent_outputs output
       JOIN approvals approval
         ON approval.subject_type = 'AGENT_OUTPUT'
        AND approval.subject_id = output.id
       WHERE output.task_id = $1 AND approval.status = 'REQUEST_REVISION'
       ORDER BY approval.decided_at DESC, approval.id DESC LIMIT 1`,
      [taskId],
    );
    const row = result.rows[0];
    return row
      ? {
          output: { id: row.outputId, outputType: row.outputType, payload: row.payload },
          approvalId: row.approvalId,
          decisionNote: row.decisionNote,
        }
      : null;
  }
}
