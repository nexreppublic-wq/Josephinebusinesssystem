import { z } from "zod";

import {
  ActorTypeSchema,
  IdentifierSchema,
  JsonObjectSchema,
  TimestampSchema,
  UuidSchema,
  VersionedEntityFields,
} from "../../common/v1/common.schema.js";

export const MessageV1Schema = z
  .object({
    ...VersionedEntityFields,
    conversationId: UuidSchema,
    senderType: ActorTypeSchema,
    senderId: IdentifierSchema.nullable().default(null),
    content: z.string().min(1).max(100_000),
    assetReferenceIds: z.array(UuidSchema).max(100).default([]),
    metadata: JsonObjectSchema.default({}),
    createdAt: TimestampSchema,
  })
  .strict();

export type MessageV1 = z.infer<typeof MessageV1Schema>;

