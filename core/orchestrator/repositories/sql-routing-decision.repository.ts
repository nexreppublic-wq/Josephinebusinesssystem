import type { SqlExecutor } from "../../../database/database.js";
import {
  RoutingDecisionV1Schema,
  type RoutingDecisionV1,
} from "../../../schemas/orchestrator/v1/routing-decision.schema.js";
import type { RoutingDecisionRepository } from "./routing-decision.repository.js";

interface RoutingDecisionRow {
  id: string;
  schemaVersion: string;
  requestId: string;
  idempotencyKey: string;
  conversationId: string;
  requestMessageId: string;
  responseMessageId: string | null;
  conversationType: "AI_TEAM" | "EMPLOYEE_WORKSPACE";
  workspaceAgentId: string | null;
  userIntent: RoutingDecisionV1["userIntent"];
  campaignId: string | null;
  resolvedAgent: string | null;
  routingReason: string;
  requiredInputs: string[];
  missingInputs: string[];
  workflowState: string;
  approvalState: string;
  nextAction: RoutingDecisionV1["nextAction"];
  blockedReason: string | null;
  createdTaskId: string | null;
  modelUsage: RoutingDecisionV1["modelUsage"];
  metadata: RoutingDecisionV1["metadata"];
  timestamp: string;
}

const selectColumns = `
  id, schema_version AS "schemaVersion", request_id AS "requestId",
  idempotency_key AS "idempotencyKey", conversation_id AS "conversationId",
  request_message_id AS "requestMessageId", response_message_id AS "responseMessageId",
  conversation_type AS "conversationType", workspace_agent_id AS "workspaceAgentId",
  user_intent AS "userIntent", campaign_id AS "campaignId", resolved_agent AS "resolvedAgent",
  routing_reason AS "routingReason", required_inputs AS "requiredInputs",
  missing_inputs AS "missingInputs", workflow_state AS "workflowState",
  approval_state AS "approvalState", next_action AS "nextAction",
  blocked_reason AS "blockedReason", created_task_id AS "createdTaskId",
  model_usage AS "modelUsage", metadata, decided_at::text AS timestamp`;

function parseRow(row: RoutingDecisionRow): RoutingDecisionV1 {
  return RoutingDecisionV1Schema.parse({ ...row, timestamp: new Date(row.timestamp).toISOString() });
}

export class SqlRoutingDecisionRepository implements RoutingDecisionRepository {
  constructor(readonly sql: SqlExecutor) {}

  async findByRequestId(requestId: string): Promise<RoutingDecisionV1 | null> {
    const result = await this.sql.query<RoutingDecisionRow>(
      `SELECT ${selectColumns} FROM routing_decisions WHERE request_id = $1`, [requestId],
    );
    return result.rows[0] ? parseRow(result.rows[0]) : null;
  }

  async findByIdempotencyKey(idempotencyKey: string): Promise<RoutingDecisionV1 | null> {
    const result = await this.sql.query<RoutingDecisionRow>(
      `SELECT ${selectColumns} FROM routing_decisions WHERE idempotency_key = $1`,
      [idempotencyKey],
    );
    return result.rows[0] ? parseRow(result.rows[0]) : null;
  }

  async listByConversation(conversationId: string): Promise<readonly RoutingDecisionV1[]> {
    const result = await this.sql.query<RoutingDecisionRow>(
      `SELECT ${selectColumns} FROM routing_decisions
       WHERE conversation_id = $1 ORDER BY decided_at, id`,
      [conversationId],
    );
    return result.rows.map(parseRow);
  }

  async save(decision: RoutingDecisionV1): Promise<void> {
    const value = RoutingDecisionV1Schema.parse(decision);
    await this.sql.query(
      `INSERT INTO routing_decisions (
        id, schema_version, request_id, idempotency_key, conversation_id,
        request_message_id, response_message_id, conversation_type, workspace_agent_id,
        user_intent, campaign_id, resolved_agent, routing_reason, required_inputs,
        missing_inputs, workflow_state, approval_state, next_action, blocked_reason,
        created_task_id, model_usage, metadata, decided_at
      ) VALUES (
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15::jsonb,
        $16,$17,$18,$19,$20,$21::jsonb,$22::jsonb,$23
      )`,
      [
        value.id, value.schemaVersion, value.requestId, value.idempotencyKey,
        value.conversationId, value.requestMessageId, value.responseMessageId,
        value.conversationType, value.workspaceAgentId, value.userIntent,
        value.campaignId, value.resolvedAgent, value.routingReason,
        JSON.stringify(value.requiredInputs), JSON.stringify(value.missingInputs),
        value.workflowState, value.approvalState, value.nextAction, value.blockedReason,
        value.createdTaskId, value.modelUsage ? JSON.stringify(value.modelUsage) : null,
        JSON.stringify(value.metadata), value.timestamp,
      ],
    );
  }
}
