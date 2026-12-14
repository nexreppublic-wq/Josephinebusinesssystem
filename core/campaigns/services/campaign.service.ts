import type { CampaignStageV1 } from "../../../schemas/campaign/v1/campaign-stage.schema.js";
import type { CampaignV1 } from "../../../schemas/campaign/v1/campaign.schema.js";

export interface CampaignService {
  getCampaign(campaignId: string): Promise<CampaignV1>;
  listCampaigns(): Promise<readonly CampaignV1[]>;
  saveCampaign(campaign: CampaignV1): Promise<void>;
  listStages(campaignId: string): Promise<readonly CampaignStageV1[]>;
  saveStage(stage: CampaignStageV1): Promise<void>;
}

