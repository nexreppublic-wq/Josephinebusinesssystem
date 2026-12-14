import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { loadPreviewOwnerAuthConfig } from "../../apps/dashboard/preview-owner-auth.js";
import { createCloudLicenseGateway } from "../../deploy/railway/license-gateway.js";
import { VerifiedWebhookBudget, WhatsAppWebhookHandler } from "../../integrations/whatsapp-cloud/webhook-handler.js";

// Reviewer 2 (P1): the webhook must not share a per-socket-address count with anonymous traffic. Every test request
// here comes from 127.0.0.1, i.e. one shared proxy address; X-Forwarded-For varies and must be ignored.
// Synthetic only: 127.0.0.1, in-memory claim/queue, no Meta network.
const secret = "synthetic-rate-app-secret-123456";
const verifyToken = "synthetic-rate-verify-token-123456";
const config = { metaAppSecret: secret, webhookVerifyToken: verifyToken, wabaId: "30001", phoneNumberId: "40001" };

function send(port: number, path: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<number>((resolve, reject) => {
    const outgoing = httpRequest({ host: "127.0.0.1", port, path, method: options.method ?? "GET", agent: false,
      headers: { host: "student.local", ...options.headers } }, response => { response.resume(); response.on("end", () => resolve(response.statusCode ?? 0)); });
    outgoing.on("error", reject);
    if (options.body) outgoing.write(options.body);
    outgoing.end();
  });
}
let sequence = 0;
function payload() {
  sequence += 1;
  return JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "30001", changes: [{ field: "messages",
    value: { messaging_product: "whatsapp", metadata: { display_phone_number: "+65 6000 0000", phone_number_id: "40001" },
      contacts: [{ wa_id: "6591234567", profile: { name: "Synthetic Customer" } }],
      messages: [{ from: "6591234567", id: `wamid.rate.${sequence}`, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "hi" } }] } }] }] });
}
const signed = (body: string) => ({ "content-type": "application/json", "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}` });

async function gateway(options: { budget?: VerifiedWebhookBudget; maxInFlight?: number; hold?: boolean } = {}) {
  const handler = new WhatsAppWebhookHandler(config as never,
    { claim: async (events: unknown[]) => events.map((_, index) => ({ eventId: `event-${index}`, accepted: true })) } as never,
    { enqueue: () => undefined }, 1_000_000, options.budget);
  const held: (() => void)[] = [];
  const license = { assertReady() {}, assertDispatchReady() {}, assertIdentity() { return { id: "synthetic-installation" }; },
    enableBusinessExecution() {}, pauseBusinessExecution() {}, maintenanceDue() { return false; }, status() { return { active: true, state: "ACTIVE" }; },
  } as unknown as Parameters<typeof createCloudLicenseGateway>[0]["license"];
  const created = createCloudLicenseGateway({ license, runLicenseOperation: work => work(), validateStorage: async () => {},
    webhookLog: { record: () => true } as never,
    ...(options.maxInFlight === undefined ? {} : { webhookMaxInFlight: options.maxInFlight }),
    authConfig: loadPreviewOwnerAuthConfig({ PREVIEW_OWNER_USERNAME: "synthetic-owner",
      PREVIEW_OWNER_PASSWORD_SCRYPT: "scrypt$" + "a".repeat(32) + "$" + "b".repeat(128), PREVIEW_PUBLIC_ORIGIN: "https://student.local" }),
    startBusiness: async () => ({ health: async () => {}, stop: async () => {},
      handleRequest(request, response) {
        if (options.hold) { held.push(() => { response.writeHead(200); response.end("released"); }); return; }
        void handler.handle(request, response);
      } }) });
  await created.startVerifiedBusiness();
  await new Promise<void>(resolve => created.server.listen(0, "127.0.0.1", resolve));
  return { port: (created.server.address() as AddressInfo).port, held, close: () => created.stop() };
}

test("shared proxy address: 601 anonymous forged webhooks, then Meta's signed webhook is still 200", async () => {
  const value = await gateway();
  try {
    for (let index = 0; index < 601; index++) {
      const body = payload();
      const status = await send(value.port, "/webhooks/whatsapp", { method: "POST", body,
        headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=" + "0".repeat(64), "x-forwarded-for": `203.0.113.${index % 250}` } });
      assert.equal(status, 401, `anonymous request ${index + 1}`);
    }
    const body = payload();
    assert.equal(await send(value.port, "/webhooks/whatsapp", { method: "POST", body, headers: signed(body) }), 200,
      "the signed webhook is not throttled by anonymous traffic from the same address");
    assert.equal(await send(value.port, `/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${verifyToken}&hub.challenge=42`), 200);
  } finally { await value.close(); }
});

test("signed webhooks have their own budget; forged ones never use it; X-Forwarded-For changes nothing", async () => {
  let now = 0;
  const value = await gateway({ budget: new VerifiedWebhookBudget(2, 60_000, () => now) });
  try {
    for (let index = 0; index < 5; index++) {
      assert.equal(await send(value.port, "/webhooks/whatsapp", { method: "POST", body: "{}",
        headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=" + "1".repeat(64), "x-forwarded-for": "198.51.100.7" } }), 401);
    }
    for (const forwarded of ["198.51.100.1", "198.51.100.2"]) {
      const body = payload();
      assert.equal(await send(value.port, "/webhooks/whatsapp", { method: "POST", body, headers: { ...signed(body), "x-forwarded-for": forwarded } }), 200);
    }
    const body = payload();
    assert.equal(await send(value.port, "/webhooks/whatsapp", { method: "POST", body, headers: { ...signed(body), "x-forwarded-for": "198.51.100.3" } }), 429,
      "the third signed request in the window is over the signed budget, whatever X-Forwarded-For says");
    now = 60_000;
    const later = payload();
    assert.equal(await send(value.port, "/webhooks/whatsapp", { method: "POST", body: later, headers: signed(later) }), 200, "a new window");
  } finally { await value.close(); }
});

test("before the signature check only a coarse concurrency cap applies, and it frees up as requests finish", async () => {
  const value = await gateway({ maxInFlight: 2, hold: true });
  try {
    const first = send(value.port, "/webhooks/whatsapp", { method: "POST", body: "{}" });
    const second = send(value.port, "/webhooks/whatsapp", { method: "POST", body: "{}" });
    for (let attempt = 0; attempt < 100 && value.held.length < 2; attempt++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(value.held.length, 2);
    assert.equal(await send(value.port, "/webhooks/whatsapp", { method: "POST", body: "{}" }), 503, "a third concurrent request: WEBHOOK_BUSY");
    for (const release of value.held.splice(0)) release();
    assert.deepEqual(await Promise.all([first, second]), [200, 200]);
    const third = send(value.port, "/webhooks/whatsapp", { method: "POST", body: "{}" });
    for (let attempt = 0; attempt < 100 && value.held.length < 1; attempt++) await new Promise(resolve => setTimeout(resolve, 10));
    for (const release of value.held.splice(0)) release();
    assert.equal(await third, 200, "slots are released after each response");
  } finally { await value.close(); }
});
