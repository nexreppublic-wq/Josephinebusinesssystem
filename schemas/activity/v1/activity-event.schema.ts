import { z } from "zod";

import {
  ActorV1Schema,
  IdentifierSchema,
  JsonObjectSchema,
  TimestampSchema,
  UuidSchema,
  VersionedEntityFields,
} from "../../common/v1/common.schema.js";

export const ActivityEventV1Schema = z
  .object({
    ...VersionedEntityFields,
    aggregateType: IdentifierSchema,
    aggregateId: UuidSchema,
    eventType: IdentifierSchema,
    actor: ActorV1Schema,
    payload: JsonObjectSchema.default({}),
    occurredAt: TimestampSchema,
  })
  .strict();

export type ActivityEventV1 = z.infer<typeof ActivityEventV1Schema>;

