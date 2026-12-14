import type { AgentAction } from "../../../core/agent-runtime/role-policy.js";
import { CreativePackagePayloadV1Schema } from "./v1/creative-package.schema.js";

export const BrandCreativePackageContract = {
  outputType: "creative-package",
  action: "creative-package" as AgentAction,
  schema: CreativePackagePayloadV1Schema,
};
