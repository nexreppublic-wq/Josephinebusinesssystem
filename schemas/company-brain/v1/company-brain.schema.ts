import { z } from "zod";

import {
  AuditTimestampFields,
  IdentifierSchema,
  JsonObjectSchema,
  TimestampSchema,
  UuidSchema,
  VersionedEntityFields,
} from "../../common/v1/common.schema.js";

export const CompanyBrainEntryV1Schema = z
  .object({
    id: UuidSchema,
    key: IdentifierSchema,
    category: z.string().trim().min(1).max(100),
    title: z.string().trim().min(1).max(250),
    content: z.string().min(1).max(100_000),
    tags: z.array(z.string().trim().min(1).max(80)).max(100).default([]),
    sourceAssetReferenceIds: z.array(UuidSchema).max(100).default([]),
    metadata: JsonObjectSchema.default({}),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict();

export const CompanyBrainV1Schema = z
  .object({
    ...VersionedEntityFields,
    displayName: z.string().trim().min(1).max(200),
    defaultLocale: z.string().trim().min(2).max(35),
    defaultTimezone: z.string().trim().min(1).max(100),
    entries: z.array(CompanyBrainEntryV1Schema).default([]),
    metadata: JsonObjectSchema.default({}),
    ...AuditTimestampFields,
  })
  .strict();

export type CompanyBrainEntryV1 = z.infer<typeof CompanyBrainEntryV1Schema>;
export type CompanyBrainV1 = z.infer<typeof CompanyBrainV1Schema>;

