import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Readable } from "node:stream";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import { applyDevelopmentMigrations } from "../../database/dev/migration-runner.js";
import type { SalesProductionChannelPort } from "../../integrations/sales-consultant/production-channel-port.js";
import { WhatsAppProductionChannelCore } from "../../integrations/whatsapp-cloud/channel-core.js";
import { WhatsAppChannelPersistence } from "../../integrations/whatsapp-cloud/persistence.js";
import { WhatsAppDashboardChannelService } from "../../integrations/whatsapp-cloud/dashboard-channel.service.js";
import { InjectedWhatsAppCloudApiClient } from "../../integrations/whatsapp-cloud/cloud-api-client.js";
import { WhatsAppOutboxWorker } from "../../integrations/whatsapp-cloud/outbox-worker.js";
import { whatsappDashboardHttp } from "../../apps/dashboard/whatsapp-channel-http.js";
import type { NormalizedWhatsAppEvent } from "../../schemas/whatsapp/v1/channel.schema.js";

const now = "2026-10-09T05:00:00.000Z";
async function fixture(path?: string) {
  const db = path ? await PGliteDatabase.persistent(path) : await PGliteDatabase.memory();
  await applyDevelopmentMigrations(db);
  let time = now, approved = true, calls = 0;
  const persistence = new WhatsAppChannelPersistence(db, { clock: () => time });
  const connectionId = await persistence.configure({ id: randomUUID(), companyId: "synthetic-company", metaAppId: "10001",
    businessAccountId: "20001", wabaId: "30001", phoneNumberId: "40001", displayPhoneNumber: null,
    credentialReference: "synthetic-vault-reference", webhookPublicUrl: "https://synthetic.invalid/webhooks/whatsapp" });
  await db.query("UPDATE whatsapp_channel_connections SET state='CONNECTED',coexistence_evidence_at=$2 WHERE id=$1", [connectionId, now]);
  // Port is a test double, NOT a certified production Frozen Sales adapter.
  const sales: SalesProductionChannelPort = {
    async processInboundCustomerMessage() { calls++; return { outcome: "OUTBOUND_REPLY", providerCallCount: 0,
      groundedOutboundReply: { text: "Synthetic approved response" }, handoff: null }; },
    async inspectCurrentOwnership() { return null; },
    async requestHumanTakeover() { return { authorized: approved, reasonCode: approved ? null : "SALES_APPROVAL_REQUIRED" }; },
    async requestReturnToAi() { return { authorized: approved, reasonCode: approved ? null : "RESOLUTION_REQUIRED" }; },
  };
  const core = new WhatsAppProductionChannelCore(persistence, sales);
  const disabledChannel = new WhatsAppDashboardChannelService(core, "synthetic-company", connectionId);
  const defaultRecipientDeniedChannel = new WhatsAppDashboardChannelService(core, "synthetic-company", connectionId, () => true);
  const channel = new WhatsAppDashboardChannelService(core, "synthetic-company", connectionId, () => true,
    recipient => recipient === "6591234567");
  const actor = { authenticated: true, companyId: "synthetic-company", reference: "synthetic-owner" };
  const receive = async (externalId: string) => {
    const event: NormalizedWhatsAppEvent = { schemaVersion: "1.0.0", kind: "MESSAGE", externalEventId: externalId,
      dedupeKey: `synthetic:${externalId}`, payloadSha256: "a".repeat(64), account: { wabaId: "30001", phoneNumberId: "40001", displayPhoneNumber: null },
      occurredAt: time, customer: { waId: "6591234567", displayName: "Synthetic Customer" },
      message: { type: "text", supported: true, text: "Synthetic inbound", contextExternalMessageId: null } };
    const claimed = (await persistence.claim([event]))[0]!;
    return core.process(claimed.eventId);
  };
  let sends = 0, fail = false;
  const client = new InjectedWhatsAppCloudApiClient({ graphApiVersion: "v26.0", phoneNumberId: "40001", accessToken: "synthetic-test-credential",
    transport: async () => { sends++; return fail ? { ok: false, status: 400, json: async () => ({ error: { code: 131000 } }) }
      : { ok: true, status: 200, json: async () => ({ messages: [{ id: `wamid.synthetic.${sends}` }] }) }; } });
  const disabledWorker = new WhatsAppOutboxWorker(db, persistence, client, "synthetic-disabled-worker", connectionId);
  const worker = new WhatsAppOutboxWorker(db, persistence, client, "synthetic-worker", connectionId, () => true, undefined, recipient => recipient === "6591234567");
  return { db, core, channel, disabledChannel, defaultRecipientDeniedChannel, actor, receive, worker, disabledWorker,
    persistence, connectionId,
    setTime: (value: string) => { time = value; }, approve: (value: boolean) => { approved = value; },
    fail: () => { fail = true; }, sends: () => sends, calls: () => calls };
}

test("Dashboard takeover -> Human Send -> provider result -> Resume: scoped, persistent, idempotent and approval gated", async () => {
  const f = await fixture();
  try {
    await f.receive("one"); await f.receive("one"); assert.equal(f.calls(), 1);
    const id = String((await f.channel.inbox(f.actor))[0]!.id);
    const send = { expectedRevision: 2, idempotencyKey: randomUUID(), text: "Synthetic Human reply" };
    await assert.rejects(f.channel.send(id, send, { ...f.actor, authenticated: false }), /WhatsApp/);
    await assert.rejects(f.channel.inbox({ ...f.actor, companyId: "other" }), /WhatsApp/);
    await assert.rejects(f.channel.send(id, send, f.actor), /WhatsApp/);
    f.approve(false);
    await assert.rejects(f.channel.takeover(id, 0, f.actor), /WhatsApp/);
    assert.equal((await f.channel.conversation(id, f.actor)).ownerMode, "AI");
    f.approve(true);
    assert.deepEqual(await f.channel.takeover(id, 0, f.actor), { mode: "HUMAN", revision: 2 });
    await assert.rejects(f.disabledChannel.send(id, send, f.actor),
      error => (error as any).code === "OUTBOUND_DISABLED");
    await assert.rejects(f.defaultRecipientDeniedChannel.send(id, send, f.actor),
      error => (error as any).code === "RECIPIENT_NOT_ALLOWED");
    await f.db.query("UPDATE whatsapp_contacts SET wa_id='6590000000' WHERE connection_id=$1", [f.connectionId]);
    await assert.rejects(f.channel.send(id, send, f.actor),
      error => (error as any).code === "RECIPIENT_NOT_ALLOWED");
    await f.db.query("UPDATE whatsapp_contacts SET wa_id='6591234567' WHERE connection_id=$1", [f.connectionId]);
    assert.deepEqual(await f.disabledWorker.runOnce(), { status: "OUTBOUND_DISABLED" });
    assert.equal(f.sends(), 0);
    assert.equal((await f.worker.runOnce()).status, "IDLE"); assert.equal(f.sends(), 0);
    await f.receive("two"); assert.equal(f.calls(), 1); // AI STOP before Sales invocation.
    const queued = await f.channel.send(id, send, f.actor);
    assert.equal(queued.status, "PENDING");
    assert.equal((await f.channel.send(id, send, f.actor)).replayed, true);
    await assert.rejects(f.channel.send(id, { ...send, text: "different" }, f.actor), /WhatsApp/);
    assert.equal((await f.worker.runOnce()).status, "SENT");
    assert.equal((await f.worker.runOnce()).status, "IDLE"); assert.equal(f.sends(), 1);
    const detail = await f.channel.conversation(id, f.actor);
    assert.equal(detail.messages.filter(message => message.actor === "HUMAN").length, 1);
    f.approve(false); await assert.rejects(f.channel.resume(id, 2, "resolve first", f.actor), /WhatsApp/);
    f.approve(true); await f.channel.resume(id, 2, "Human resolved", f.actor);
    await f.receive("three"); assert.equal(f.calls(), 2);
  } finally { await f.db.close(); }
});

test("closed window, disconnected channel, stale revision, failure status and no automatic retry", async () => {
  const f = await fixture();
  try {
    await f.receive("one"); const id = String((await f.channel.inbox(f.actor))[0]!.id);
    await f.channel.takeover(id, 0, f.actor);
    const send = { expectedRevision: 2, idempotencyKey: randomUUID(), text: "Synthetic Human reply" };
    f.setTime("2026-10-10T05:00:00.000Z");
    await assert.rejects(f.channel.send(id, send, f.actor), error => (error as any).code === "APPROVED_TEMPLATE_REQUIRED");
    f.setTime(now);
    await assert.rejects(f.channel.send(id, { ...send, expectedRevision: 0 }, f.actor), error => (error as any).code === "STALE_OWNERSHIP_REVISION");
    await f.channel.send(id, send, f.actor); f.setTime("2026-10-10T05:00:00.000Z");
    assert.equal((await f.worker.runOnce()).status, "PERMANENT_FAILURE"); assert.equal(f.sends(), 0);
    f.setTime(now); f.fail(); await f.channel.send(id, { ...send, idempotencyKey: randomUUID() }, f.actor);
    assert.equal((await f.worker.runOnce()).status, "PERMANENT_FAILURE");
    assert.equal((await f.channel.conversation(id, f.actor)).outbound.filter(row => row.errorCode === "REJECTED").length, 1);
    assert.equal((await f.worker.runOnce()).status, "IDLE"); assert.equal(f.sends(), 1);
    await f.db.query("UPDATE whatsapp_channel_connections SET state='ERROR' WHERE id=$1", [f.connectionId]);
    await assert.rejects(f.channel.send(id, { ...send, idempotencyKey: randomUUID() }, f.actor), error => (error as any).code === "CHANNEL_NOT_CONNECTED");
  } finally { await f.db.close(); }
});

test("in-flight send fences AI in WAITING_HUMAN; concurrent sends persist only one intent", async () => {
  const f = await fixture();
  try {
    await f.receive("one"); const id = String((await f.channel.inbox(f.actor))[0]!.id);
    await f.db.query("UPDATE whatsapp_outbound_intents SET status='IN_FLIGHT' WHERE conversation_id=$1", [id]);
    assert.deepEqual(await f.channel.takeover(id, 0, f.actor), { mode: "WAITING_HUMAN", revision: 1 });
    assert.equal((await f.channel.conversation(id, f.actor)).ownerMode, "WAITING_HUMAN");
    await f.db.query("UPDATE whatsapp_outbound_intents SET status='AMBIGUOUS' WHERE conversation_id=$1", [id]);
    assert.deepEqual(await f.channel.takeover(id, 1, f.actor), { mode: "WAITING_HUMAN", revision: 1 });
    await f.db.query("UPDATE whatsapp_outbound_intents SET status='PERMANENT_FAILURE' WHERE conversation_id=$1", [id]);
    await f.channel.takeover(id, 1, f.actor);
    const send = { expectedRevision: 2, idempotencyKey: randomUUID(), text: "one click" };
    await Promise.all([f.channel.send(id, send, f.actor), f.channel.send(id, send, f.actor)]);
    assert.equal((await f.channel.conversation(id, f.actor)).outbound.filter(row => row.actor === "HUMAN").length, 1);
    await f.db.query("UPDATE whatsapp_outbound_intents SET status='AMBIGUOUS' WHERE actor='HUMAN'");
    await assert.rejects(f.channel.send(id, { ...send, idempotencyKey: randomUUID() }, f.actor), error => (error as any).code === "OUTBOUND_UNRESOLVED");
    await assert.rejects(f.channel.resume(id, 2, "resume", f.actor), error => (error as any).code === "OUTBOUND_UNRESOLVED");
  } finally { await f.db.close(); }
});

test("physical close/reopen keeps channel customer, owner, messages and idempotency", async () => {
  await mkdir(resolve("dist"), { recursive: true });
  const root = await mkdtemp(join(resolve("dist"), "nexrep-synthetic-dashboard-channel-"));
  const path = join(root, "db");
  const f = await fixture(path);
  try {
    await f.receive("one"); const id = String((await f.channel.inbox(f.actor))[0]!.id);
    await f.channel.takeover(id, 0, f.actor);
    const send = { expectedRevision: 2, idempotencyKey: randomUUID(), text: "persisted" };
    await f.channel.send(id, send, f.actor); await f.worker.runOnce(); await f.db.close();
    const db = await PGliteDatabase.persistent(path);
    try {
    const core = new WhatsAppProductionChannelCore(new WhatsAppChannelPersistence(db, { clock: () => now }), f.core.sales);
    const channel = new WhatsAppDashboardChannelService(core, "synthetic-company", f.connectionId, () => true,
      recipient => recipient === "6591234567");
    const detail = await channel.conversation(id, f.actor);
    assert.equal(detail.ownerMode, "HUMAN"); assert.equal(detail.revision, 2);
    assert.equal(detail.messages.find(message => message.actor === "HUMAN")?.text, "persisted");
    assert.equal((await channel.send(id, send, f.actor)).replayed, true);
    } finally { await db.close(); }
  } finally { await f.db.close().catch(() => undefined); await rm(root, { recursive: true, force: true }); }
});

test("delivery status cannot cross a channel binding and migration rollback refuses Human evidence loss", async () => {
  const f = await fixture();
  try {
    await f.receive("one"); const id = String((await f.channel.inbox(f.actor))[0]!.id);
    await f.channel.takeover(id, 0, f.actor);
    await f.channel.send(id, { expectedRevision: 2, idempotencyKey: randomUUID(), text: "synthetic" }, f.actor);
    await f.worker.runOnce();
    await f.persistence.configure({ id: randomUUID(), companyId: "other-synthetic-company", metaAppId: "10002",
      businessAccountId: "20002", wabaId: "30002", phoneNumberId: "40002", displayPhoneNumber: null,
      credentialReference: "other-synthetic-reference", webhookPublicUrl: "https://synthetic.invalid/other" });
    const status: NormalizedWhatsAppEvent = { schemaVersion: "1.0.0", kind: "STATUS", externalEventId: "wrong-channel-status",
      dedupeKey: "wrong-channel-status", payloadSha256: "b".repeat(64), account: { wabaId: "30002", phoneNumberId: "40002", displayPhoneNumber: null },
      occurredAt: now, status: { metaMessageId: "wamid.synthetic.1", deliveryStatus: "delivered", recipientWaId: "6591234567", failureCode: null } };
    const claimed = (await f.persistence.claim([status]))[0]!;
    const result = await f.core.process(claimed.eventId);
    assert.equal(result.status, "DEAD_LETTER");
    assert.equal((await f.channel.conversation(id, f.actor)).outbound.find(row => row.actor === "HUMAN")?.deliveryStatus, null);
    const down = await readFile(new URL("../../database/migrations/0033_whatsapp_dashboard_human_send_v1.down.sql", import.meta.url), "utf8");
    await assert.rejects(f.db.exec(down), /WHATSAPP_HUMAN_SEND_DATA_ROLLBACK_BLOCKED/);
    assert.equal((await f.channel.conversation(id, f.actor)).outbound.filter(row => row.actor === "HUMAN").length, 1);
  } finally { await f.db.close(); }
});

test("HTTP operator/CSRF boundaries reject unauthenticated send and never expose raw errors", async () => {
  const f = await fixture();
  const routes = whatsappDashboardHttp(f.channel, req => req.headers["x-synthetic-owner"] === "yes");
  const origin = "https://student.test.invalid";
  const call = async (path: string, options: { method?: string; headers?: Record<string, string>; chunks?: Buffer[] } = {}) => {
    const request = Readable.from(options.chunks ?? []) as unknown as IncomingMessage;
    Object.assign(request, { method: options.method ?? "GET", url: path,
      headers: { host: "student.test.invalid", ...(options.headers ?? {}) } });
    let status = 0, body = "";
    const responseValue: { headersSent: boolean; writeHead(code: number): unknown; end(value?: string | Buffer): void; destroy(): void } = { headersSent: false,
      writeHead(code: number) { status = code; responseValue.headersSent = true; return responseValue; },
      end(value?: string | Buffer) { if (value) body += Buffer.isBuffer(value) ? value.toString("utf8") : value; },
      destroy() {},
    };
    const response = responseValue as unknown as ServerResponse;
    const handled = await routes(request, response, new URL(path, origin));
    assert.equal(handled, true);
    return { status, body };
  };
  try {
    assert.equal((await call("/api/sales-channel/inbox")).status, 403);
    assert.equal((await call("/api/sales-channel/inbox", { headers: { "x-synthetic-owner": "yes" } })).status, 200);
    const result = await call(`/api/sales-channel/conversations/${randomUUID()}/send`, { method: "POST",
      headers: { "x-synthetic-owner": "yes", origin: "https://other.invalid" }, chunks: [Buffer.from("{}")] });
    assert.equal(result.status, 403); assert.deepEqual(JSON.parse(result.body), { code: "CROSS_ORIGIN_REJECTED" });
    await f.receive("http-inbound"); const id = String((await f.channel.inbox(f.actor))[0]!.id);
    await f.channel.takeover(id, 0, f.actor);
    const body = Buffer.from(JSON.stringify({ expectedRevision: 2, idempotencyKey: randomUUID(), text: "你好，人工回复。" }));
    const split = body.indexOf(Buffer.from("你")) + 1;
    const sent = await call(`/api/sales-channel/conversations/${id}/send`, { method: "POST",
      headers: { "x-synthetic-owner": "yes", origin, "content-type": "application/json" },
      chunks: [body.subarray(0, split), body.subarray(split)] });
    assert.equal(sent.status, 202);
    assert.equal((await f.channel.conversation(id, f.actor)).outbound.find(row => row.actor === "HUMAN")?.text, "你好，人工回复。");
  } finally { await f.db.close(); }
});
