import type { SqlExecutor } from "../../../database/database.js";
import {
  SqlWorkflowStore,
  type CampaignRecord,
  type CampaignStageRecord,
} from "../../../database/repositories/workflow-store.js";
import {
  CampaignStageV1Schema,
  type CampaignStageV1,
} from "../../../schemas/campaign/v1/campaign-stage.schema.js";
import { CampaignV1Schema, type CampaignV1 } from "../../../schemas/campaign/v1/campaign.schema.js";

import { WorkflowNotFoundError } from "../../workflow-engine/errors.js";

export class SqlCampaignService {
  readonly #store: SqlWorkflowStore;

  constructor(sql: SqlExecutor) {
    this.#store = new SqlWorkflowStore(sql);
  }

  async create(campaign: unknown): Promise<CampaignV1> {
    const validated = CampaignV1Schema.parse(campaign);
    if (!(await this.#store.companyBrainExists(validated.companyBrainId))) {
      throw new WorkflowNotFoundError("Company Brain", validated.companyBrainId);
    }
    await this.#store.insertCampaign(validated);
    return validated;
  }

  async get(campaignId: string): Promise<CampaignRecord> {
    const campaign = await this.#store.getCampaign(campaignId);
    if (!campaign) throw new WorkflowNotFoundError("Campaign", campaignId);
    return campaign;
  }

  async createStage(stage: unknown): Promise<CampaignStageV1> {
    const validated = CampaignStageV1Schema.parse(stage);
    await this.get(validated.campaignId);
    await this.#store.insertCampaignStage(validated);
    return validated;
  }

  async getStage(stageId: string): Promise<CampaignStageRecord> {
    const stage = await this.#store.getCampaignStage(stageId);
    if (!stage) throw new WorkflowNotFoundError("Campaign Stage", stageId);
    return stage;
  }
}

