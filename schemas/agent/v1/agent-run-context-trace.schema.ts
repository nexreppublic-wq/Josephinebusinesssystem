import { z } from "zod";

import {
  IdentifierSchema,
  SchemaVersionV1Schema,
  SemverSchema,
  TimestampSchema,
  UuidSchema,
} from "../../common/v1/common.schema.js";

export const AgentRunContextTraceV1Schema = z
  .object({
    schemaVersion: SchemaVersionV1Schema,
    agentRunId: UuidSchema,
    agentId: IdentifierSchema,
    agentPackageVersion: SemverSchema,
    companyBrainVersionId: UuidSchema,
    companyBrainVersionNumber: z.number().int().positive(),
    campaignId: UuidSchema,
    taskId: UuidSchema,
    upstreamOutputIds: z.array(UuidSchema).max(100).default([]),
    previousOutputId: UuidSchema.nullable(),
    humanFeedbackApprovalId: UuidSchema.nullable(),
    providerKey: IdentifierSchema.nullable(),
    modelKey: z.string().trim().min(1).max(200).nullable(),
    contextDigestSha256: z.string().regex(/^[0-9a-f]{64}$/),
    createdAt: TimestampSchema,
  })
  .strict();

export type AgentRunContextTraceV1 = z.infer<typeof AgentRunContextTraceV1Schema>;
