import type { ApprovalV1 } from "../../../schemas/approval/v1/approval.schema.js";

export interface ApprovalRepository {
  findById(approvalId: string): Promise<ApprovalV1 | null>;
  listPendingByCampaign(campaignId: string): Promise<readonly ApprovalV1[]>;
  save(approval: ApprovalV1): Promise<void>;
}

