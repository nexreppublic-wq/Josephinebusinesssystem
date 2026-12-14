import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

import { createDashboardServer } from "../../apps/dashboard/server.js";
import { chatInputError, chatVisibleContent } from "../../apps/dashboard/public/chat-presentation.js";
import { FakeMarketingAgent } from "../../core/agent-runtime/adapters/fake-marketing-agent.js";
import { FakeBrandAgent } from "../../core/agent-runtime/adapters/fake-brand-agent.js";
import { requestResolutionKey } from "../../core/orchestrator/request-resolution.js";
import { AiTeamOrchestratorService } from "../../core/orchestrator/services/ai-team-orchestrator.service.js";
import type { OrchestratedAgentExecutor } from "../../core/orchestrator/services/configured-agent-executor.js";
import { WorkflowEngineV1 } from "../../core/workflow-engine/workflow-engine.js";
import type { ApplicationDatabase } from "../../database/database.js";
import { createBaseWorkflow, createTestDatabase, TEST_NOW } from "../helpers/workflow-test-context.js";

const REQUEST = "我要推广下个月的 Business System";
const EQUIVALENT = "请帮我宣传下月的 business system。";
const UUID_PATTERN = /\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/i;

class ControlledExecutor implements OrchestratedAgentExecutor {
  calls: string[] = [];
  constructor(readonly database: ApplicationDatabase) {}
  async execute(agentId: string, taskId: string) {
    this.calls.push(agentId);
    assert.ok(["marketing-manager", "brand-ambassador"].includes(agentId));
    const adapter = agentId === "marketing-manager" ? new FakeMarketingAgent() : new FakeBrandAgent();
    const result = await new WorkflowEngineV1(this.database, { now: () => TEST_NOW }).runAgentTask(taskId, adapter);
    return { ...result, providerKey: "controlled-test", modelKey: "deterministic-fixture",
      usage: { responseId: null, model: "deterministic-fixture", serviceTier: null,
        inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, totalTokens: 0 }, estimatedCostUsd: 0 };
  }
}

async function counts(database: ApplicationDatabase) {
  const result = await database.query<Record<string, number>>(`SELECT
    (SELECT count(*)::int FROM campaigns) AS campaigns,
    (SELECT count(*)::int FROM tasks WHERE assigned_agent_id='marketing-manager') AS marketing_tasks,
    (SELECT count(*)::int FROM tasks WHERE assigned_agent_id='brand-ambassador') AS brand_tasks,
    (SELECT count(*)::int FROM agent_runs) AS runs,
    (SELECT count(*)::int FROM agent_runs WHERE agent_id='brand-ambassador') AS brand_runs,
    (SELECT count(*)::int FROM handoffs) AS handoffs,
    (SELECT count(*)::int FROM approvals) AS approvals`);
  return result.rows[0]!;
}

test("Human STEP 1/2: repeat and equivalent requests stop at the same pending Campaign Brief in existing and fresh chats", async () => {
  const database = await createTestDatabase();
  try {
    const base = await createBaseWorkflow(database);
    const executor = new ControlledExecutor(database);
    const service = new AiTeamOrchestratorService(database, executor, () => TEST_NOW);
    const first = await service.ask({ message: REQUEST, uiLanguage: "zh" });
    assert.equal(first.decision.resolvedAgent, "marketing-manager");
    assert.equal(first.decision.nextAction, "REVIEW_APPROVAL");
    assert.equal(first.decision.approvalState, "PENDING");
    assert.ok(first.execution);
    const initial = await counts(database);
    assert.equal(initial.brand_tasks, 0); assert.equal(initial.brand_runs, 0); assert.equal(initial.handoffs, 0);
    for (const input of [
      { message: REQUEST, conversationId: first.conversationId, uiLanguage: "zh" as const },
      { message: REQUEST, uiLanguage: "en" as const },
      { message: EQUIVALENT, uiLanguage: "zh" as const },
      { message: REQUEST, conversationType: "EMPLOYEE_WORKSPACE" as const, workspaceAgentId: "brand-ambassador", uiLanguage: "zh" as const },
    ]) {
      const repeated = await service.ask({ ...input, requestId: randomUUID() });
      assert.equal(repeated.decision.campaignId, first.decision.campaignId);
      assert.equal(repeated.decision.createdTaskId, first.decision.createdTaskId);
      assert.equal(repeated.decision.resolvedAgent, "marketing-manager");
      assert.equal(repeated.decision.nextAction, "REVIEW_APPROVAL");
      assert.equal(repeated.execution, null);
      assert.equal(repeated.decision.metadata.approvalId, first.execution!.approvalId);
      assert.doesNotMatch(repeated.response, UUID_PATTERN);
      assert.match(repeated.response, /Campaign Brief/);
      assert.deepEqual(await counts(database), initial);
    }
    assert.deepEqual(executor.calls, ["marketing-manager"]);
    const refreshed = await new AiTeamOrchestratorService(database).conversation(first.conversationId);
    assert.equal(refreshed?.messages.length, 4);
    assert.equal(refreshed?.routingDecisions.length, 2);
    const employeeConversation = await service.latestConversation("EMPLOYEE_WORKSPACE", "brand-ambassador") as any;
    assert.equal(employeeConversation?.conversationType, "EMPLOYEE_WORKSPACE");
    assert.equal(employeeConversation?.workspaceAgentId, "brand-ambassador");
    const task = await database.query<{ status: string }>("SELECT status FROM tasks WHERE id=$1", [first.decision.createdTaskId]);
    assert.equal(task.rows[0]?.status, "AWAITING_APPROVAL");
    const approved = await base.engine.decideApproval(first.execution!.approvalId, "APPROVED", "isolated-test-human");
    assert.ok(approved.nextTaskId);
    const afterApproval = await counts(database);
    assert.equal(afterApproval.brand_tasks, 1); assert.equal(afterApproval.handoffs, 1); assert.equal(afterApproval.brand_runs, 0);
    const brand = await service.ask({ message: REQUEST, conversationId: first.conversationId });
    assert.equal(brand.decision.resolvedAgent, "brand-ambassador");
    assert.deepEqual(executor.calls, ["marketing-manager", "brand-ambassador"]);
  } finally { await database.close(); }
});

test("cross-agent workspace reuse rejects before messages, routing, execution, or workflow state can change", async () => {
  const database = await createTestDatabase();
  try {
    await createBaseWorkflow(database);
    const executor = new ControlledExecutor(database);
    const service = new AiTeamOrchestratorService(database, executor, () => TEST_NOW);
    const workspace = await service.ask({
      message: "先讨论这次推广，不要执行。",
      conversationType: "EMPLOYEE_WORKSPACE",
      workspaceAgentId: "marketing-manager",
      uiLanguage: "zh",
    });
    const before = await counts(database);
    const persistedBefore = await service.conversation(workspace.conversationId);
    await assert.rejects(
      service.ask({
        message: "尝试跨员工复用对话。",
        conversationId: workspace.conversationId,
        conversationType: "EMPLOYEE_WORKSPACE",
        workspaceAgentId: "brand-ambassador",
        uiLanguage: "zh",
      }),
      /CONVERSATION_WORKSPACE_BINDING_MISMATCH/,
    );
    assert.deepEqual(await counts(database), before);
    assert.deepEqual(await service.conversation(workspace.conversationId), persistedBefore);
    assert.deepEqual(executor.calls, []);
  } finally { await database.close(); }
});

test("pending approval blocks execution but keeps clarification, recommendation, and status conversation open", async () => {
  const database = await createTestDatabase();
  try {
    const base = await createBaseWorkflow(database);
    const executor = new ControlledExecutor(database);
    const service = new AiTeamOrchestratorService(database, executor, () => TEST_NOW);
    const first = await service.ask({ message: REQUEST });
    const initial = await counts(database);
    for (const message of ["请 Brand Ambassador 立即制作创意", "请广告投手开始投放", "请销售顾问跟进"]) {
      const result = await service.ask({ message, conversationId: first.conversationId });
      assert.equal(result.decision.nextAction, "REVIEW_APPROVAL");
      assert.equal(result.decision.resolvedAgent, "marketing-manager");
      assert.deepEqual(await counts(database), initial);
    }
    const clarification=await service.ask({message:"继续推广",conversationId:first.conversationId});
    assert.equal(clarification.decision.nextAction,"ASK_CLARIFYING_QUESTION");
    const status=await service.ask({message:"What is the campaign status?",conversationId:first.conversationId});
    assert.equal(status.decision.nextAction,"ANSWER_STATUS");
    assert.deepEqual(await counts(database),initial);
    const unrelatedChat = await service.ask({ message: "What is the status?", campaignId: base.campaign.campaignId });
    const resolved = await service.ask({ message: REQUEST, conversationId: unrelatedChat.conversationId });
    assert.equal(resolved.decision.campaignId, first.decision.campaignId);
    assert.equal(resolved.decision.nextAction, "REVIEW_APPROVAL");
    assert.deepEqual(executor.calls, ["marketing-manager"]);
  } finally { await database.close(); }
});

test("campaign-wide pending gate survives older revision-requested output and a stale current-stage pointer", async () => {
  const database = await createTestDatabase();
  try {
    const base = await createBaseWorkflow(database);
    const old = await base.engine.runAgentTask(base.marketingTaskId, new FakeMarketingAgent());
    await base.engine.decideApproval(old.approvalId, "REQUEST_REVISION", "isolated-test-human", "Revise the earlier brief.");
    const revision = await base.engine.runAgentTask(base.marketingTaskId, new FakeMarketingAgent());
    await database.query(`UPDATE campaigns SET current_stage_id=(SELECT id FROM campaign_stages
      WHERE campaign_id=$1 AND assigned_agent_id='brand-ambassador') WHERE id=$1`, [base.campaign.campaignId]);
    const before = await counts(database);
    const executor = new ControlledExecutor(database);
    const result = await new AiTeamOrchestratorService(database, executor).ask({
      message: "请 Brand Ambassador 制作创意", campaignId: base.campaign.campaignId,
    });
    assert.equal(result.decision.nextAction, "REVIEW_APPROVAL");
    assert.equal(result.decision.metadata.approvalId, revision.approvalId);
    assert.equal(result.decision.resolvedAgent, "marketing-manager");
    assert.deepEqual(executor.calls, []); assert.deepEqual(await counts(database), before);
  } finally { await database.close(); }
});

test("concurrent equivalent sends through separate services sharing the deployment DB create work only once", async () => {
  const database = await createTestDatabase();
  try {
    await createBaseWorkflow(database);
    const executor = new ControlledExecutor(database);
    const services = [new AiTeamOrchestratorService(database, executor, () => TEST_NOW), new AiTeamOrchestratorService(database, executor, () => TEST_NOW)];
    const results = await Promise.all(services.map((service, index) => service.ask({ message: index ? EQUIVALENT : REQUEST })));
    assert.equal(results[0]!.decision.campaignId, results[1]!.decision.campaignId);
    assert.equal(results[1]!.execution, null);
    assert.deepEqual(executor.calls, ["marketing-manager"]);
    assert.deepEqual(await counts(database), { campaigns: 2, marketing_tasks: 2, brand_tasks: 0, runs: 1, brand_runs: 0, handoffs: 0, approvals: 1 });
  } finally { await database.close(); }
});

test("multiple equivalent pending campaigns clarify without new work; distinct goals are not merged", async () => {
  const database = await createTestDatabase();
  try {
    const base = await createBaseWorkflow(database);
    for (let index = 0; index < 2; index++) {
      const campaign = await base.engine.createCampaign({ companyBrainId: base.companyBrainId, name: "Isolated duplicate fixture", objective: REQUEST });
      const taskId = await base.engine.createMarketingTask(campaign.campaignId);
      await base.engine.runAgentTask(taskId, new FakeMarketingAgent());
    }
    const before = await counts(database);
    const executor = new ControlledExecutor(database);
    const service = new AiTeamOrchestratorService(database, executor, () => TEST_NOW);
    const result = await service.ask({ message: EQUIVALENT });
    assert.equal(result.decision.nextAction, "ASK_CLARIFYING_QUESTION");
    assert.equal(result.decision.workflowState, "MULTIPLE_MATCHES");
    assert.deepEqual(await counts(database), before); assert.deepEqual(executor.calls, []);
    const different = await service.ask({ message: "我要推广下个月的 Accounting System" });
    assert.equal(different.decision.metadata.campaignResolution, "CONVERSATION_OR_NEW");
    assert.equal(different.decision.resolvedAgent, "marketing-manager");
    assert.deepEqual(executor.calls, ["marketing-manager"]);
    assert.equal((await counts(database)).campaigns, before.campaigns! + 1);
  } finally { await database.close(); }
});

test("ready specialist task cannot bypass missing upstream approval and handoff", async () => {
  const database = await createTestDatabase();
  try {
    const base = await createBaseWorkflow(database);
    const marketing = await base.engine.runAgentTask(base.marketingTaskId, new FakeMarketingAgent());
    const approved = await base.engine.decideApproval(marketing.approvalId, "APPROVED", "isolated-test-human");
    // Simulate inconsistent state only in this disposable fixture; contracts remain unchanged.
    await database.query("UPDATE approvals SET status='REJECTED' WHERE id=$1", [marketing.approvalId]);
    const executor = new ControlledExecutor(database);
    const before = await counts(database);
    const result = await new AiTeamOrchestratorService(database, executor).ask({ message: "继续", campaignId: base.campaign.campaignId });
    assert.ok(approved.nextTaskId);
    assert.equal(result.decision.nextAction, "BLOCKED");
    assert.deepEqual(result.decision.missingInputs, ["approved_campaign_brief", "approved_handoff"]);
    assert.deepEqual(executor.calls, []); assert.deepEqual(await counts(database), before);
  } finally { await database.close(); }
});

test("transport retry without a conversation ID recovers the original request decision", async () => {
  const database = await createTestDatabase();
  try {
    await createBaseWorkflow(database);
    const service = new AiTeamOrchestratorService(database, new ControlledExecutor(database), () => TEST_NOW);
    const requestId = randomUUID();
    const first = await service.ask({ message: REQUEST, requestId });
    const before = await counts(database);
    const retry = await service.ask({ message: REQUEST, requestId });
    assert.equal(retry.duplicate, true); assert.equal(retry.conversationId, first.conversationId);
    assert.equal(retry.decision.id, first.decision.id); assert.deepEqual(await counts(database), before);
    assert.equal((await service.conversation(first.conversationId))?.messages.length, 2);
  } finally { await database.close(); }
});

test("equivalence normalizes polite wording, promotion synonyms, punctuation, case, and employee mentions without dropping target/date/negation", () => {
  assert.equal(requestResolutionKey(REQUEST), requestResolutionKey(EQUIVALENT));
  assert.equal(requestResolutionKey(REQUEST), requestResolutionKey(`Marketing Manager ${REQUEST}。`));
  assert.equal(requestResolutionKey("Please promote the AI training program next month."), requestResolutionKey("I want to promote AI Training Programme next month"));
  for (const distinct of ["我要推广下个月的 Accounting System", "我要推广这个月的 Business System", "不要推广下个月的 Business System"]) {
    assert.notEqual(requestResolutionKey(REQUEST), requestResolutionKey(distinct));
  }
});

test("legacy approval UUID stays in persisted metadata/content but never in Chinese or English chat presentation", async () => {
  const database = await createTestDatabase();
  try {
    const base = await createBaseWorkflow(database);
    const execution = await base.engine.runAgentTask(base.marketingTaskId, new FakeMarketingAgent());
    const service = new AiTeamOrchestratorService(database);
    const result = await service.ask({ message: "继续", campaignId: base.campaign.campaignId });
    const legacy = `Approval ${execution.approvalId} is waiting.`;
    await database.query("UPDATE messages SET content=$2, metadata=metadata-'approvalOutputType' WHERE id=$1", [result.responseMessageId, legacy]);
    const conversation = await service.conversation(result.conversationId);
    const item = conversation!.messages.find((message) => message.id === result.responseMessageId)!;
    assert.equal(item.content, legacy);
    assert.equal((item.metadata as Record<string, unknown>).approvalId, execution.approvalId);
    assert.equal((item.metadata as Record<string, unknown>).approvalOutputType, "campaign-brief");
    for (const language of ["zh", "en"]) {
      const displayed = chatVisibleContent(item as Parameters<typeof chatVisibleContent>[0], language);
      assert.doesNotMatch(displayed, UUID_PATTERN); assert.match(displayed, /Campaign Brief/);
      assert.match(displayed, language === "zh" ? /正在等待审批/ : /is awaiting approval/);
      assert.match(chatVisibleContent({ senderType: "SYSTEM", content: legacy, metadata: { approvalId: execution.approvalId, approvalOutputType: "creative-package" } }, language), /Creative Package/);
      assert.doesNotMatch(chatVisibleContent({ senderType: "SYSTEM", content: legacy }, language), UUID_PATTERN);
    }
  } finally { await database.close(); }
});

test("blank API input returns Dashboard bilingual validation with no model call or DB writes", async () => {
  const database = await createTestDatabase();
  const server = createDashboardServer(database);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address(); assert.ok(address && typeof address === "object");
    for (const uiLanguage of ["zh", "en"]) {
      const response = await fetch(`http://127.0.0.1:${address.port}/api/ask`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: " \n\t", uiLanguage }),
      });
      assert.equal(response.status, 400);
      assert.deepEqual(await response.json(), { error: chatInputError("", uiLanguage) });
    }
    const rows = await database.query<{ count: number }>("SELECT count(*)::int AS count FROM messages");
    assert.equal(rows.rows[0]?.count, 0);
    assert.equal((await counts(database)).runs, 0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve())); await database.close();
  }
});

test("actual Team Chat form handles empty input in both languages without native required or submitting any request", async () => {
  const source = await readFile(new URL("../../apps/dashboard/public/app.js", import.meta.url), "utf8");
  const chatSource = source.slice(source.indexOf("async function chat("), source.indexOf("\nasync function", source.indexOf("async function chat(") + 1));
  assert.match(chatSource, /id="ask-form" novalidate/); assert.doesNotMatch(chatSource, /\brequired\b/);
  assert.match(source, /esc\(chatVisibleContent\(item, language, t\)\)/);
  for (const language of ["zh", "en"]) {
    const listeners: Record<string, (event: unknown) => Promise<void>> = {};
    let focused = false, apiCalls = 0;
    const textarea = { addEventListener() {}, setAttribute() {}, removeAttribute() {}, focus() { focused = true; } };
    const validation = { hidden: true, textContent: "" };
    const button = { disabled: false, textContent: "" };
    const form = { addEventListener(type: string, handler: (event: unknown) => Promise<void>) { listeners[type] = handler; }, querySelector(selector: string) { return selector === "textarea" ? textarea : button; } };
    const history:any={innerHTML:"",scrollHeight:0,scrollTop:0,clientHeight:0,addEventListener(){},removeEventListener(){}};
    const indicator:any={hidden:true,addEventListener(){}};
    const context = {
      chatContext: () => ({ workspace: null, storageKey: "test", type: "AI_TEAM" }),
      localStorage: { getItem: () => null }, language, app: { innerHTML: "" },
      t: (key: string) => key, head: () => "", esc: (value: string) => value,chatHistoryMarkup:()=>"",
      chatMessage: () => "", chatInputError,
      bindChatKeyboard: () => {}, homeCommand: null,createChatFollowController:()=>({afterRender(){},scrollLatest(){}}),
      document: { querySelector: (selector: string) => selector === "#ask-form" ? form : selector === "#chat-validation" ? validation : selector==="#chat-history"?history:selector==="#chat-new-messages"?indicator:{ innerHTML: "" } },
      FormData: class { get() { return " \n\t"; } },
      api: async (path:string) => { apiCalls++; if(path.startsWith('/api/conversations/latest'))return null;throw new Error("blank must not submit"); },
    };
    await runInNewContext(`${chatSource}; chat();`, context);
    assert.ok(listeners.submit);
    await listeners.submit({ currentTarget: form, preventDefault() {} });
    assert.equal(validation.hidden, false); assert.equal(validation.textContent, chatInputError("", language));
    assert.equal(apiCalls, 1); assert.equal(focused, true); assert.equal(button.disabled, false);
  }
  assert.equal(chatInputError("", "zh"), "请输入你希望 AI 团队协助的内容。");
  assert.equal(chatInputError("", "en"), "Tell your AI Team what you need help with.");
  assert.equal(chatInputError("有效请求", "zh"), "");
});
