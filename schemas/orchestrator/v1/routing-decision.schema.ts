import { z } from "zod";

import {
  JsonObjectSchema,
  SlugSchema,
  TimestampSchema,
  UuidSchema,
  VersionedEntityFields,
} from "../../common/v1/common.schema.js";

export const ConversationTypeSchema = z.enum(["AI_TEAM", "EMPLOYEE_WORKSPACE"]);

export const OrchestratorIntentSchema = z.enum([
  "MARKETING_CAMPAIGN",
  "CREATIVE_PRODUCTION",
  "ADS_SETUP",
  "SALES",
  "SYSTEM_STATUS",
  "OWNER_ADVISORY_QUERY",
  "AMBIGUOUS",
]);

export const OrchestratorNextActionSchema = z.enum([
  "RUN_AGENT",
  "REVIEW_APPROVAL",
  "ANSWER_STATUS",
  "ASK_CLARIFYING_QUESTION",
  "RETRY_TASK",
  "BLOCKED",
  "ADVISORY_CONTEXT_READY",
]);

export const OrchestratorModelUsageV1Schema = z
  .object({
    providerKey: z.string().trim().min(1).max(100),
    modelKey: z.string().trim().min(1).max(200),
    inputTokens: z.number().int().nonnegative(),
    cachedInputTokens: z.number().int().nonnegative(),
    outputTokens: z.number().int().nonnegative(),
    totalTokens: z.number().int().nonnegative(),
    actualCostUsd: z.number().nonnegative().nullable().default(null),
    estimatedCostUsd: z.number().nonnegative().nullable().default(null),
  })
  .strict();

export const RoutingDecisionV1Schema = z
  .object({
    ...VersionedEntityFields,
    requestId: UuidSchema,
    idempotencyKey: z.string().trim().min(1).max(200),
    conversationId: UuidSchema,
    requestMessageId: UuidSchema,
    responseMessageId: UuidSchema.nullable().default(null),
    conversationType: ConversationTypeSchema,
    workspaceAgentId: SlugSchema.nullable().default(null),
    userIntent: OrchestratorIntentSchema,
    campaignId: UuidSchema.nullable().default(null),
    resolvedAgent: SlugSchema.nullable().default(null),
    routingReason: z.string().trim().min(1).max(2_000),
    requiredInputs: z.array(z.string().trim().min(1).max(120)).max(50).default([]),
    missingInputs: z.array(z.string().trim().min(1).max(120)).max(50).default([]),
    workflowState: z.string().trim().min(1).max(120),
    approvalState: z.string().trim().min(1).max(120),
    nextAction: OrchestratorNextActionSchema,
    blockedReason: z.string().trim().min(1).max(2_000).nullable().default(null),
    createdTaskId: UuidSchema.nullable().default(null),
    modelUsage: OrchestratorModelUsageV1Schema.nullable().default(null),
    metadata: JsonObjectSchema.default({}),
    timestamp: TimestampSchema,
  })
  .strict()
  .check((context) => {
    const decision = context.value;
    if (decision.conversationType === "EMPLOYEE_WORKSPACE" && decision.workspaceAgentId === null) {
      context.issues.push({
        code: "custom",
        input: decision,
        path: ["workspaceAgentId"],
        message: "Employee Workspace conversations require workspaceAgentId.",
      });
    }
    if (decision.nextAction === "BLOCKED" && decision.blockedReason === null) {
      context.issues.push({
        code: "custom",
        input: decision,
        path: ["blockedReason"],
        message: "Blocked routing decisions require blockedReason.",
      });
    }
  });

export type ConversationType = z.infer<typeof ConversationTypeSchema>;
export type OrchestratorIntent = z.infer<typeof OrchestratorIntentSchema>;
export type OrchestratorNextAction = z.infer<typeof OrchestratorNextActionSchema>;
export type OrchestratorModelUsageV1 = z.infer<typeof OrchestratorModelUsageV1Schema>;
export type RoutingDecisionV1 = z.infer<typeof RoutingDecisionV1Schema>;
