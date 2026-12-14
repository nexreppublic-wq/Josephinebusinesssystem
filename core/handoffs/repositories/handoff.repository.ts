import type { HandoffV1 } from "../../../schemas/handoff/v1/handoff.schema.js";

export interface HandoffRepository {
  findById(handoffId: string): Promise<HandoffV1 | null>;
  listByCampaign(campaignId: string): Promise<readonly HandoffV1[]>;
  save(handoff: HandoffV1): Promise<void>;
}

