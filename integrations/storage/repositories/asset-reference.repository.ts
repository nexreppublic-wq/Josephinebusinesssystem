import type { AssetReferenceV1 } from "../../../schemas/asset/v1/asset-reference.schema.js";

export interface AssetReferenceRepository {
  findById(assetReferenceId: string): Promise<AssetReferenceV1 | null>;
  listByCampaign(campaignId: string): Promise<readonly AssetReferenceV1[]>;
  save(assetReference: AssetReferenceV1): Promise<void>;
}

