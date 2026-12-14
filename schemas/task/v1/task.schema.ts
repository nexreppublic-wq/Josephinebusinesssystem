import { z } from "zod";

import {
  AuditTimestampFields,
  JsonObjectSchema,
  JsonValueSchema,
  SlugSchema,
  TimestampSchema,
  UuidSchema,
  VersionedEntityFields,
} from "../../common/v1/common.schema.js";

export const TaskStatusSchema = z.enum([
  "TODO",
  "READY",
  "IN_PROGRESS",
  "BLOCKED",
  "AWAITING_APPROVAL",
  "COMPLETED",
  "CANCELLED",
]);

export const TaskPrioritySchema = z.enum(["LOW", "NORMAL", "HIGH", "URGENT"]);

export const TaskV1Schema = z
  .object({
    ...VersionedEntityFields,
    campaignId: UuidSchema,
    campaignStageId: UuidSchema.nullable().default(null),
    assignedAgentId: SlugSchema.nullable().default(null),
    title: z.string().trim().min(1).max(250),
    description: z.string().max(10_000).nullable().default(null),
    status: TaskStatusSchema,
    priority: TaskPrioritySchema,
    input: JsonValueSchema,
    dueAt: TimestampSchema.nullable().default(null),
    completedAt: TimestampSchema.nullable().default(null),
    metadata: JsonObjectSchema.default({}),
    ...AuditTimestampFields,
  })
  .strict()
  .check((context) => {
    const task = context.value;
    if (task.status === "COMPLETED" && task.completedAt === null) {
      context.issues.push({
        code: "custom",
        input: task,
        message: "A completed task requires completedAt.",
        path: ["completedAt"],
      });
    }
  });

export type TaskStatus = z.infer<typeof TaskStatusSchema>;
export type TaskPriority = z.infer<typeof TaskPrioritySchema>;
export type TaskV1 = z.infer<typeof TaskV1Schema>;

