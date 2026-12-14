import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

import type { ProviderFetch } from "../../core/agent-runtime/providers/openai-responses-provider.adapter.js";
import { OwnerActiveBrainWhatsAppSalesPort } from "../../integrations/sales-consultant/owner-active-brain-whatsapp-sales-port.js";
import { OwnerAiDailyBudgetLedger } from "../../integrations/whatsapp-cloud/owner-ai-daily-budget.js";
import { OwnerChannelVault } from "../../integrations/whatsapp-cloud/owner-channel-vault.js";
import { OwnerReceiveOnlyWhatsAppManager } from "../../integrations/whatsapp-cloud/owner-receive-manager.js";
import { WhatsAppChannelPersistence } from "../../integrations/whatsapp-cloud/persistence.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";
import { activateSyntheticWhatsAppSalesBrain } from "../helpers/synthetic-whatsapp-sales-brain.js";

// Synthetic only: local PGlite, fake WhatsApp transport, stub Provider, no network.
// The WhatsApp sales port reserves the daily AI budget in the Provider adapter's beforeHttpRequest hook.
// The student adapter used to ignore that hook, so every AI reply failed with OWNER_SALES_USAGE_EVIDENCE_FAILED.
const origin = "https://student-ai-reply.example.test";
const recipient = "6591234567";
const secrets = { metaAppSecret: "synthetic-ai-reply-meta-secret-123456", accessToken: "synthetic-ai-reply-token-123456",
  webhookVerifyToken: "synthetic-ai-reply-verify-123456" };

test("student WhatsApp AI reply: the budget is reserved before the Provider call, the reply is sent and the spend settled", async () => {
  const root = await mkdtemp(join(process.cwd(), ".student-ai-reply-"));
  const database = await createTestDatabase();
  let manager: OwnerReceiveOnlyWhatsAppManager | undefined;
  try {
    const companyId = await activateSyntheticWhatsAppSalesBrain(database);
    const budget = new OwnerAiDailyBudgetLedger(join(root, "budget.json"), () => new Date("2026-10-27T03:00:00.000Z"));
    let providerCalls = 0, reservedAtCall = -1;
    const provider: ProviderFetch = async (_url, init) => {
      providerCalls += 1;
      reservedAtCall = (await budget.status()).pendingReservations;
      const request = JSON.parse(String(init?.body));
      const refs = request.text.format.schema.properties.groundingSourceRefs.items.enum ?? [];
      return new Response(JSON.stringify({ id: "resp_student_reply", model: "gpt-6-luna", service_tier: "default", status: "completed",
        usage: { input_tokens: 1200, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 }, output_tokens: 80, total_tokens: 1280 },
        output_text: JSON.stringify({ reply: "这项课程不需要编程基础。", requiresHuman: false, groundingSourceRefs: refs.slice(0, 1),
          discussionStatus: "DISCUSSION" }) }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const environment = { AI_MODEL_PROVIDER: "openai", AI_MODEL_NAME: "gpt-6-luna", AI_PROVIDER_API_KEY: "offline-student-stub" } as NodeJS.ProcessEnv;
    const sales = new OwnerActiveBrainWhatsAppSalesPort(database, companyId, environment, budget, provider);

    const connectionId = randomUUID();
    const config = { connectionId, metaAppId: "10001", businessAccountId: "20001", wabaId: "30001", phoneNumberId: "40001",
      graphApiVersion: "v99.0", webhookPublicUrl: `${origin}/webhooks/whatsapp`, ...secrets };
    await new WhatsAppChannelPersistence(database).configure({ id: connectionId, companyId, metaAppId: config.metaAppId,
      businessAccountId: config.businessAccountId, wabaId: config.wabaId, phoneNumberId: config.phoneNumberId,
      webhookPublicUrl: config.webhookPublicUrl, credentialReference: "student-ai-reply-vault" });
    await database.query(`UPDATE whatsapp_channel_connections SET state='CONNECTED',transport_mode='PURE_CLOUD',
      cloud_api_confirmed_at=CURRENT_TIMESTAMP,cloud_api_confirmation_reference='SYNTHETIC_OFFLINE' WHERE id=$1`, [connectionId]);
    const vault = new OwnerChannelVault(join(root, "channel.key"), join(root, "channel.json"), origin);
    await vault.save(config);
    const sent: string[] = [];
    manager = new OwnerReceiveOnlyWhatsAppManager(database, vault, async (_url, init) => {
      sent.push(JSON.parse(String(init.body)).text?.body);
      return { ok: true, status: 200, json: async () => ({ messages: [{ id: `wamid.student.out.${sent.length}` }] }) };
    }, environment, sales, budget);
    await manager.enableControlledAi(recipient);

    const body = Buffer.from(JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: config.wabaId, changes: [{ field: "messages",
      value: { messaging_product: "whatsapp", metadata: { display_phone_number: "+65 6000 0000", phone_number_id: config.phoneNumberId },
        contacts: [{ wa_id: recipient, profile: { name: "Synthetic Customer" } }],
        messages: [{ from: recipient, id: "wamid.student.in.1", timestamp: String(Math.floor(Date.now() / 1000)), type: "text",
          text: { body: "AI Growth Workshop（Level 1）需要编程基础吗？" } }] } }] }] }));
    const request = Readable.from([body]) as unknown as IncomingMessage;
    Object.assign(request, { method: "POST", url: "/webhooks/whatsapp", headers: { "content-type": "application/json",
      "x-hub-signature-256": `sha256=${createHmac("sha256", secrets.metaAppSecret).update(body).digest("hex")}` } });
    let status = 0;
    const target: any = { headersSent: false, writeHead(next: number) { status = next; this.headersSent = true; return this; }, end() {}, destroy() {} };
    await manager.handleWebhook(request, target as ServerResponse);
    assert.equal(status, 200);

    for (let index = 0; index < 200 && sent.length === 0; index++) await delay(25);
    const decision = (await database.query<{ status: string }>("SELECT status FROM whatsapp_reply_decisions")).rows[0];
    assert.deepEqual(sent, ["这项课程不需要编程基础。"], `the AI reply is sent (reply decision: ${decision?.status})`);
    assert.equal(providerCalls, 1);
    assert.equal(reservedAtCall, 1, "the budget was reserved before the Provider HTTP call");
    const after = await budget.status();
    assert.equal(after.pendingReservations, 0, "the reservation is settled");
    assert.ok(after.spentUsd > 0, "the spend is recorded");
  } finally {
    await manager?.stop();
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
});
