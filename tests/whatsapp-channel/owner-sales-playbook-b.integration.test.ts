import assert from "node:assert/strict";
import { createHash, createHmac, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";

import { boundedDiscussionBrain } from "../../core/collaboration/bounded-discussion-context.js";
import type { ProviderFetch } from "../../core/agent-runtime/providers/openai-responses-provider.adapter.js";
import { PortableCompanyBrainActivationService } from "../../core/company-brain/activation/portable-company-brain-activation.service.js";
import { PortableCompanyBrainImportService } from "../../core/company-brain/import/portable-company-brain-import.service.js";
import { PortableCompanyBrainReviewService } from "../../core/company-brain/review/portable-company-brain-review.service.js";
import type { AuthorizedCompanyBrainReviewer, CompanyBrainReviewerAuthorizationPort } from "../../core/company-brain/review/portable-company-brain-reviewer-authorization.js";
import { SalesPlaybookHttpController } from "../../apps/dashboard/sales-playbook-http.js";
import { OwnerActiveBrainWhatsAppSalesPort } from "../../integrations/sales-consultant/owner-active-brain-whatsapp-sales-port.js";
import { PLAYBOOK_MANDATORY_HANDOFF_SIGNALS, SALES_PLAYBOOK_TEMPLATES } from "../../integrations/sales-consultant/sales-playbook.js";
import { SalesPlaybookService } from "../../integrations/sales-consultant/sales-playbook-service.js";
import { MANDATORY_HANDOFF_SIGNALS, SalesWorkflowConfigurationService } from "../../integrations/sales-consultant/sales-workflow-configuration.js";
import { OwnerAiDailyBudgetLedger } from "../../integrations/whatsapp-cloud/owner-ai-daily-budget.js";
import { OwnerChannelVault } from "../../integrations/whatsapp-cloud/owner-channel-vault.js";
import { OwnerReceiveOnlyWhatsAppManager } from "../../integrations/whatsapp-cloud/owner-receive-manager.js";
import { WhatsAppChannelPersistence } from "../../integrations/whatsapp-cloud/persistence.js";
import { PortableCompanyBrainPackageV1Schema, type PortableCompanyBrainPackageV1, type PortableJsonValue }
  from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";
import { activateSyntheticWhatsAppSalesBrain } from "../helpers/synthetic-whatsapp-sales-brain.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";

// Synthetic only: local PGlite, stub Provider, fake WhatsApp transport. No network.
const origin = "https://owner-playbook-b.example.test";
const recipient = "6591234567";
const secrets = { metaAppSecret: "synthetic-playbook-meta-secret", accessToken: "synthetic-playbook-access-token",
  webhookVerifyToken: "synthetic-playbook-verify-token" };
// The same Owner Company Brain file P16–P22 use (pinned SHA-256).
// Synthetic brain by default. Set NEXREP_GUARDRAIL_TEST_BRAIN_PATH to replay the same checks on a real export (local only).
const brainPath = process.env.NEXREP_GUARDRAIL_TEST_BRAIN_PATH?.trim() || null;
const brainFileSha = process.env.NEXREP_GUARDRAIL_TEST_BRAIN_SHA256?.trim() || null;
type Database = Awaited<ReturnType<typeof createTestDatabase>>;
const rejectedWith = (code: string) => (error: unknown) => String((error as { code?: unknown }).code) === code;

class Authorization implements CompanyBrainReviewerAuthorizationPort {
  constructor(readonly workspaceId: string) {}
  async authorize(value: unknown): Promise<AuthorizedCompanyBrainReviewer | null> {
    return value === "playbook-owner" ? { workspaceId: this.workspaceId, reviewerId: "playbook-owner", authority: "WORKSPACE_OWNER" } : null;
  }
}
async function activateOwnerBrain(database: Database) {
  if (!brainPath) return activateSyntheticWhatsAppSalesBrain(database);
  const raw = await readFile(brainPath);
  if (brainFileSha) assert.equal(createHash("sha256").update(raw).digest("hex"), brainFileSha);
  const value = PortableCompanyBrainPackageV1Schema.parse(JSON.parse(raw.toString("utf8")));
  const workspaceId = (await database.query<{ id: string }>("SELECT id FROM meta_workspaces WHERE deployment_default=true")).rows[0]!.id;
  const authorization = new Authorization(workspaceId), now = () => "2026-10-27T03:00:00.000Z";
  const draft = await new PortableCompanyBrainImportService(database, { now }).stage(value);
  const reviews = new PortableCompanyBrainReviewService(database, authorization, { now });
  const review = await reviews.openReview(draft.companyBrainVersionId, "playbook-owner");
  await reviews.recordDecision({ reviewTargetId: review.id, expectedDraftDigest: review.draftDigest, decision: "APPROVED" }, "playbook-owner");
  await new PortableCompanyBrainActivationService(database, authorization, { now }).activate({
    reviewTargetId: review.id, companyId: review.companyId, packageId: review.packageId, packageDigest: review.packageDigest,
    companyBrainVersionId: review.companyBrainVersionId, draftDigest: review.draftDigest, findingsDigest: review.findingsDigest,
  }, "playbook-owner");
  return value.companyId;
}

// Legacy Frozen runtime readiness (only needed for the legacy-coexistence checks), as in sales-workflow-reconfiguration.
type MutablePackage = PortableCompanyBrainPackageV1 & Record<string, unknown>;
function upsert(value: MutablePackage, moduleId: string, questionId: string, answer: PortableJsonValue) {
  const module = value.modules.find((candidate) => candidate.moduleId === moduleId);
  assert.ok(module);
  const row = { questionId, question: `Synthetic ${moduleId}.${questionId}`, tier: "core" as const, required: true,
    knowledgeType: "long_term" as const, originalLanguage: "en", originalAnswer: answer, structuredAnswer: answer, verification: "HUMAN_ANSWER" as const };
  const existing = module.answers.find((candidate) => candidate.questionId === questionId);
  if (existing) Object.assign(existing, row); else module.answers.push(row);
}
function prepareLegacySales(value: PortableCompanyBrainPackageV1) {
  const mutable = value as MutablePackage;
  upsert(mutable, "sales", "qualified_lead", "Preferred date captured");
  upsert(mutable, "sales", "unqualified_lead", "Requested course remains unclear");
  upsert(mutable, "emp_sales", "s_qualification", ["Course need captured", "Preferred date captured"]);
  upsert(mutable, "emp_sales", "s_handoff", "Human takeover is required for payment, discount, complaint and owner-only decisions.");
  upsert(mutable, "emp_sales", "s_followup", { enabled: true, intervals_minutes: [1440], max_attempts: 1,
    stop_lead_stages: ["CONVERTED", "CLOSED_LOST"], reset_attempts_on_customer_message: true });
  upsert(mutable, "emp_ads", "a_conversion_event", "Register for the selected course date");
}
async function syntheticBrain(legacyReady = false) {
  const database = await createTestDatabase(), companyId = randomUUID();
  await activateSyntheticPortableCompanyBrain(database, companyId, legacyReady ? { preparePackage: prepareLegacySales } : {});
  return { database, companyId, playbooks: new SalesPlaybookService(database), legacy: new SalesWorkflowConfigurationService(database) };
}
async function activatePlaybook(playbooks: SalesPlaybookService, companyId: string, workflowId: string) {
  await playbooks.preview(companyId, workflowId);
  await playbooks.approve({ companyId, workflowId, reviewerId: "playbook-owner" });
  return playbooks.activate({ companyId, workflowId, actorId: "playbook-owner" });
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
  for (let index = 0; index < 240; index++) { if (await work()) return; await delay(25); }
  throw new Error(code);
}

async function channel(database: Database, companyId: string, root: string) {
  const connectionId = randomUUID(), config = configuration(connectionId);
  await new WhatsAppChannelPersistence(database).configure({ id: connectionId, companyId, metaAppId: config.metaAppId,
    businessAccountId: config.businessAccountId, wabaId: config.wabaId, phoneNumberId: config.phoneNumberId,
    webhookPublicUrl: config.webhookPublicUrl, credentialReference: "playbook-test-vault" });
  await database.query(`UPDATE whatsapp_channel_connections SET state='CONNECTED',transport_mode='PURE_CLOUD',cloud_api_confirmed_at=CURRENT_TIMESTAMP,
    cloud_api_confirmation_reference='PLAYBOOK_OFFLINE' WHERE id=$1`, [connectionId]);
  const vault = new OwnerChannelVault(join(root, "channel.key"), join(root, "channel.json"), origin);
  await vault.save(config);
  const contexts: any[] = [], instructions: string[] = [], sent: string[] = [];
  const provider: ProviderFetch = async (_url, init) => {
    const request = JSON.parse(String(init?.body));
    contexts.push(JSON.parse(request.input).context); instructions.push(String(request.instructions ?? ""));
    const refs = request.text.format.schema.properties.groundingSourceRefs.items.enum ?? [];
    return new Response(JSON.stringify({ id: `resp_playbook_${contexts.length}`, model: "gpt-6-luna", service_tier: "default", status: "completed",
      usage: { input_tokens: 1200, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 }, output_tokens: 80, total_tokens: 1280 },
      output_text: JSON.stringify({ reply: "这门课程适合零基础学习者。", requiresHuman: false, groundingSourceRefs: refs.slice(0, 1),
        discussionStatus: "DISCUSSION" }) }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const budget = new OwnerAiDailyBudgetLedger(join(root, "budget.json"));
  const environment = { AI_MODEL_PROVIDER: "openai", AI_MODEL_NAME: "gpt-6-luna", AI_PROVIDER_API_KEY: "offline-playbook-stub" } as NodeJS.ProcessEnv;
  const sales = new OwnerActiveBrainWhatsAppSalesPort(database, companyId, environment, budget, provider);
  const manager = new OwnerReceiveOnlyWhatsAppManager(database, vault, async (_url, init) => {
    sent.push(JSON.parse(String(init.body)).text?.body);
    return { ok: true, status: 200, json: async () => ({ messages: [{ id: `wamid.playbook.out.${sent.length}` }] }) };
  }, environment, sales, budget);
  await manager.enableControlledAi(recipient);
  const actor = { companyId, reference: "playbook-owner", authenticated: true as const };
  const conversation = async () => (await database.query<{ id: string; revision: number; mode: string }>(
    "SELECT conversation_id AS id,revision,owner_mode AS mode FROM whatsapp_conversation_ownership LIMIT 1")).rows[0]!;
  const event = async (id: string) => (await database.query<{ status: string; code: string | null }>(
    "SELECT processing_status AS status,failure_code AS code FROM whatsapp_webhook_events WHERE external_event_id=$1", [id])).rows[0];
  return { manager, config, contexts, instructions, sent, actor, conversation, event };
}

test("B1 playbook retrieval hint widens fact selection only; it never authorizes an answer", () => {
  const fact = (sourceRef: string, value: string) => ({ source: { moduleId: "products", questionId: sourceRef, sourceRef },
    mapping: "DIRECT", targets: ["sales"], state: "CONFIRMED", value });
  const projection = { role: "sales", binding: {}, projectionDigest: "d".repeat(64), employeeId: "emp_sales", restrictedBoundaries: [],
    knowledge: [fact("products.schedule", "课程日期：周六与周日"), fact("products.outline", "课程内容：入门到实作")] } as never;
  assert.deepEqual(boundedDiscussionBrain(projection, "你好").knowledge.map((item: any) => item.source.sourceRef), []);
  const hinted = boundedDiscussionBrain(projection, "你好", "介绍课程内容和可选的日期");
  assert.deepEqual(hinted.knowledge.map((item: any) => item.source.sourceRef).sort(), ["products.outline", "products.schedule"]);
  assert.deepEqual(hinted.answerabilitySourceRefs, [], "hint-only facts never become answerability authority");
  assert.ok(boundedDiscussionBrain(projection, "课程日期是哪天？", "介绍课程内容").answerabilitySourceRefs.includes("products.schedule"));
});

test("B2 the Owner real Company Brain (P16–P22 file) can create, preview, approve and activate a playbook that WhatsApp AI reads; the legacy editor still cannot", async () => {
  const root = await mkdtemp(join(process.cwd(), ".owner-playbook-b2-"));
  const database = await createTestDatabase();
  let c: Awaited<ReturnType<typeof channel>> | undefined;
  try {
    const companyId = await activateOwnerBrain(database);
    // The legacy Frozen runtime readiness gate still blocks the legacy editor on this Brain (unchanged).
    await assert.rejects(new SalesWorkflowConfigurationService(database).createDraft({ companyId, name: "Legacy", actorId: "playbook-owner",
      naturalLanguageIntent: "Lead enters; answer from Company Brain and hand mandatory signals to a human." }));
    const playbooks = new SalesPlaybookService(database);
    const draft = await playbooks.createDraft({ companyId, name: "Owner direct close", naturalLanguageIntent: "直接成交型销售流程",
      actorId: "playbook-owner", playbook: { mode: "DIRECT_CLOSE" } });
    assert.equal(draft.status, "DRAFT");
    const active = await activatePlaybook(playbooks, companyId, draft.workflowId);
    assert.equal(active.status, "ACTIVE");
    assert.equal((await database.query<{ count: number }>("SELECT count(*)::int AS count FROM sales_workflow_approval_events WHERE workflow_id=$1",
      [draft.workflowId])).rows[0]!.count, 1);
    c = await channel(database, companyId, root);
    await webhook(c.manager, c.config, "wamid.b2.1", "AI Growth Workshop适合零基础的人吗？");
    await until(() => c!.sent.length === 1, "B2_OWNER_BRAIN_REPLY_NOT_SENT");
    assert.equal(c.contexts[0].salesPlaybook.mode, "DIRECT_CLOSE");
    assert.equal(c.contexts[0].salesPlaybook.workflowId, draft.workflowId);
    assert.deepEqual(c.contexts[0].salesPlaybook.stages, SALES_PLAYBOOK_TEMPLATES.DIRECT_CLOSE.stages);
    assert.match(c.instructions[0]!, /OWNER_WHATSAPP_SALES_PLAYBOOK_1_1_0/);
  } finally {
    await c?.manager.stop().catch(() => undefined);
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("B3 playbook lifecycle without legacy readiness: templates, custom, versions, restore, deactivate; settings cannot loosen safety", async () => {
  const f = await syntheticBrain(false);
  try {
    assert.deepEqual([...PLAYBOOK_MANDATORY_HANDOFF_SIGNALS], [...MANDATORY_HANDOFF_SIGNALS], "the fixed handoff signals are the same nine");
    for (const mode of ["DIRECT_CLOSE", "QA_GUIDE", "BOOKING"] as const) {
      const draft = await f.playbooks.createDraft({ companyId: f.companyId, name: `Playbook ${mode}`,
        naturalLanguageIntent: `使用 ${mode} 模式的销售流程`, actorId: "playbook-owner", playbook: { mode } });
      assert.equal(draft.definition.schemaVersion, "1.1.0");
      assert.deepEqual(draft.definition.stages, SALES_PLAYBOOK_TEMPLATES[mode].stages);
      assert.deepEqual(draft.definition.handoff.mandatorySignals, [...MANDATORY_HANDOFF_SIGNALS]);
      assert.equal(draft.definition.handoff.aiStopRequired, true);
    }
    const custom = await f.playbooks.createDraft({ companyId: f.companyId, name: "My own playbook", naturalLanguageIntent: "学员自己设定的预约流程",
      actorId: "playbook-owner", playbook: { mode: "CUSTOM", stages: [{ stageId: "ask", goal: "先问客户想上哪一天", questions: ["您方便哪一天？"] }],
        doNotTeachFree: ["不免费教完整内容"], followUpMaxCount: 1, handoffRules: [{ ruleId: "group", label: "团体报名交给真人", keywords: ["团体", "公司报名"] }] } });
    const first = await activatePlaybook(f.playbooks, f.companyId, custom.workflowId);
    assert.equal(first.status, "ACTIVE");
    const revised = await f.playbooks.createDraft({ companyId: f.companyId, name: "Booking v2", naturalLanguageIntent: "预约型第二版流程",
      actorId: "playbook-owner", playbook: { mode: "BOOKING" } });
    await activatePlaybook(f.playbooks, f.companyId, revised.workflowId);
    assert.equal((await f.playbooks.get(f.companyId, custom.workflowId))!.status, "SUPERSEDED");
    assert.equal((await f.playbooks.active(f.companyId))!.workflowId, revised.workflowId);
    const restored = await f.playbooks.prepareRestore({ companyId: f.companyId, workflowId: custom.workflowId, actorId: "playbook-owner" });
    assert.equal(restored.status, "PREVIEWED");
    await assert.rejects(f.playbooks.activate({ companyId: f.companyId, workflowId: restored.workflowId, actorId: "playbook-owner" }),
      rejectedWith("WORKFLOW_ACTIVATION_TRANSITION_INVALID"), "a restore must be approved again");
    assert.equal((await f.playbooks.list(f.companyId)).length, 6);
    await f.playbooks.deactivate({ companyId: f.companyId, actorId: "playbook-owner" });
    assert.equal(await f.playbooks.active(f.companyId), null);
    // Settings cannot carry prices or JSON, cannot touch the fixed handoff contract, and stay within bounds.
    const create = (playbook: unknown, name = "Invalid") => f.playbooks.createDraft({ companyId: f.companyId, name,
      naturalLanguageIntent: "无效的销售流程设定", actorId: "playbook-owner", playbook });
    await assert.rejects(create({ mode: "QA_GUIDE", doNotTeachFree: ["优惠价 RM 99 只限今天"] }), rejectedWith("BUSINESS_FACT_OVERRIDE_FORBIDDEN"));
    await assert.rejects(create({ mode: "CUSTOM", stages: [{ stageId: "x", goal: "{\"steps\": []}", questions: [] }], doNotTeachFree: [],
      followUpMaxCount: 1, handoffRules: [] }), rejectedWith("INTERNAL_JSON_NOT_ACCEPTED"));
    await assert.rejects(create({ mode: "CUSTOM" }), rejectedWith("WORKFLOW_PLAYBOOK_INVALID"));
    await assert.rejects(create({ mode: "QA_GUIDE", handoff: { aiStopRequired: false } }), rejectedWith("WORKFLOW_PLAYBOOK_INVALID"));
    await assert.rejects(create({ mode: "QA_GUIDE", followUpMaxCount: 9 }), rejectedWith("WORKFLOW_PLAYBOOK_INVALID"));
    // v2.3.3 (Owner decision 2026-11-09): the description is shown in the history only, so wording about prices is
    // accepted; a money amount in it is still refused, and prices still come only from Company Brain.
    assert.equal((await f.playbooks.createDraft({ companyId: f.companyId, name: "Wording", actorId: "playbook-owner",
      naturalLanguageIntent: "把价格改成更便宜的设定", playbook: { mode: "QA_GUIDE" } })).status, "DRAFT");
    await assert.rejects(f.playbooks.createDraft({ companyId: f.companyId, name: "Override", actorId: "playbook-owner",
      naturalLanguageIntent: "把价格改成 RM 50", playbook: { mode: "QA_GUIDE" } }), rejectedWith("BUSINESS_FACT_OVERRIDE_FORBIDDEN"));
    // HTTP controller: the structured form is required; service codes surface as 409.
    const http = new SalesPlaybookHttpController(f.database);
    await assert.rejects(http.create({ name: "x", description: "没有选择模式的流程" }, "playbook-owner"), (error: any) => error.status === 400);
    await assert.rejects(http.create({ name: "x", description: "一个在设定里写了价格的销售流程", playbook: { mode: "QA_GUIDE", doNotTeachFree: ["只要 RM 10"] } },
      "playbook-owner"), (error: any) => error.status === 409 && error.code === "BUSINESS_FACT_OVERRIDE_FORBIDDEN");
    assert.equal((await http.workspace()).templates.DIRECT_CLOSE.mode, "DIRECT_CLOSE");
  } finally { await f.database.close(); }
});

test("B4 the legacy workflow editor never reads playbooks; one ACTIVE sales configuration per company", async () => {
  const f = await syntheticBrain(true);
  try {
    const playbook = await f.playbooks.createDraft({ companyId: f.companyId, name: "Playbook", naturalLanguageIntent: "问答引导型销售流程",
      actorId: "playbook-owner", playbook: { mode: "QA_GUIDE" } });
    await activatePlaybook(f.playbooks, f.companyId, playbook.workflowId);
    assert.equal((await f.legacy.resolve(f.companyId)).source, "COMPANY_BRAIN_DEFAULT", "the Frozen runtime keeps its default");
    assert.equal((await f.legacy.list(f.companyId)).length, 0);
    assert.equal(await f.legacy.get(f.companyId, playbook.workflowId), null);
    const legacy = await f.legacy.createDraft({ companyId: f.companyId, name: "Legacy", actorId: "playbook-owner",
      naturalLanguageIntent: "Lead enters; answer questions from Company Brain and hand mandatory signals to a human." });
    await f.legacy.preview(f.companyId, legacy.workflowId);
    await f.legacy.approve({ companyId: f.companyId, workflowId: legacy.workflowId, reviewerId: "playbook-owner" });
    await f.legacy.activate({ companyId: f.companyId, workflowId: legacy.workflowId, actorId: "playbook-owner" });
    assert.equal(await f.playbooks.active(f.companyId), null, "activating a legacy workflow supersedes the playbook");
    assert.equal((await f.playbooks.get(f.companyId, playbook.workflowId))!.status, "SUPERSEDED");
    assert.equal(await f.playbooks.get(f.companyId, legacy.workflowId), null, "the playbook service never reads legacy rows");
  } finally { await f.database.close(); }
});

test("B5 WhatsApp reads the ACTIVE playbook: rules injected, follow-ups counted live, handoff rules only add handoffs, P21 and integrity stay fail-closed", async () => {
  const root = await mkdtemp(join(process.cwd(), ".owner-playbook-b5-"));
  const f = await syntheticBrain(false);
  let c: Awaited<ReturnType<typeof channel>> | undefined;
  try {
    const draft = await f.playbooks.createDraft({ companyId: f.companyId, name: "Direct close", naturalLanguageIntent: "直接成交型销售流程",
      actorId: "playbook-owner", playbook: { mode: "DIRECT_CLOSE" } });
    await activatePlaybook(f.playbooks, f.companyId, draft.workflowId);
    c = await channel(f.database, f.companyId, root);
    const say = async (id: string, text: string) => {
      const before = c!.sent.length;
      await webhook(c!.manager, c!.config, id, text);
      await until(() => c!.sent.length === before + 1, `REPLY_NOT_SENT_${id}`);
    };
    await say("wamid.b5.1", "你好");
    assert.equal(c.contexts[0].salesPlaybook.authority, "OWNER_APPROVED_CONVERSATION_GUIDANCE_NOT_FACT_OR_SAFETY_OVERRIDE");
    assert.ok(c.contexts[0].activeCompanyBrainRoleProjection, "a greeting reads confirmed facts for the welcome stage");
    assert.match(c.instructions[0]!, /never weakens a safety rule/);
    assert.match(c.instructions[0]!, /share the supplied confirmed non-price facts that the current sales playbook stage calls for/);
    await say("wamid.b5.2", "这个课程适合零基础吗？");
    await say("wamid.b5.3", "我再考虑一下");
    await say("wamid.b5.4", "还有其他学员的作品吗？");
    // v2.3.3 (Owner 2026-11-10): a reply alone is not a follow-up; only replies the AI reports as steering back count
    // (this stub reports none; owner-sales-playbook-progress covers the counting).
    assert.deepEqual(c.contexts.map(context => context.salesPlaybook.followUp.used), [0, 0, 0, 0]);
    assert.equal(c.contexts[3].salesPlaybook.followUp.limitReached, false);
    assert.doesNotMatch(c.instructions[3]!, /The limit is reached/);
    assert.equal(c.contexts[3].salesPlaybook.followUp.proactiveMessages, false);
    // Handoff rule (payment proof): Human before any Provider call.
    await webhook(c.manager, c.config, "wamid.b5.paid", "我已转账了，请查收");
    await until(async () => (await c!.conversation()).mode === "WAITING_HUMAN", "B5_PLAYBOOK_HANDOFF_NOT_REACHED");
    assert.equal(c.contexts.length, 4, "the playbook handoff made no Provider call");
    assert.equal((await f.database.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM activity_events WHERE event_type='OWNER_SALES_PLAYBOOK_HANDOFF'")).rows[0]!.count, 1);
    // After takeover and resume the follow-up count restarts; P21 still drafts an enrolment reply.
    let own = await c.conversation();
    await c.manager.channel()!.takeover(own.id, own.revision, c.actor);
    own = await c.conversation();
    await c.manager.channel()!.resume(own.id, own.revision, "Owner confirmed the payment and resumed AI", c.actor);
    await webhook(c.manager, c.config, "wamid.b5.enrol", "好的，我要报名第二天");
    await until(async () => (await f.database.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM whatsapp_reply_decisions WHERE status='DRAFT'")).rows[0]!.count === 1, "B5_P21_DRAFT_NOT_CREATED");
    await delay(150);
    assert.equal(c.contexts.at(-1).salesPlaybook.followUp.used, 0);
    assert.equal(c.sent.length, 4, "an enrolment reply waits for Human approval even with the playbook");
    // Integrity: an ACTIVE playbook changed after approval fails closed with no Provider call (v2.3.3 W8: the AI
    // stays stopped and the reason is recorded; B9 covers the Human handoff on a conversation the AI owns).
    await f.database.query(`UPDATE sales_workflow_versions SET definition=jsonb_set(definition,'{followUpMaxCount}','5'::jsonb)
      WHERE company_id=$1 AND status='ACTIVE'`, [f.companyId]);
    const calls = c.contexts.length;
    await webhook(c.manager, c.config, "wamid.b5.tampered", "课程在哪里上？");
    await until(async () => (await c!.event("wamid.b5.tampered"))?.status === "PROCESSED", "B5_TAMPERED_NOT_PROCESSED");
    assert.equal((await c.conversation()).mode, "WAITING_HUMAN");
    assert.equal(c.contexts.length, calls, "a broken playbook never reaches the Provider");
    assert.equal(c.sent.length, 4, "a broken playbook never sends a reply");
  } finally {
    await c?.manager.stop().catch(() => undefined);
    await f.database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("B6 a 1.0.0 ACTIVE workflow is still not read by Owner WhatsApp (unchanged behavior)", async () => {
  const root = await mkdtemp(join(process.cwd(), ".owner-playbook-b6-"));
  const f = await syntheticBrain(true);
  let c: Awaited<ReturnType<typeof channel>> | undefined;
  try {
    const draft = await f.legacy.createDraft({ companyId: f.companyId, name: "Legacy", actorId: "playbook-owner",
      naturalLanguageIntent: "Lead enters; answer questions from Company Brain and hand mandatory signals to a human." });
    assert.equal(draft.definition.schemaVersion, "1.0.0");
    await f.legacy.preview(f.companyId, draft.workflowId);
    await f.legacy.approve({ companyId: f.companyId, workflowId: draft.workflowId, reviewerId: "playbook-owner" });
    await f.legacy.activate({ companyId: f.companyId, workflowId: draft.workflowId, actorId: "playbook-owner" });
    c = await channel(f.database, f.companyId, root);
    await webhook(c.manager, c.config, "wamid.b6.1", "这个课程适合零基础吗？");
    await until(() => c!.sent.length === 1, "B6_REPLY_NOT_SENT");
    assert.equal(c.contexts[0].salesPlaybook, undefined);
    assert.doesNotMatch(c.instructions[0]!, /OWNER_WHATSAPP_SALES_PLAYBOOK_1_1_0/);
  } finally {
    await c?.manager.stop().catch(() => undefined);
    await f.database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("B7 the sales center has the playbook screen: 3 modes + own settings, structured form, versions and actions", async () => {
  const ui = await readFile(new URL("../../apps/dashboard/public/sales-center.js", import.meta.url), "utf8");
  for (const marker of ["data-playbook-form", "/api/sales/playbooks", 'name="stages"', 'name="doNotTeachFree"', 'name="followUpMaxCount"',
    'name="handoffs"', "data-playbook-action", "data-playbook-deactivate", "playbookFromForm", "templates?.[form.elements.mode.value]"]) {
    assert.ok(ui.includes(marker), `sales-center.js contains ${marker}`);
  }
  const en = JSON.parse(await readFile(new URL("../../apps/dashboard/public/locales/en.json", import.meta.url), "utf8"));
  const zh = JSON.parse(await readFile(new URL("../../apps/dashboard/public/locales/zh.json", import.meta.url), "utf8"));
  for (const mode of ["DIRECT_CLOSE", "QA_GUIDE", "BOOKING", "CUSTOM"]) {
    assert.ok(en[`sales.playbookMode.${mode}`] && zh[`sales.playbookMode.${mode}`]);
  }
  const playbookKeys = (locale: Record<string, string>) => Object.keys(locale).filter(key => key.startsWith("sales.playbook")).sort();
  assert.deepEqual(playbookKeys(en), playbookKeys(zh));
  assert.equal(zh["sales.playbookMode.DIRECT_CLOSE"], "直接成交型");
});

// v2.3.3 W8: a playbook bound to an older Company Brain falls back to the Company Brain default flow (as the 1.0.0
// workflow does with COMPANY_BRAIN_CHANGED) and the page asks the Owner to reconfirm it. Never a silent stop.
test("B8 W8 after a Company Brain change the stale playbook is skipped: default flow reply, page asks to reconfirm", async () => {
  const root = await mkdtemp(join(process.cwd(), ".owner-playbook-b8-"));
  const f = await syntheticBrain(false);
  let c: Awaited<ReturnType<typeof channel>> | undefined;
  try {
    const draft = await f.playbooks.createDraft({ companyId: f.companyId, name: "Direct close", naturalLanguageIntent: "直接成交型销售流程",
      actorId: "playbook-owner", playbook: { mode: "DIRECT_CLOSE" } });
    await activatePlaybook(f.playbooks, f.companyId, draft.workflowId);
    assert.equal((await f.playbooks.workspace(f.companyId)).activeHealth, null);
    c = await channel(f.database, f.companyId, root);
    // The first local reply can take longer than `until` allows on a cold machine; wait for the event to settle.
    const settled = async (id: string) => {
      for (let index = 0; index < 1200; index++) {
        const event = await c!.event(id);
        if (event && event.status !== "CLAIMED") return event;
        await delay(25);
      }
      throw new Error(`B8_EVENT_NOT_SETTLED_${id}`);
    };
    await webhook(c.manager, c.config, "wamid.b8.1", "这个课程适合零基础吗？");
    assert.deepEqual(await settled("wamid.b8.1"), { status: "PROCESSED", code: null });
    await until(() => c!.sent.length === 1, "B8_FIRST_REPLY_NOT_SENT");
    assert.ok(c.contexts[0].salesPlaybook, "the fresh playbook is used");
    // Same company, new Company Brain version.
    await activateSyntheticPortableCompanyBrain(f.database, f.companyId, { revision: "2", packageId: randomUUID() });
    await webhook(c.manager, c.config, "wamid.b8.2", "上课地点在哪里？");
    assert.deepEqual(await settled("wamid.b8.2"), { status: "PROCESSED", code: null }, "no silent FAILED");
    await until(() => c!.sent.length === 2, "B8_STALE_REPLY_NOT_SENT");
    assert.equal(c.contexts.length, 2);
    assert.equal(c.contexts[1].salesPlaybook, undefined, "the stale playbook is not used");
    assert.doesNotMatch(c.instructions[1]!, /OWNER_WHATSAPP_SALES_PLAYBOOK_1_1_0/);
    // Its handoff keywords are not used either: the default flow decides.
    await webhook(c.manager, c.config, "wamid.b8.3", "I have already transferred the money");
    assert.equal((await settled("wamid.b8.3")).status, "PROCESSED");
    assert.equal((await f.database.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM activity_events WHERE event_type='OWNER_SALES_PLAYBOOK_HANDOFF'")).rows[0]!.count, 0);
    // The page reports STALE and keeps the playbook so the Owner can reconfirm it.
    const workspace = await f.playbooks.workspace(f.companyId);
    assert.equal(workspace.activeHealth, "STALE");
    assert.equal(workspace.active?.workflowId, draft.workflowId);
    const ui = await readFile(new URL("../../apps/dashboard/public/sales-center.js", import.meta.url), "utf8");
    for (const marker of ["data-playbook-health", "sales.playbookStaleNotice", "sales.playbookReconfirm", "workspace.activeHealth"]) {
      assert.ok(ui.includes(marker), `sales-center.js contains ${marker}`);
    }
    // Reconfirm: a new playbook bound to the new Company Brain is used again.
    const again = await f.playbooks.createDraft({ companyId: f.companyId, name: "Direct close", naturalLanguageIntent: "直接成交型销售流程（新大脑）",
      actorId: "playbook-owner", playbook: { mode: "DIRECT_CLOSE" } });
    await activatePlaybook(f.playbooks, f.companyId, again.workflowId);
    assert.equal((await f.playbooks.workspace(f.companyId)).activeHealth, null);
  } finally {
    await c?.manager.stop().catch(() => undefined);
    await f.database.close();
    await rm(root, { recursive: true, force: true });
  }
});

// v2.3.3 W8: a broken playbook (format or digest) never lets the AI reply. This is the anti-misfire lock: no Provider
// call, the customer goes to a Human, and the reason is shown in the sales center and on the playbook page.
test("B9 W8 a broken playbook stops the AI: no Provider call, Human handoff, reason shown", async () => {
  const root = await mkdtemp(join(process.cwd(), ".owner-playbook-b9-"));
  const f = await syntheticBrain(false);
  let c: Awaited<ReturnType<typeof channel>> | undefined;
  try {
    const draft = await f.playbooks.createDraft({ companyId: f.companyId, name: "Q&A", naturalLanguageIntent: "问答引导型销售流程",
      actorId: "playbook-owner", playbook: { mode: "QA_GUIDE" } });
    await activatePlaybook(f.playbooks, f.companyId, draft.workflowId);
    await f.database.query(`UPDATE sales_workflow_versions SET definition=jsonb_set(definition,'{followUpMaxCount}','4'::jsonb)
      WHERE company_id=$1 AND status='ACTIVE'`, [f.companyId]);
    c = await channel(f.database, f.companyId, root);
    await webhook(c.manager, c.config, "wamid.b9.1", "这个课程适合零基础吗？");
    await until(async () => (await c!.conversation())?.mode === "WAITING_HUMAN", "B9_HANDOFF_NOT_REACHED");
    assert.equal((await c.event("wamid.b9.1"))!.status, "PROCESSED");
    await delay(150);
    assert.equal(c.contexts.length, 0, "providerCallCount 0");
    assert.equal(c.sent.length, 0, "no AI reply");
    const reason = (await f.database.query<{ reason: string }>(
      "SELECT handoff_reason AS reason FROM whatsapp_conversation_ownership LIMIT 1")).rows[0]!.reason;
    assert.equal(reason, "SALES_PLAYBOOK_INVALID");
    const events = (await f.database.query<{ payload: any }>(
      "SELECT payload FROM activity_events WHERE event_type='OWNER_SALES_PLAYBOOK_INVALID_HANDOFF'")).rows;
    assert.equal(events.length, 1);
    assert.equal(events[0]!.payload.code, "OWNER_SALES_WORKFLOW_INVALID");
    assert.equal(events[0]!.payload.providerCalls, 0);
    assert.equal((await f.playbooks.workspace(f.companyId)).activeHealth, "INVALID");
    const en = JSON.parse(await readFile(new URL("../../apps/dashboard/public/locales/en.json", import.meta.url), "utf8"));
    const zh = JSON.parse(await readFile(new URL("../../apps/dashboard/public/locales/zh.json", import.meta.url), "utf8"));
    for (const key of ["sales.value.SALES_PLAYBOOK_INVALID", "sales.playbookInvalidNotice", "sales.playbookStaleNotice"]) {
      assert.ok(en[key] && zh[key], `${key} has both languages`);
    }
    // A malformed row (not only a digest mismatch) is reported the same way and the page still loads.
    await f.database.query(`UPDATE sales_workflow_versions SET definition=jsonb_set(definition,'{mode}','"UNKNOWN"'::jsonb)
      WHERE company_id=$1 AND status='ACTIVE'`, [f.companyId]);
    assert.equal((await f.playbooks.workspace(f.companyId)).activeHealth, "INVALID");
  } finally {
    await c?.manager.stop().catch(() => undefined);
    await f.database.close();
    await rm(root, { recursive: true, force: true });
  }
});
