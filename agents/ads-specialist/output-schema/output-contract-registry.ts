import { AdsSetupPackagePayloadV1Schema } from "./v1/ads-setup-package.schema.js";

export const AdsSetupPackageContract = Object.freeze({
  action: "ads-setup" as const,
  outputType: "ads-setup-package",
  schemaVersion: "1.0.0",
  schema: AdsSetupPackagePayloadV1Schema,
});
