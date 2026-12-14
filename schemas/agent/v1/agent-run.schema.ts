import { z } from "zod";

import {
  JsonObjectSchema,
  JsonValueSchema,
  SlugSchema,
  TimestampSchema,
  UuidSchema,
  VersionedEntityFields,
} from "../../common/v1/common.schema.js";

export const AgentRunStatusSchema = z.enum([
  "QUEUED",
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
  "CANCELLED",
]);

export const AgentRunErrorV1Schema = z
  .object({
    code: z.string().trim().min(1).max(120),
    message: z.string().min(1).max(10_000),
    details: JsonObjectSchema.default({}),
  })
  .strict();

export const AgentRunV1Schema = z
  .object({
    ...VersionedEntityFields,
    agentId: SlugSchema,
    campaignId: UuidSchema,
    taskId: UuidSchema.nullable().default(null),
    status: AgentRunStatusSchema,
    attempt: z.number().int().positive(),
    idempotencyKey: z.string().trim().min(1).max(200),
    input: JsonValueSchema,
    contextReference: z.string().trim().min(1).max(500).nullable().default(null),
    startedAt: TimestampSchema.nullable().default(null),
    finishedAt: TimestampSchema.nullable().default(null),
    error: AgentRunErrorV1Schema.nullable().default(null),
    metadata: JsonObjectSchema.default({}),
    createdAt: TimestampSchema,
  })
  .strict()
  .check((context) => {
    const run = context.value;
    if (["RUNNING", "SUCCEEDED", "FAILED"].includes(run.status) && run.startedAt === null) {
      context.issues.push({
        code: "custom",
        input: run,
        message: "A started agent run requires startedAt.",
        path: ["startedAt"],
      });
    }
    if (["SUCCEEDED", "FAILED", "CANCELLED"].includes(run.status) && run.finishedAt === null) {
      context.issues.push({
        code: "custom",
        input: run,
        message: "A terminal agent run requires finishedAt.",
        path: ["finishedAt"],
      });
    }
    if (run.status === "FAILED" && run.error === null) {
      context.issues.push({
        code: "custom",
        input: run,
        message: "A failed agent run requires error details.",
        path: ["error"],
      });
    }
    if (run.status !== "FAILED" && run.error !== null) {
      context.issues.push({
        code: "custom",
        input: run,
        message: "Only failed agent runs may contain error details.",
        path: ["error"],
      });
    }
  });

export type AgentRunStatus = z.infer<typeof AgentRunStatusSchema>;
export type AgentRunErrorV1 = z.infer<typeof AgentRunErrorV1Schema>;
export type AgentRunV1 = z.infer<typeof AgentRunV1Schema>;

