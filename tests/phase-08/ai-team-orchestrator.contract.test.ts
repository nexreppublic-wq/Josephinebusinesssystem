import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import type { ApplicationDatabase } from "../../database/database.js";
import { FakeAdsAgent } from "../../core/agent-runtime/adapters/fake-ads-agent.js";
import { FakeBrandAgent } from "../../core/agent-runtime/adapters/fake-brand-agent.js";
import { FakeMarketingAgent } from "../../core/agent-runtime/adapters/fake-marketing-agent.js";
import { AiTeamOrchestratorService } from "../../core/orchestrator/services/ai-team-orchestrator.service.js";
import type { OrchestratedAgentExecutor } from "../../core/orchestrator/services/configured-agent-executor.js";
import { WorkflowEngineV1 } from "../../core/workflow-engine/workflow-engine.js";
import { createBaseWorkflow, createTestDatabase, TEST_NOW } from "../helpers/workflow-test-context.js";

class ControlledExecutor implements OrchestratedAgentExecutor {
  calls: string[] = [];
  constructor(readonly database: ApplicationDatabase) {}
  async execute(agentId: string, taskId: string) {
    this.calls.push(agentId);
    const adapter = agentId === "marketing-manager" ? new FakeMarketingAgent()
      : agentId === "brand-ambassador" ? new FakeBrandAgent() : new FakeAdsAgent();
    const result = await new WorkflowEngineV1(this.database, { now: () => TEST_NOW }).runAgentTask(taskId, adapter);
    return { ...result, providerKey: "controlled-test", modelKey: "deterministic-fixture",
      usage: { responseId: null, model: "deterministic-fixture", serviceTier: null,
        inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, totalTokens: 0 }, estimatedCostUsd: 0 };
  }
}

function orchestrator(database: ApplicationDatabase, executor: OrchestratedAgentExecutor | null = null) {
  return new AiTeamOrchestratorService(database, executor, () => TEST_NOW);
}

test("new Chinese marketing request deterministically creates one Campaign and stops at Marketing approval", async () => {
  const database = await createTestDatabase();
  try {
    await createBaseWorkflow(database);
    const executor = new ControlledExecutor(database);
    const result = await orchestrator(database, executor).ask({
      message: "我要推广下个月的 AI Training Programme。", uiLanguage: "zh",
    });
    assert.equal(result.decision.userIntent, "MARKETING_CAMPAIGN");
    assert.equal(result.decision.resolvedAgent, "marketing-manager");
    assert.equal(result.decision.nextAction, "REVIEW_APPROVAL");
    assert.equal(result.decision.approvalState, "PENDING");
    assert.deepEqual(executor.calls, ["marketing-manager"]);
    const state = await database.query<{ tasks: number; approvals: number; handoffs: number }>(
      `SELECT (SELECT count(*)::int FROM tasks WHERE campaign_id=$1) AS tasks,
        (SELECT count(*)::int FROM approvals WHERE campaign_id=$1 AND status='PENDING') AS approvals,
        (SELECT count(*)::int FROM handoffs WHERE campaign_id=$1) AS handoffs`, [result.decision.campaignId],
    );
    assert.deepEqual(state.rows[0], { tasks: 1, approvals: 1, handoffs: 0 });
  } finally { await database.close(); }
});

test("explicit internal marketing draft authorization is not overwritten by the advisory branch and stays idempotent", async () => {
  const database = await createTestDatabase();
  try {
    await createBaseWorkflow(database);
    const executor = new ControlledExecutor(database);
    const service = orchestrator(database, executor);
    const requestId = randomUUID();
    const conversationId = randomUUID();
    const message = "我明确授权现在创建一个仅供内部验收的 Campaign 和一个 AI Marketing Manager Task，并执行一次内部营销方案草案。目标：为 AI Business System 课程制定未来30天招生营销方案；仅使用 ACTIVE Company Brain 已确认资料。仅生成内部文字草案；不要发布广告、操作 Meta、发送 WhatsApp 或联系客户。所有外部动作继续受 Human Approval。本请求只执行一次，不重试。";
    const first = await service.ask({ message, requestId, conversationId, uiLanguage: "zh" });
    const duplicate = await service.ask({ message, requestId, conversationId, uiLanguage: "zh" });
    assert.equal(first.interactionMode, "PENDING_APPROVAL");
    assert.equal(first.decision.userIntent, "MARKETING_CAMPAIGN");
    assert.equal(first.decision.resolvedAgent, "marketing-manager");
    assert.equal(first.decision.nextAction, "REVIEW_APPROVAL");
    assert.equal(first.decision.approvalState, "PENDING");
    assert.equal(first.advisorySessionId, null);
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.decision.id, first.decision.id);
    assert.deepEqual(executor.calls, ["marketing-manager"]);
    const counts = await database.query<{ campaigns: number; tasks: number; approvals: number }>(
      `SELECT (SELECT count(*)::int FROM campaigns) AS campaigns,
        (SELECT count(*)::int FROM tasks) AS tasks,
        (SELECT count(*)::int FROM approvals WHERE status='PENDING') AS approvals`,
    );
    assert.deepEqual(counts.rows[0], { campaigns: 2, tasks: 2, approvals: 1 });
  } finally { await database.close(); }
});

test("formal marketing draft wording enters workflow while negative external actions do not select Ads", async () => {
  const database = await createTestDatabase();
  try {
    await createBaseWorkflow(database);
    const executor = new ControlledExecutor(database);
    const formal = await orchestrator(database, executor).ask({
      message: "准备正式营销方案草案；不要发布广告，不要操作 Meta。",
      uiLanguage: "zh",
    });
    assert.equal(formal.interactionMode, "PENDING_APPROVAL");
    assert.equal(formal.decision.userIntent, "MARKETING_CAMPAIGN");
    assert.equal(formal.decision.resolvedAgent, "marketing-manager");
    assert.deepEqual(executor.calls, ["marketing-manager"]);
  } finally { await database.close(); }
});

test("Employee Workspace defaults to its employee but explicit selection is still role and stage validated", async () => {
  const database = await createTestDatabase();
  try {
    const base = await createBaseWorkflow(database);
    const executor = new ControlledExecutor(database);
    const marketing = await orchestrator(database, executor).ask({
      message: "请为当前活动制作营销简报", conversationType: "EMPLOYEE_WORKSPACE",
      workspaceAgentId: "marketing-manager", campaignId: base.campaign.campaignId,
    });
    assert.equal(marketing.decision.resolvedAgent, "marketing-manager");
    assert.equal(marketing.decision.conversationType, "EMPLOYEE_WORKSPACE");

    const database2 = await createTestDatabase();
    try {
      const second = await createBaseWorkflow(database2);
      const blocked = await orchestrator(database2, new ControlledExecutor(database2)).ask({
        message: "请 Ads Specialist 现在直接投放", conversationType: "EMPLOYEE_WORKSPACE",
        workspaceAgentId: "marketing-manager", campaignId: second.campaign.campaignId,
      });
      assert.equal(blocked.decision.resolvedAgent, "ads-specialist");
      assert.equal(blocked.decision.nextAction, "BLOCKED");
      assert.match(blocked.decision.blockedReason ?? "", /cannot be bypassed|不能跳过/);
    } finally { await database2.close(); }
  } finally { await database.close(); }
});

test("existing Campaign follows real state from Marketing to Brand to Ads with approvals and handoffs only", async () => {
  const database = await createTestDatabase();
  try {
    const base = await createBaseWorkflow(database);
    const engine = base.engine;
    const marketing = await engine.runAgentTask(base.marketingTaskId, new FakeMarketingAgent());
    const marketingApproval = await engine.decideApproval(marketing.approvalId, "APPROVED", "test-human");
    assert.ok(marketingApproval.nextTaskId);

    const executor = new ControlledExecutor(database);
    const brand = await orchestrator(database, executor).ask({ message: "继续处理当前活动", campaignId: base.campaign.campaignId });
    assert.equal(brand.decision.resolvedAgent, "brand-ambassador");
    assert.equal(brand.decision.nextAction, "REVIEW_APPROVAL");
    assert.deepEqual(executor.calls, ["brand-ambassador"]);
    assert.ok(brand.execution);
    const brandApproval = await engine.decideApproval(brand.execution!.approvalId, "APPROVED", "test-human");
    assert.ok(brandApproval.nextTaskId);
    const ads = await orchestrator(database, executor).ask({
      message: "让 AI 广告投手完成广告设置", campaignId: base.campaign.campaignId,
    });
    assert.equal(ads.decision.resolvedAgent, "ads-specialist");
    assert.equal(ads.decision.nextAction, "REVIEW_APPROVAL");
    const boundaries = await database.query<{ handoffs: number; salesTasks: number; adsApproval: string }>(
      `SELECT (SELECT count(*)::int FROM handoffs WHERE campaign_id=$1) AS handoffs,
        (SELECT count(*)::int FROM tasks WHERE campaign_id=$1 AND assigned_agent_id='sales-consultant') AS "salesTasks",
        (SELECT status FROM approvals WHERE id=$2) AS "adsApproval"`, [base.campaign.campaignId, ads.execution!.approvalId],
    );
    assert.deepEqual(boundaries.rows[0], { handoffs: 2, salesTasks: 0, adsApproval: "PENDING" });
  } finally { await database.close(); }
});

test("creative and Ads requests cannot bypass missing Campaign or approved upstream output", async () => {
  const database = await createTestDatabase();
  try {
    const base = await createBaseWorkflow(database);
    const creative = await orchestrator(database).ask({ message: "请品牌大使制作创意" });
    assert.equal(creative.decision.nextAction, "BLOCKED");
    assert.deepEqual(creative.decision.missingInputs, ["campaign_id"]);
    const ads = await orchestrator(database).ask({ message: "请广告投手建立广告", campaignId: base.campaign.campaignId });
    assert.equal(ads.decision.nextAction, "BLOCKED");
    assert.equal(ads.decision.resolvedAgent, "ads-specialist");
    assert.match(ads.decision.routingReason, /validated against/);
  } finally { await database.close(); }
});

test("installed Sales is blocked on truthful runtime requirements and never falsely delegated", async () => {
  const database = await createTestDatabase();
  try {
    const result = await orchestrator(database).ask({ message: "请销售顾问跟进这个 Lead" });
    assert.equal(result.decision.resolvedAgent, "sales-consultant");
    assert.equal(result.decision.workflowState, "SALES_WAITING_FOR_REQUIREMENTS");
    assert.deepEqual(result.decision.missingInputs, ["active_company_brain", "provider_connection", "production_channel"]);
    assert.equal(result.decision.nextAction, "BLOCKED");
    const runs = await database.query<{ count: number }>("SELECT count(*)::int AS count FROM agent_runs");
    assert.equal(runs.rows[0]?.count, 0);
  } finally { await database.close(); }
});

test("pending Approval has priority and creates no duplicate task, approval, or handoff", async () => {
  const database = await createTestDatabase();
  try {
    const base = await createBaseWorkflow(database);
    await base.engine.runAgentTask(base.marketingTaskId, new FakeMarketingAgent());
    const before = await database.query<{ tasks: number; approvals: number; handoffs: number }>(
      "SELECT (SELECT count(*)::int FROM tasks) AS tasks,(SELECT count(*)::int FROM approvals) AS approvals,(SELECT count(*)::int FROM handoffs) AS handoffs");
    const result = await orchestrator(database).ask({ message: "继续", campaignId: base.campaign.campaignId });
    const after = await database.query<{ tasks: number; approvals: number; handoffs: number }>(
      "SELECT (SELECT count(*)::int FROM tasks) AS tasks,(SELECT count(*)::int FROM approvals) AS approvals,(SELECT count(*)::int FROM handoffs) AS handoffs");
    assert.equal(result.decision.nextAction, "REVIEW_APPROVAL");
    assert.deepEqual(after.rows[0], before.rows[0]);
  } finally { await database.close(); }
});

test("request idempotency and refresh persistence keep one decision and complete message history", async () => {
  const database = await createTestDatabase();
  try {
    const requestId = randomUUID(), conversationId = randomUUID();
    const service = orchestrator(database);
    const first = await service.ask({ message: "团队现在的状态是什么？", requestId, conversationId, uiLanguage: "zh" });
    const second = await service.ask({ message: "团队现在的状态是什么？", requestId, conversationId, uiLanguage: "zh" });
    assert.equal(second.duplicate, true);
    assert.equal(second.decision.id, first.decision.id);
    const persisted = await service.conversation(conversationId);
    assert.equal(persisted?.messages.length, 2);
    assert.equal(persisted?.routingDecisions.length, 1);
    assert.equal(first.decision.modelUsage, null);
    assert.equal(first.decision.metadata.orchestratorModelCalled, false);
  } finally { await database.close(); }
});

test("ambiguous requests ask one minimal question and UI language stays separate from output language", async () => {
  const database = await createTestDatabase();
  try {
    const result = await orchestrator(database).ask({ message: "帮我处理一下", uiLanguage: "en", outputLanguage: "Chinese" });
    assert.equal(result.decision.nextAction, "ASK_CLARIFYING_QUESTION");
    assert.match(result.response, /What outcome/);
    assert.equal(result.decision.metadata.uiLanguage, "en");
    assert.equal(result.decision.metadata.outputLanguage, "Chinese");
  } finally { await database.close(); }
});

test("read-only status query and failure recovery do not create invalid approval or handoff", async () => {
  const database = await createTestDatabase();
  try {
    const base = await createBaseWorkflow(database);
    const statusBefore = await database.query<{ campaigns: number; tasks: number }>("SELECT (SELECT count(*)::int FROM campaigns) AS campaigns,(SELECT count(*)::int FROM tasks) AS tasks");
    const status = await orchestrator(database).ask({ message: "What is the team status?", uiLanguage: "en" });
    const statusAfter = await database.query<{ campaigns: number; tasks: number }>("SELECT (SELECT count(*)::int FROM campaigns) AS campaigns,(SELECT count(*)::int FROM tasks) AS tasks");
    assert.equal(status.decision.nextAction, "ANSWER_STATUS");
    assert.deepEqual(statusAfter.rows[0], statusBefore.rows[0]);

    const failing: OrchestratedAgentExecutor = { execute: async () => { throw new Error("credential must not appear"); } };
    const failed = await orchestrator(database, failing).ask({ message: "完成当前营销简报", campaignId: base.campaign.campaignId });
    assert.equal(failed.decision.nextAction, "RETRY_TASK");
    const boundary = await database.query<{ approvals: number; handoffs: number; status: string }>(
      `SELECT (SELECT count(*)::int FROM approvals WHERE campaign_id=$1) AS approvals,
        (SELECT count(*)::int FROM handoffs WHERE campaign_id=$1) AS handoffs,
        (SELECT status FROM tasks WHERE id=$2) AS status`, [base.campaign.campaignId, base.marketingTaskId],
    );
    assert.deepEqual(boundary.rows[0], { approvals: 0, handoffs: 0, status: "READY" });
  } finally { await database.close(); }
});

test("Phase 08 Orchestrator remains portable and is not a fifth Agent", async () => {
  const database = await createTestDatabase();
  try {
    const agents = await database.query<{ id: string; status: string }>("SELECT agent_id AS id,status FROM agent_registry ORDER BY agent_id");
    assert.equal(agents.rows.length, 4);
    assert.deepEqual(agents.rows.find((row) => row.id === "sales-consultant"), { id: "sales-consultant", status: "LIVE" });
    assert.equal(agents.rows.some((row) => row.id.includes("orchestrator")), false);
    const sources = await Promise.all([
      readFile(new URL("../../core/orchestrator/services/ai-team-orchestrator.service.ts", import.meta.url), "utf8"),
      readFile(new URL("../../schemas/orchestrator/v1/routing-decision.schema.ts", import.meta.url), "utf8"),
      readFile(new URL("../../database/migrations/0005_phase_08_orchestrator.up.sql", import.meta.url), "utf8"),
    ]);
    assert.doesNotMatch(sources.join("\n"), /C:\\Users|OPENAI_API_KEY|AI_PROVIDER_API_KEY|sk-[A-Za-z0-9_-]{12,}/i);
  } finally { await database.close(); }
});
