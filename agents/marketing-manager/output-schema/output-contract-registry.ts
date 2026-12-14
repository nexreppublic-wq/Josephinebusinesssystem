import { z } from "zod";

import type { AgentAction } from "../../../core/agent-runtime/role-policy.js";
import { PortableRelativePathSchema, SemverSchema, SlugSchema } from "../../../schemas/common/v1/common.schema.js";
import type { MarketingManagerTaskType } from "../input-schema/v1/marketing-manager-task.schema.js";
import { CampaignBriefPayloadV1Schema } from "./v1/campaign-brief.schema.js";
import {
  AiEmployeeTaskBriefPayloadV1Schema,
  ContentDirectionPayloadV1Schema,
  KpiPlanPayloadV1Schema,
  MarketingStrategyActionPlanPayloadV1Schema,
} from "./v1/document-contracts.schema.js";

export const MarketingOutputContractRegistryV1Schema = z
  .object({
    schemaVersion: z.literal("1.0.0"),
    packageVersion: SemverSchema,
    contracts: z.array(
      z.object({
        outputType: SlugSchema,
        version: SemverSchema,
        format: z.enum([
          "STRUCTURED_JSON",
          "APPROVED_TEMPLATE_DOCUMENT",
          "APPROVED_SKILL_DOCUMENT",
          "DOCUMENTED_STRUCTURED_OUTPUT",
        ]),
        runtimeSchema: PortableRelativePathSchema,
        sourceFiles: z.array(PortableRelativePathSchema).min(1),
      }).strict(),
    ),
  })
  .strict();

export interface MarketingOutputContract {
  outputType: string;
  action: AgentAction;
  schema: z.ZodType;
}

const contracts: Readonly<Record<MarketingManagerTaskType, MarketingOutputContract>> = {
  "campaign-brief": { outputType: "campaign-brief", action: "campaign-brief", schema: CampaignBriefPayloadV1Schema },
  "marketing-strategy-action-plan": {
    outputType: "marketing-strategy-action-plan",
    action: "strategy",
    schema: MarketingStrategyActionPlanPayloadV1Schema,
  },
  "kpi-plan": { outputType: "kpi-plan", action: "kpi", schema: KpiPlanPayloadV1Schema },
  "content-direction": { outputType: "content-direction", action: "marketing-direction", schema: ContentDirectionPayloadV1Schema },
  "ai-employee-task-brief": {
    outputType: "ai-employee-task-brief",
    action: "specialist-task-brief",
    schema: AiEmployeeTaskBriefPayloadV1Schema,
  },
};

export function getMarketingOutputContract(taskType: MarketingManagerTaskType): MarketingOutputContract {
  return contracts[taskType];
}
