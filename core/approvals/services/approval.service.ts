import type { ApprovalV1 } from "../../../schemas/approval/v1/approval.schema.js";

export interface ApprovalService {
  request(approval: ApprovalV1): Promise<void>;
  get(approvalId: string): Promise<ApprovalV1>;
  recordDecision(approval: ApprovalV1): Promise<void>;
  assertApproved(approvalId: string): Promise<void>;
}

