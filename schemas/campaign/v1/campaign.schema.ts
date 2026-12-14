import { z } from "zod";

import {
  AuditTimestampFields,
  JsonObjectSchema,
  UuidSchema,
  VersionedEntityFields,
} from "../../common/v1/common.schema.js";

export const CampaignStatusSchema = z.enum([
  "DRAFT",
  "ACTIVE",
  "PAUSED",
  "COMPLETED",
  "CANCELLED",
]);

export const CampaignV1Schema = z
  .object({
    ...VersionedEntityFields,
    companyBrainId: UuidSchema,
    name: z.string().trim().min(1).max(250),
    objective: z.string().trim().min(1).max(5_000),
    status: CampaignStatusSchema,
    currentStageId: UuidSchema.nullable().default(null),
    metadata: JsonObjectSchema.default({}),
    ...AuditTimestampFields,
  })
  .strict();

export type CampaignStatus = z.infer<typeof CampaignStatusSchema>;
export type CampaignV1 = z.infer<typeof CampaignV1Schema>;

