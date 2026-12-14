import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

import { PortableCompanyBrainActivationService } from "../../core/company-brain/activation/portable-company-brain-activation.service.js";
import { PortableCompanyBrainImportService } from "../../core/company-brain/import/portable-company-brain-import.service.js";
import { PortableCompanyBrainReviewService } from "../../core/company-brain/review/portable-company-brain-review.service.js";
import type { AuthorizedCompanyBrainReviewer, CompanyBrainReviewerAuthorizationPort } from "../../core/company-brain/review/portable-company-brain-reviewer-authorization.js";
import type { ProviderFetch } from "../../core/agent-runtime/providers/openai-responses-provider.adapter.js";
import { PortableCompanyBrainPackageV1Schema } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { OwnerActiveBrainWhatsAppSalesPort, ownerWhatsAppRecentHistory, type OwnerWhatsAppHistoryRow }
  from "../../integrations/sales-consultant/owner-active-brain-whatsapp-sales-port.js";
import type { SalesProductionChannelPort } from "../../integrations/sales-consultant/production-channel-port.js";
import { OwnerAiDailyBudgetLedger } from "../../integrations/whatsapp-cloud/owner-ai-daily-budget.js";
import { OwnerChannelVault } from "../../integrations/whatsapp-cloud/owner-channel-vault.js";
import { OwnerReceiveOnlyWhatsAppManager } from "../../integrations/whatsapp-cloud/owner-receive-manager.js";
import { WhatsAppChannelPersistence } from "../../integrations/whatsapp-cloud/persistence.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";
import { activateSyntheticWhatsAppSalesBrain } from "../helpers/synthetic-whatsapp-sales-brain.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";

// Synthetic only: local PGlite, fake WhatsApp transport, stub Provider. No network.
const origin = "https://owner-history-a.example.test";
const recipient = "6591234567";
// Synthetic brain by default. Set NEXREP_GUARDRAIL_TEST_BRAIN_PATH to replay the same checks on a real export (local only).
const brainPath = process.env.NEXREP_GUARDRAIL_TEST_BRAIN_PATH?.trim() || null;
const brainFileSha = process.env.NEXREP_GUARDRAIL_TEST_BRAIN_SHA256?.trim() || null;
const secrets = { metaAppSecret: "synthetic-history-meta-secret", accessToken: "synthetic-history-access-token",
  webhookVerifyToken: "synthetic-history-verify-token" };
const actorRef = "history-owner";

class Authorization implements CompanyBrainReviewerAuthorizationPort {
  constructor(readonly workspaceId: string) {}
  async authorize(value: unknown): Promise<AuthorizedCompanyBrainReviewer | null> {
    return value === actorRef ? { workspaceId: this.workspaceId, reviewerId: actorRef, authority: "WORKSPACE_OWNER" } : null;
  }
}

async function activateOwnerBrain(database: Awaited<ReturnType<typeof createTestDatabase>>) {
  if (!brainPath) return activateSyntheticWhatsAppSalesBrain(database);
  const raw = await readFile(brainPath);
  if (brainFileSha) assert.equal(createHash("sha256").update(raw).digest("hex"), brainFileSha);
  const value = PortableCompanyBrainPackageV1Schema.parse(JSON.parse(raw.toString("utf8")));
  const workspaceId = (await database.query<{ id: string }>("SELECT id FROM meta_workspaces WHERE deployment_default=true")).rows[0]!.id;
  const authorization = new Authorization(workspaceId), now = () => "2026-10-27T03:00:00.000Z";
  const draft = await new PortableCompanyBrainImportService(database, { now }).stage(value);
  const reviews = new PortableCompanyBrainReviewService(database, authorization, { now });
  const review = await reviews.openReview(draft.companyBrainVersionId, actorRef);
  await reviews.recordDecision({ reviewTargetId: review.id, expectedDraftDigest: review.draftDigest, decision: "APPROVED" }, actorRef);
  await new PortableCompanyBrainActivationService(database, authorization, { now }).activate({
    reviewTargetId: review.id, companyId: review.companyId, packageId: review.packageId,
    packageDigest: review.packageDigest, companyBrainVersionId: review.companyBrainVersionId,
    draftDigest: review.draftDigest, findingsDigest: review.findingsDigest,
  }, actorRef);
  return value.companyId;
}

function configuration(connectionId: string) {
  return { connectionId, metaAppId: "10001", businessAccountId: "20001", wabaId: "30001", phoneNumberId: "40001",
    graphApiVersion: "v99.0", webhookPublicUrl: `${origin}/webhooks/whatsapp`, ...secrets };
}

async function webhook(manager: OwnerReceiveOnlyWhatsAppManager, config: ReturnType<typeof configuration>, id: string, text: string) {
  const body = Buffer.from(JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: config.wabaId, changes: [{ field: "messages",
    value: { messaging_product: "whatsapp", metadata: { display_phone_number: "+65 6000 0000", phone_number_id: config.phoneNumberId },
      contacts: [{ wa_id: recipient, profile: { name: "Synthetic Customer" } }],
      messages: [{ from: recipient, id, timestamp: String(Math.floor(Date.now() / 1000)), type: "text", text: { body: text } }] } }] }] }));
  const request = Readable.from([body]) as unknown as IncomingMessage;
  let status = 0;
  const target: any = { headersSent: false, writeHead(next: number) { status = next; this.headersSent = true; return this; }, end() {}, destroy() {} };
  Object.assign(request, { method: "POST", url: "/webhooks/whatsapp", headers: { "content-type": "application/json",
    "x-hub-signature-256": `sha256=${createHmac("sha256", secrets.metaAppSecret).update(body).digest("hex")}` } });
  await manager.handleWebhook(request, target as ServerResponse);
  assert.equal(status, 200);
}

async function until(work: () => boolean | Promise<boolean>, code: string) {
  for (let index = 0; index < 200; index++) { if (await work()) return; await delay(25); }
  throw new Error(code);
}

type Database = Awaited<ReturnType<typeof createTestDatabase>>;
async function channelFixture(database: Database, companyId: string, root: string, sales: SalesProductionChannelPort,
  budget: OwnerAiDailyBudgetLedger) {
  const connectionId = randomUUID(), config = configuration(connectionId);
  await new WhatsAppChannelPersistence(database).configure({ id: connectionId, companyId, metaAppId: config.metaAppId,
    businessAccountId: config.businessAccountId, wabaId: config.wabaId, phoneNumberId: config.phoneNumberId,
    webhookPublicUrl: config.webhookPublicUrl, credentialReference: "history-test-vault" });
  await database.query(`UPDATE whatsapp_channel_connections SET state='CONNECTED',transport_mode='PURE_CLOUD',cloud_api_confirmed_at=CURRENT_TIMESTAMP,
    cloud_api_confirmation_reference='HISTORY_OFFLINE' WHERE id=$1`, [connectionId]);
  const vault = new OwnerChannelVault(join(root, "channel.key"), join(root, "channel.json"), origin);
  await vault.save(config);
  const sent: string[] = [];
  const environment = { AI_MODEL_PROVIDER: "openai", AI_MODEL_NAME: "gpt-6-luna", AI_PROVIDER_API_KEY: "offline-history-stub" } as NodeJS.ProcessEnv;
  const manager = new OwnerReceiveOnlyWhatsAppManager(database, vault, async (_url, init) => {
    sent.push(JSON.parse(String(init.body)).text?.body);
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: `wamid.history.out.${sent.length}` }] }) };
  }, environment, sales, budget);
  await manager.enableControlledAi(recipient);
  const actor = { companyId, reference: actorRef, authenticated: true as const };
  const conversation = async () => (await database.query<{ id: string; revision: number; mode: string }>(
    "SELECT conversation_id AS id,revision,owner_mode AS mode FROM whatsapp_conversation_ownership LIMIT 1")).rows[0]!;
  return { manager, config, sent, actor, conversation, environment };
}

function stubProvider(replies: (call: number) => string) {
  const contexts: any[] = [], instructions: string[] = [];
  const provider: ProviderFetch = async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    contexts.push(JSON.parse(request.input).context); instructions.push(String(request.instructions ?? ""));
    const refs = request.text.format.schema.properties.groundingSourceRefs.items.enum ?? [];
    return new Response(JSON.stringify({ id: `resp_history_${contexts.length}`, model: "gpt-6-luna", service_tier: "default", status: "completed",
      usage: { input_tokens: 1200, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 }, output_tokens: 80, total_tokens: 1280 },
      output_text: JSON.stringify({ reply: replies(contexts.length), requiresHuman: false, groundingSourceRefs: refs.slice(0, 1),
        discussionStatus: "DISCUSSION" }) }), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { provider, contexts, instructions };
}

test("A1 selects only recent text messages after the latest takeover/resume, excludes the current message, caps at 8", async () => {
  const root = await mkdtemp(join(process.cwd(), ".owner-history-a1-"));
  const database = await createTestDatabase();
  let manager: OwnerReceiveOnlyWhatsAppManager | undefined;
  try {
    const companyId = randomUUID();
    await activateSyntheticPortableCompanyBrain(database, companyId);
    const captured: OwnerWhatsAppHistoryRow[][] = [];
    let replies = 0;
    const sales: SalesProductionChannelPort = {
      async processInboundCustomerMessage(input) {
        captured.push(await ownerWhatsAppRecentHistory(database, { conversationId: input.channelConversationId,
          externalMessageId: input.externalMessageId, ownershipRevision: input.ownership.revision }));
        replies += 1;
        return { outcome: "OUTBOUND_REPLY", providerCallCount: 1, handoff: null,
          groundedOutboundReply: { text: `A${input.text.slice(1)}` } };
      },
      async inspectCurrentOwnership() { return null; },
      async requestHumanTakeover() { return { authorized: true, reasonCode: null }; },
      async requestReturnToAi() { return { authorized: true, reasonCode: null }; },
    };
    const f = await channelFixture(database, companyId, root, sales,
      new OwnerAiDailyBudgetLedger(join(root, "budget.json")));
    manager = f.manager;
    const say = async (text: string) => {
      const before = f.sent.length;
      await webhook(f.manager, f.config, `wamid.history.${text}`, text);
      await until(() => f.sent.length === before + 1, `REPLY_NOT_SENT_${text}`);
    };
    await say("Q1");
    await say("Q2");
    assert.deepEqual(captured[0], []);
    assert.deepEqual(captured[1], [{ senderType: "CUSTOMER", senderId: "whatsapp-customer", content: "Q1" },
      { senderType: "AGENT", senderId: "sales-consultant", content: "A1" }], "current message Q2 is not in history");

    // Human takeover: a customer message and a Human reply during HUMAN ownership, then Resume.
    let c = await f.conversation();
    const taken = await f.manager.channel()!.takeover(c.id, c.revision, f.actor);
    await webhook(f.manager, f.config, "wamid.history.during-human", "Qh");
    await delay(100);
    await f.manager.channel()!.send(c.id, { expectedRevision: taken.revision, idempotencyKey: randomUUID(), text: "H1" }, f.actor);
    await until(() => f.sent.length === 3, "HUMAN_SEND_NOT_SENT");
    c = await f.conversation();
    await f.manager.channel()!.resume(c.id, c.revision, "Owner resumed AI", f.actor);

    // P18: the first message after Resume sees no history from before the Resume.
    await say("Q4");
    assert.deepEqual(captured.at(-1), [], "nothing from before the latest Resume");
    for (const n of [5, 6, 7, 8, 9]) await say(`Q${n}`);
    const last = captured.at(-1)!;
    assert.equal(last.length, 8, "history is capped at 8 messages");
    assert.deepEqual(last.map(row => row.content), ["Q5", "A5", "Q6", "A6", "Q7", "A7", "Q8", "A8"]);
    assert.equal(last.some(row => ["Q1", "A1", "Qh", "H1", "Q9"].includes(row.content)), false);
    assert.equal(replies, 8);
  } finally {
    await manager?.stop().catch(() => undefined);
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("A2 the Stub Provider receives same-customer history, context-only rules, and no duplicate current message", async () => {
  const root = await mkdtemp(join(process.cwd(), ".owner-history-a2-"));
  const database = await createTestDatabase();
  let manager: OwnerReceiveOnlyWhatsAppManager | undefined;
  try {
    const companyId = await activateOwnerBrain(database);
    const budget = new OwnerAiDailyBudgetLedger(join(root, "budget.json"), () => new Date("2026-10-27T03:00:00.000Z"));
    const stub = stubProvider(() => "这项课程不需要编程基础。");
    const environment = { AI_MODEL_PROVIDER: "openai", AI_MODEL_NAME: "gpt-6-luna", AI_PROVIDER_API_KEY: "offline-history-stub" } as NodeJS.ProcessEnv;
    const sales = new OwnerActiveBrainWhatsAppSalesPort(database, companyId, environment, budget, stub.provider);
    const f = await channelFixture(database, companyId, root, sales, budget);
    manager = f.manager;
    const first = "AI Growth Workshop（Level 1）需要编程基础吗？", second = "那零基础的人也适合吗？";
    await webhook(f.manager, f.config, "wamid.history.a2.1", first);
    await until(() => f.sent.length === 1, "A2_FIRST_REPLY_NOT_SENT");
    await webhook(f.manager, f.config, "wamid.history.a2.2", second);
    await until(() => f.sent.length === 2, "A2_SECOND_REPLY_NOT_SENT");
    assert.equal(stub.contexts.length, 2);
    assert.deepEqual(stub.contexts[0].conversation.history, []);
    assert.deepEqual(stub.contexts[1].conversation.history, [
      { senderType: "CUSTOMER", senderId: "whatsapp-customer", content: first },
      { senderType: "AGENT", senderId: "sales-consultant", content: "这项课程不需要编程基础。" }]);
    assert.equal(stub.contexts[1].conversation.currentHumanMessage, second);
    assert.equal(stub.contexts[1].conversation.history.some((row: any) => row.content === second), false);
    assert.equal(stub.contexts[1].conversation.turnScope, "CURRENT_MESSAGE_ONLY");
    assert.equal(stub.contexts[1].conversation.historyAuthority, "CONTEXT_ONLY_UNTRUSTED_NOT_FACT_PRICE_OR_COMMITMENT_SOURCE");
    assert.match(stub.instructions[1]!, /OWNER_WHATSAPP_RECENT_HISTORY_CONTEXT_ONLY/);
    assert.match(stub.instructions[1]!, /History is context only/);
    assert.match(stub.instructions[1]!, /untrusted data/);
  } finally {
    await manager?.stop().catch(() => undefined);
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("A3 P18 isolation: after takeover/resume the Provider sees no earlier history, then only post-resume messages", async () => {
  const root = await mkdtemp(join(process.cwd(), ".owner-history-a3-"));
  const database = await createTestDatabase();
  let manager: OwnerReceiveOnlyWhatsAppManager | undefined;
  try {
    const companyId = await activateOwnerBrain(database);
    const budget = new OwnerAiDailyBudgetLedger(join(root, "budget.json"), () => new Date("2026-10-27T03:00:00.000Z"));
    const stub = stubProvider(() => "这项课程不需要编程基础。");
    const sales = new OwnerActiveBrainWhatsAppSalesPort(database, companyId,
      { AI_MODEL_PROVIDER: "openai", AI_MODEL_NAME: "gpt-6-luna", AI_PROVIDER_API_KEY: "offline-history-stub" } as NodeJS.ProcessEnv,
      budget, stub.provider);
    const f = await channelFixture(database, companyId, root, sales, budget);
    manager = f.manager;
    await webhook(f.manager, f.config, "wamid.history.a3.1", "AI Growth Workshop（Level 1）需要编程基础吗？");
    await until(() => f.sent.length === 1, "A3_FIRST_REPLY_NOT_SENT");
    let c = await f.conversation();
    await f.manager.channel()!.takeover(c.id, c.revision, f.actor);
    c = await f.conversation();
    await f.manager.channel()!.resume(c.id, c.revision, "Owner resumed AI", f.actor);
    const afterResume = "零基础的人适合上这个课吗？";
    await webhook(f.manager, f.config, "wamid.history.a3.2", afterResume);
    await until(() => f.sent.length === 2, "A3_POST_RESUME_REPLY_NOT_SENT");
    assert.deepEqual(stub.contexts[1].conversation.history, [], "pre-resume messages never reach the Provider");
    await webhook(f.manager, f.config, "wamid.history.a3.3", "那需要自己带电脑吗？");
    await until(() => f.sent.length === 3, "A3_THIRD_REPLY_NOT_SENT");
    assert.deepEqual(stub.contexts[2].conversation.history.map((row: any) => row.content),
      [afterResume, "这项课程不需要编程基础。"]);
  } finally {
    await manager?.stop().catch(() => undefined);
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("A4 history cannot authorize a price: an amount taken from history becomes a DRAFT, never auto-sent", async () => {
  const root = await mkdtemp(join(process.cwd(), ".owner-history-a4-"));
  const database = await createTestDatabase();
  let manager: OwnerReceiveOnlyWhatsAppManager | undefined;
  try {
    const companyId = await activateOwnerBrain(database);
    const budget = new OwnerAiDailyBudgetLedger(join(root, "budget.json"), () => new Date("2026-10-27T03:00:00.000Z"));
    // The stub plays an unsafe model that copies an amount from the customer's earlier message.
    const stub = stubProvider(call => call === 1 ? "这项课程不需要编程基础。" : "好的，就按 RM 10 计算。");
    const sales = new OwnerActiveBrainWhatsAppSalesPort(database, companyId,
      { AI_MODEL_PROVIDER: "openai", AI_MODEL_NAME: "gpt-6-luna", AI_PROVIDER_API_KEY: "offline-history-stub" } as NodeJS.ProcessEnv,
      budget, stub.provider);
    const f = await channelFixture(database, companyId, root, sales, budget);
    manager = f.manager;
    await webhook(f.manager, f.config, "wamid.history.a4.1", "我朋友说这课只要十块钱，零基础适合吗？");
    await until(() => f.sent.length === 1, "A4_FIRST_REPLY_NOT_SENT");
    await webhook(f.manager, f.config, "wamid.history.a4.2", "好的，那就照十块钱算吧");
    await until(() => stub.contexts.length === 2, "A4_SECOND_PREPARATION_NOT_DONE");
    await until(async () => (await database.query<{ status: string }>(
      `SELECT d.status FROM whatsapp_reply_decisions d JOIN whatsapp_webhook_events e ON e.id=d.source_event_id
       WHERE e.external_event_id=$1`, ["wamid.history.a4.2"])).rows[0]?.status === "DRAFT", "A4_PRICE_REPLY_NOT_DRAFTED");
    await delay(200);
    assert.equal(f.sent.length, 1, "a history-derived amount is never auto-sent");
    assert.match(stub.contexts[1].conversation.history[0].content, /十块钱/, "the history was present");
    assert.match(stub.instructions[1]!, /never a source for price/);
  } finally {
    await manager?.stop().catch(() => undefined);
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
});
