import { z } from "zod";

import {
  JsonObjectSchema,
  JsonValueSchema,
  SemverSchema,
  SlugSchema,
  TimestampSchema,
  UuidSchema,
  VersionedEntityFields,
} from "../../common/v1/common.schema.js";

export const HandoffStatusSchema = z.enum([
  "PENDING",
  "ACCEPTED",
  "REJECTED",
  "COMPLETED",
  "CANCELLED",
]);

export const HandoffContractReferenceV1Schema = z
  .object({
    name: SlugSchema,
    version: SemverSchema,
  })
  .strict();

export const HandoffV1Schema = z
  .object({
    ...VersionedEntityFields,
    campaignId: UuidSchema,
    campaignStageId: UuidSchema.nullable().default(null),
    taskId: UuidSchema.nullable().default(null),
    fromAgentId: SlugSchema,
    toAgentId: SlugSchema,
    sourceAgentOutputId: UuidSchema.nullable().default(null),
    approvalId: UuidSchema.nullable().default(null),
    contract: HandoffContractReferenceV1Schema,
    payload: JsonValueSchema,
    status: HandoffStatusSchema,
    acceptedAt: TimestampSchema.nullable().default(null),
    completedAt: TimestampSchema.nullable().default(null),
    metadata: JsonObjectSchema.default({}),
    createdAt: TimestampSchema,
  })
  .strict()
  .check((context) => {
    const handoff = context.value;
    if (handoff.fromAgentId === handoff.toAgentId) {
      context.issues.push({
        code: "custom",
        input: handoff,
        message: "A handoff must target a different agent.",
        path: ["toAgentId"],
      });
    }
    if (["ACCEPTED", "COMPLETED"].includes(handoff.status) && handoff.acceptedAt === null) {
      context.issues.push({
        code: "custom",
        input: handoff,
        message: "An accepted handoff requires acceptedAt.",
        path: ["acceptedAt"],
      });
    }
    if (handoff.status === "COMPLETED" && handoff.completedAt === null) {
      context.issues.push({
        code: "custom",
        input: handoff,
        message: "A completed handoff requires completedAt.",
        path: ["completedAt"],
      });
    }
  });

export type HandoffStatus = z.infer<typeof HandoffStatusSchema>;
export type HandoffContractReferenceV1 = z.infer<typeof HandoffContractReferenceV1Schema>;
export type HandoffV1 = z.infer<typeof HandoffV1Schema>;

