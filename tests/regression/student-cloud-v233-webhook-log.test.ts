import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { request as httpRequest } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { loadPreviewOwnerAuthConfig } from "../../apps/dashboard/preview-owner-auth.js";
import { createCloudLicenseGateway } from "../../deploy/railway/license-gateway.js";
import { OwnerReceiveOnlyWhatsAppManager } from "../../integrations/whatsapp-cloud/owner-receive-manager.js";
import { WebhookRejectionLog } from "../../integrations/whatsapp-cloud/webhook-rejection.js";
import { WhatsAppWebhookHandler } from "../../integrations/whatsapp-cloud/webhook-handler.js";

// v2.3.3 webhook gate B: every rejected WhatsApp webhook prints one Deploy Logs line with status, fixed code
// and method only; at most one line per code per minute. Synthetic only: 127.0.0.1, no Meta network.
const secret = "synthetic-log-app-secret-123456";
const verifyToken = "synthetic-log-verify-token-123456";
const config = { metaAppSecret: secret, webhookVerifyToken: verifyToken, wabaId: "30001", phoneNumberId: "40001" };

function send(port: number, path: string, options: { method?: string; host?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<number>((resolve, reject) => {
    const outgoing = httpRequest({ host: "127.0.0.1", port, path, method: options.method ?? "GET",
      headers: { host: options.host ?? "student.local", ...options.headers } }, response => { response.resume(); response.on("end", () => resolve(response.statusCode ?? 0)); });
    outgoing.on("error", reject);
    if (options.body) outgoing.write(options.body);
    outgoing.end();
  });
}
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

async function gateway(downstream: "handler" | "manager" | "plain503", dispatchReady: () => void = () => {}) {
  const lines: string[] = [];
  let now = 1_000_000;
  const log = new WebhookRejectionLog(line => lines.push(line), () => now);
  const handler = new WhatsAppWebhookHandler(config as never,
    { claim: async (events: unknown[]) => events.map((_, index) => ({ eventId: `event-${index}`, accepted: true })) } as never, { enqueue: () => undefined });
  const manager = new OwnerReceiveOnlyWhatsAppManager({} as never, { recordPath: "unused" } as never);
  const license = { assertReady() {}, assertDispatchReady: dispatchReady, assertIdentity() { return { id: "synthetic-installation" }; },
    enableBusinessExecution() {}, pauseBusinessExecution() {}, maintenanceDue() { return false; }, status() { return { active: true, state: "ACTIVE" }; },
  } as unknown as Parameters<typeof createCloudLicenseGateway>[0]["license"];
  const created = createCloudLicenseGateway({ license, webhookLog: log, runLicenseOperation: work => work(), validateStorage: async () => {},
    authConfig: loadPreviewOwnerAuthConfig({ PREVIEW_OWNER_USERNAME: "synthetic-owner",
      PREVIEW_OWNER_PASSWORD_SCRYPT: "scrypt$" + "a".repeat(32) + "$" + "b".repeat(128), PREVIEW_PUBLIC_ORIGIN: "https://student.local" }),
    startBusiness: async () => ({ health: async () => {}, stop: async () => {},
      handleRequest(request, response) {
        if (downstream === "handler") void handler.handle(request, response);
        else if (downstream === "manager") void manager.handleWebhook(request, response);
        else { response.writeHead(503, { "content-type": "text/plain" }); response.end("Service unavailable."); }
      } }) });
  await created.startVerifiedBusiness();
  await new Promise<void>(resolve => created.server.listen(0, "127.0.0.1", resolve));
  return { port: (created.server.address() as AddressInfo).port, lines, advance: (ms: number) => { now += ms; }, close: () => created.stop() };
}

test("each rejection prints one fixed-code line; accepted deliveries print nothing; no secrets or bodies", async () => {
  const value = await gateway("handler");
  try {
    const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "30001", changes: [{ field: "messages",
      value: { messaging_product: "whatsapp", metadata: { display_phone_number: "+65 6000 0000", phone_number_id: "40001" },
        contacts: [{ wa_id: "6591234567", profile: { name: "Synthetic Customer" } }],
        messages: [{ from: "6591234567", id: "wamid.log.1", timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "PRIVATE_BODY_MARKER" } }] } }] }] });
    const signature = `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
    assert.equal(await send(value.port, "/webhooks/whatsapp", { method: "POST", body, headers: { "content-type": "application/json", "x-hub-signature-256": signature } }), 200);
    assert.equal(await send(value.port, "/webhooks/whatsapp", { method: "POST", body, headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=" + "0".repeat(64) } }), 401);
    assert.equal(await send(value.port, "/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=WRONG_TOKEN_MARKER&hub.challenge=1"), 403);
    assert.equal(await send(value.port, "/webhooks/whatsapp", { method: "POST", body: "{}", host: "evil.example" }), 421);
    assert.equal(await send(value.port, "/webhooks/whatsapp", { method: "DELETE" }), 405);
    assert.equal(await send(value.port, "/api/sales/status", { method: "POST", body: "{}" }), 403, "non-webhook rejections are not webhook lines");
    await settle();
    assert.deepEqual(value.lines, [
      "[webhook] rejected status=401 code=WEBHOOK_SIGNATURE_INVALID method=POST",
      "[webhook] rejected status=403 code=WEBHOOK_VERIFY_TOKEN_MISMATCH method=GET",
      "[webhook] rejected status=421 code=CLOUD_HOST_REJECTED method=POST",
      "[webhook] rejected status=405 code=METHOD_NOT_ALLOWED method=DELETE",
    ]);
    assert.doesNotMatch(value.lines.join("\n"), /PRIVATE_BODY_MARKER|WRONG_TOKEN_MARKER|synthetic-log|sha256=|127\.0\.0\.1|evil\.example/);

    // Same code within a minute: silent; the next line after the window carries the suppressed count.
    for (let index = 0; index < 3; index++) {
      await send(value.port, "/webhooks/whatsapp", { method: "POST", body, headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=" + "1".repeat(64) } });
    }
    await settle();
    assert.equal(value.lines.length, 4, "no new line within the minute");
    value.advance(60_000);
    await send(value.port, "/webhooks/whatsapp", { method: "POST", body, headers: { "content-type": "application/json", "x-hub-signature-256": "sha256=" + "2".repeat(64) } });
    await settle();
    assert.equal(value.lines[4], "[webhook] rejected status=401 code=WEBHOOK_SIGNATURE_INVALID method=POST suppressed=3");
  } finally {
    await value.close();
  }
});

test("channel, License and unmarked downstream rejections are logged with their codes", async () => {
  const channelOff = await gateway("manager");
  try {
    assert.equal(await send(channelOff.port, "/webhooks/whatsapp", { method: "POST", body: "{}" }), 409);
    await settle();
    assert.deepEqual(channelOff.lines, ["[webhook] rejected status=409 code=PRODUCTION_CHANNEL_NOT_CONNECTED method=POST"]);
  } finally { await channelOff.close(); }
  const locked = await gateway("handler", () => { throw new Error("LICENSE_NOT_READY"); });
  try {
    assert.equal(await send(locked.port, "/webhooks/whatsapp", { method: "POST", body: "{}" }), 403);
    await settle();
    assert.deepEqual(locked.lines, ["[webhook] rejected status=403 code=STUDENT_LICENSE_REQUIRED method=POST"]);
  } finally { await locked.close(); }
  const plain = await gateway("plain503");
  try {
    assert.equal(await send(plain.port, "/webhooks/whatsapp?hub.mode=subscribe"), 503);
    await settle();
    assert.deepEqual(plain.lines, ["[webhook] rejected status=503 code=WEBHOOK_UNAVAILABLE method=GET"]);
  } finally { await plain.close(); }
});

test("the log line only ever contains a status, a fixed code and a method", () => {
  const lines: string[] = [];
  const log = new WebhookRejectionLog(line => lines.push(line), () => 0);
  log.record(403, "not a code <script>", "POST");
  log.record(418, "SOME_CODE", "post\nX-Injected: 1");
  assert.deepEqual(lines, ["[webhook] rejected status=403 code=WEBHOOK_HTTP_403 method=POST",
    "[webhook] rejected status=418 code=SOME_CODE method=OTHER"]);
});
