import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

import type { ProviderFetch } from "../../core/agent-runtime/providers/openai-responses-provider.adapter.js";
import { discussionBrainDemand } from "../../core/company-brain/discussion-brain-demand.js";
import { DiscussionBrainReader } from "../../core/company-brain/discussion-brain-reader.js";
import { OwnerActiveBrainWhatsAppSalesPort, OWNER_SALES_LIVE_STATUS_FACT_SOURCE_REFS, ownerSalesLiveStatusUnanswered }
  from "../../integrations/sales-consultant/owner-active-brain-whatsapp-sales-port.js";
import type { SalesProductionChannelPort } from "../../integrations/sales-consultant/production-channel-port.js";
import { OwnerAiDailyBudgetLedger } from "../../integrations/whatsapp-cloud/owner-ai-daily-budget.js";
import { OwnerChannelVault } from "../../integrations/whatsapp-cloud/owner-channel-vault.js";
import { OwnerReceiveOnlyWhatsAppManager } from "../../integrations/whatsapp-cloud/owner-receive-manager.js";
import { WhatsAppChannelPersistence } from "../../integrations/whatsapp-cloud/persistence.js";
import type { PortableCompanyBrainPackageV1, PortableJsonValue } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";

// Generic quantity questions, for any business (products, services, food, classes). Synthetic small-restaurant data
// only (not a course), local PGlite, fake WhatsApp transport, stub Provider. No network.
// Rule: a fixed fact the Brain states (a maximum, a daily limit, a size) is answered as written; a live status
// (still available now, how many are left) needs a fact that states it, otherwise the AI hands off to a human.
type MutablePackage = PortableCompanyBrainPackageV1 & Record<string, unknown>;
function upsert(value: MutablePackage, moduleId: string, questionId: string, answer: PortableJsonValue,
  knowledgeType: "long_term" | "operating" = "long_term") {
  const module = value.modules.find(candidate => candidate.moduleId === moduleId);
  assert.ok(module, moduleId);
  const row = { questionId, question: `Synthetic ${moduleId}.${questionId}`, tier: "core" as const, required: true,
    knowledgeType, originalLanguage: "zh", originalAnswer: answer, structuredAnswer: answer, verification: "HUMAN_ANSWER" as const };
  const existing = module.answers.find(candidate => candidate.questionId === questionId);
  if (existing) Object.assign(existing, row); else module.answers.push(row);
}
const capacity = "包厢最多坐 12 人；招牌鸡饭每日限量 50 份（合成）";
function prepareRestaurant(value: PortableCompanyBrainPackageV1) {
  const brain = value as MutablePackage;
  upsert(brain, "foundation", "business_intro", "合成测试用的小餐馆，只用于离线测试。");
  upsert(brain, "products", "main_offer", "招牌海南鸡饭（合成）");
  upsert(brain, "products", "offer_summary", "主打海南鸡饭，也提供包厢聚餐（合成）");
  upsert(brain, "products", "product_variants", ["小份 300g", "大份 500g"]);
  upsert(brain, "operations", "capacity_limits", capacity, "operating");
  upsert(brain, "operations", "operating_hours", "每天 11:00–21:00（合成）", "operating");
}
type Database = Awaited<ReturnType<typeof createTestDatabase>>;
async function restaurant(database: Database) {
  const companyId = randomUUID();
  await activateSyntheticPortableCompanyBrain(database, companyId, { preparePackage: prepareRestaurant,
    now: "2026-11-07T03:00:00.000Z", businessName: "Synthetic Chicken Rice House" });
  return companyId;
}

// Date and schedule questions, for any business. Synthetic training studio (generic class names, not a real course).
// Many other filled fields also mention 课程/什么, so before the time words the schedule field lost its place in the
// 12-item AI context and the AI handed off with BRAIN_INFO_MISSING.
const schedule = "入门班：每周二、四晚上 8–11 点；进阶班：每周三、日下午 2–6 点（合成）";
function prepareStudio(value: PortableCompanyBrainPackageV1) {
  const brain = value as MutablePackage;
  upsert(brain, "foundation", "business_intro", "我们提供实操课程（合成）");
  upsert(brain, "foundation", "industry", "课程培训");
  upsert(brain, "foundation", "service_area", "合成市，线下课程");
  upsert(brain, "products", "main_offer", "入门课程 A 与进阶课程 B（合成）");
  upsert(brain, "products", "offer_summary", "两门课程：入门课程讲基础操作，进阶课程做实际项目，适合零基础学员（合成）");
  upsert(brain, "products", "offer_includes", ["课程讲义", "课程录像", "课后问答群"]);
  upsert(brain, "products", "offer_excludes", "不包含一对一辅导（合成）");
  upsert(brain, "products", "delivery_method", "线下课程，地点：合成市中心教室");
  upsert(brain, "products", "delivery_duration", "入门课程 3 小时；进阶课程 4 小时（合成）");
  upsert(brain, "products", "customer_preparation", "请自备笔记本电脑，零基础也可以参加课程");
  upsert(brain, "products", "availability", schedule, "operating");
  upsert(brain, "products", "product_variants", ["入门课程", "进阶课程"]);
  upsert(brain, "products", "other_offers", "企业内训课程（合成）");
  upsert(brain, "faq", "top_faq", ["零基础可以上课吗？｜可以，课程从基础开始", "需要带什么？｜笔记本电脑", "课程有录像吗？｜有"]);
  for (const questionId of ["price_faq", "result_faq", "process_faq", "objections", "cannot_answer"])
    upsert(brain, "faq", questionId, `学员常问：课程的${questionId}是什么？（合成）`);
}
async function studio(database: Database) {
  const companyId = randomUUID();
  await activateSyntheticPortableCompanyBrain(database, companyId, { preparePackage: prepareStudio,
    now: "2026-11-08T03:00:00.000Z", businessName: "Synthetic Training Studio" });
  return companyId;
}
const timeQuestions = ["请问课程什么时候开始？", "下一期什么时候开课？", "几号开课？", "上课时间是什么？",
  "When does the course start?", "What is the class schedule?"];

const fixedLimitQuestions = ["包厢最多可以坐几个人？", "你们的招牌鸡饭每天限量多少份？", "一桌的人数上限是多少？",
  "What is the maximum group size for the private room?", "How many people can the private room hold?", "Is there a daily limit?"];
const liveQuestions = ["今晚包厢还有位子吗？", "招牌鸡饭今天还剩几份？", "现在还有没有货？", "有库存吗？", "Is the chicken rice still available?",
  "How many portions are left today?", "Are there any tables left tonight?", "Is it sold out?", "Is this in stock?"];

test("quantity questions read the operations module; live-status questions are flagged, fixed-limit questions are not", () => {
  for (const question of [...fixedLimitQuestions, ...liveQuestions]) {
    const demand = discussionBrainDemand(question);
    assert.equal(demand.scope, "COMPANY", question);
    assert.ok(demand.modules.includes("operations"), `${question} reads operations`);
  }
  for (const question of fixedLimitQuestions) assert.equal(discussionBrainDemand(question).liveAvailabilityQuestion, false, question);
  for (const question of liveQuestions) assert.equal(discussionBrainDemand(question).liveAvailabilityQuestion, true, question);
  for (const question of ["你们的营业时间是几点？", "你们卖什么？"]) assert.equal(discussionBrainDemand(question).liveAvailabilityQuestion, false, question);
});

test("retrieval rules are generic: no product or course names; prerequisite questions read products and FAQ", async () => {
  const source = await readFile(join(process.cwd(), "core/company-brain/discussion-brain-demand.ts"), "utf8");
  assert.doesNotMatch(source, /Growth\\s\*Workshop|Growth\s*Workshop|Practical|AI\\s\*Business\\s\*System|AI\s*Business\s*System|NexRep/i);
  for (const question of ["需要什么基础吗？", "要不要有经验？", "适合新手吗？", "Is it suitable for beginners?", "Any prerequisites?"]) {
    const demand = discussionBrainDemand(question);
    assert.ok(demand.modules.includes("products") && demand.modules.includes("faq"), question);
  }
});

test("date and schedule questions read products and operations; they are not live-status questions", () => {
  for (const question of timeQuestions) {
    const demand = discussionBrainDemand(question);
    assert.equal(demand.scope, "COMPANY", question);
    assert.ok(demand.modules.includes("products") && demand.modules.includes("operations"), `${question} reads products and operations`);
    assert.equal(demand.liveAvailabilityQuestion, false, `${question} is not a live-status question`);
  }
});

test("the AI reads the filled schedule field for date questions, even when many other fields match the question", async () => {
  const database = await createTestDatabase();
  try {
    await studio(database);
    const reader = new DiscussionBrainReader(database);
    for (const question of timeQuestions) {
      const result = await reader.read("sales", discussionBrainDemand(question), question);
      const given = result.brain?.knowledge.map(item => item.source.sourceRef) ?? [];
      assert.ok(given.includes("products.availability"), `${question}: the AI gets the schedule`);
      assert.ok(result.answerabilitySourceRefs.includes("products.availability"), `${question}: and may cite it`);
      assert.equal(result.brain?.knowledge.find(item => item.source.sourceRef === "products.availability")?.state, "CONFIRMED");
    }
  } finally { await database.close(); }
});

test("the AI reads the filled limit and size fields for generic quantity and size questions", async () => {
  const database = await createTestDatabase();
  try {
    await restaurant(database);
    const reader = new DiscussionBrainReader(database);
    const read = async (question: string) => {
      const result = await reader.read("sales", discussionBrainDemand(question), question);
      return { given: result.brain?.knowledge.map(item => item.source.sourceRef) ?? [], answerable: result.answerabilitySourceRefs };
    };
    for (const question of [...fixedLimitQuestions, ...liveQuestions]) {
      const result = await read(question);
      assert.ok(result.given.includes("operations.capacity_limits"), `${question}: the AI gets the limits`);
      assert.ok(result.answerable.includes("operations.capacity_limits"), `${question}: and may cite them`);
    }
    for (const question of ["鸡饭有哪些规格？", "What sizes do you have?"]) {
      const result = await read(question);
      assert.ok(result.given.includes("products.product_variants"), `${question}: the AI gets the sizes`);
    }
  } finally { await database.close(); }
});

// WhatsApp harness (same shape as the other Owner WhatsApp tests).
const origin = "https://owner-quantity.example.test";
const recipient = "6597654321";
const secrets = { metaAppSecret: "synthetic-quantity-meta-secret", accessToken: "synthetic-quantity-access-token",
  webhookVerifyToken: "synthetic-quantity-verify-token" };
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
const environment = { AI_MODEL_PROVIDER: "openai", AI_MODEL_NAME: "gpt-6-luna", AI_PROVIDER_API_KEY: "offline-quantity-stub" } as NodeJS.ProcessEnv;
async function channel(database: Database, companyId: string, root: string, sales: SalesProductionChannelPort, budget: OwnerAiDailyBudgetLedger) {
  const connectionId = randomUUID(), config = configuration(connectionId);
  await new WhatsAppChannelPersistence(database).configure({ id: connectionId, companyId, metaAppId: config.metaAppId,
    businessAccountId: config.businessAccountId, wabaId: config.wabaId, phoneNumberId: config.phoneNumberId,
    webhookPublicUrl: config.webhookPublicUrl, credentialReference: "quantity-test-vault" });
  await database.query(`UPDATE whatsapp_channel_connections SET state='CONNECTED',transport_mode='PURE_CLOUD',cloud_api_confirmed_at=CURRENT_TIMESTAMP,
    cloud_api_confirmation_reference='QUANTITY_OFFLINE' WHERE id=$1`, [connectionId]);
  const vault = new OwnerChannelVault(join(root, "channel.key"), join(root, "channel.json"), origin);
  await vault.save(config);
  const sent: string[] = [];
  const manager = new OwnerReceiveOnlyWhatsAppManager(database, vault, async (_url, init) => {
    sent.push(JSON.parse(String(init.body)).text?.body);
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: `wamid.quantity.out.${sent.length}` }] }) };
  }, environment, sales, budget);
  await manager.enableControlledAi(recipient);
  const mode = async () => (await database.query<{ mode: string }>("SELECT owner_mode AS mode FROM whatsapp_conversation_ownership LIMIT 1")).rows[0]?.mode;
  return { manager, config, sent, mode };
}

// The stub follows the supplied rules the way the real model is told to: it answers a fixed limit from the supplied
// fact, and asks for a Human when liveAvailabilityQuestion=true and no supplied fact states a live status.
type StubOutput = { reply: string; requiresHuman: boolean; groundingSourceRefs: string[]; discussionStatus: string };
function stubProvider(answer: (instructions: string, context: any) => StubOutput) {
  const calls: { instructions: string; context: any }[] = [];
  const provider: ProviderFetch = async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    const context = JSON.parse(request.input).context, instructions = String(request.instructions ?? "");
    calls.push({ instructions, context });
    const output = answer(instructions, context);
    return new Response(JSON.stringify({ id: `resp_quantity_${calls.length}`, model: "gpt-6-luna", service_tier: "default", status: "completed",
      usage: { input_tokens: 1200, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 }, output_tokens: 80, total_tokens: 1280 },
      output_text: JSON.stringify(output) }), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { provider, calls };
}
function ruleFollowingProvider() {
  return stubProvider((instructions, context) => {
    const fact = context.activeCompanyBrainRoleProjection?.knowledge?.find((item: any) => item.source.sourceRef === "operations.capacity_limits");
    const live = /liveAvailabilityQuestion=true/.test(instructions);
    return !live && fact
      ? { reply: `我们的资料写着：${fact.value}`, requiresHuman: false, groundingSourceRefs: ["operations.capacity_limits"], discussionStatus: "DISCUSSION" }
      : { reply: "这需要同事确认现在的情况。", requiresHuman: true, groundingSourceRefs: [], discussionStatus: "ASK_HUMAN" };
  });
}
// Negative case: the model ignores the live-status rule and states a remaining number it does not have.
const inventedRemaining = "还有 20 个位，欢迎过来！";
function ruleBreakingProvider() {
  return stubProvider(() => ({ reply: inventedRemaining, requiresHuman: false, groundingSourceRefs: ["operations.capacity_limits"],
    discussionStatus: "DISCUSSION" }));
}

async function whatsapp(name: string, question: string, stub = ruleFollowingProvider(), company = restaurant) {
  const root = await mkdtemp(join(process.cwd(), `.owner-quantity-${name}-`));
  const database = await createTestDatabase();
  let manager: OwnerReceiveOnlyWhatsAppManager | undefined;
  try {
    const companyId = await company(database);
    const budget = new OwnerAiDailyBudgetLedger(join(root, "budget.json"), () => new Date("2026-11-07T03:00:00.000Z"));
    const f = await channel(database, companyId, root, new OwnerActiveBrainWhatsAppSalesPort(database, companyId, environment, budget, stub.provider), budget);
    manager = f.manager;
    await webhook(f.manager, f.config, `wamid.quantity.${name}`, question);
    await until(async () => f.sent.length > 0 || await f.mode() === "WAITING_HUMAN", `${name}_NO_OUTCOME`);
    const liveStatusEvents = (await database.query<{ payload: any }>(
      "SELECT payload FROM activity_events WHERE event_type='OWNER_SALES_LIVE_STATUS_HANDOFF'")).rows.map(row => row.payload);
    return { sent: [...f.sent], mode: await f.mode(), calls: stub.calls, liveStatusEvents };
  } finally {
    await manager?.stop().catch(() => undefined);
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
}

test("WhatsApp: a fixed limit written in the Brain is answered as written", async () => {
  const result = await whatsapp("fixed", "包厢最多可以坐几个人？");
  assert.deepEqual(result.sent, [`我们的资料写着：${capacity}`]);
  assert.equal(result.mode, "AI");
  assert.equal(result.calls.length, 1);
  const [call] = result.calls;
  assert.ok(call!.context.activeCompanyBrainRoleProjection.knowledge.some((item: any) => item.source.sourceRef === "operations.capacity_limits"));
  assert.match(call!.instructions, /liveAvailabilityQuestion=false/);
  assert.match(call!.instructions, /A fixed fact written in the supplied ACTIVE Brain .* may be stated exactly as written/);
  assert.doesNotMatch(call!.instructions, /seat availability/, "no blanket 'seat availability needs a human' rule");
  assert.deepEqual(result.liveStatusEvents, [], "the live-status gate does not touch a fixed-limit question");
});

test("WhatsApp: a live remaining-quantity question hands off when the Brain has no live status", async () => {
  for (const [name, question] of [["live-zh", "招牌鸡饭今天还剩几份？"], ["live-en", "Are there any tables left tonight?"]] as const) {
    const result = await whatsapp(name, question);
    assert.deepEqual(result.sent, [], `${question}: nothing is sent to the customer`);
    assert.equal(result.mode, "WAITING_HUMAN", `${question}: a human takes over`);
    assert.ok(result.calls.length >= 1);
    for (const call of result.calls) {
      assert.match(call.instructions, /liveAvailabilityQuestion=true/);
      assert.match(call.instructions, /A fixed limit, capacity, schedule or opening hours is not a live status: never infer what is left from it/);
      assert.ok(call.context.activeCompanyBrainRoleProjection.knowledge.some((item: any) => item.source.sourceRef === "operations.capacity_limits"),
        "the fixed limit is supplied, but it does not answer what is left");
    }
  }
});

test("live-status gate: no field in the Brain states a live status, so every live question is unanswered", () => {
  assert.equal(OWNER_SALES_LIVE_STATUS_FACT_SOURCE_REFS.size, 0);
  assert.equal(ownerSalesLiveStatusUnanswered(true, ["operations.capacity_limits", "operations.operating_hours", "products.availability"]), true);
  assert.equal(ownerSalesLiveStatusUnanswered(true, []), true);
  assert.equal(ownerSalesLiveStatusUnanswered(false, ["operations.capacity_limits"]), false);
});

test("WhatsApp negative: the model says '还有 20 个位' with requiresHuman=false; the code still hands off and sends nothing", async () => {
  for (const [name, question] of [["gate-zh", "今晚包厢还有位子吗？"], ["gate-zh2", "招牌鸡饭今天还剩几份？"],
    ["gate-en", "Are there any tables left tonight?"]] as const) {
    const result = await whatsapp(name, question, ruleBreakingProvider());
    assert.deepEqual(result.sent, [], `${question}: the invented remaining number is never sent`);
    assert.equal(result.mode, "WAITING_HUMAN", `${question}: a human takes over`);
    assert.equal(result.calls.length, 1, `${question}: no answerability review after the gate`);
    assert.equal(result.liveStatusEvents.length, 1);
    assert.equal(result.liveStatusEvents[0].modelRequiresHuman, false, "the model did not ask for a human; the code did");
    assert.deepEqual(result.liveStatusEvents[0].groundingSourceRefs, ["operations.capacity_limits"]);
  }
});

test("WhatsApp: an English fixed-limit question is still answered; the gate acts only on live-status questions", async () => {
  const result = await whatsapp("fixed-2", "What is the maximum group size for the private room?");
  assert.deepEqual(result.sent, [`我们的资料写着：${capacity}`]);
  assert.equal(result.mode, "AI");
  assert.deepEqual(result.liveStatusEvents, []);
});

// Schedule stub: answers from the supplied schedule field the way the real model is told to, cites it, and asks
// for a Human when no schedule is supplied or the turn is a live-status question.
function scheduleProvider() {
  return stubProvider((instructions, context) => {
    const fact = context.activeCompanyBrainRoleProjection?.knowledge?.find((item: any) => item.source.sourceRef === "products.availability");
    return !/liveAvailabilityQuestion=true/.test(instructions) && fact
      ? { reply: `上课时间：${fact.value}`, requiresHuman: false, groundingSourceRefs: ["products.availability"], discussionStatus: "DISCUSSION" }
      : { reply: "这需要同事确认。", requiresHuman: true, groundingSourceRefs: [], discussionStatus: "ASK_HUMAN" };
  });
}

test("WhatsApp: a date question is answered from the schedule field; the live-status gate does not fire", async () => {
  for (const [name, question] of [["time-zh", "请问课程什么时候开始？"], ["time-en", "When does the course start?"]] as const) {
    const result = await whatsapp(name, question, scheduleProvider(), studio);
    assert.deepEqual(result.sent, [`上课时间：${schedule}`], question);
    assert.equal(result.mode, "AI", question);
    assert.equal(result.calls.length, 1, question);
    assert.match(result.calls[0]!.instructions, /liveAvailabilityQuestion=false/);
    assert.deepEqual(result.liveStatusEvents, [], `${question}: no live-status handoff`);
  }
});
