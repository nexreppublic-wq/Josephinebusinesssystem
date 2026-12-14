import { z } from "zod";

import {
  JsonObjectSchema,
  PortableRelativePathSchema,
  TimestampSchema,
  UuidSchema,
  VersionedEntityFields,
} from "../../common/v1/common.schema.js";

export const AssetKindSchema = z.enum([
  "IMAGE",
  "VIDEO",
  "AUDIO",
  "DOCUMENT",
  "OTHER",
]);

export const AssetReferenceV1Schema = z
  .object({
    ...VersionedEntityFields,
    campaignId: UuidSchema.nullable().default(null),
    kind: AssetKindSchema,
    storageAdapter: z.string().trim().min(1).max(100),
    objectKey: PortableRelativePathSchema,
    mediaType: z.string().trim().min(1).max(200),
    byteSize: z.number().int().nonnegative().nullable().default(null),
    checksumSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable()
      .default(null),
    metadata: JsonObjectSchema.default({}),
    createdAt: TimestampSchema,
  })
  .strict();

export type AssetKind = z.infer<typeof AssetKindSchema>;
export type AssetReferenceV1 = z.infer<typeof AssetReferenceV1Schema>;

