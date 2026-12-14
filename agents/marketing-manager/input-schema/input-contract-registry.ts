import { z } from "zod";

import { PortableRelativePathSchema, SemverSchema, SlugSchema } from "../../../schemas/common/v1/common.schema.js";

import {
  MarketingManagerTaskInputV1Schema,
  MarketingManagerTaskTypeSchema,
  type MarketingManagerTaskType,
} from "./v1/marketing-manager-task.schema.js";

export const MarketingInputContractRegistryV1Schema = z
  .object({
    schemaVersion: z.literal("1.0.0"),
    packageVersion: SemverSchema,
    contracts: z.array(
      z.object({
        name: SlugSchema,
        version: SemverSchema,
        schema: PortableRelativePathSchema,
        taskTypes: z.array(MarketingManagerTaskTypeSchema).optional(),
        sourceFiles: z.array(PortableRelativePathSchema),
      }).strict(),
    ),
  })
  .strict();

export interface MarketingInputContract {
  name: "marketing-manager-task";
  version: "1.0.0";
  taskType: MarketingManagerTaskType;
  schema: z.ZodType;
}

export function getMarketingInputContract(taskType: MarketingManagerTaskType): MarketingInputContract {
  return {
    name: "marketing-manager-task",
    version: "1.0.0",
    taskType,
    schema: MarketingManagerTaskInputV1Schema,
  };
}
