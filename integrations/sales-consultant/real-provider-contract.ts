import { z } from "zod";

import { ProviderUsageRecordV1Schema } from "../../core/usage/provider-usage.service.js";
import { FROZEN_SALES_FACT_TYPES } from "./sales-projection-compatibility-bridge.js";

const OwnerModeSchema = z.enum(["AI", "WAITING_HUMAN", "HUMAN"]);
const IntentSchema = z.enum([
  "GREETING", "GENERAL_INQUIRY", "PRODUCT_SERVICE_INFO", "PRICE_QUERY", "AVAILABILITY_QUERY",
  "PROCESS_QUERY", "POLICY_QUERY", "FIT_QUERY", "NEEDS_DISCOVERY", "STANDARD_OBJECTION",
  "PURCHASE_INTENT", "PAYMENT_QUERY", "DISCOUNT_REQUEST", "SPECIAL_REQUEST", "COMPLEX_OBJECTION",
  "COMPLAINT_EMOTION", "HUMAN_REQUEST", "UNKNOWN",
]);

export const SalesProviderDiagnosticSchema = z.object({
  stage: z.enum(["sales_semantic_safety_v1", "sales_grounded_reply_v1"]),
  taskId: z.string().min(1),
  provider: z.literal("openai"),
  model: z.string().min(1),
  providerOutputValidated: z.literal(false),
  failureStage: z.string().min(1),
  httpStatus: z.number().int().min(100).max(599).nullable(),
  providerErrorType: z.string().min(1).max(80).nullable(),
  providerErrorCode: z.string().min(1).max(80).nullable(),
  providerErrorParam: z.string().min(1).max(160).nullable(),
  providerRequestId: z.string().min(1).max(80).nullable(),
  sanitizedProviderMessage: z.string().min(1).max(800).nullable(),
}).strict();

export type SalesProviderDiagnostic = z.infer<typeof SalesProviderDiagnosticSchema>;

export const SalesStudentTurnRecordSchema = z.object({
  schemaVersion: z.literal("1.0.0"),
  turnId: z.uuid(),
  companyId: z.string().min(1),
  conversationId: z.string().min(1),
  turnNumber: z.number().int().positive(),
  customerMessage: z.string().min(1).max(4096),
  customerFacingReply: z.string().min(1).max(4096).nullable(),
  status: z.enum(["COMPLETED", "HUMAN_ASSIST", "AI_PAUSED", "FAILED_SAFE"]),
  qualification: z.object({
    leadStage: z.string().min(1),
    evidence: z.array(z.unknown()),
  }).strict(),
  intent: IntentSchema,
  nextAction: z.enum(["CONTINUE_LOCAL_CONVERSATION", "FOLLOW_UP", "HUMAN_HANDOFF", "AI_PAUSED", "SAFE_FAILURE"]),
  followUp: z.object({ required: z.boolean(), plans: z.array(z.unknown()) }).strict(),
  handoff: z.object({ required: z.boolean(), reason: z.string().nullable(), ownerMode: OwnerModeSchema }).strict(),
  askHuman: z.boolean(),
  businessEvidence: z.array(z.object({
    factType: z.enum(FROZEN_SALES_FACT_TYPES),
    state: z.enum(["CONFIRMED", "PENDING", "CONFLICT"]),
    sourceReferences: z.array(z.string().min(1)).min(1),
  }).strict()),
  binding: z.object({
    activeBrainVersionId: z.string().min(1),
    activeBrainDigest: z.string().regex(/^[0-9a-f]{64}$/),
    projectionDigest: z.string().regex(/^[0-9a-f]{64}$/),
    bindingDigest: z.string().regex(/^[0-9a-f]{64}$/),
  }).strict(),
  provider: z.object({
    provider: z.string().min(1),
    model: z.string().min(1),
    callCount: z.number().int().nonnegative(),
    usage: z.array(ProviderUsageRecordV1Schema),
    diagnostics: z.array(SalesProviderDiagnosticSchema).default([]),
  }).strict(),
  policy: z.object({
    localNonProductionOnly: z.literal(true),
    externalActions: z.array(z.never()).length(0),
  }).strict(),
  requestTimestamp: z.iso.datetime({ offset: true }),
  responseTimestamp: z.iso.datetime({ offset: true }),
}).strict();

export type SalesStudentTurnRecord = z.infer<typeof SalesStudentTurnRecordSchema>;

export interface SalesProviderTurnEvidence {
  provider: string;
  model: string;
  callCount: number;
  usage: z.infer<typeof ProviderUsageRecordV1Schema>[];
  diagnostics?: SalesProviderDiagnostic[];
}

export interface SalesProviderBoundary {
  readonly providerKey: string;
  readonly modelKey: string;
  readonly generator: { id: string; generate(context: unknown): Promise<unknown> };
  readonly semanticSafetyClassifier: { id: string; assess(input: unknown): Promise<unknown> };
  beginTurn(turnId: string): void;
  completeTurn(turnId: string): SalesProviderTurnEvidence;
}
