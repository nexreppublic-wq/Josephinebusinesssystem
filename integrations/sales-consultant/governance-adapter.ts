import type { SqlExecutor } from "../../database/database.js";
import { SqlApprovalService } from "../../core/approvals/services/sql-approval.service.js";
import { SqlHandoffService } from "../../core/handoffs/services/sql-handoff.service.js";

export class SalesGovernanceAdapter {
  constructor(private readonly database: SqlExecutor) {}

  async authorizeInboundHandoff(handoffId: string) {
    const handoff = await new SqlHandoffService(this.database).get(handoffId);
    if (handoff.toAgentId !== "sales-consultant") {
      throw new Error("SALES_HANDOFF_WRONG_TARGET");
    }
    if (!handoff.approvalId || !handoff.sourceAgentOutputId) {
      throw new Error("SALES_HANDOFF_APPROVAL_REQUIRED");
    }
    const approval = await new SqlApprovalService(this.database).assertApproved(handoff.approvalId);
    if (approval.subjectType !== "AGENT_OUTPUT" || approval.subjectId !== handoff.sourceAgentOutputId) {
      throw new Error("SALES_HANDOFF_APPROVAL_MISMATCH");
    }
    if (!new Set(["PENDING", "ACCEPTED"]).has(handoff.status)) {
      throw new Error("SALES_HANDOFF_NOT_ACTIONABLE");
    }
    return { authorized: true as const, handoff, approval };
  }
}
