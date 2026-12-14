import { z } from "zod";
import type { SqlExecutor } from "../../database/database.js";

import { WhatsAppOwnerModeSchema, type WhatsAppOwnerMode } from "../../schemas/whatsapp/v1/channel.schema.js";

export const GroundingVerificationSchema = z.record(
  z.string().trim().min(1).max(240),
  z.literal("HUMAN_ANSWER"),
);

export const PriceGroundingGateSchema = z.object({
  directPriceQuestion: z.boolean(),
  requiredSourceRefsPresent: z.boolean(),
  verificationConfirmed: z.boolean(),
  exactAmountAndCurrencyMatch: z.boolean(),
  decision: z.enum(["NOT_APPLICABLE", "VERIFIED_EXACT", "REQUIRES_REVIEW"]),
}).strict();

export const GroundingEvidenceSchema = z.object({
  sourceRefs: z.array(z.string().trim().min(1).max(240)).max(50),
  verification: GroundingVerificationSchema,
  priceGate: PriceGroundingGateSchema,
}).strict();

export type GroundingEvidence = z.infer<typeof GroundingEvidenceSchema>;

export const SalesProductionChannelResultSchema = z.object({
  outcome: z.enum(["NO_REPLY", "OUTBOUND_REPLY", "HANDOFF_REQUESTED", "FAILED_SAFE"]),
  providerCallCount: z.number().int().nonnegative(),
  groundedOutboundReply: z.object({
    text: z.string().trim().min(1).max(4096),
    evidence: GroundingEvidenceSchema.optional(),
  }).strict().nullable(),
  handoff: z.object({
    reason: z.string().trim().min(1).max(500),
    evidence: GroundingEvidenceSchema.optional(),
  }).strict().nullable(),
}).strict().superRefine((value, context) => {
  if (value.outcome === "OUTBOUND_REPLY" && value.groundedOutboundReply === null) {
    context.addIssue({ code: "custom", message: "Outbound reply outcome requires a grounded reply." });
  }
  if (value.outcome === "HANDOFF_REQUESTED" && value.handoff === null) {
    context.addIssue({ code: "custom", message: "Handoff outcome requires a reason." });
  }
  if (value.outcome === "HANDOFF_REQUESTED" && value.groundedOutboundReply !== null) {
    context.addIssue({ code: "custom", message: "Handoff and automated reply cannot be committed together." });
  }
});

export type SalesProductionChannelResult = z.infer<typeof SalesProductionChannelResultSchema>;

export interface SalesProductionChannelPort {
  resolveHumanHandoff?(input: { transaction: SqlExecutor; companyId: string; channelConversationId: string;
    signalId: string; handoffId: string; reason: string }): Promise<void>;
  processInboundCustomerMessage(input: {
    companyId: string;
    channelConversationId: string;
    externalContactId: string;
    externalMessageId: string;
    text: string;
    occurredAt: string;
    ownership: { mode: "AI"; revision: number };
  }): Promise<SalesProductionChannelResult>;

  inspectCurrentOwnership(input: {
    companyId: string;
    channelConversationId: string;
  }): Promise<{ mode: WhatsAppOwnerMode; revision: number } | null>;

  requestHumanTakeover(input: {
    transaction?: SqlExecutor;
    companyId: string;
    channelConversationId: string;
    expectedRevision: number;
    actorReference: string;
    reason: string;
  }): Promise<{ authorized: boolean; reasonCode: string | null }>;

  requestReturnToAi(input: {
    transaction?: SqlExecutor;
    companyId: string;
    channelConversationId: string;
    expectedRevision: number;
    actorReference: string;
    reason: string;
  }): Promise<{ authorized: boolean; reasonCode: string | null }>;
}

export interface SalesOwnershipObservation {
  mode: z.infer<typeof WhatsAppOwnerModeSchema>;
  revision: number;
}
