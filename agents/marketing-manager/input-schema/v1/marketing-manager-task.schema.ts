import { z } from "zod";

import { JsonObjectSchema } from "../../../../schemas/common/v1/common.schema.js";

export const MarketingManagerTaskTypeSchema = z.enum([
  "campaign-brief",
  "marketing-strategy-action-plan",
  "kpi-plan",
  "content-direction",
  "ai-employee-task-brief",
]);

export const MarketingManagerTaskInputV1Schema = z
  .object({
    phase: z.literal("MARKETING"),
    taskType: MarketingManagerTaskTypeSchema,
    request: z.string().trim().min(1).max(10_000),
    confirmedTaskFacts: JsonObjectSchema.default({}),
  })
  .strict();

export type MarketingManagerTaskType = z.infer<typeof MarketingManagerTaskTypeSchema>;
export type MarketingManagerTaskInputV1 = z.infer<typeof MarketingManagerTaskInputV1Schema>;
