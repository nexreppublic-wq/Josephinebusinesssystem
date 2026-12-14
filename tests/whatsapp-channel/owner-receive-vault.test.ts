import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import { join } from "node:path";
import test from "node:test";

import { OwnerChannelVault } from "../../integrations/whatsapp-cloud/owner-channel-vault.js";
import { OwnerReceiveOnlyWhatsAppManager } from "../../integrations/whatsapp-cloud/owner-receive-manager.js";
import { WhatsAppChannelPersistence } from "../../integrations/whatsapp-cloud/persistence.js";
import { ProductionCrmReadService } from "../../core/crm/production-crm-read.service.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";

const origin = "https://owner-green.example.test";
const secrets = {
  metaAppSecret: "synthetic-meta-app-secret-123456",
  accessToken: "synthetic-access-token-123456789",
  webhookVerifyToken: "synthetic-webhook-verify-token-123456",
};

function input(connectionId = randomUUID()) {
  return { connectionId, metaAppId: "10001", businessAccountId: "20001", wabaId: "30001",
    phoneNumberId: "40001", graphApiVersion: "v99.0", webhookPublicUrl: `${origin}/webhooks/whatsapp`, ...secrets };
}

test("dedicated Owner channel vault encrypts secrets, remains OFF, and rejects wrong key", async () => {
  const root = await mkdtemp(join(process.cwd(), ".p2-owner-channel-vault-"));
  try {
    const key = join(root, "private", "channel.key");
    const record = join(root, "private", "channel.json");
    const vault = new OwnerChannelVault(key, record, origin, () => new Date("2026-10-26T00:00:00.000Z"));
    const status = await vault.save(input());
    assert.equal(status.configured, true);
    assert.equal(status.state, "OFF");
    assert.equal(status.secretValuesReturned, false);
    const persisted = await readFile(record, "utf8");
    for (const value of Object.values(secrets)) assert.equal(persisted.includes(value), false);
    const loaded = await vault.configuration();
    assert.equal(loaded.config.metaAppSecret, secrets.metaAppSecret);
    assert.equal(loaded.state, "OFF");
    await assert.rejects(new OwnerChannelVault(join(root, "private", "missing.key"), record, origin).configuration(),
      /OWNER_CHANNEL_VAULT_INTEGRITY_FAILED/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("access-token-only rotation preserves every public binding and other secret while remaining OFF", async () => {
  const root = await mkdtemp(join(process.cwd(), ".p13-owner-channel-token-rotation-"));
  try {
    const record = join(root, "private", "channel.json");
    const vault = new OwnerChannelVault(join(root, "private", "channel.key"), record, origin,
      () => new Date("2026-10-26T06:00:00.000Z"));
    const original = input();
    await vault.save(original);
    const before = await vault.configuration();
    const nextToken = "synthetic-rotated-access-token-987654321";
    const status = await vault.rotateAccessToken({ accessToken: nextToken });
    assert.equal(status.state, "OFF");
    assert.deepEqual(status.publicIdentifiers, (await vault.status()).publicIdentifiers);
    const after = await vault.configuration();
    assert.deepEqual({ ...after.config, accessToken: before.config.accessToken }, before.config);
    assert.equal(after.connectionId, before.connectionId);
    assert.equal(after.config.accessToken, nextToken);
    const persisted = await readFile(record, "utf8");
    assert.equal(persisted.includes(original.accessToken), false);
    assert.equal(persisted.includes(nextToken), false);
    await assert.rejects(vault.rotateAccessToken({ accessToken: nextToken }), /OWNER_CHANNEL_ACCESS_TOKEN_UNCHANGED/);
    await vault.setState("RECEIVE_ONLY");
    await assert.rejects(vault.rotateAccessToken({ accessToken: "synthetic-third-access-token-123456789" }),
      /OWNER_CHANNEL_TOKEN_ROTATION_REQUIRES_OFF/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Owner channel validates binding, persists receive-only inbound, and limits controlled Human send/resume to one exact recipient", async () => {
  const root = await mkdtemp(join(process.cwd(), ".p2-owner-receive-only-"));
  const database = await createTestDatabase();
  const companyId = randomUUID();
  let manager: OwnerReceiveOnlyWhatsAppManager | undefined;
  try {
    await activateSyntheticPortableCompanyBrain(database, companyId);
    const connectionId = randomUUID();
    const config = input(connectionId);
    const persistence = new WhatsAppChannelPersistence(database);
    await persistence.configure({ id: connectionId, companyId, metaAppId: config.metaAppId,
      businessAccountId: config.businessAccountId, wabaId: config.wabaId, phoneNumberId: config.phoneNumberId,
      webhookPublicUrl: config.webhookPublicUrl, credentialReference: "owner-channel-vault" });
    await database.query(`UPDATE whatsapp_channel_connections SET state='CONNECTED',transport_mode='PURE_CLOUD',
      cloud_api_confirmed_at=CURRENT_TIMESTAMP,cloud_api_confirmation_reference='SYNTHETIC_OFFLINE_TEST' WHERE id=$1`, [connectionId]);
    const vault = new OwnerChannelVault(join(root, "channel.key"), join(root, "channel.json"), origin);
    await vault.save(config);
    manager = new OwnerReceiveOnlyWhatsAppManager(database, vault);
    await manager.enableReceiveOnly();
    await assert.rejects(manager.saveCredentials(config), /OWNER_CHANNEL_ACTIVE_CONFIGURATION_IMMUTABLE/);
    const challengeRequest = Readable.from([]) as unknown as IncomingMessage;
    Object.assign(challengeRequest, { method: "GET",
      url: `/webhooks/whatsapp?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(secrets.webhookVerifyToken)}&hub.challenge=SYNTHETIC_CHALLENGE`,
      headers: {} });
    let challengeStatus = 0; let challengeBody = "";
    const challengeResponse: any = { headersSent: false,
      writeHead(value: number) { challengeStatus = value; this.headersSent = true; return this; },
      end(value?: unknown) { if (value !== undefined) challengeBody += String(value); }, destroy() {} };
    await manager.handleWebhook(challengeRequest, challengeResponse as ServerResponse);
    assert.equal(challengeStatus, 200);
    assert.equal(challengeBody, "SYNTHETIC_CHALLENGE");
    const payload = { object: "whatsapp_business_account", entry: [{ id: config.wabaId, changes: [{ field: "messages", value: {
      messaging_product: "whatsapp", metadata: { display_phone_number: "+65 6000 0000", phone_number_id: config.phoneNumberId },
      contacts: [{ wa_id: "6591234567", profile: { name: "Synthetic Customer" } }],
      messages: [{ from: "6591234567", id: "wamid.owner-receive-1", timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: "Synthetic inbound" } }],
    } }] }] };
    const body = Buffer.from(JSON.stringify(payload));
    const signature = `sha256=${createHmac("sha256", secrets.metaAppSecret).update(body).digest("hex")}`;
    const call = async (callBody = body, callSignature = signature): Promise<{ status: number; value: unknown }> => {
      const req = Readable.from([callBody]) as unknown as IncomingMessage;
      Object.assign(req, { url: "/webhooks/whatsapp", method: "POST",
        headers: { "content-type": "application/json", "x-hub-signature-256": callSignature } });
      let status = 0; let output = "";
      const response: any = { headersSent: false, writeHead(value: number) { status = value; this.headersSent = true; return this; },
        end(value?: unknown) { if (value !== undefined) output += String(value); }, destroy() {} };
      const res = response as ServerResponse;
      await manager!.handleWebhook(req, res);
      let value: unknown = output;
      try { value = JSON.parse(output); } catch { /* fixed plain-text rejection */ }
      return { status, value };
    };
    assert.equal((await call(body, "sha256=" + "0".repeat(64))).status, 401);
    const wrongScopeBody = Buffer.from(JSON.stringify({ ...payload, entry: [{ ...(payload.entry[0] as object), id: "99999" }] }));
    const wrongScopeSignature = `sha256=${createHmac("sha256", secrets.metaAppSecret).update(wrongScopeBody).digest("hex")}`;
    assert.equal((await call(wrongScopeBody, wrongScopeSignature)).status, 403);
    assert.deepEqual(await call(), { status: 200, value: { accepted: 1, replayed: 0 } });
    assert.deepEqual(await call(), { status: 200, value: { accepted: 0, replayed: 1 } });
    const counts = (await database.query<{ contacts: number; conversations: number; messages: number; outbound: number; turns: number }>(`
      SELECT (SELECT count(*)::int FROM whatsapp_contacts) contacts,
      (SELECT count(*)::int FROM whatsapp_conversations) conversations,
      (SELECT count(*)::int FROM whatsapp_channel_messages WHERE direction='INBOUND') messages,
      (SELECT count(*)::int FROM whatsapp_outbound_intents) outbound,
      (SELECT count(*)::int FROM whatsapp_sales_channel_turns) turns`)).rows[0]!;
    assert.deepEqual(counts, { contacts: 1, conversations: 1, messages: 1, outbound: 0, turns: 0 });
    const channel = manager.channel()!;
    const actor = { authenticated: true as const, reference: "synthetic-owner", companyId };
    const conversation = (await channel.inbox(actor))[0]!;
    const crm = new ProductionCrmReadService(database, companyId, connectionId);
    const crmList = await crm.list();
    assert.equal(crmList.length, 1);
    assert.equal(crmList[0]!.source, "WHATSAPP_CLOUD");
    assert.equal((crmList[0] as { replyMode?: string }).replyMode, "OFF");
    const crmDetail = await crm.detail(conversation.id);
    assert.equal(crmDetail?.messages.length, 1);
    assert.equal(crmDetail?.messages[0]?.direction, "INBOUND");
    const takeover = await channel.takeover(conversation.id, conversation.revision, actor);
    assert.equal(takeover.mode, "HUMAN");
    await assert.rejects(channel.send(conversation.id, { expectedRevision: takeover.revision,
      idempotencyKey: randomUUID(), text: "must not send" }, actor),
    (error: unknown) => Boolean(error && typeof error === "object" && "code" in error && error.code === "OUTBOUND_DISABLED"));
    await assert.rejects(channel.resume(conversation.id, takeover.revision, "synthetic resume", actor),
      (error: unknown) => Boolean(error && typeof error === "object" && "code" in error && error.code === "RECEIVE_ONLY_AI_DISABLED"));
    await manager.stop();
    manager = new OwnerReceiveOnlyWhatsAppManager(database, vault);
    await manager.initialize();
    assert.ok(manager.channel(), "encrypted receive-only state should survive process restart");
    await manager.disable();
    assert.equal((await vault.status()).state, "OFF");

    let sends = 0;
    manager = new OwnerReceiveOnlyWhatsAppManager(database, vault, async (_url, init) => {
      sends += 1;
      assert.match(String(init.body), /6591234567/);
      return { ok: true, status: 200, json: async () => ({ messages: [{ id: "wamid.synthetic-owner-human-1" }] }) };
    });
    await manager.enableControlledHuman("6591234567");
    assert.equal((await vault.status()).state, "CONTROLLED_HUMAN");
    assert.equal((await vault.status()).controlledRecipientConfigured, true);
    assert.equal((await readFile(join(root, "channel.json"), "utf8")).includes("6591234567"), false);
    assert.equal((await vault.configuration()).allowedRecipientWaId, "6591234567");
    const controlledChannel = manager.channel()!;
    const controlledDetail = await controlledChannel.conversation(conversation.id, actor);
    assert.equal(controlledDetail.receiveOnly, false);
    assert.equal(controlledDetail.controlledHuman, true);
    const send = { expectedRevision: takeover.revision, idempotencyKey: randomUUID(), text: "Synthetic Human reply" };
    const firstSend = await controlledChannel.send(conversation.id, send, actor);
    assert.equal(firstSend.replayed, false);
    assert.equal((await controlledChannel.send(conversation.id, send, actor)).replayed, true);
    for (let count = 0; count < 40 && sends === 0; count += 1) await delay(50);
    assert.equal(sends, 1);
    await delay(1100);
    assert.equal(sends, 1, "controlled Human send must not retry automatically");
    assert.equal((await database.query<{ status: string }>(
      "SELECT status FROM whatsapp_outbound_intents WHERE id=$1", [firstSend.intentId])).rows[0]?.status, "SENT");

    const wrongPayload = { ...payload, entry: [{ ...payload.entry[0], changes: [{ field: "messages", value: {
      ...payload.entry[0]!.changes[0]!.value,
      contacts: [{ wa_id: "6599999999", profile: { name: "Other Synthetic Customer" } }],
      messages: [{ from: "6599999999", id: "wamid.owner-receive-other", timestamp: String(Math.floor(Date.now() / 1000)),
        type: "text", text: { body: "Other synthetic inbound" } }],
    } }] }] };
    const wrongBody = Buffer.from(JSON.stringify(wrongPayload));
    const wrongSignature = `sha256=${createHmac("sha256", secrets.metaAppSecret).update(wrongBody).digest("hex")}`;
    assert.deepEqual(await call(wrongBody, wrongSignature), { status: 200, value: { accepted: 1, replayed: 0 } });
    const other = (await controlledChannel.inbox(actor)).find(row => row.externalContactId === "6599999999")!;
    const otherTakeover = await controlledChannel.takeover(other.id, other.revision, actor);
    await assert.rejects(controlledChannel.send(other.id, { expectedRevision: otherTakeover.revision,
      idempotencyKey: randomUUID(), text: "must remain blocked" }, actor),
    (error: unknown) => Boolean(error && typeof error === "object" && "code" in error && error.code === "RECIPIENT_NOT_ALLOWED"));
    assert.equal(sends, 1);

    const resumed = await controlledChannel.resume(conversation.id, takeover.revision, "Synthetic owner resume", actor);
    assert.deepEqual(resumed, { mode: "AI", revision: takeover.revision + 1 });
    const afterResumePayload = { ...payload, entry: [{ ...payload.entry[0], changes: [{ field: "messages", value: {
      ...payload.entry[0]!.changes[0]!.value,
      messages: [{ from: "6591234567", id: "wamid.owner-receive-after-resume", timestamp: String(Math.floor(Date.now() / 1000)),
        type: "text", text: { body: "Inbound after controlled resume" } }],
    } }] }] };
    const afterResumeBody = Buffer.from(JSON.stringify(afterResumePayload));
    const afterResumeSignature = `sha256=${createHmac("sha256", secrets.metaAppSecret).update(afterResumeBody).digest("hex")}`;
    assert.deepEqual(await call(afterResumeBody, afterResumeSignature), { status: 200, value: { accepted: 1, replayed: 0 } });
    assert.equal(sends, 1, "Resume must not enable automatic outbound replies");
    const afterResumeCounts = (await database.query<{ outbound: number; turns: number; resumeAudit: number; humanSendAudit: number }>(`
      SELECT (SELECT count(*)::int FROM whatsapp_outbound_intents) outbound,
      (SELECT count(*)::int FROM whatsapp_sales_channel_turns) turns,
      (SELECT count(*)::int FROM whatsapp_ownership_audit_events WHERE from_owner_mode='HUMAN' AND to_owner_mode='AI') "resumeAudit",
      (SELECT count(*)::int FROM whatsapp_channel_messages WHERE direction='OUTBOUND' AND actor='HUMAN'
        AND certification_reference LIKE 'DASHBOARD_OPERATOR:%') "humanSendAudit"`)).rows[0]!;
    assert.deepEqual(afterResumeCounts, { outbound: 1, turns: 0, resumeAudit: 1, humanSendAudit: 1 });
    await manager.stop();
    manager = new OwnerReceiveOnlyWhatsAppManager(database, vault, async () => {
      throw new Error("RESTART_MUST_NOT_SEND_WITHOUT_A_NEW_HUMAN_INTENT");
    });
    await manager.initialize();
    assert.equal((await manager.channel()!.conversation(conversation.id, actor)).controlledHuman, true);
    await manager.disable();
    assert.equal((await vault.status()).state, "OFF");
    assert.equal((await vault.status()).controlledRecipientConfigured, false);
  } finally {
    await manager?.stop().catch(() => undefined);
    await database.close(); await rm(root, { recursive: true, force: true });
  }
});

test("receive-only enable fails closed for cross-workspace or mismatched binding", async () => {
  const root = await mkdtemp(join(process.cwd(), ".p2-owner-receive-reject-"));
  const database = await createTestDatabase();
  try {
    const companyId = randomUUID();
    await activateSyntheticPortableCompanyBrain(database, companyId);
    const connectionId = randomUUID();
    const value = input(connectionId);
    const persistence = new WhatsAppChannelPersistence(database);
    await persistence.configure({ id: connectionId, companyId: randomUUID(), metaAppId: value.metaAppId,
      businessAccountId: value.businessAccountId, wabaId: value.wabaId, phoneNumberId: value.phoneNumberId,
      webhookPublicUrl: value.webhookPublicUrl });
    await database.query(`UPDATE whatsapp_channel_connections SET state='CONNECTED',transport_mode='PURE_CLOUD',
      cloud_api_confirmed_at=CURRENT_TIMESTAMP,cloud_api_confirmation_reference='SYNTHETIC_OFFLINE_TEST' WHERE id=$1`, [connectionId]);
    const vault = new OwnerChannelVault(join(root, "channel.key"), join(root, "channel.json"), origin);
    await vault.save(value);
    const manager = new OwnerReceiveOnlyWhatsAppManager(database, vault);
    await assert.rejects(manager.enableReceiveOnly(), /OWNER_CHANNEL_BRAIN_BINDING_MISMATCH/);
    assert.equal((await vault.status()).state, "OFF");
  } finally { await database.close(); await rm(root, { recursive: true, force: true }); }
});
