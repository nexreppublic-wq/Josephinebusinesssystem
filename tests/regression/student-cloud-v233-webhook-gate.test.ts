import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { loadPreviewOwnerAuthConfig } from "../../apps/dashboard/preview-owner-auth.js";
import { createCloudLicenseGateway } from "../../deploy/railway/license-gateway.js";
import { WhatsAppWebhookHandler } from "../../integrations/whatsapp-cloud/webhook-handler.js";

// v2.3.3 webhook gate: Meta's webhook (no Origin, no Owner session) must reach the WhatsApp channel through
// the Cloud gateway, where Verify Token and HMAC signature authenticate it; Host, License and business
// readiness still apply, and every other path keeps the Origin/CSRF and Owner-login checks.
// Synthetic only: 127.0.0.1, in-memory claim/queue, no Meta network.
const origin = "https://student.local";
const secret = "synthetic-webhook-app-secret-123456";
const verifyToken = "synthetic-webhook-verify-token-123456";
const config = { metaAppSecret: secret, webhookVerifyToken: verifyToken, wabaId: "30001", phoneNumberId: "40001" };

function send(port: number, path: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const outgoing = httpRequest({ host: "127.0.0.1", port, path, method: options.method ?? "GET",
      headers: { host: "student.local", ...options.headers } }, response => {
      const chunks: Buffer[] = [];
      response.on("data", chunk => chunks.push(Buffer.from(chunk)));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    outgoing.on("error", reject);
    if (options.body) outgoing.write(options.body);
    outgoing.end();
  });
}

function payload() {
  return JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: config.wabaId, changes: [{ field: "messages",
    value: { messaging_product: "whatsapp", metadata: { display_phone_number: "+65 6000 0000", phone_number_id: config.phoneNumberId },
      contacts: [{ wa_id: "6591234567", profile: { name: "Synthetic Customer" } }],
      messages: [{ from: "6591234567", id: "wamid.gate.1", timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "hello" } }] } }] }] });
}
const sign = (body: string, key = secret) => `sha256=${createHmac("sha256", key).update(body).digest("hex")}`;

async function gateway(options: { dispatchReady?: () => void; startBusiness?: boolean } = {}) {
  const claims: string[][] = [];
  let businessCalls = 0, pauses = 0;
  const handler = new WhatsAppWebhookHandler(config as never,
    { claim: async (events: { eventId?: string }[]) => { claims.push(events.map((_, index) => `event-${index}`)); return events.map((_, index) => ({ eventId: `event-${index}`, accepted: true })); } } as never,
    { enqueue: () => undefined });
  const license = {
    assertReady() {}, assertDispatchReady: options.dispatchReady ?? (() => {}), assertIdentity() { return { id: "synthetic-installation" }; },
    enableBusinessExecution() {}, pauseBusinessExecution() { pauses += 1; }, maintenanceDue() { return false; },
    status() { return { active: true, state: "ACTIVE" }; },
  } as unknown as Parameters<typeof createCloudLicenseGateway>[0]["license"];
  const authConfig = loadPreviewOwnerAuthConfig({ PREVIEW_OWNER_USERNAME: "synthetic-owner",
    PREVIEW_OWNER_PASSWORD_SCRYPT: "scrypt$" + "a".repeat(32) + "$" + "b".repeat(128), PREVIEW_PUBLIC_ORIGIN: origin });
  const created = createCloudLicenseGateway({ license, authConfig, runLicenseOperation: work => work(), validateStorage: async () => {},
    startBusiness: async () => ({ health: async () => {}, stop: async () => {},
      handleRequest(request, response) {
        businessCalls += 1;
        if (new URL(request.url ?? "/", "http://local").pathname === "/webhooks/whatsapp") { void handler.handle(request, response); return; }
        response.writeHead(200); response.end("SYNTHETIC_BUSINESS");
      } }) });
  if (options.startBusiness !== false) await created.startVerifiedBusiness();
  await new Promise<void>(resolve => created.server.listen(0, "127.0.0.1", resolve));
  const port = (created.server.address() as AddressInfo).port;
  return { port, claims, calls: () => businessCalls, pauses: () => pauses, close: () => created.stop() };
}

test("Meta's webhook reaches the channel without Origin or Owner login; Verify Token and signature decide", async () => {
  const value = await gateway();
  try {
    const body = payload();
    const accepted = await send(value.port, "/webhooks/whatsapp", { method: "POST", body,
      headers: { "content-type": "application/json", "x-hub-signature-256": sign(body) } });
    assert.equal(accepted.status, 200, "a signed POST with no Origin header and no session is accepted");
    assert.deepEqual(JSON.parse(accepted.body), { accepted: 1, replayed: 0 });
    assert.equal(value.claims.length, 1);

    const forged = await send(value.port, "/webhooks/whatsapp", { method: "POST", body,
      headers: { "content-type": "application/json", "x-hub-signature-256": sign(body, "wrong-secret") } });
    assert.equal(forged.status, 401);
    assert.equal(forged.body, "Authentication failed.");
    const unsigned = await send(value.port, "/webhooks/whatsapp", { method: "POST", body, headers: { "content-type": "application/json" } });
    assert.equal(unsigned.status, 401);
    assert.equal(value.claims.length, 1, "nothing unsigned or forged is stored");

    const verified = await send(value.port, `/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${verifyToken}&hub.challenge=987654`);
    assert.equal(verified.status, 200);
    assert.equal(verified.body, "987654");
    const wrongToken = await send(value.port, "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=wrong-token&hub.challenge=987654");
    assert.equal(wrongToken.status, 403);
    assert.equal(wrongToken.body, "Verification failed.");
  } finally {
    await value.close();
  }
});

test("every other path keeps the Origin/CSRF and Owner-login checks; Host and method are still checked on the webhook", async () => {
  const value = await gateway();
  try {
    const before = value.calls();
    for (const path of ["/webhooks/whatsapp/", "/webhooks/whatsappx", "/webhooks/other", "/api/sales/status", "/api/extensions/booking/"]) {
      const post = await send(value.port, path, { method: "POST", body: "{}", headers: { "content-type": "application/json" } });
      assert.equal(post.status, 403, path);
      assert.deepEqual(JSON.parse(post.body), { code: "CLOUD_ORIGIN_REJECTED" }, path);
    }
    const page = await send(value.port, "/webhooks/whatsapp/", { headers: { accept: "text/html" } });
    assert.equal(page.status, 303, "a near-miss path still needs the Owner login");
    assert.equal(page.headers.location, "/auth/login");
    const api = await send(value.port, "/api/sales/status");
    assert.equal(api.status, 401);
    assert.equal(value.calls(), before, "none of these reached the business runtime");

    const wrongHost = await send(value.port, "/webhooks/whatsapp", { method: "POST", body: "{}", headers: { host: "evil.example", "content-type": "application/json" } });
    assert.equal(wrongHost.status, 421);
    assert.deepEqual(JSON.parse(wrongHost.body), { code: "CLOUD_HOST_REJECTED" });
    for (const method of ["PUT", "PATCH", "DELETE"]) {
      const other = await send(value.port, "/webhooks/whatsapp", { method, body: "{}", headers: { "content-type": "application/json" } });
      assert.equal(other.status, 405, method);
    }
    assert.equal(value.calls(), before, "wrong Host and other methods never reach the business runtime");
  } finally {
    await value.close();
  }
});

test("License dispatch and business readiness still gate the webhook (no business call, no pause from outside)", async () => {
  const locked = await gateway({ dispatchReady: () => { throw new Error("LICENSE_NOT_READY"); } });
  try {
    const body = payload();
    const response = await send(locked.port, "/webhooks/whatsapp", { method: "POST", body,
      headers: { "content-type": "application/json", "x-hub-signature-256": sign(body) } });
    assert.equal(response.status, 403);
    assert.deepEqual(JSON.parse(response.body), { code: "STUDENT_LICENSE_REQUIRED" });
    assert.equal(locked.claims.length, 0);
    const pausesBefore = locked.pauses();
    await send(locked.port, "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=x&hub.challenge=1");
    assert.equal(locked.pauses(), pausesBefore, "an anonymous webhook call cannot pause the business");
  } finally {
    await locked.close();
  }
  const notStarted = await gateway({ startBusiness: false });
  try {
    const response = await send(notStarted.port, "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=x&hub.challenge=1");
    assert.equal(response.status, 503);
    assert.deepEqual(JSON.parse(response.body), { code: "CLOUD_BUSINESS_NOT_READY" });
    assert.equal(notStarted.calls(), 0);
  } finally {
    await notStarted.close();
  }
});
