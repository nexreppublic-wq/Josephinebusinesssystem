import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

import type { SalesProductionChannelPort } from "../../integrations/sales-consultant/production-channel-port.js";
import { OwnerAiDailyBudgetLedger } from "../../integrations/whatsapp-cloud/owner-ai-daily-budget.js";
import { OwnerChannelVault } from "../../integrations/whatsapp-cloud/owner-channel-vault.js";
import { OwnerReceiveOnlyWhatsAppManager } from "../../integrations/whatsapp-cloud/owner-receive-manager.js";
import { WhatsAppChannelPersistence } from "../../integrations/whatsapp-cloud/persistence.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";

// Synthetic only: fake Sales port, fake WhatsApp transport, local PGlite.
const origin = "https://owner-budget-human.example.test";
const allowedRecipient = "6591234567";
const otherRecipient = "6599999999";
const secrets = {
  metaAppSecret: "synthetic-budget-meta-secret-123456",
  accessToken: "synthetic-budget-access-token-123456",
  webhookVerifyToken: "synthetic-budget-verify-token-123456",
};

function configuration(connectionId: string) {
  return { connectionId, metaAppId: "10001", businessAccountId: "20001", wabaId: "30001",
    phoneNumberId: "40001", graphApiVersion: "v99.0", webhookPublicUrl: `${origin}/webhooks/whatsapp`, ...secrets };
}

async function waitUntil(predicate: () => boolean | Promise<boolean>, code: string) {
  for (let count = 0; count < 150; count += 1) {
    if (await predicate()) return;
    await delay(20);
  }
  throw new Error(code);
}

function response() {
  let status = 0; let output = "";
  const value: any = { headersSent: false,
    writeHead(next: number) { status = next; this.headersSent = true; return this; },
    end(chunk?: unknown) { if (chunk !== undefined) output += String(chunk); }, destroy() {} };
  return { value: value as ServerResponse, result: () => ({ status, output }) };
}

async function webhook(manager: OwnerReceiveOnlyWhatsAppManager, config: ReturnType<typeof configuration>,
  recipient: string, externalId: string, text = "Synthetic grounded product question") {
  const body = Buffer.from(JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: config.wabaId,
    changes: [{ field: "messages", value: { messaging_product: "whatsapp",
      metadata: { display_phone_number: "+65 6000 0000", phone_number_id: config.phoneNumberId },
      contacts: [{ wa_id: recipient, profile: { name: "Synthetic Customer" } }],
      messages: [{ from: recipient, id: externalId, timestamp: String(Math.floor(Date.now() / 1000)),
        type: "text", text: { body: text } }] } }] }] }));
  const signature = `sha256=${createHmac("sha256", secrets.metaAppSecret).update(body).digest("hex")}`;
  const request = Readable.from([body]) as unknown as IncomingMessage;
  Object.assign(request, { method: "POST", url: "/webhooks/whatsapp",
    headers: { "content-type": "application/json", "x-hub-signature-256": signature } });
  const target = response();
  await manager.handleWebhook(request, target.value);
  assert.equal(target.result().status, 200);
}

test("AI budget STOPPED: Owner Human send still works with the same recipient check; AI stays stopped", async () => {
  const root = await mkdtemp(join(process.cwd(), ".owner-budget-human-"));
  const database = await createTestDatabase();
  const companyId = randomUUID();
  await activateSyntheticPortableCompanyBrain(database, companyId);
  const connectionId = randomUUID();
  const config = configuration(connectionId);
  await new WhatsAppChannelPersistence(database).configure({ id: connectionId, companyId, metaAppId: config.metaAppId,
    businessAccountId: config.businessAccountId, wabaId: config.wabaId, phoneNumberId: config.phoneNumberId,
    webhookPublicUrl: config.webhookPublicUrl, credentialReference: "synthetic-owner-budget-vault" });
  await database.query(`UPDATE whatsapp_channel_connections SET state='CONNECTED',transport_mode='PURE_CLOUD',
    cloud_api_confirmed_at=CURRENT_TIMESTAMP,cloud_api_confirmation_reference='SYNTHETIC_OFFLINE_TEST' WHERE id=$1`, [connectionId]);
  const vault = new OwnerChannelVault(join(root, "channel.key"), join(root, "channel.json"), origin);
  await vault.save(config);
  const ledger = new OwnerAiDailyBudgetLedger(join(root, "budget.json"));

  let providerCalls = 0;
  const sent: { to: string; text: string }[] = [];
  const sales: SalesProductionChannelPort = {
    async processInboundCustomerMessage(input) {
      providerCalls += 1;
      const pay = /pay/i.test(input.text ?? "");
      return { outcome: "OUTBOUND_REPLY", providerCallCount: 1, handoff: null,
        groundedOutboundReply: { text: pay ? "Synthetic answer: RM 10 payment details need review."
          : "Synthetic grounded answer without commercial commitment." } };
    },
    async inspectCurrentOwnership() { return null; },
    async requestHumanTakeover() { return { authorized: true, reasonCode: null }; },
    async requestReturnToAi() { return { authorized: true, reasonCode: null }; },
  };
  const environment = { AI_PROVIDER_API_KEY: "synthetic-openai-vault-value-not-real" } as NodeJS.ProcessEnv;
  const actor = { authenticated: true as const, reference: "synthetic-owner", companyId };
  const conversationOf = async (waId: string) => (await database.query<{ id: string; revision: number }>(
    `SELECT c.id,o.revision FROM whatsapp_conversations c JOIN whatsapp_contacts ct ON ct.id=c.contact_id
     JOIN whatsapp_conversation_ownership o ON o.conversation_id=c.id WHERE c.connection_id=$1 AND ct.wa_id=$2`,
    [connectionId, waId])).rows[0]!;
  const intentStatus = async (id: string) => (await database.query<{ status: string }>(
    "SELECT status FROM whatsapp_outbound_intents WHERE id=$1", [id])).rows[0]?.status;

  let manager: OwnerReceiveOnlyWhatsAppManager | undefined;
  try {
    manager = new OwnerReceiveOnlyWhatsAppManager(database, vault, async (_url, init) => {
      const body = JSON.parse(String(init.body));
      sent.push({ to: body.to, text: body.text?.body });
      return { ok: true, status: 200, json: async () => ({ messages: [{ id: `wamid.synthetic.out.${sent.length}` }] }) };
    }, environment, sales, ledger);
    await manager.enableControlledAi(allowedRecipient);

    // Baseline: AI Auto replies while the budget gate is READY.
    await webhook(manager, config, allowedRecipient, "wamid.synthetic.in-1");
    await waitUntil(() => providerCalls === 1 && sent.length === 1, "BASELINE_AI_REPLY_NOT_SENT");
    // A consequential reply becomes a DRAFT that needs explicit approval.
    await webhook(manager, config, allowedRecipient, "wamid.synthetic.in-pay", "Can I pay RM 10 now?");
    await waitUntil(() => providerCalls === 2, "DRAFT_PREPARATION_NOT_DONE");
    await delay(100);
    assert.equal(sent.length, 1);

    // Stop the AI budget gate.
    await ledger.reserve(2);
    await assert.rejects(ledger.reserve(2), /OWNER_WABA_DAILY_AI_BUDGET_EXCEEDED/);
    const halted = await manager.budgetStatus();
    assert.equal(halted.halted, true);
    assert.equal(halted.noticeCode, "OWNER_WABA_DAILY_AI_BUDGET_EXCEEDED");

    // 1. AI dispatch stays stopped: an AI draft approved now remains PENDING, never sent.
    const policy = manager.channel()!.core.replyPolicy!;
    const draft = (await database.query<{ id: string }>(
      "SELECT id FROM whatsapp_reply_decisions WHERE connection_id=$1 AND status='DRAFT'", [connectionId])).rows[0]!;
    const own = await conversationOf(allowedRecipient);
    assert.deepEqual(await policy.review(draft.id, { expectedPolicyRevision: (await policy.view(actor)).revision,
      expectedOwnershipRevision: own.revision, approve: true }, actor), { status: "APPROVED" });
    const aiIntent = (await database.query<{ id: string }>(
      "SELECT id FROM whatsapp_outbound_intents WHERE reply_decision_id=$1", [draft.id])).rows[0]!;
    await delay(300);
    assert.equal(await intentStatus(aiIntent.id), "PENDING");
    assert.equal(sent.length, 1, "AI reply must not be dispatched while the AI budget gate is STOPPED");

    // 2. AI preparation stays stopped: a new inbound reaches no Sales/Provider port.
    await webhook(manager, config, allowedRecipient, "wamid.synthetic.in-halted");
    await delay(200);
    assert.equal(providerCalls, 2);
    assert.equal((await database.query<{ code: string | null }>(
      "SELECT failure_code AS code FROM whatsapp_webhook_events WHERE external_event_id=$1",
      ["wamid.synthetic.in-halted"])).rows[0]?.code, "AI_RECIPIENT_NOT_ALLOWED");

    // 3. Owner Human send still works for the allowed recipient.
    const taken = await manager.channel()!.takeover(own.id, own.revision, actor);
    assert.equal(taken.mode, "HUMAN");
    const channelView = await manager.channel()!.conversation(own.id, actor);
    assert.equal(channelView.outboundEnabled, true, "Inbox must show Human send as available");
    const human = await manager.channel()!.send(own.id, { expectedRevision: taken.revision,
      idempotencyKey: randomUUID(), text: "Synthetic Owner human reply" }, actor) as { intentId: string };
    await waitUntil(async () => await intentStatus(human.intentId) === "SENT", "HUMAN_SEND_NOT_DELIVERED");
    assert.deepEqual(sent.at(-1), { to: allowedRecipient, text: "Synthetic Owner human reply" });
    assert.equal(sent.length, 2);
    assert.notEqual(await intentStatus(aiIntent.id), "SENT", "the stopped AI intent is never sent");

    // 4. The recipient check is unchanged: controlled AI audience is still one exact recipient.
    await webhook(manager, config, otherRecipient, "wamid.synthetic.other");
    await delay(100);
    const other = await conversationOf(otherRecipient);
    const otherTaken = await manager.channel()!.takeover(other.id, other.revision, actor);
    await assert.rejects(manager.channel()!.send(other.id, { expectedRevision: otherTaken.revision,
      idempotencyKey: randomUUID(), text: "Synthetic reply to a non-approved recipient" }, actor),
      (error: unknown) => (error as { code?: string }).code === "RECIPIENT_NOT_ALLOWED");
    assert.equal(providerCalls, 2);

    // 5. Emergency OFF still stops everything.
    await manager.disable();
    assert.equal(manager.channel(), undefined);
    await delay(300);
    assert.equal(sent.length, 2);
    assert.equal(providerCalls, 2);
    assert.notEqual(await intentStatus(aiIntent.id), "SENT");
  } finally {
    await manager?.stop().catch(() => undefined);
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
});
