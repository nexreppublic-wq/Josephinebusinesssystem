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
import { SalesPlaybookService } from "../../integrations/sales-consultant/sales-playbook-service.js";
import { whatsAppPlainText } from "../../integrations/sales-consultant/whatsapp-plain-text.js";
import { OwnerAiDailyBudgetLedger } from "../../integrations/whatsapp-cloud/owner-ai-daily-budget.js";
import { OwnerChannelVault } from "../../integrations/whatsapp-cloud/owner-channel-vault.js";
import { OwnerReceiveOnlyWhatsAppManager } from "../../integrations/whatsapp-cloud/owner-receive-manager.js";
import { WhatsAppChannelPersistence } from "../../integrations/whatsapp-cloud/persistence.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";

// v2.3.3 (Owner 2026-11-10): the AI moves through the playbook stages, a follow-up is only a reply the AI reports as
// steering back, nothing from before the playbook counts, enrolment questions collect details without a handoff, and
// replies are WhatsApp text. Synthetic only: local PGlite, scripted stub Provider, fake WhatsApp transport. No network.
const origin = "https://owner-playbook-progress.example.test";
const recipient = "6597654321";
const secrets = { metaAppSecret: "synthetic-progress-meta-secret", accessToken: "synthetic-progress-access-token",
  webhookVerifyToken: "synthetic-progress-verify-token" };
const STAGES = [
  { stageId: "intro", goal: "介绍课程和最近的上课日期（只用已确认的资料）", questions: ["您对哪一门课程有兴趣？"] },
  { stageId: "interest", goal: "了解客户想什么时候开始", questions: ["您希望什么时候开始？"] },
  { stageId: "hesitate", goal: "客户犹豫时分享学员作品，再邀请登记", questions: ["要不要先帮您登记资料？"] },
  { stageId: "signup", goal: "收集客户的姓名和电话", questions: ["方便留下您的姓名和电话吗？"] },
];
type Scripted = { reply: string; stage?: string; pulled?: boolean; requiresHuman?: boolean };
// The stub model's answer for each customer message (what a model following the instructions would report).
const SCRIPT: Record<string, Scripted> = {
  "以前的问题一": { reply: "好的，这是以前的回答一。" },
  "以前的问题二": { reply: "好的，这是以前的回答二。" },
  "以前的问题三": { reply: "好的，这是以前的回答三。" },
  "你好": { reply: "**欢迎**！我们有三门课程。\n# 最近日期\n* 周六 10 月 1 日\n[课程介绍](https://brochure.example.test/a)\n您对哪一门课程有兴趣？", stage: "intro" },
  "有什么课程": { reply: "我们有三门课程，最近一班是 10 月 1 日。您希望什么时候开始？", stage: "interest" },
  "我考虑一下": { reply: "没问题。很多学员是先看作品再决定的。要不要先帮您登记资料？", stage: "hesitate", pulled: true },
  "我再想想": { reply: "好的，不急。学员作品都在这里。要不要先帮您登记资料？", stage: "hesitate", pulled: true },
  "还要再想": { reply: "明白，您慢慢看。您希望什么时候开始？", stage: "interest" },
  "怎样报名？": { reply: "报名很简单：先留下资料，我们再把步骤发给您。方便留下您的姓名和电话吗？", stage: "signup" },
  "随便问问": { reply: "当然可以问。您对哪一门课程有兴趣？", stage: "bogus" },
  "还有位子吗？": { reply: "有的。", stage: "signup" },
};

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
  for (let index = 0; index < 240; index++) { if (await work()) return; await delay(25); }
  throw new Error(code);
}
function configuration(connectionId: string) {
  return { connectionId, metaAppId: "10002", businessAccountId: "20002", wabaId: "30002", phoneNumberId: "40002",
    graphApiVersion: "v99.0", webhookPublicUrl: `${origin}/webhooks/whatsapp`, ...secrets };
}

async function setup(root: string) {
  const database = await createTestDatabase(), companyId = randomUUID();
  await activateSyntheticPortableCompanyBrain(database, companyId, {});
  const playbooks = new SalesPlaybookService(database);
  const connectionId = randomUUID(), config = configuration(connectionId);
  await new WhatsAppChannelPersistence(database).configure({ id: connectionId, companyId, metaAppId: config.metaAppId,
    businessAccountId: config.businessAccountId, wabaId: config.wabaId, phoneNumberId: config.phoneNumberId,
    webhookPublicUrl: config.webhookPublicUrl, credentialReference: "progress-test-vault" });
  await database.query(`UPDATE whatsapp_channel_connections SET state='CONNECTED',transport_mode='PURE_CLOUD',cloud_api_confirmed_at=CURRENT_TIMESTAMP,
    cloud_api_confirmation_reference='PROGRESS_OFFLINE' WHERE id=$1`, [connectionId]);
  const vault = new OwnerChannelVault(join(root, "channel.key"), join(root, "channel.json"), origin);
  await vault.save(config);
  const calls: { message: string; context: any; instructions: string; schema: any }[] = [], sent: string[] = [];
  const provider: ProviderFetch = async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    const context = JSON.parse(request.input).context, message = String(context.conversation.currentHumanMessage);
    const schema = request.text.format.schema;
    calls.push({ message, context, instructions: String(request.instructions ?? ""), schema });
    const scripted = SCRIPT[message] ?? { reply: "好的。" };
    const progress = schema.properties.playbookStageId
      ? { playbookStageId: scripted.stage ?? "NONE", pulledBackToGoal: scripted.pulled === true } : {};
    return new Response(JSON.stringify({ id: `resp_progress_${calls.length}`, model: "gpt-6-luna", service_tier: "default", status: "completed",
      usage: { input_tokens: 1200, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 }, output_tokens: 80, total_tokens: 1280 },
      output_text: JSON.stringify({ reply: scripted.reply, requiresHuman: scripted.requiresHuman === true, groundingSourceRefs: [],
        discussionStatus: scripted.requiresHuman ? "ASK_HUMAN" : "DISCUSSION", ...progress }) }),
    { status: 200, headers: { "content-type": "application/json" } });
  };
  const budget = new OwnerAiDailyBudgetLedger(join(root, "budget.json"));
  const environment = { AI_MODEL_PROVIDER: "openai", AI_MODEL_NAME: "gpt-6-luna", AI_PROVIDER_API_KEY: "offline-progress-stub" } as NodeJS.ProcessEnv;
  const sales = new OwnerActiveBrainWhatsAppSalesPort(database, companyId, environment, budget, provider);
  const manager = new OwnerReceiveOnlyWhatsAppManager(database, vault, async (_url, init) => {
    sent.push(JSON.parse(String(init.body)).text?.body);
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: `wamid.progress.out.${sent.length}` }] }) };
  }, environment, sales, budget);
  await manager.enableControlledAi(recipient);
  const activate = async (name: string) => {
    const draft = await playbooks.createDraft({ companyId, name, naturalLanguageIntent: "", actorId: "playbook-owner",
      playbook: { mode: "CUSTOM", stages: STAGES, doNotTeachFree: [], followUpMaxCount: 2,
        handoffRules: [{ ruleId: "group", label: "团体报名交给真人", keywords: ["团体报名"] }] } });
    await playbooks.preview(companyId, draft.workflowId);
    await playbooks.approve({ companyId, workflowId: draft.workflowId, reviewerId: "playbook-owner" });
    await playbooks.activate({ companyId, workflowId: draft.workflowId, actorId: "playbook-owner" });
  };
  let counter = 0;
  const say = async (text: string) => {
    const before = sent.length;
    await webhook(manager, config, `wamid.progress.${++counter}`, text);
    await until(() => sent.length === before + 1, `REPLY_NOT_SENT_${text}`);
    return { call: calls.at(-1)!, text: sent.at(-1)! };
  };
  const mode = async () => (await database.query<{ mode: string }>("SELECT owner_mode AS mode FROM whatsapp_conversation_ownership LIMIT 1")).rows[0]?.mode ?? null;
  return { database, manager, config, calls, sent, activate, say, mode, webhook: (id: string, text: string) => webhook(manager, config, id, text) };
}

test("Markdown becomes WhatsApp text; letters, digits, amounts and currencies stay exactly as written", () => {
  assert.equal(whatsAppPlainText("**欢迎**！\n# 最近日期\n* 周六 10 月 1 日\n[课程介绍](https://brochure.example.test/a)\n`代码`"),
    "*欢迎*！\n最近日期\n• 周六 10 月 1 日\n课程介绍 https://brochure.example.test/a\n代码");
  assert.equal(whatsAppPlainText("__重点__ 和 ~~旧~~"), "*重点* 和 ~旧~");
  assert.equal(whatsAppPlainText("```json\n{\"a\":1}\n```"), "{\"a\":1}");
  assert.equal(whatsAppPlainText("*已经是 WhatsApp 格式*\n1. 第一\n- 第二\n#2 课程"), "*已经是 WhatsApp 格式*\n1. 第一\n- 第二\n#2 课程");
  assert.equal(whatsAppPlainText("```"), "```", "a reply never becomes empty");
  const money = /(?:\b[A-Z]{3}|\bRM|[$€£])\s*\d(?:[\d,.]*\d)?|\d(?:[\d,.]*\d)?\s*(?:[A-Z]{3}\b|RM\b)/gu;
  for (const sample of ["学费 **RM 1,280.00**（约 USD 300）", "## 价格\n* $99.90 / 2 人\n`SGD 45`", "**1,280 MYR** 与 __€12__"]) {
    const after = whatsAppPlainText(sample);
    assert.deepEqual(after.match(money), sample.match(money), sample);
    assert.equal(after.replace(/\D/gu, ""), sample.replace(/\D/gu, ""), `digits unchanged: ${sample}`);
  }
});

test("the AI moves through the stages: old replies never count, only reported steering back counts, the stage carries over", async () => {
  const root = await mkdtemp(join(process.cwd(), ".owner-playbook-progress-"));
  const f = await setup(root);
  try {
    // A conversation that started before the playbook was enabled (three AI replies already).
    for (const text of ["以前的问题一", "以前的问题二", "以前的问题三"]) await f.say(text);
    assert.equal(f.calls[0]!.schema.properties.playbookStageId, undefined, "no playbook: the reply contract is unchanged");
    assert.equal(f.calls[0]!.context.salesPlaybook, undefined);
    await f.activate("流程 v1");

    const hello = await f.say("你好");
    const playbook = hello.call.context.salesPlaybook;
    assert.deepEqual(playbook.followUp, { used: 0, max: 2, limitReached: false, proactiveMessages: false });
    assert.equal(playbook.currentStageId, null, "start at the first stage");
    assert.deepEqual(hello.call.schema.properties.playbookStageId.enum, ["intro", "interest", "hesitate", "signup", "NONE"]);
    assert.ok(hello.call.schema.required.includes("playbookStageId") && hello.call.schema.required.includes("pulledBackToGoal"));
    for (const rule of [/required conversation procedure/, /ends with exactly one question from the current stage or the next stage/,
      /include them in this reply/, /Never add an offer of team-member help as a general closing line/,
      /write plain text\. No Markdown/]) assert.match(hello.call.instructions, rule);
    assert.doesNotMatch(hello.call.instructions, /offer that a team member can help/);
    assert.equal(hello.text, "*欢迎*！我们有三门课程。\n最近日期\n• 周六 10 月 1 日\n课程介绍 https://brochure.example.test/a\n您对哪一门课程有兴趣？",
      "the customer receives WhatsApp text, not Markdown");

    assert.equal((await f.say("有什么课程")).call.context.salesPlaybook.currentStageId, "intro", "the previous stage is carried over");
    const hesitate = await f.say("我考虑一下");
    assert.equal(hesitate.call.context.salesPlaybook.currentStageId, "interest");
    assert.equal(hesitate.call.context.salesPlaybook.followUp.used, 0);
    assert.equal((await f.say("我再想想")).call.context.salesPlaybook.followUp.used, 1, "one reported steering back");
    const limit = await f.say("还要再想");
    assert.deepEqual(limit.call.context.salesPlaybook.followUp, { used: 2, max: 2, limitReached: true, proactiveMessages: false });
    assert.match(limit.call.instructions, /The limit is reached: answer the customer, do not urge or steer back/);
    assert.match(limit.call.instructions, /The limit is not a reason to mention a team member/);
    assert.equal(limit.text, SCRIPT["还要再想"]!.reply, "at the limit the AI still answers");

    // Asking how to sign up collects the customer's details; it is not a handoff.
    const signup = await f.say("怎样报名？");
    assert.match(signup.call.instructions, /collecting the customer's own name and phone number for the next step are information collection, not an enrolment commitment/);
    assert.match(signup.call.instructions, /Never say that an enrolment is confirmed or successful, or that a place is reserved or held/);
    assert.equal(signup.text, SCRIPT["怎样报名？"]!.reply);
    assert.equal(await f.mode(), "AI");

    // A stage the playbook does not have is recorded as unknown; the next turn starts over from the first stage.
    await f.say("随便问问");
    const next = await f.say("你好");
    assert.equal(next.call.context.salesPlaybook.currentStageId, null);

    // A newly activated playbook version starts its own count.
    await f.activate("流程 v2");
    const fresh = await f.say("我考虑一下");
    assert.deepEqual([fresh.call.context.salesPlaybook.version, fresh.call.context.salesPlaybook.followUp.used,
      fresh.call.context.salesPlaybook.currentStageId], [2, 0, null]);
    const reports = (await f.database.query<{ payload: any }>(
      "SELECT payload FROM activity_events WHERE event_type='OWNER_SALES_PLAYBOOK_PROGRESS' ORDER BY occurred_at,id")).rows.map((row) => row.payload);
    assert.equal(reports.length, 9,"one report per sent playbook reply, none for the three earlier replies");
    assert.ok(reports.every((report) => report.externalWrites === false && typeof report.externalMessageId === "string"));
  } finally {
    await f.manager.stop().catch(() => undefined);
    await f.database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("safety lines stay: a live-status question and a must-handoff rule still go to a Human", async () => {
  const root = await mkdtemp(join(process.cwd(), ".owner-playbook-progress-safe-"));
  const f = await setup(root);
  try {
    await f.activate("流程 v1");
    await f.say("你好");
    // Live status: the stub even claims "有的", the code still hands off and sends nothing.
    const calls = f.calls.length, sent = f.sent.length;
    await f.webhook("wamid.progress.seat", "还有位子吗？");
    await until(async () => (await f.mode()) === "WAITING_HUMAN", "LIVE_STATUS_NOT_HANDED_OFF");
    await delay(100);
    assert.equal(f.calls.length, calls + 1);
    assert.equal(f.sent.length, sent, "a live-status reply is never sent");
    assert.equal((await f.database.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM activity_events WHERE event_type='OWNER_SALES_LIVE_STATUS_HANDOFF'")).rows[0]!.count, 1);
    assert.equal((await f.database.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM activity_events WHERE event_type='OWNER_SALES_PLAYBOOK_PROGRESS'")).rows[0]!.count, 1,
      "a handoff records no progress");
  } finally {
    await f.manager.stop().catch(() => undefined);
    await f.database.close();
    await rm(root, { recursive: true, force: true });
  }
  const root2 = await mkdtemp(join(process.cwd(), ".owner-playbook-progress-rule-"));
  const g = await setup(root2);
  try {
    await g.activate("流程 v1");
    await g.webhook("wamid.progress.group", "我们公司想团体报名");
    await until(async () => (await g.mode()) === "WAITING_HUMAN", "RULE_NOT_HANDED_OFF");
    assert.equal(g.calls.length, 0, "a must-handoff rule hands off before any Provider call");
    assert.equal(g.sent.length, 0);
  } finally {
    await g.manager.stop().catch(() => undefined);
    await g.database.close();
    await rm(root2, { recursive: true, force: true });
  }
});
