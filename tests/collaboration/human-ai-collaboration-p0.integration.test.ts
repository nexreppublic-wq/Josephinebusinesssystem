import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createChatFollowController, isNearChatBottom } from "../../apps/dashboard/public/chat-follow.js";
import { chatVisibleContent } from "../../apps/dashboard/public/chat-presentation.js";
import { resolveInteractionMode } from "../../core/collaboration/interaction-mode.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import { ProductionCrmReadService } from "../../core/crm/production-crm-read.service.js";
import { DeploymentConfigurationV1Schema, PortableConfigurationDefaults } from "../../core/deployment-config/configuration.js";
import { AiTeamOrchestratorService } from "../../core/orchestrator/services/ai-team-orchestrator.service.js";
import type { OrchestratedAgentExecutor } from "../../core/orchestrator/services/configured-agent-executor.js";
import { AgentWorkingPreferenceService } from "../../core/working-preferences/agent-working-preference.service.js";
import { FakeMarketingAgent } from "../../core/agent-runtime/adapters/fake-marketing-agent.js";
import { WorkflowEngineV1 } from "../../core/workflow-engine/workflow-engine.js";
import type { ApplicationDatabase } from "../../database/database.js";
import { createBaseWorkflow, createTestDatabase, TEST_NOW } from "../helpers/workflow-test-context.js";
import { companyBrainContent } from "../fixtures/phase-04.js";

class MarketingExecutor implements OrchestratedAgentExecutor {
  constructor(private readonly database: ApplicationDatabase) {}
  async execute(_agentId: string, taskId: string) {
    const result = await new WorkflowEngineV1(this.database, { now: () => TEST_NOW }).runAgentTask(taskId, new FakeMarketingAgent());
    return { ...result, providerKey: "offline", modelKey: "fixture", usage: { responseId: null, model: "fixture", serviceTier: null, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, totalTokens: 0 }, estimatedCostUsd: 0 };
  }
}

async function counts(database: ApplicationDatabase) {
  return (await database.query<{ campaigns: number; tasks: number; approvals: number }>(
    "SELECT (SELECT count(*)::int FROM campaigns) campaigns,(SELECT count(*)::int FROM tasks) tasks,(SELECT count(*)::int FROM approvals) approvals")).rows[0]!;
}

async function collaborationBase(database: any) {
  const base = await createBaseWorkflow(database);
  const brain = new CompanyBrainRuntimeService(database, { now: () => TEST_NOW });
  const draft = await brain.createDraft(base.companyBrainId, companyBrainContent("Collaboration P0"));
  await brain.activate(base.companyBrainId, draft.versionNumber);
  const config = DeploymentConfigurationV1Schema.parse({ ...PortableConfigurationDefaults, language: { interface: "zh", aiWorking: "zh" }, business: { currency: "MYR" } });
  await database.query("INSERT INTO deployment_configuration(singleton,content,revision) VALUES(true,$1::jsonb,1)", [JSON.stringify(config)]);
  return base;
}

test("discussion and clarification do not auto-lock; explicit formal draft creates the first approval", async () => {
  const database = await createTestDatabase();
  try {
    await collaborationBase(database);
    const service = new AiTeamOrchestratorService(database, new MarketingExecutor(database), () => TEST_NOW);
    const before = await counts(database);
    const discussion = await service.ask({ message: "我11号有一场AI体验课，我想开广告，你先和我讨论一下应该怎么做。", uiLanguage: "zh" });
    assert.equal(discussion.interactionMode, "DISCUSSION");
    assert.equal(discussion.decision.nextAction, "ADVISORY_CONTEXT_READY");
    assert.match(discussion.response, /资料已安全准备完成.*尚未运行任何 AI 员工/);
    assert.deepEqual(await counts(database), before);

    const recommendation = await service.ask({ message: "你觉得预算多少？", conversationId: discussion.conversationId, uiLanguage: "zh" });
    assert.equal(recommendation.interactionMode, "RECOMMENDATION");
    assert.equal(recommendation.decision.nextAction, "ADVISORY_CONTEXT_READY");
    assert.equal(recommendation.decision.workflowState, "ADVISORY_CONTEXT_READY");
    assert.deepEqual(await counts(database), before);
    assert.equal((await database.query("SELECT count(*)::int AS count FROM owner_strategy_runs")).rows[0]!.count, 2);

    const draft = await service.ask({ message: "好，按照这个方向准备正式方案。", conversationId: discussion.conversationId, uiLanguage: "zh" });
    assert.equal(draft.interactionMode, "PENDING_APPROVAL");
    assert.equal(draft.decision.nextAction, "REVIEW_APPROVAL");
    assert.equal((await counts(database)).approvals, before.approvals + 1);
  } finally { await database.close(); }
});

test("pending approval keeps conversation open, revision creates V2, and every surface reads current exact approval state", async () => {
  const database = await createTestDatabase();
  try {
    await collaborationBase(database);
    const service = new AiTeamOrchestratorService(database, new MarketingExecutor(database), () => TEST_NOW);
    const v1 = await service.ask({ message: "我要推广11号体验课。", uiLanguage: "zh" });
    assert.ok(v1.execution);
    const before = await counts(database);
    const question = await service.ask({ message: "你觉得这个受众为什么合适？", conversationId: v1.conversationId, uiLanguage: "zh" });
    assert.equal(question.interactionMode, "RECOMMENDATION");
    assert.equal(question.decision.nextAction, "ADVISORY_CONTEXT_READY");
    assert.deepEqual(await counts(database), before);

    const v2 = await service.ask({ message: "预算改成RM30，受众缩小。", conversationId: v1.conversationId, uiLanguage: "zh" });
    assert.equal(v2.interactionMode, "PENDING_APPROVAL");
    assert.ok(v2.execution);
    const approvals = await database.query<{ id: string; status: string }>("SELECT id,status FROM approvals ORDER BY requested_at,id");
    assert.deepEqual(approvals.rows.map(row => row.status).sort(), ["PENDING", "REQUEST_REVISION"]);
    await new WorkflowEngineV1(database, { now: () => TEST_NOW }).decideApproval(v2.execution!.approvalId, "APPROVED", "test-owner", "Approve exact V2.");
    const refreshed = await service.conversation(v1.conversationId);
    const v2Message = refreshed!.messages.find(message => (message.metadata as any)?.approvalId === v2.execution!.approvalId)!;
    assert.equal((v2Message.metadata as any).approvalStatus, "APPROVED");
    assert.match(chatVisibleContent(v2Message as any, "zh"), /已批准/);
  } finally { await database.close(); }
});

test("working preference requires Human confirmation and keeps append-only edit/disable/delete history", async () => {
  const database = await createTestDatabase();
  try {
    await collaborationBase(database);
    const orchestrator = new AiTeamOrchestratorService(database, null, () => TEST_NOW);
    const result = await orchestrator.ask({ message: "以后这种体验课我都喜欢先看最近数据再决定预算。", uiLanguage: "zh" });
    const proposalId = result.decision.metadata.workingPreferenceProposalId as string;
    assert.ok(proposalId);
    const preferences = new AgentWorkingPreferenceService(database, () => TEST_NOW);
    assert.equal((await preferences.list()).preferences.length, 0);
    const confirmed = await preferences.confirmProposal(proposalId, { confirmed: true, confirmationReason: "Owner UAT confirmation" });
    const revised = await preferences.revise(confirmed.preferenceId, { scope: "MARKETING", agentId: "marketing-manager", workflowContext: null, instruction: "先读取最近数据，再提出预算建议。", confirmed: true, confirmationReason: "Owner edit" });
    const reused = await orchestrator.ask({ message: "Marketing Manager，你觉得这次预算多少？", uiLanguage: "zh" });
    assert.deepEqual(reused.decision.metadata.workingPreferenceVersionIds, [revised.versionId]);
    await preferences.changeStatus(confirmed.preferenceId, "DISABLED", { confirmed: true, confirmationReason: "Owner disabled" });
    await preferences.changeStatus(confirmed.preferenceId, "DELETED", { confirmed: true, confirmationReason: "Owner deleted" });
    const saved = await preferences.list();
    assert.equal((saved.preferences[0] as any).status, "DELETED");
    assert.equal((saved.preferences[0] as any).history.length, 4);
  } finally { await database.close(); }
});

test("production CRM excludes demo snapshots and reflects persisted Human takeover, Return-to-AI and follow-up", async () => {
  const database = await createTestDatabase();
  try {
    const company = randomUUID(), conversation = "real-customer-1";
    await database.query(`INSERT INTO sales_runtime_snapshots(company_id,conversation_id,contact_id,external_contact_id,display_name,source,revision,owner_mode,snapshot,updated_at)
      VALUES($1,$2,'contact-real','60123456789','Real Customer','STUDENT_RUNTIME',5,'HUMAN',$3::jsonb,$4),
      ($1,'preview-only','contact-demo','demo','Demo Customer','LOCAL_PREVIEW',1,'AI','{}'::jsonb,$4)`,
      [company, conversation, JSON.stringify({ state: { lead_stage: "QUALIFIED", intent: "PURCHASE_INTENT", followup_status: "SCHEDULED" }, messages: [{ timestamp: "2026-10-05T01:00:00.000Z" }], handoffs: [{ summary: "Owner took over after purchase intent." }], followups: [{ status: "SCHEDULED", scheduledAt: "2026-10-06T01:00:00.000Z" }] }), TEST_NOW]);
    const crm = new ProductionCrmReadService(database);
    let rows = await crm.list();
    assert.equal(rows.length, 1); assert.equal(rows[0]!.ownerMode, "HUMAN"); assert.equal(rows[0]!.followupStatus, "SCHEDULED");
    await database.query("UPDATE sales_runtime_snapshots SET owner_mode='AI',revision=6,updated_at=$3 WHERE company_id=$1 AND conversation_id=$2", [company, conversation, TEST_NOW]);
    rows = await crm.list(); assert.equal(rows[0]!.ownerMode, "AI"); assert.equal(rows[0]!.id, conversation);
  } finally { await database.close(); }
});

test("chat follow controller opens at latest, preserves manual scroll and exposes new-message indicator", () => {
  const handlers: Record<string, () => void> = {};
  const history: any = { scrollHeight: 1_000, scrollTop: 0, clientHeight: 300, addEventListener(type: string, callback: () => void) { handlers[type] = callback; }, removeEventListener() {} };
  const indicator: any = { hidden: true, addEventListener(type: string, callback: () => void) { handlers[`indicator:${type}`] = callback; } };
  assert.equal(isNearChatBottom(history), false);
  const controller = createChatFollowController(history, indicator);
  controller.afterRender({ force: true }); assert.equal(history.scrollTop, 1_000);
  history.scrollTop = 100; handlers.scroll!(); assert.equal(controller.isFollowing(), false);
  history.scrollHeight = 1_200; controller.afterRender({ hasNewContent: true }); assert.equal(history.scrollTop, 100); assert.equal(indicator.hidden, false);
  handlers["indicator:click"]!(); assert.equal(history.scrollTop, 1_200); assert.equal(indicator.hidden, true);
});

test("interaction classifier keeps discussion distinct from draft, revision and execution", () => {
  assert.equal(resolveInteractionMode("我11号有一场AI体验课，我想开广告，你先和我讨论一下应该怎么做。"), "DISCUSSION");
  assert.equal(resolveInteractionMode("11号有体验课，我想开广告。"), "CLARIFICATION");
  assert.equal(resolveInteractionMode("你觉得预算多少？"), "RECOMMENDATION");
  assert.equal(resolveInteractionMode("报名，预算大概RM50/day。"), "RECOMMENDATION");
  assert.equal(resolveInteractionMode("好，准备正式方案。"), "DRAFT");
  assert.equal(resolveInteractionMode("预算改RM30。", { hasPendingApproval: true }), "REVISION");
  assert.equal(resolveInteractionMode("现在执行", { hasPendingApproval: true }), "EXECUTION");
});

test("Dashboard routes real CRM and Human-confirmed Working Preferences without demo data", async () => {
  const [app, crm, preferences, server] = await Promise.all([
    readFile(new URL("../../apps/dashboard/public/app.js", import.meta.url), "utf8"),
    readFile(new URL("../../apps/dashboard/public/crm.js", import.meta.url), "utf8"),
    readFile(new URL("../../apps/dashboard/public/working-preferences.js", import.meta.url), "utf8"),
    readFile(new URL("../../apps/dashboard/server.ts", import.meta.url), "utf8"),
  ]);
  assert.match(app, /route === "crm"[\s\S]*mountCrm/);
  assert.match(crm, /\/api\/crm/);
  assert.doesNotMatch(crm, /demo|fixture/i);
  assert.match(server, /source='STUDENT_RUNTIME'|new ProductionCrmReadService/);
  for (const action of ["confirm", "reject", "revise", "disable", "delete"]) assert.match(preferences, new RegExp(action));
  assert.match(preferences, /confirmationReason/);
  assert.doesNotMatch(preferences, /auto(?:matic)?[^\n]{0,20}(?:learn|save)/i);
});
