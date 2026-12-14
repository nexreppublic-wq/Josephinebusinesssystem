import type { SqlExecutor } from "../../../database/database.js";
import {
  SqlWorkflowStore,
  type HandoffRecord,
} from "../../../database/repositories/workflow-store.js";
import { HandoffV1Schema, type HandoffV1 } from "../../../schemas/handoff/v1/handoff.schema.js";

import {
  ApprovalGateError,
  DuplicateWorkflowActionError,
  WorkflowAuthorizationError,
  WorkflowNotFoundError,
} from "../../workflow-engine/errors.js";
import { SqlApprovalService } from "../../approvals/services/sql-approval.service.js";

export class SqlHandoffService {
  readonly #store: SqlWorkflowStore;
  readonly #approvals: SqlApprovalService;

  constructor(sql: SqlExecutor) {
    this.#store = new SqlWorkflowStore(sql);
    this.#approvals = new SqlApprovalService(sql);
  }

  async create(handoff: unknown): Promise<HandoffV1> {
    const validated = HandoffV1Schema.parse(handoff);
    if (!validated.approvalId || !validated.sourceAgentOutputId) {
      throw new ApprovalGateError("Workflow handoff requires an Approval and source Agent Output.");
    }
    const approval = await this.#approvals.assertApproved(validated.approvalId);
    const output = await this.#store.getAgentOutput(validated.sourceAgentOutputId);
    if (!output) {
      throw new WorkflowNotFoundError("Agent Output", validated.sourceAgentOutputId);
    }
    if (
      approval.subjectType !== "AGENT_OUTPUT" ||
      approval.subjectId !== output.id ||
      approval.campaignId !== validated.campaignId
    ) {
      throw new ApprovalGateError("Approval does not authorize this Handoff output.");
    }
    if (output.agentId !== validated.fromAgentId || output.campaignId !== validated.campaignId) {
      throw new WorkflowAuthorizationError("Handoff source ownership does not match Agent Output.");
    }
    if (!(await this.#store.getAgent(validated.toAgentId))) {
      throw new WorkflowNotFoundError("Target Agent", validated.toAgentId);
    }
    try {
      await this.#store.insertHandoff(validated);
    } catch (error) {
      if (error instanceof Error && /unique|duplicate/i.test(error.message)) {
        throw new DuplicateWorkflowActionError("This Handoff already exists.");
      }
      throw error;
    }
    return validated;
  }

  async get(handoffId: string): Promise<HandoffRecord> {
    const handoff = await this.#store.getHandoff(handoffId);
    if (!handoff) throw new WorkflowNotFoundError("Handoff", handoffId);
    return handoff;
  }
}

