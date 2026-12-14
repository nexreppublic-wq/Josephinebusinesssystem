import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { OwnerSalesReadService } from "../../apps/dashboard/owner-sales-read.service.js";
import { ConfiguredIndividualAgentDiscussionService } from "../../core/collaboration/individual-agent-discussion.service.js";
import type { ProviderFetch } from "../../core/agent-runtime/providers/openai-responses-provider.adapter.js";
import { WhatsAppProductionChannelCore } from "../../integrations/whatsapp-cloud/channel-core.js";
import { WhatsAppDashboardChannelService } from "../../integrations/whatsapp-cloud/dashboard-channel.service.js";
import { WhatsAppChannelPersistence } from "../../integrations/whatsapp-cloud/persistence.js";
import type { SalesProductionChannelPort } from "../../integrations/sales-consultant/production-channel-port.js";
import type { NormalizedWhatsAppEvent } from "../../schemas/whatsapp/v1/channel.schema.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";
import { createBaseWorkflow, createTestDatabase } from "../helpers/workflow-test-context.js";

const NOW = "2026-10-27T03:00:00.000Z";

// SYNTHETIC P22: every fixture and Provider response in this file is local-only.

test("P22 presents verified Owner AI Auto separately from optional legacy Sales Workflow", async () => {
  const database = await createTestDatabase();
  try {
    const owner = await createBaseWorkflow(database);
    const activated = await activateSyntheticPortableCompanyBrain(database, owner.companyBrainId, {
      revision: "p22-owner-runtime",
      businessName: "Synthetic Owner Company",
      preparePackage: value => {
        const sales = value.modules.find(module => module.moduleId === "emp_sales");
        if (sales) sales.answers = sales.answers.filter(answer => answer.questionId !== "s_followup");
      },
    });
    const persistence = new WhatsAppChannelPersistence(database, { clock: () => NOW });
    const companyId = activated.review.companyId;
    const connectionId = await persistence.configure({ id: randomUUID(), companyId,
      metaAppId: "10001", businessAccountId: "20001", wabaId: "30001", phoneNumberId: "40001",
      displayPhoneNumber: null, credentialReference: "synthetic-vault-reference",
      webhookPublicUrl: "https://synthetic.invalid/webhooks/whatsapp" });
    await database.query("UPDATE whatsapp_channel_connections SET state='CONNECTED',coexistence_evidence_at=$2 WHERE id=$1", [connectionId, NOW]);
    const channel = { companyId, connectionId, core: { receiveOnly: false, replyPolicy: {} },
      controlledHumanEnabled: () => false, outboundEnabled: () => true } as unknown as WhatsAppDashboardChannelService;
    const status = await new OwnerSalesReadService(database, channel).status();
    assert.equal(status.salesWorkflow, "NOT_CONFIGURED");
    assert.equal(status.ownerAiRuntimeActive, true);
    assert.equal(status.workflowDisplay, "OWNER_AI_AUTO");

    const ui = await readFile(new URL("../../apps/dashboard/public/sales-center.js", import.meta.url), "utf8");
    assert.match(ui, /status\.workflowDisplay \|\| status\.salesWorkflow/);
    assert.match(ui, /status\.ownerAiRuntimeActive/);
  } finally { await database.close(); }
});

test("P22 read model exposes only grounding keys and verification status for each AI outbound", async () => {
  const database = await createTestDatabase();
  try {
    const persistence = new WhatsAppChannelPersistence(database, { clock: () => NOW });
    const companyId = "synthetic-grounding-company";
    const connectionId = await persistence.configure({ id: randomUUID(), companyId, metaAppId: "10001",
      businessAccountId: "20001", wabaId: "30001", phoneNumberId: "40001", displayPhoneNumber: null,
      credentialReference: "synthetic-vault-reference", webhookPublicUrl: "https://synthetic.invalid/webhooks/whatsapp" });
    await database.query("UPDATE whatsapp_channel_connections SET state='CONNECTED',coexistence_evidence_at=$2 WHERE id=$1", [connectionId, NOW]);
    const sales: SalesProductionChannelPort = {
      async processInboundCustomerMessage() { return { outcome: "OUTBOUND_REPLY", providerCallCount: 1,
        groundedOutboundReply: { text: "Synthetic grounded answer", evidence: {
          sourceRefs: ["products.customer_preparation"],
          verification: { "products.customer_preparation": "HUMAN_ANSWER" },
          priceGate: { directPriceQuestion: false, requiredSourceRefsPresent: false,
            verificationConfirmed: false, exactAmountAndCurrencyMatch: false, decision: "NOT_APPLICABLE" },
        } }, handoff: null }; },
      async inspectCurrentOwnership() { return null; },
      async requestHumanTakeover() { return { authorized: true, reasonCode: null }; },
      async requestReturnToAi() { return { authorized: true, reasonCode: null }; },
    };
    const core = new WhatsAppProductionChannelCore(persistence, sales);
    const event: NormalizedWhatsAppEvent = { schemaVersion: "1.0.0", kind: "MESSAGE", externalEventId: "p22-inbound",
      dedupeKey: "p22-inbound", payloadSha256: "a".repeat(64), account: { wabaId: "30001", phoneNumberId: "40001", displayPhoneNumber: null },
      occurredAt: NOW, customer: { waId: "6591234567", displayName: "Synthetic Customer" },
      message: { type: "text", supported: true, text: "Synthetic question", contextExternalMessageId: null } };
    const claimed = (await persistence.claim([event]))[0]!;
    assert.equal((await core.process(claimed.eventId)).status, "PROCESSED");
    const dashboard = new WhatsAppDashboardChannelService(core, companyId, connectionId);
    const actor = { authenticated: true, companyId, reference: "synthetic-owner" };
    const conversationId = String((await dashboard.inbox(actor))[0]!.id);
    const detail = await dashboard.conversation(conversationId, actor);
    assert.deepEqual(detail.outbound[0]?.groundingSourceRefs,
      [{ key: "products.customer_preparation", verification: "HUMAN_ANSWER" }]);
    assert.equal("value" in detail.outbound[0]!.groundingSourceRefs[0]!, false);

    const ui = await readFile(new URL("../../apps/dashboard/public/whatsapp-inbox.js", import.meta.url), "utf8");
    assert.match(ui, /Grounding references/);
    assert.match(ui, /item\.key/);
    assert.match(ui, /item\.verification/);
    assert.doesNotMatch(ui, /item\.value/);
  } finally { await database.close(); }
});

test("P22 advice-first presentation remains fail-closed for missing current facts", async () => {
  const database = await createTestDatabase();
  try {
    const owner = await createBaseWorkflow(database);
    await activateSyntheticPortableCompanyBrain(database, owner.companyBrainId, {
      revision: "p22-advice-first", businessName: "Synthetic Owner Company",
    });
    const requests: string[] = [];
    const transport: ProviderFetch = async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      const input = JSON.parse(body.input);
      requests.push(String(body.instructions));
      const allowed: string[] = body.text.format.schema.properties.groundingSourceRefs.items.enum ?? [];
      const missing = String(input.context.conversation.currentHumanMessage).includes("地点");
      const output = missing
        ? { reply: "需要负责人确认地点。", requiresHuman: true, groundingSourceRefs: [], discussionStatus: "ASK_HUMAN" }
        : { reply: "先给可用建议。\n需要确认：当前排期。", requiresHuman: false,
          groundingSourceRefs: allowed.slice(0, 1), discussionStatus: "DISCUSSION" };
      return new Response(JSON.stringify({ id: randomUUID(), model: body.model, status: "completed", service_tier: "default",
        usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 }, output_tokens: 20, total_tokens: 120 },
        output_text: JSON.stringify(output) }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const service = new ConfiguredIndividualAgentDiscussionService(database, {
      AI_MODEL_PROVIDER: "openai", AI_MODEL_NAME: "gpt-6-luna", AI_PROVIDER_API_KEY: "offline-stub-credential",
    }, transport);
    const base = { conversationId: randomUUID(), requestMessageId: randomUUID(), primaryAgentId: "sales-consultant" as const,
      participantAgentIds: [], uiLanguage: "zh" as const };
    const advice = await service.discuss({ ...base, humanMessage: "请先给可用建议，最后列出需要确认的部分。" });
    assert.match(advice[0]!.reply, /^先给可用建议/);
    assert.equal(advice[0]!.requiresHuman, false);
    const missing = await service.discuss({ ...base, conversationId: randomUUID(), requestMessageId: randomUUID(),
      humanMessage: "上课地点在哪里？", turnScope: "CURRENT_MESSAGE_ONLY" });
    assert.equal(missing[0]!.requiresHuman, true);
    assert.equal(missing[0]!.discussionStatus, "ASK_HUMAN");
    assert.equal(requests.every(value => value.includes("lead with that guidance first")), true);
    assert.equal(requests.every(value => value.includes("never infer a location")), true);
  } finally { await database.close(); }
});
