import { z } from "zod";

import {
  JsonObjectSchema,
  JsonValueSchema,
  SlugSchema,
  TimestampSchema,
  UuidSchema,
  VersionedEntityFields,
} from "../../common/v1/common.schema.js";

export const AgentOutputV1Schema = z
  .object({
    ...VersionedEntityFields,
    agentRunId: UuidSchema,
    agentId: SlugSchema,
    campaignId: UuidSchema,
    taskId: UuidSchema.nullable().default(null),
    outputType: SlugSchema,
    payload: JsonValueSchema,
    summary: z.string().max(5_000).nullable().default(null),
    assetReferenceIds: z.array(UuidSchema).max(500).default([]),
    metadata: JsonObjectSchema.default({}),
    createdAt: TimestampSchema,
  })
  .strict();

export type AgentOutputV1 = z.infer<typeof AgentOutputV1Schema>;

