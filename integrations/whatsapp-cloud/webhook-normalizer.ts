import { createHash } from "node:crypto";
import { z } from "zod";

import {
  NormalizedWhatsAppEventSchema,
  type NormalizedWhatsAppEvent,
} from "../../schemas/whatsapp/v1/channel.schema.js";

const IdSchema = z.string().min(1).max(500);
const RawWebhookSchema = z.object({
  object: z.literal("whatsapp_business_account"),
  entry: z.array(z.object({
    id: z.string().regex(/^[0-9]+$/),
    changes: z.array(z.object({
      field: z.string(),
      value: z.object({
        messaging_product: z.literal("whatsapp"),
        metadata: z.object({
          display_phone_number: z.string().min(1).max(64).optional(),
          phone_number_id: z.string().regex(/^[0-9]+$/),
        }).passthrough(),
        contacts: z.array(z.object({
          wa_id: z.string().regex(/^[0-9]{5,32}$/),
          profile: z.object({ name: z.string().min(1).max(250) }).passthrough().optional(),
        }).passthrough()).optional(),
        messages: z.array(z.object({
          from: z.string().regex(/^[0-9]{5,32}$/),
          id: IdSchema,
          timestamp: z.string().regex(/^[0-9]{1,16}$/),
          type: z.string().min(1).max(64),
          text: z.object({ body: z.string().min(1).max(4096) }).passthrough().optional(),
          context: z.object({ id: IdSchema.optional(), from: z.string().optional() }).passthrough().optional(),
        }).passthrough()).optional(),
        message_echoes: z.array(z.object({
          from: z.string().regex(/^[0-9]{5,32}$/),
          to: z.string().regex(/^[0-9]{5,32}$/),
          id: IdSchema,
          timestamp: z.string().regex(/^[0-9]{1,16}$/),
          type: z.string().min(1).max(64),
          text: z.object({ body: z.string().min(1).max(4096) }).passthrough().optional(),
        }).passthrough()).optional(),
        statuses: z.array(z.object({
          id: IdSchema,
          status: z.enum(["sent", "delivered", "read", "failed"]),
          timestamp: z.string().regex(/^[0-9]{1,16}$/),
          recipient_id: z.string().regex(/^[0-9]{5,32}$/).optional(),
          errors: z.array(z.object({ code: z.union([z.string(), z.number()]) }).passthrough()).optional(),
        }).passthrough()).optional(),
      }).passthrough(),
    }).passthrough()),
  }).passthrough()).min(1),
}).passthrough();

function isoTimestamp(unixSeconds: string): string {
  const seconds = Number(unixSeconds);
  if (!Number.isSafeInteger(seconds) || seconds < 0) throw new Error("INVALID_WHATSAPP_TIMESTAMP");
  return new Date(seconds * 1000).toISOString();
}

export function normalizeWhatsAppWebhook(raw: unknown, rawBody: Buffer): NormalizedWhatsAppEvent[] {
  const webhook = RawWebhookSchema.parse(raw);
  const payloadSha256 = createHash("sha256").update(rawBody).digest("hex");
  const output: NormalizedWhatsAppEvent[] = [];

  for (const entry of webhook.entry) {
    for (const change of entry.changes) {
      const value = change.value;
      const account = {
        wabaId: entry.id,
        phoneNumberId: value.metadata.phone_number_id,
        displayPhoneNumber: value.metadata.display_phone_number ?? null,
      };
      if (change.field === "smb_message_echoes") {
        for (const echo of value.message_echoes ?? []) {
          const supported = echo.type === "text" && typeof echo.text?.body === "string";
          output.push(NormalizedWhatsAppEventSchema.parse({
            schemaVersion: "1.0.0",
            kind: "MESSAGE",
            source: "HUMAN_PHONE_ECHO",
            externalEventId: echo.id,
            dedupeKey: `human-echo:${account.phoneNumberId}:${echo.id}`,
            payloadSha256,
            account,
            occurredAt: isoTimestamp(echo.timestamp),
            customer: { waId: echo.to, displayName: null },
            message: {
              type: echo.type,
              supported,
              text: supported ? echo.text!.body : null,
              contextExternalMessageId: null,
            },
          }));
        }
        continue;
      }
      if (change.field !== "messages") continue;
      const names = new Map((value.contacts ?? []).map((contact) => [contact.wa_id, contact.profile?.name ?? null]));

      for (const message of value.messages ?? []) {
        const supported = message.type === "text" && typeof message.text?.body === "string";
        output.push(NormalizedWhatsAppEventSchema.parse({
          schemaVersion: "1.0.0",
          kind: "MESSAGE",
          source: "CUSTOMER",
          externalEventId: message.id,
          dedupeKey: `message:${account.phoneNumberId}:${message.id}`,
          payloadSha256,
          account,
          occurredAt: isoTimestamp(message.timestamp),
          customer: { waId: message.from, displayName: names.get(message.from) ?? null },
          message: {
            type: message.type,
            supported,
            text: supported ? message.text!.body : null,
            contextExternalMessageId: message.context?.id ?? null,
          },
        }));
      }

      for (const status of value.statuses ?? []) {
        output.push(NormalizedWhatsAppEventSchema.parse({
          schemaVersion: "1.0.0",
          kind: "STATUS",
          externalEventId: status.id,
          dedupeKey: `status:${account.phoneNumberId}:${status.id}:${status.status}:${status.timestamp}`,
          payloadSha256,
          account,
          occurredAt: isoTimestamp(status.timestamp),
          status: {
            metaMessageId: status.id,
            recipientWaId: status.recipient_id ?? null,
            deliveryStatus: status.status,
            failureCode: status.errors?.[0] ? String(status.errors[0].code) : null,
          },
        }));
      }
    }
  }
  return output;
}
