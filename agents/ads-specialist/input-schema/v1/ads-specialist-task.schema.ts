import { z } from "zod";

import { JsonObjectSchema } from "../../../../schemas/common/v1/common.schema.js";

export const AdsSpecialistTaskInputV1Schema = z.object({
  phase: z.literal("ADS"),
  taskType: z.literal("ads-setup-package"),
  request: z.string().trim().min(1).max(10_000),
  confirmedTaskFacts: JsonObjectSchema.default({}),
}).strict();

export type AdsSpecialistTaskInputV1 = z.infer<typeof AdsSpecialistTaskInputV1Schema>;
