import type { SqlExecutor } from "../../../database/database.js";
import {
  SqlWorkflowStore,
  type ApprovalRecord,
} from "../../../database/repositories/workflow-store.js";
import { ApprovalV1Schema, type ApprovalV1 } from "../../../schemas/approval/v1/approval.schema.js";

import {
  ApprovalGateError,
  DuplicateWorkflowActionError,
  WorkflowNotFoundError,
} from "../../workflow-engine/errors.js";

export class SqlApprovalService {
  readonly #store: SqlWorkflowStore;

  constructor(sql: SqlExecutor) {
    this.#store = new SqlWorkflowStore(sql);
  }

  async request(approval: unknown): Promise<ApprovalV1> {
    const validated = ApprovalV1Schema.parse(approval);
    if (validated.campaignId!==null&&!(await this.#store.getCampaign(validated.campaignId))) {
      throw new WorkflowNotFoundError("Campaign", validated.campaignId);
    }
    if (validated.subject.type === "AGENT_OUTPUT") {
      const output = await this.#store.getAgentOutput(validated.subject.id);
      if (!output) throw new WorkflowNotFoundError("Agent Output", validated.subject.id);
      if (output.campaignId !== validated.campaignId) {
        throw new ApprovalGateError("Approval subject belongs to a different Campaign.");
      }
    }
    try {
      await this.#store.insertApproval(validated);
    } catch (error) {
      if (error instanceof Error && /unique|duplicate/i.test(error.message)) {
        throw new DuplicateWorkflowActionError("An active approval already exists for this subject.");
      }
      throw error;
    }
    return validated;
  }

  async get(approvalId: string): Promise<ApprovalRecord> {
    const approval = await this.#store.getApproval(approvalId);
    if (!approval) throw new WorkflowNotFoundError("Approval", approvalId);
    return approval;
  }

  async assertApproved(approvalId: string): Promise<ApprovalRecord> {
    const approval = await this.get(approvalId);
    if (approval.status !== "APPROVED") {
      throw new ApprovalGateError(`Approval ${approvalId} is ${approval.status}.`);
    }
    return approval;
  }
}
