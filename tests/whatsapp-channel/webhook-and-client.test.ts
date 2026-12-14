import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import test from "node:test";

import { InjectedWhatsAppCloudApiClient } from "../../integrations/whatsapp-cloud/cloud-api-client.js";
import { loadWhatsAppChannelConfiguration, type WhatsAppChannelConfiguration } from "../../integrations/whatsapp-cloud/config.js";
import { WhatsAppChannelPersistence } from "../../integrations/whatsapp-cloud/persistence.js";
import { verifyWhatsAppWebhookSignature } from "../../integrations/whatsapp-cloud/webhook-auth.js";
import { WhatsAppWebhookHandler } from "../../integrations/whatsapp-cloud/webhook-handler.js";
import { normalizeWhatsAppWebhook } from "../../integrations/whatsapp-cloud/webhook-normalizer.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";

const appSecret = "test-meta-app-secret-123456";
const verifyToken = "test-webhook-verify-token-123456";
const accessToken = "test-whatsapp-access-token-123456";
const config: WhatsAppChannelConfiguration = {
  metaAppId: "10001", metaAppSecret: appSecret, businessAccountId: "20001",
  wabaId: "30001", phoneNumberId: "40001", accessToken,
  webhookVerifyToken: verifyToken, webhookPublicUrl: "https://example.test/webhooks/whatsapp",
  graphApiVersion: "v99.0",
};

function payload(message: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    object: "whatsapp_business_account",
    entry: [{ id: config.wabaId, changes: [{ field: "messages", value: {
      messaging_product: "whatsapp",
      metadata: { display_phone_number: "+65 6000 0000", phone_number_id: config.phoneNumberId },
      contacts: [{ wa_id: "6591234567", profile: { name: "Test Customer" } }],
      messages: [{ from: "6591234567", id: "wamid.test-1", timestamp: "1790899200",
        type: "text", text: { body: "Hello" }, context: { id: "wamid.parent" }, ...message }],
    } }] }],
  };
}

function messageEchoPayload(): Record<string, unknown> {
  return {
    object: "whatsapp_business_account",
    entry: [{ id: config.wabaId, changes: [{ field: "smb_message_echoes", value: {
      messaging_product: "whatsapp",
      metadata: { display_phone_number: "+65 6000 0000", phone_number_id: config.phoneNumberId },
      message_echoes: [{ from: "6560000000", to: "6591234567", id: "wamid.human-echo-1",
        timestamp: "1790899200", type: "text", text: { body: "Human phone reply" } }],
    } }] }],
  };
}

async function httpCall(handler: WhatsAppWebhookHandler, path: string,
  options: { method?: string; body?: Buffer; signature?: string } = {}) {
  const request = Readable.from(options.body ? [options.body] : []) as unknown as IncomingMessage;
  Object.assign(request, { method: options.method ?? "GET", url: path,
    headers: options.signature ? { "x-hub-signature-256": options.signature, "content-type": "application/json" } : {} });
  let status = 0, body = "";
    const responseValue: { headersSent: boolean; writeHead(code: number): unknown; end(value?: string | Buffer): void; destroy(): void } = { headersSent: false,
      writeHead(code: number) { status = code; responseValue.headersSent = true; return responseValue; },
    end(value?: string | Buffer) { if (value) body += Buffer.isBuffer(value) ? value.toString("utf8") : value; },
    destroy() {},
    };
    const response = responseValue as unknown as ServerResponse;
  await handler.handle(request, response);
  return { status, body };
}

test("WhatsApp webhook verification, raw signature authentication, claim, and replay are deterministic", async () => {
  const database = await createTestDatabase();
  const persistence = new WhatsAppChannelPersistence(database);
  await persistence.configure({ id: randomUUID(), companyId: "company-test", metaAppId: config.metaAppId,
    businessAccountId: config.businessAccountId, wabaId: config.wabaId, phoneNumberId: config.phoneNumberId,
    webhookPublicUrl: config.webhookPublicUrl, credentialReference: "secret-store-ref" });
  const queued: string[][] = [];
  const handler = new WhatsAppWebhookHandler(config, persistence, {
    enqueue(ids) { queued.push([...ids]); },
  });
  try {
    const validGet = await httpCall(handler,
      `/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(verifyToken)}&hub.challenge=challenge-42`);
    assert.deepEqual(validGet, { status: 200, body: "challenge-42" });
    assert.equal((await httpCall(handler,
      "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=hidden")).status, 403);

    const body = Buffer.from(JSON.stringify(payload()));
    const signature = `sha256=${createHmac("sha256", appSecret).update(body).digest("hex")}`;
    const first = await httpCall(handler, "/webhooks/whatsapp", { method: "POST", body, signature });
    assert.equal(first.status, 200);
    assert.deepEqual(JSON.parse(first.body), { accepted: 1, replayed: 0 });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(queued.flat().length, 1);
    const replay = await httpCall(handler, "/webhooks/whatsapp", { method: "POST", body, signature });
    assert.deepEqual(JSON.parse(replay.body), { accepted: 0, replayed: 1 });

    assert.equal((await httpCall(handler, "/webhooks/whatsapp", { method: "POST", body })).status, 401);
    assert.equal((await httpCall(handler, "/webhooks/whatsapp", {
      method: "POST", body: Buffer.from(`${body.toString("utf8")} `), signature,
    })).status, 401);
    const wrongSecret = `sha256=${createHmac("sha256", "wrong-secret-value").update(body).digest("hex")}`;
    assert.equal((await httpCall(handler, "/webhooks/whatsapp", { method: "POST", body, signature: wrongSecret })).status, 401);
    const malformed = Buffer.from("{");
    const malformedSignature = `sha256=${createHmac("sha256", appSecret).update(malformed).digest("hex")}`;
    assert.equal((await httpCall(handler, "/webhooks/whatsapp", {
      method: "POST", body: malformed, signature: malformedSignature,
    })).status, 400);
  } finally {
    await database.close();
  }
});

test("normalization preserves identities, context and stable WAMID while unsupported content stays textless", () => {
  const body = Buffer.from(JSON.stringify(payload()));
  const [message] = normalizeWhatsAppWebhook(JSON.parse(body.toString("utf8")), body);
  assert.equal(message?.kind, "MESSAGE");
  if (message?.kind !== "MESSAGE") throw new Error("message expected");
  assert.equal(message.account.wabaId, config.wabaId);
  assert.equal(message.account.phoneNumberId, config.phoneNumberId);
  assert.equal(message.customer.waId, "6591234567");
  assert.equal(message.externalEventId, "wamid.test-1");
  assert.equal(message.message.contextExternalMessageId, "wamid.parent");
  assert.equal(message.message.text, "Hello");
  const unsupportedPayload = payload({ type: "image", text: undefined, image: { id: "media-1" } });
  const unsupportedBody = Buffer.from(JSON.stringify(unsupportedPayload));
  const [unsupported] = normalizeWhatsAppWebhook(unsupportedPayload, unsupportedBody);
  assert.equal(unsupported?.kind, "MESSAGE");
  if (unsupported?.kind === "MESSAGE") {
    assert.equal(unsupported.message.supported, false);
    assert.equal(unsupported.message.text, null);
  }
  const statusPayload = payload();
  const value = ((statusPayload.entry as any[])[0].changes[0].value);
  delete value.messages;
  value.statuses = [{ id: "wamid.outbound-status", status: "read", timestamp: "1790899200", recipient_id: "6591234567" }];
  const statusBody = Buffer.from(JSON.stringify(statusPayload));
  const [statusEvent] = normalizeWhatsAppWebhook(statusPayload, statusBody);
  assert.equal(statusEvent?.kind, "STATUS");
  if (statusEvent?.kind === "STATUS") assert.equal(statusEvent.status.deliveryStatus, "read");
});

test("coexistence smb_message_echoes normalize as a human phone-side message to the exact customer", () => {
  const raw = messageEchoPayload();
  const body = Buffer.from(JSON.stringify(raw));
  const [event] = normalizeWhatsAppWebhook(raw, body);
  assert.equal(event?.kind, "MESSAGE");
  if (event?.kind !== "MESSAGE") throw new Error("message echo expected");
  assert.equal(event.source, "HUMAN_PHONE_ECHO");
  assert.equal(event.customer.waId, "6591234567");
  assert.equal(event.externalEventId, "wamid.human-echo-1");
  assert.equal(event.message.text, "Human phone reply");
  assert.equal(event.dedupeKey, `human-echo:${config.phoneNumberId}:wamid.human-echo-1`);
});

test("signature checks cover valid, invalid, missing, modified body, and wrong secret", () => {
  const body = Buffer.from("signed-body");
  const signature = `sha256=${createHmac("sha256", appSecret).update(body).digest("hex")}`;
  assert.equal(verifyWhatsAppWebhookSignature(body, signature, appSecret), true);
  assert.equal(verifyWhatsAppWebhookSignature(body, "sha256=00", appSecret), false);
  assert.equal(verifyWhatsAppWebhookSignature(body, undefined, appSecret), false);
  assert.equal(verifyWhatsAppWebhookSignature(Buffer.from("changed"), signature, appSecret), false);
  assert.equal(verifyWhatsAppWebhookSignature(body, signature, "another-secret-value"), false);
});

test("injected Cloud API client classifies success, timeout, ambiguous success, and sanitized failure without network", async () => {
  let requests = 0;
  const success = new InjectedWhatsAppCloudApiClient({ graphApiVersion: "v99.0", phoneNumberId: "40001", accessToken,
    transport: async (_url, init) => { requests++; assert.match(String((init.headers as Record<string, string>).authorization), /^Bearer /);
      return { ok: true, status: 200, async json() { return { messages: [{ id: "wamid.outbound-1" }] }; } }; } });
  assert.deepEqual(await success.sendText({ recipientWaId: "6591234567", text: "Grounded reply" }),
    { status: "SENT", metaMessageId: "wamid.outbound-1" });
  assert.equal(requests, 1);

  const timeout = new InjectedWhatsAppCloudApiClient({ graphApiVersion: "v99.0", phoneNumberId: "40001", accessToken,
    transport: async () => { const error = new Error(`aborted ${accessToken}`); error.name = "AbortError"; throw error; } });
  const timeoutResult = await timeout.sendText({ recipientWaId: "6591234567", text: "One attempt" });
  assert.deepEqual(timeoutResult, { status: "AMBIGUOUS", errorCode: "TIMEOUT" });
  assert.doesNotMatch(JSON.stringify(timeoutResult), new RegExp(accessToken));

  const invalidSuccess = new InjectedWhatsAppCloudApiClient({ graphApiVersion: "v99.0", phoneNumberId: "40001", accessToken,
    transport: async () => ({ ok: true, status: 200, async json() { return {}; } }) });
  assert.deepEqual(await invalidSuccess.sendText({ recipientWaId: "6591234567", text: "One attempt" }),
    { status: "AMBIGUOUS", errorCode: "INVALID_SUCCESS_RESPONSE" });

  const rejected = new InjectedWhatsAppCloudApiClient({ graphApiVersion: "v99.0", phoneNumberId: "40001", accessToken,
    transport: async () => ({ ok: false, status: 403, async json() { return { error: { message: accessToken } }; } }) });
  const rejectedResult = await rejected.sendText({ recipientWaId: "6591234567", text: "One attempt" });
  assert.deepEqual(rejectedResult, { status: "AMBIGUOUS", errorCode: "TRANSPORT_FAILURE" });
  assert.doesNotMatch(JSON.stringify(rejectedResult), new RegExp(accessToken));

  const forbidden = new InjectedWhatsAppCloudApiClient({ graphApiVersion: "v99.0", phoneNumberId: "40001", accessToken,
    transport: async () => ({ ok: false, status: 403, async json() { return { error: { code: 10 } }; } }) });
  assert.deepEqual(await forbidden.sendText({ recipientWaId: "6591234567", text: "One attempt" }),
    { status: "PERMANENT_FAILURE", errorCode: "AUTHENTICATION" });
});

test("configuration reports names only and never manufactures a connected state", () => {
  const missing = loadWhatsAppChannelConfiguration({});
  assert.equal(missing.valid, false);
  assert.ok(missing.missing.includes("WHATSAPP_ACCESS_TOKEN"));
  const loaded = loadWhatsAppChannelConfiguration({
    META_APP_ID: config.metaAppId, META_APP_SECRET: config.metaAppSecret,
    META_BUSINESS_ID: config.businessAccountId, WHATSAPP_BUSINESS_ACCOUNT_ID: config.wabaId,
    WHATSAPP_PHONE_NUMBER_ID: config.phoneNumberId, WHATSAPP_ACCESS_TOKEN: config.accessToken,
    WHATSAPP_WEBHOOK_VERIFY_TOKEN: config.webhookVerifyToken,
    WHATSAPP_WEBHOOK_PUBLIC_URL: config.webhookPublicUrl,
    WHATSAPP_GRAPH_API_VERSION: config.graphApiVersion,
  });
  assert.equal(loaded.valid, true);
  assert.deepEqual(loaded.missing, []);
});
