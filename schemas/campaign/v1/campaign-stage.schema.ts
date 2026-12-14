import { z } from "zod";

import {
  AuditTimestampFields,
  JsonObjectSchema,
  SlugSchema,
  TimestampSchema,
  UuidSchema,
  VersionedEntityFields,
} from "../../common/v1/common.schema.js";

export const CampaignStageKindSchema = z.enum([
  "WORK",
  "HUMAN_APPROVAL",
  "HANDOFF",
  "SALES",
]);

export const CampaignStageStatusSchema = z.enum([
  "PENDING",
  "READY",
  "IN_PROGRESS",
  "BLOCKED",
  "AWAITING_APPROVAL",
  "APPROVED",
  "COMPLETED",
  "CANCELLED",
  "NOT_AVAILABLE",
]);

export const CampaignStageV1Schema = z
  .object({
    ...VersionedEntityFields,
    campaignId: UuidSchema,
    stageKey: SlugSchema,
    name: z.string().trim().min(1).max(200),
    kind: CampaignStageKindSchema,
    position: z.number().int().nonnegative(),
    status: CampaignStageStatusSchema,
    assignedAgentId: SlugSchema.nullable().default(null),
    requiresApproval: z.boolean(),
    startedAt: TimestampSchema.nullable().default(null),
    completedAt: TimestampSchema.nullable().default(null),
    metadata: JsonObjectSchema.default({}),
    ...AuditTimestampFields,
  })
  .strict()
  .check((context) => {
    const stage = context.value;
    if (stage.status === "COMPLETED" && stage.completedAt === null) {
      context.issues.push({
        code: "custom",
        input: stage,
        message: "A completed stage requires completedAt.",
        path: ["completedAt"],
      });
    }
  });

export type CampaignStageKind = z.infer<typeof CampaignStageKindSchema>;
export type CampaignStageStatus = z.infer<typeof CampaignStageStatusSchema>;
export type CampaignStageV1 = z.infer<typeof CampaignStageV1Schema>;

