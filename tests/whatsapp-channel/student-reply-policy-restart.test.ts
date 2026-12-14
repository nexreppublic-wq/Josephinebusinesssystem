import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import type { ProviderFetch } from "../../core/agent-runtime/providers/openai-responses-provider.adapter.js";
import { OwnerActiveBrainWhatsAppSalesPort } from "../../integrations/sales-consultant/owner-active-brain-whatsapp-sales-port.js";
import { OwnerAiDailyBudgetLedger } from "../../integrations/whatsapp-cloud/owner-ai-daily-budget.js";
import { OwnerChannelVault } from "../../integrations/whatsapp-cloud/owner-channel-vault.js";
import { OwnerReceiveOnlyWhatsAppManager } from "../../integrations/whatsapp-cloud/owner-receive-manager.js";
import { WhatsAppChannelPersistence } from "../../integrations/whatsapp-cloud/persistence.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";
import { activateSyntheticWhatsAppSalesBrain } from "../helpers/synthetic-whatsapp-sales-brain.js";

// Student item 4: every restart used to force the reply rule back to AI Auto, so a
// Human Approval (or OFF) rule chosen by the student was lost. Synthetic only: local
// PGlite, no Provider call, no WhatsApp network.
const origin = "https://student-restart.example.test";
const recipient = "6591234567";

test("a restart keeps the saved reply rule; only switching AI on from a non-AI mode sets AI Auto", async () => {
  const root = await mkdtemp(join(process.cwd(), ".student-reply-restart-"));
  const database = await createTestDatabase();
  const managers: OwnerReceiveOnlyWhatsAppManager[] = [];
  try {
    const companyId = await activateSyntheticWhatsAppSalesBrain(database);
    const environment = { AI_MODEL_PROVIDER: "openai", AI_MODEL_NAME: "gpt-6-luna", AI_PROVIDER_API_KEY: "offline-student-stub" } as NodeJS.ProcessEnv;
    const provider: ProviderFetch = async () => { throw new Error("NO_PROVIDER_CALL_EXPECTED"); };
    const connectionId = randomUUID();
    const config = { connectionId, metaAppId: "10001", businessAccountId: "20001", wabaId: "30001", phoneNumberId: "40001",
      graphApiVersion: "v99.0", webhookPublicUrl: `${origin}/webhooks/whatsapp`, metaAppSecret: "synthetic-restart-meta-secret-123456",
      accessToken: "synthetic-restart-token-123456", webhookVerifyToken: "synthetic-restart-verify-123456" };
    await new WhatsAppChannelPersistence(database).configure({ id: connectionId, companyId, metaAppId: config.metaAppId,
      businessAccountId: config.businessAccountId, wabaId: config.wabaId, phoneNumberId: config.phoneNumberId,
      webhookPublicUrl: config.webhookPublicUrl, credentialReference: "student-restart-vault" });
    await database.query(`UPDATE whatsapp_channel_connections SET state='CONNECTED',transport_mode='PURE_CLOUD',
      cloud_api_confirmed_at=CURRENT_TIMESTAMP,cloud_api_confirmation_reference='SYNTHETIC_OFFLINE' WHERE id=$1`, [connectionId]);
    const vault = new OwnerChannelVault(join(root, "channel.key"), join(root, "channel.json"), origin);
    await vault.save(config);
    const budget = new OwnerAiDailyBudgetLedger(join(root, "budget.json"), () => new Date("2026-10-27T03:00:00.000Z"));
    const start = () => {
      const manager = new OwnerReceiveOnlyWhatsAppManager(database, vault, async () => { throw new Error("NO_SEND_EXPECTED"); },
        environment, new OwnerActiveBrainWhatsAppSalesPort(database, companyId, environment, budget, provider), budget);
      managers.push(manager);
      return manager;
    };
    const actor = { authenticated: true as const, reference: "synthetic-student-owner", companyId };
    const policyOf = (manager: OwnerReceiveOnlyWhatsAppManager) => manager.channel()!.core.replyPolicy!.view(actor);

    const first = start();
    await first.enableControlledAi(recipient);
    const enabled = await policyOf(first);
    assert.equal(enabled.mode, "AI_AUTO", "switching AI on from OFF sets AI Auto");
    await first.channel()!.core.replyPolicy!.configure({ expectedRevision: enabled.revision, mode: "HUMAN_APPROVAL", rules: [] }, actor);
    await first.stop();

    const restarted = start();
    await restarted.initialize();
    assert.equal((await vault.status()).state, "CONTROLLED_AI");
    assert.equal((await policyOf(restarted)).mode, "HUMAN_APPROVAL", "a restart keeps Human Approval");

    await restarted.enableAllCustomersAi();
    assert.equal((await policyOf(restarted)).mode, "HUMAN_APPROVAL", "Controlled AI -> All AI keeps the stricter rule");
    await restarted.stop();

    const again = start();
    await again.initialize();
    assert.equal((await vault.status()).state, "ALL_AI");
    assert.equal((await policyOf(again)).mode, "HUMAN_APPROVAL", "a restart in All AI keeps Human Approval");

    await again.disable();
    assert.equal((await vault.status()).state, "OFF");
    await again.enableControlledAi(recipient);
    assert.equal((await policyOf(again)).mode, "AI_AUTO", "after Emergency OFF, switching AI on again sets AI Auto");
  } finally {
    for (const manager of managers) await manager.stop().catch(() => undefined);
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
});
