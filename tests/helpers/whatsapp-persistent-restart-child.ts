import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

import type { SalesProductionChannelPort } from "../../integrations/sales-consultant/production-channel-port.js";
import { WhatsAppProductionChannelCore } from "../../integrations/whatsapp-cloud/channel-core.js";
import { WhatsAppChannelPersistence } from "../../integrations/whatsapp-cloud/persistence.js";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import { applyDevelopmentMigrations } from "../../database/dev/migration-runner.js";

const mode = process.argv[2];
const payloadPath = process.argv[3];
if (!mode || !payloadPath) throw new Error("WHATSAPP_RESTART_ARGUMENTS_REQUIRED");
const payload = JSON.parse(await readFile(payloadPath, "utf8")) as { databasePath: string; statePath: string };
if (!payload.databasePath || !payload.statePath) throw new Error("WHATSAPP_RESTART_PATHS_REQUIRED");

const now = "2026-10-02T03:04:05.000Z";
const connection = { companyId: "synthetic-company", metaAppId: "10001", businessAccountId: "20001", wabaId: "30001",
  phoneNumberId: "40001", displayPhoneNumber: "+65 6000 0000", webhookPublicUrl: "https://student.example.test/webhooks/whatsapp",
  credentialReference: "synthetic-secret-store-reference" };

class FakeSalesPort implements SalesProductionChannelPort {
  processCalls = 0;
  providerCalls = 0;
  async processInboundCustomerMessage(input: Parameters<SalesProductionChannelPort["processInboundCustomerMessage"]>[0]) {
    this.processCalls++;
    if (input.text === "handoff") return { outcome: "HANDOFF_REQUESTED" as const, providerCallCount: 1,
      groundedOutboundReply: null, handoff: { reason: "BRAIN_INFO_MISSING" } };
    this.providerCalls++;
    return { outcome: "OUTBOUND_REPLY" as const, providerCallCount: 1,
      groundedOutboundReply: { text: "Synthetic grounded reply" }, handoff: null };
  }
  async inspectCurrentOwnership() { return null; }
  async requestHumanTakeover() { return { authorized: true, reasonCode: null }; }
  async requestReturnToAi() { return { authorized: true, reasonCode: null }; }
}

function message(id: string, text: string) {
  return { schemaVersion: "1.0.0" as const, kind: "MESSAGE" as const,
    account: { phoneNumberId: connection.phoneNumberId, wabaId: connection.wabaId, displayPhoneNumber: connection.displayPhoneNumber },
    customer: { waId: "6591234567", displayName: "Synthetic Customer" }, externalEventId: id, occurredAt: now,
    dedupeKey: `message:${id}`, payloadSha256: "a".repeat(64),
    message: { type: "text" as const, supported: true, text, contextExternalMessageId: null } };
}

const database = await PGliteDatabase.persistent(payload.databasePath);
try {
  if (mode === "create") {
    await applyDevelopmentMigrations(database);
    const persistence = new WhatsAppChannelPersistence(database, { clock: () => now });
    await persistence.configure({ id: randomUUID(), ...connection });
    const core = new WhatsAppProductionChannelCore(persistence, new FakeSalesPort());
    const event = (await persistence.claim([message("wamid.restart-handoff", "handoff")]))[0]!;
    const processed = await core.process(event.eventId);
    const conversationId = processed.status === "PROCESSED" ? processed.conversationId! : "";
    assert.ok(conversationId);
    await core.requestHumanTakeover({ conversationId, expectedRevision: 1,
      authenticatedActor: { reference: "owner-test-operator", authenticated: true }, reason: "Persistent takeover" });
    await writeFile(payload.statePath, JSON.stringify({ conversationId }), "utf8");
  } else if (mode === "reopen") {
    const { conversationId } = JSON.parse(await readFile(payload.statePath, "utf8")) as { conversationId: string };
    const persistence = new WhatsAppChannelPersistence(database, { clock: () => now });
    const sales = new FakeSalesPort();
    const core = new WhatsAppProductionChannelCore(persistence, sales);
    const event = (await persistence.claim([message("wamid.after-restart", "Still there?")]))[0]!;
    await core.process(event.eventId);
    assert.equal(sales.processCalls, 0);
    assert.equal(sales.providerCalls, 0);
    assert.equal((await database.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM whatsapp_outbound_intents WHERE conversation_id=$1", [conversationId])).rows[0]!.count, 0);
    assert.deepEqual((await database.query<{ mode: string; revision: number }>(
      "SELECT owner_mode AS mode,revision FROM whatsapp_conversation_ownership WHERE conversation_id=$1", [conversationId])).rows[0],
      { mode: "HUMAN", revision: 2 });
  } else {
    throw new Error("WHATSAPP_RESTART_MODE_INVALID");
  }
} finally {
  await database.close();
}

process.stdout.write(JSON.stringify({ status: "PASS", mode }));
