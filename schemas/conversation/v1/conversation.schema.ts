import { z } from "zod";

import {
  AuditTimestampFields,
  JsonObjectSchema,
  UuidSchema,
  VersionedEntityFields,
} from "../../common/v1/common.schema.js";
import { ConversationTypeSchema } from "../../orchestrator/v1/routing-decision.schema.js";

export const ConversationStatusSchema = z.enum(["OPEN", "CLOSED", "ARCHIVED"]);

export const ConversationV1Schema = z
  .object({
    ...VersionedEntityFields,
    campaignId: UuidSchema.nullable().default(null),
    taskId: UuidSchema.nullable().default(null),
    conversationType: ConversationTypeSchema.default("AI_TEAM"),
    workspaceAgentId: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).nullable().default(null),
    title: z.string().trim().min(1).max(250).nullable().default(null),
    status: ConversationStatusSchema,
    metadata: JsonObjectSchema.default({}),
    ...AuditTimestampFields,
  })
  .strict();

export type ConversationStatus = z.infer<typeof ConversationStatusSchema>;
export type ConversationV1 = z.infer<typeof ConversationV1Schema>;
