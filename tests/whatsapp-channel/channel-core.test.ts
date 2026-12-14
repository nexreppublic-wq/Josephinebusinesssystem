import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import test from "node:test";

import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import type {
  SalesProductionChannelPort,
  SalesProductionChannelResult,
} from "../../integrations/sales-consultant/production-channel-port.js";
import { WhatsAppProductionChannelCore, WhatsAppChannelError } from "../../integrations/whatsapp-cloud/channel-core.js";
import { InjectedWhatsAppCloudApiClient } from "../../integrations/whatsapp-cloud/cloud-api-client.js";
import { WhatsAppChannelDiagnosticsService } from "../../integrations/whatsapp-cloud/diagnostics.js";
import { WhatsAppDashboardChannelService } from "../../integrations/whatsapp-cloud/dashboard-channel.service.js";
import { CertifiedHumanPhoneReplyPersistence } from "../../integrations/whatsapp-cloud/human-phone-reply.js";
import { WhatsAppOutboxWorker } from "../../integrations/whatsapp-cloud/outbox-worker.js";
import { WhatsAppChannelPersistence } from "../../integrations/whatsapp-cloud/persistence.js";
import type { NormalizedWhatsAppEvent } from "../../schemas/whatsapp/v1/channel.schema.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";

const execFileAsync = promisify(execFile);
const persistentRestartChild = fileURLToPath(new URL("../helpers/whatsapp-persistent-restart-child.ts", import.meta.url));

const clock = () => "2026-10-02T04:00:00.000Z";
const connection = {
  companyId: "company-whatsapp-test", metaAppId: "10001", businessAccountId: "20001",
  wabaId: "30001", phoneNumberId: "40001", displayPhoneNumber: "+65 6000 0000",
  credentialReference: "secret-store-reference", webhookPublicUrl: "https://example.test/webhooks/whatsapp",
};

function message(id: string, text: string, phoneNumberId = connection.phoneNumberId): NormalizedWhatsAppEvent {
  return {
    schemaVersion: "1.0.0", kind: "MESSAGE", externalEventId: id,
    dedupeKey: `message:${phoneNumberId}:${id}`, payloadSha256: "a".repeat(64),
    account: { wabaId: connection.wabaId, phoneNumberId, displayPhoneNumber: connection.displayPhoneNumber },
    occurredAt: clock(), customer: { waId: "6591234567", displayName: "Synthetic Customer" },
    message: { type: "text", supported: true, text, contextExternalMessageId: null },
  };
}

function humanEcho(id: string, text: string): NormalizedWhatsAppEvent {
  return {
    schemaVersion: "1.0.0", kind: "MESSAGE", source: "HUMAN_PHONE_ECHO", externalEventId: id,
    dedupeKey: `human-echo:${connection.phoneNumberId}:${id}`, payloadSha256: "c".repeat(64),
    account: { wabaId: connection.wabaId, phoneNumberId: connection.phoneNumberId,
      displayPhoneNumber: connection.displayPhoneNumber },
    occurredAt: clock(), customer: { waId: "6591234567", displayName: null },
    message: { type: "text", supported: true, text, contextExternalMessageId: null },
  };
}

function status(id: string, state: "sent" | "delivered" | "read" | "failed"): NormalizedWhatsAppEvent {
  return {
    schemaVersion: "1.0.0", kind: "STATUS", externalEventId: id,
    dedupeKey: `status:${connection.phoneNumberId}:${id}:${state}:1790899200`, payloadSha256: "b".repeat(64),
    account: { wabaId: connection.wabaId, phoneNumberId: connection.phoneNumberId,
      displayPhoneNumber: connection.displayPhoneNumber },
    occurredAt: clock(), status: { metaMessageId: id, recipientWaId: "6591234567",
      deliveryStatus: state, failureCode: state === "failed" ? "131000" : null },
  };
}

class FakeSalesPort implements SalesProductionChannelPort {
  processCalls = 0;
  providerCalls = 0;
  takeoverCalls = 0;
  returnCalls = 0;

  async processInboundCustomerMessage(input: { text: string }): Promise<SalesProductionChannelResult> {
    this.processCalls++;
    this.providerCalls++;
    if (/handoff/i.test(input.text)) {
      return { outcome: "HANDOFF_REQUESTED", providerCallCount: 1,
        groundedOutboundReply: null, handoff: { reason: "MANDATORY_HUMAN_HANDOFF" } };
    }
    return { outcome: "OUTBOUND_REPLY", providerCallCount: 1,
      groundedOutboundReply: { text: `Grounded: ${input.text}` }, handoff: null };
  }

  async inspectCurrentOwnership() { return null; }
  async requestHumanTakeover() { this.takeoverCalls++; return { authorized: true, reasonCode: null }; }
  async requestReturnToAi() { this.returnCalls++; return { authorized: true, reasonCode: null }; }
}

async function fixture() {
  const database = await createTestDatabase();
  const persistence = new WhatsAppChannelPersistence(database, { clock });
  const connectionId = await persistence.configure({ id: randomUUID(), ...connection });
  // Synthetic certified connection only. No real channel is connected by tests.
  await database.query("UPDATE whatsapp_channel_connections SET state='CONNECTED',coexistence_evidence_at=$2 WHERE id=$1", [connectionId, clock()]);
  const sales = new FakeSalesPort();
  const core = new WhatsAppProductionChannelCore(persistence, sales);
  return { database, persistence, connectionId, sales, core };
}

async function scalar(database: PGliteDatabase, sql: string, parameters: readonly unknown[] = []): Promise<number> {
  return (await database.query<{ count: number }>(sql, parameters)).rows[0]?.count ?? 0;
}

test("durable WAMID claim, concurrent replay, mapping, transactional turn and outbox are idempotent", async () => {
  const value = await fixture();
  try {
    const inbound = message("wamid.inbound-1", "Hello");
    const concurrent = await Promise.all([value.persistence.claim([inbound]), value.persistence.claim([inbound])]);
    assert.equal(concurrent.flat().filter((claim) => claim.accepted).length, 1);
    const eventId = concurrent.flat()[0]!.eventId;
    const concurrentProcessing = await Promise.all([value.core.process(eventId), value.core.process(eventId)]);
    assert.equal(concurrentProcessing.filter((result) => result.status === "PROCESSED").length, 1);
    assert.equal(concurrentProcessing.filter((result) => result.status === "REPLAYED").length, 1);
    assert.equal(value.sales.processCalls, 1);
    assert.equal(await scalar(value.database, "SELECT count(*)::int AS count FROM whatsapp_contacts"), 1);
    assert.equal(await scalar(value.database, "SELECT count(*)::int AS count FROM whatsapp_conversations"), 1);
    assert.equal(await scalar(value.database, "SELECT count(*)::int AS count FROM whatsapp_channel_messages WHERE direction='INBOUND'"), 1);
    assert.equal(await scalar(value.database, "SELECT count(*)::int AS count FROM whatsapp_sales_channel_turns"), 1);
    assert.equal(await scalar(value.database, "SELECT count(*)::int AS count FROM whatsapp_outbound_intents"), 1);
    assert.deepEqual(await value.core.process(eventId), { status: "REPLAYED", eventId });
    assert.equal(value.sales.processCalls, 1);
  } finally { await value.database.close(); }
});

test("WAITING_HUMAN and HUMAN persist inbound with zero Sales/provider/outbound deltas; transitions are revision protected", async () => {
  const value = await fixture();
  try {
    const handoffClaim = (await value.persistence.claim([message("wamid.handoff", "Please handoff")]))[0]!;
    const handoff = await value.core.process(handoffClaim.eventId);
    assert.equal(handoff.status, "PROCESSED");
    const conversationId = handoff.status === "PROCESSED" ? handoff.conversationId! : "";
    assert.equal(value.sales.processCalls, 1);
    let owner = (await value.database.query<{ mode: string; revision: number; reason: string | null }>(
      `SELECT owner_mode AS mode,revision,handoff_reason AS reason FROM whatsapp_conversation_ownership WHERE conversation_id=$1`, [conversationId])).rows[0];
    assert.deepEqual(owner, { mode: "WAITING_HUMAN", revision: 1, reason: "MANDATORY_HUMAN_HANDOFF" });
    const dashboard = new WhatsAppDashboardChannelService(value.core, connection.companyId, value.connectionId);
    assert.equal((await dashboard.conversation(conversationId,
      { companyId: connection.companyId, reference: "owner-test-operator", authenticated: true })).handoffReason,
    "MANDATORY_HUMAN_HANDOFF");

    const waitingClaim = (await value.persistence.claim([message("wamid.waiting", "Are you there?")]))[0]!;
    assert.equal((await value.core.process(waitingClaim.eventId)).status, "PROCESSED");
    assert.equal(value.sales.processCalls, 1);
    await assert.rejects(
      value.core.requestHumanTakeover({ conversationId, expectedRevision: 0,
        authenticatedActor: { reference: "owner-test-operator", authenticated: true }, reason: "Taking over" }),
      (error: unknown) => error instanceof WhatsAppChannelError && error.code === "STALE_OWNERSHIP_REVISION",
    );
    const human = await value.core.requestHumanTakeover({ conversationId, expectedRevision: 1,
      authenticatedActor: { reference: "owner-test-operator", authenticated: true }, reason: "Taking over" });
    assert.deepEqual(human, { mode: "HUMAN", revision: 2 });

    const beforeCalls = value.sales.processCalls;
    const beforeProvider = value.sales.providerCalls;
    const beforeOutbound = await scalar(value.database,
      "SELECT count(*)::int AS count FROM whatsapp_outbound_intents WHERE conversation_id=$1", [conversationId]);
    const humanClaim = (await value.persistence.claim([message("wamid.human", "Customer while human-owned")]))[0]!;
    const restartedCore = new WhatsAppProductionChannelCore(
      new WhatsAppChannelPersistence(value.database, { clock }), value.sales,
    );
    const gated = await restartedCore.process(humanClaim.eventId);
    assert.equal(gated.status, "PROCESSED");
    assert.equal(value.sales.processCalls - beforeCalls, 0);
    assert.equal(value.sales.providerCalls - beforeProvider, 0);
    assert.equal(await scalar(value.database,
      "SELECT count(*)::int AS count FROM whatsapp_outbound_intents WHERE conversation_id=$1", [conversationId]) - beforeOutbound, 0);

    const humanMessages = new CertifiedHumanPhoneReplyPersistence(value.database, value.persistence);
    await assert.rejects(humanMessages.record({ conversationId, externalMessageId: "wamid.phone-no-cert", text: "Human reply",
      occurredAt: clock(), coexistenceCertificationReference: "" }));
    assert.deepEqual(await humanMessages.record({ conversationId, externalMessageId: "wamid.phone-1", text: "Human reply",
      occurredAt: clock(), coexistenceCertificationReference: "future-real-certification" }), { stored: true });
    assert.equal(await scalar(value.database,
      "SELECT count(*)::int AS count FROM whatsapp_channel_messages WHERE conversation_id=$1 AND actor='HUMAN'", [conversationId]), 1);

    await assert.rejects(
      value.core.requestReturnToAi({ conversationId, expectedRevision: 1,
        authenticatedActor: { reference: "owner-test-operator", authenticated: true }, reason: "Review complete" }),
      (error: unknown) => error instanceof WhatsAppChannelError && error.code === "STALE_OWNERSHIP_REVISION",
    );
    assert.deepEqual(await value.core.requestReturnToAi({ conversationId, expectedRevision: 2,
      authenticatedActor: { reference: "owner-test-operator", authenticated: true }, reason: "Review complete" }),
      { mode: "AI", revision: 3 });
    const resumedClaim = (await value.persistence.claim([message("wamid.resumed", "Hello again")]))[0]!;
    await value.core.process(resumedClaim.eventId);
    assert.equal(value.sales.processCalls, beforeCalls + 1);
    owner = (await value.database.query<{ mode: string; revision: number; reason: string | null }>(
      `SELECT owner_mode AS mode,revision,handoff_reason AS reason FROM whatsapp_conversation_ownership WHERE conversation_id=$1`, [conversationId])).rows[0];
    assert.equal(owner?.mode, "AI");
    assert.equal(owner?.reason, null);
    assert.equal(await scalar(value.database,
      "SELECT count(*)::int AS count FROM whatsapp_ownership_audit_events WHERE conversation_id=$1", [conversationId]), 3);
  } finally { await value.database.close(); }
});

test("coexistence human phone echo confirms takeover, stops AI, persists audit, and explicit Return-to-AI resumes", async () => {
  const value = await fixture();
  try {
    const handoffClaim = (await value.persistence.claim([message("wamid.echo-handoff", "Please handoff")]))[0]!;
    const handoff = await value.core.process(handoffClaim.eventId);
    assert.equal(handoff.status, "PROCESSED");
    const conversationId = handoff.status === "PROCESSED" ? handoff.conversationId! : "";
    const callsBeforeEcho = value.sales.processCalls;
    const providersBeforeEcho = value.sales.providerCalls;
    const echoClaim = (await value.persistence.claim([humanEcho("wamid.phone-echo", "Human took over on phone")]))[0]!;
    assert.deepEqual(await value.core.process(echoClaim.eventId), {
      status: "PROCESSED", eventId: echoClaim.eventId,
      outcome: "HUMAN_PHONE_ECHO_TAKEOVER_CONFIRMED", conversationId,
    });
    assert.equal(value.sales.takeoverCalls, 1);
    assert.equal(value.sales.processCalls, callsBeforeEcho);
    assert.equal(value.sales.providerCalls, providersBeforeEcho);
    assert.deepEqual((await value.database.query<{ mode: string; revision: number }>(
      "SELECT owner_mode AS mode,revision FROM whatsapp_conversation_ownership WHERE conversation_id=$1", [conversationId])).rows[0],
    { mode: "HUMAN", revision: 2 });
    assert.equal(await scalar(value.database,
      "SELECT count(*)::int AS count FROM whatsapp_channel_messages WHERE conversation_id=$1 AND actor='HUMAN' AND direction='OUTBOUND'",
      [conversationId]), 1);
    const gated = (await value.persistence.claim([message("wamid.echo-human-owned", "Still human-owned")]))[0]!;
    await value.core.process(gated.eventId);
    assert.equal(value.sales.processCalls, callsBeforeEcho);
    assert.deepEqual(await value.core.requestReturnToAi({ conversationId, expectedRevision: 2,
      authenticatedActor: { reference: "owner-test-operator", authenticated: true }, reason: "Phone handling complete" }),
    { mode: "AI", revision: 3 });
    const resumed = (await value.persistence.claim([message("wamid.echo-resume", "Resume AI")]))[0]!;
    await value.core.process(resumed.eventId);
    assert.equal(value.sales.processCalls, callsBeforeEcho + 1);
  } finally { await value.database.close(); }
});

test("unexpected human phone echo while AI-owned closes the ownership wall without invoking Sales", async () => {
  const value = await fixture();
  try {
    const initial = (await value.persistence.claim([message("wamid.echo-initial", "Hello")]))[0]!;
    const created = await value.core.process(initial.eventId);
    const conversationId = created.status === "PROCESSED" ? created.conversationId! : "";
    const callsBefore = value.sales.processCalls;
    const echo = (await value.persistence.claim([humanEcho("wamid.echo-unexpected", "Human phone reply")]))[0]!;
    const result = await value.core.process(echo.eventId);
    assert.equal(result.status, "PROCESSED");
    assert.equal(result.status === "PROCESSED" ? result.outcome : "", "HUMAN_PHONE_ECHO_AI_STOPPED_REQUIRES_TAKEOVER");
    assert.equal(value.sales.processCalls, callsBefore);
    assert.deepEqual((await value.database.query<{ mode: string; revision: number }>(
      "SELECT owner_mode AS mode,revision FROM whatsapp_conversation_ownership WHERE conversation_id=$1", [conversationId])).rows[0],
    { mode: "WAITING_HUMAN", revision: 1 });
  } finally { await value.database.close(); }
});

test("transactional outbox sends once, fails closed on ambiguity, reconciles status, and reports honest diagnostics", async () => {
  const value = await fixture();
  try {
    const first = (await value.persistence.claim([message("wamid.outbox-1", "First")]))[0]!;
    await value.core.process(first.eventId);
    let sends = 0;
    const client = new InjectedWhatsAppCloudApiClient({ graphApiVersion: "v99.0", phoneNumberId: connection.phoneNumberId,
      accessToken: "synthetic-access-token-123456", transport: async () => { sends++;
        return { ok: true, status: 200, async json() { return { messages: [{ id: "wamid.meta-out-1" }] }; } }; } });
    const disabledWorker = new WhatsAppOutboxWorker(value.database, value.persistence, client, "worker-disabled", value.connectionId);
    assert.deepEqual(await disabledWorker.runOnce(), { status: "OUTBOUND_DISABLED" });
    assert.equal(sends, 0);
    assert.equal(await scalar(value.database,
      "SELECT count(*)::int AS count FROM whatsapp_outbound_intents WHERE status='PENDING'"), 1);
    const worker = new WhatsAppOutboxWorker(value.database, value.persistence, client, "worker-one", value.connectionId, () => true, undefined, recipient => recipient === "6591234567");
    assert.deepEqual(await worker.runOnce(), { intentId: (await value.database.query<{ id: string }>(
      "SELECT id FROM whatsapp_outbound_intents WHERE meta_message_id='wamid.meta-out-1'" )).rows[0]?.id,
      status: "SENT", metaMessageId: "wamid.meta-out-1" });
    assert.equal(sends, 1);
    assert.deepEqual(await worker.runOnce(), { status: "IDLE" });

    const delivery = (await value.persistence.claim([status("wamid.meta-out-1", "delivered")]))[0]!;
    assert.equal((await value.core.process(delivery.eventId)).status, "PROCESSED");
    assert.equal(await scalar(value.database, "SELECT count(*)::int AS count FROM whatsapp_delivery_status_events"), 1);

    const second = (await value.persistence.claim([message("wamid.outbox-2", "Second")]))[0]!;
    await value.core.process(second.eventId);
    const ambiguousClient = new InjectedWhatsAppCloudApiClient({ graphApiVersion: "v99.0", phoneNumberId: connection.phoneNumberId,
      accessToken: "synthetic-access-token-123456", transport: async () => { const error = new Error("connection lost");
        error.name = "AbortError"; throw error; } });
    const ambiguousWorker = new WhatsAppOutboxWorker(value.database, value.persistence, ambiguousClient, "worker-two", value.connectionId, () => true, undefined, recipient => recipient === "6591234567");
    const ambiguous = await ambiguousWorker.runOnce();
    assert.equal(ambiguous.status, "AMBIGUOUS");
    assert.deepEqual(await ambiguousWorker.runOnce(), { status: "IDLE" });
    assert.equal(await scalar(value.database,
      "SELECT count(*)::int AS count FROM whatsapp_outbound_intents WHERE status='AMBIGUOUS'"), 1);

    await value.database.query("UPDATE whatsapp_channel_connections SET state='COEXISTENCE_UNVERIFIED',coexistence_evidence_at=NULL WHERE id=$1", [value.connectionId]);
    const diagnostics = await new WhatsAppChannelDiagnosticsService(value.database).read(value.connectionId);
    assert.equal(diagnostics.channelState, "COEXISTENCE_UNVERIFIED");
    assert.equal(diagnostics.coexistenceState, "COEXISTENCE_UNVERIFIED");
    assert.ok(diagnostics.configurationGaps.includes("coexistence_real_evidence"));
    assert.equal(diagnostics.outbox.ambiguous, 1);
    assert.doesNotMatch(JSON.stringify(diagnostics), /synthetic-access-token|secret-store-reference/);
    const unconfigured = await new WhatsAppChannelDiagnosticsService(value.database).read(null, ["WHATSAPP_ACCESS_TOKEN"]);
    assert.equal(unconfigured.channelState, "CONFIGURATION_REQUIRED");
    assert.equal(unconfigured.coexistenceState, "NOT_CONFIGURED");
  } finally { await value.database.close(); }
});

// Student item 5: the recipient check used to run only with a reply policy. Now it always runs (Owner level).
test("without a reply policy the outbox still checks the recipient: an out-of-scope recipient is never sent", async () => {
  const value = await fixture();
  try {
    const first = (await value.persistence.claim([message("wamid.scope-1", "Scope")]))[0]!;
    await value.core.process(first.eventId);
    let sends = 0;
    const client = new InjectedWhatsAppCloudApiClient({ graphApiVersion: "v99.0", phoneNumberId: connection.phoneNumberId,
      accessToken: "synthetic-access-token-123456", transport: async () => { sends++;
        return { ok: true, status: 200, async json() { return { messages: [{ id: "wamid.meta-scope-1" }] }; } }; } });
    const unscoped = new WhatsAppOutboxWorker(value.database, value.persistence, client, "worker-unscoped", value.connectionId, () => true);
    const blocked = await unscoped.runOnce();
    assert.equal(blocked.status, "CANCELLED_OWNER");
    assert.equal(sends, 0);
    const second = (await value.persistence.claim([message("wamid.scope-2", "Scope again")]))[0]!;
    await value.core.process(second.eventId);
    const otherRecipient = new WhatsAppOutboxWorker(value.database, value.persistence, client, "worker-other", value.connectionId, () => true, undefined,
      recipient => recipient === "6599999999");
    assert.equal((await otherRecipient.runOnce()).status, "CANCELLED_OWNER");
    assert.equal(sends, 0);
    assert.equal(await scalar(value.database,
      "SELECT count(*)::int AS count FROM whatsapp_outbound_intents WHERE status='CANCELLED_OWNER'"), 2);
    assert.equal(await scalar(value.database,
      "SELECT count(*)::int AS count FROM whatsapp_outbound_intents WHERE status='SENT'"), 0);
  } finally { await value.database.close(); }
});

test("abandoned in-flight dispatches become ambiguous after restart and are never blindly retried", async () => {
  const value = await fixture();
  try {
    const event = (await value.persistence.claim([message("wamid.abandoned", "Reply")]))[0]!;
    await value.core.process(event.eventId);
    const intent = (await value.database.query<{ id: string }>(
      "SELECT id FROM whatsapp_outbound_intents WHERE status='PENDING'",
    )).rows[0];
    assert.ok(intent);
    await value.database.query(
      `UPDATE whatsapp_outbound_intents SET status='IN_FLIGHT',attempt_count=1,
        claimed_by='crashed-worker',claimed_at='2026-10-02T03:00:00Z' WHERE id=$1`,
      [intent.id],
    );
    await value.database.query(
      `INSERT INTO whatsapp_outbound_dispatches (
        id,outbound_intent_id,attempt_number,status,started_at
      ) VALUES ($1,$2,1,'STARTED','2026-10-02T03:00:00Z')`,
      [randomUUID(), intent.id],
    );
    assert.equal(await value.persistence.markAbandonedDispatchesAmbiguous("2026-10-02T03:30:00Z"), 1);
    let transportCalls = 0;
    const client = new InjectedWhatsAppCloudApiClient({ graphApiVersion: "v99.0", phoneNumberId: connection.phoneNumberId,
      accessToken: "synthetic-access-token-123456", transport: async () => { transportCalls++; throw new Error("must not send"); } });
    const disabledWorker = new WhatsAppOutboxWorker(value.database, value.persistence, client, "restart-disabled", value.connectionId);
    assert.deepEqual(await disabledWorker.runOnce(), { status: "OUTBOUND_DISABLED" });
    const worker = new WhatsAppOutboxWorker(value.database, value.persistence, client, "restart-worker", value.connectionId, () => true, undefined, recipient => recipient === "6591234567");
    assert.deepEqual(await worker.runOnce(), { status: "IDLE" });
    assert.equal(transportCalls, 0);
    assert.equal(await scalar(value.database,
      "SELECT count(*)::int AS count FROM whatsapp_outbound_intents WHERE status='AMBIGUOUS'"), 1);
  } finally { await value.database.close(); }
});

test("unknown phone and unknown status fail closed into durable dead-letter state", async () => {
  const value = await fixture();
  try {
    const unknownPhone = (await value.persistence.claim([message("wamid.unknown-phone", "Hello", "99999")]))[0]!;
    assert.deepEqual(await value.core.process(unknownPhone.eventId), {
      status: "DEAD_LETTER", eventId: unknownPhone.eventId, errorCode: "UNKNOWN_PHONE_NUMBER_ID",
    });
    const unknownStatus = (await value.persistence.claim([status("wamid.unknown-outbound", "read")]))[0]!;
    assert.deepEqual(await value.core.process(unknownStatus.eventId), {
      status: "DEAD_LETTER", eventId: unknownStatus.eventId, errorCode: "UNKNOWN_META_MESSAGE_ID",
    });
  } finally { await value.database.close(); }
});

test("HUMAN ownership and zero-call gate survive a persistent database restart", async () => {
  await mkdir(resolve("dist"), { recursive: true });
  const root = await mkdtemp(join(resolve("dist"), "student-whatsapp-restart-"));
  try {
    const databasePath = join(root, "db"), statePath = join(root, "state.json"), payloadPath = join(root, "payload.json");
    await writeFile(payloadPath, JSON.stringify({ databasePath, statePath }), "utf8");
    const created = await execFileAsync(process.execPath,
      ["--import", "tsx", persistentRestartChild, "create", payloadPath], { windowsHide: true });
    assert.deepEqual(JSON.parse(created.stdout), { status: "PASS", mode: "create" });
    const reopened = await execFileAsync(process.execPath,
      ["--import", "tsx", persistentRestartChild, "reopen", payloadPath], { windowsHide: true });
    assert.deepEqual(JSON.parse(reopened.stdout), { status: "PASS", mode: "reopen" });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
