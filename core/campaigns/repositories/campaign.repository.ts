import type { CampaignStageV1 } from "../../../schemas/campaign/v1/campaign-stage.schema.js";
import type { CampaignV1 } from "../../../schemas/campaign/v1/campaign.schema.js";

export interface CampaignRepository {
  findById(campaignId: string): Promise<CampaignV1 | null>;
  list(): Promise<readonly CampaignV1[]>;
  save(campaign: CampaignV1): Promise<void>;
}

export interface CampaignStageRepository {
  findById(stageId: string): Promise<CampaignStageV1 | null>;
  listByCampaign(campaignId: string): Promise<readonly CampaignStageV1[]>;
  save(stage: CampaignStageV1): Promise<void>;
}

