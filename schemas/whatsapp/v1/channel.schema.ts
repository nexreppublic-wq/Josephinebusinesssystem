import { z } from "zod";

export const WhatsAppChannelStateSchema = z.enum([
  "NOT_CONFIGURED",
  "CONFIGURATION_REQUIRED",
  "COEXISTENCE_UNVERIFIED",
  "CONNECTED",
  "DEGRADED",
  "ERROR",
]);

export const WhatsAppOwnerModeSchema = z.enum(["AI", "WAITING_HUMAN", "HUMAN"]);
export type WhatsAppOwnerMode = z.infer<typeof WhatsAppOwnerModeSchema>;

const AccountIdentitySchema = z.object({
  wabaId: z.string().regex(/^[0-9]+$/),
  phoneNumberId: z.string().regex(/^[0-9]+$/),
  displayPhoneNumber: z.string().min(1).max(64).nullable(),
}).strict();

const EventEnvelopeSchema = z.object({
  schemaVersion: z.literal("1.0.0"),
  dedupeKey: z.string().min(1).max(500),
  payloadSha256: z.string().regex(/^[a-f0-9]{64}$/),
  account: AccountIdentitySchema,
}).strict();

export const NormalizedWhatsAppMessageSchema = EventEnvelopeSchema.extend({
  kind: z.literal("MESSAGE"),
  source: z.enum(["CUSTOMER", "HUMAN_PHONE_ECHO"]).optional(),
  externalEventId: z.string().min(1).max(500),
  occurredAt: z.iso.datetime({ offset: true }),
  customer: z.object({
    waId: z.string().regex(/^[0-9]{5,32}$/),
    displayName: z.string().min(1).max(250).nullable(),
  }).strict(),
  message: z.object({
    type: z.string().min(1).max(64),
    supported: z.boolean(),
    text: z.string().min(1).max(4096).nullable(),
    contextExternalMessageId: z.string().min(1).max(500).nullable(),
  }).strict(),
}).strict();

export const WhatsAppDeliveryStatusSchema = z.enum(["sent", "delivered", "read", "failed"]);

export const NormalizedWhatsAppStatusSchema = EventEnvelopeSchema.extend({
  kind: z.literal("STATUS"),
  externalEventId: z.string().min(1).max(500),
  occurredAt: z.iso.datetime({ offset: true }),
  status: z.object({
    metaMessageId: z.string().min(1).max(500),
    recipientWaId: z.string().regex(/^[0-9]{5,32}$/).nullable(),
    deliveryStatus: WhatsAppDeliveryStatusSchema,
    failureCode: z.string().min(1).max(100).nullable(),
  }).strict(),
}).strict();

export const NormalizedWhatsAppEventSchema = z.discriminatedUnion("kind", [
  NormalizedWhatsAppMessageSchema,
  NormalizedWhatsAppStatusSchema,
]);

export type NormalizedWhatsAppMessage = z.infer<typeof NormalizedWhatsAppMessageSchema>;
export type NormalizedWhatsAppStatus = z.infer<typeof NormalizedWhatsAppStatusSchema>;
export type NormalizedWhatsAppEvent = z.infer<typeof NormalizedWhatsAppEventSchema>;

export const WhatsAppDiagnosticsSchema = z.object({
  schemaVersion: z.literal("1.0.0"),
  channelState: WhatsAppChannelStateSchema,
  webhookState: z.enum(["NEVER_RECEIVED", "RECEIVING", "ERROR"]),
  wabaState: z.enum(["NOT_CONFIGURED", "CONFIGURED_UNVERIFIED", "VERIFIED", "ERROR"]),
  phoneNumberState: z.enum(["NOT_CONFIGURED", "CONFIGURED_UNVERIFIED", "VERIFIED", "ERROR"]),
  coexistenceState: WhatsAppChannelStateSchema,
  lastInboundAt: z.string().nullable(),
  lastOutboundAt: z.string().nullable(),
  lastStatusEventAt: z.string().nullable(),
  queue: z.object({
    claimed: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
    deadLetter: z.number().int().nonnegative(),
  }).strict(),
  outbox: z.object({
    pending: z.number().int().nonnegative(),
    inFlight: z.number().int().nonnegative(),
    ambiguous: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
  }).strict(),
  ownership: z.object({
    ai: z.number().int().nonnegative(),
    waitingHuman: z.number().int().nonnegative(),
    human: z.number().int().nonnegative(),
  }).strict(),
  configurationGaps: z.array(z.string().min(1)),
}).strict();

export type WhatsAppDiagnostics = z.infer<typeof WhatsAppDiagnosticsSchema>;
