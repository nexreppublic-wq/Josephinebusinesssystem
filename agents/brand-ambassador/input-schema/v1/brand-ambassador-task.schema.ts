import { z } from "zod";

import { JsonObjectSchema } from "../../../../schemas/common/v1/common.schema.js";

export const BrandAmbassadorTaskInputV1Schema = z.object({
  phase: z.literal("BRAND"),
  taskType: z.literal("creative-package"),
  request: z.string().trim().min(1).max(10_000),
  confirmedTaskFacts: JsonObjectSchema.default({}),
}).strict();

export type BrandAmbassadorTaskInputV1 = z.infer<typeof BrandAmbassadorTaskInputV1Schema>;
