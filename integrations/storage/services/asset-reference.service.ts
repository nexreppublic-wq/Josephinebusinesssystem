import type { AssetReferenceV1 } from "../../../schemas/asset/v1/asset-reference.schema.js";

export interface AssetReferenceService {
  resolve(assetReferenceId: string): Promise<AssetReferenceV1>;
  register(assetReference: AssetReferenceV1): Promise<void>;
}

