import assert from "node:assert/strict";
import test from "node:test";

import { FakeMarketingAgent } from "../../core/agent-runtime/adapters/fake-marketing-agent.js";
import { affirmativeActionText, explicitNoActionRequest, negatedWorkInstruction } from "../../core/collaboration/affirmative-action-text.js";
import { resolveInteractionMode } from "../../core/collaboration/interaction-mode.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import { DeploymentConfigurationV1Schema, PortableConfigurationDefaults } from "../../core/deployment-config/configuration.js";
import { AiTeamOrchestratorService } from "../../core/orchestrator/services/ai-team-orchestrator.service.js";
import type { OrchestratedAgentExecutor } from "../../core/orchestrator/services/configured-agent-executor.js";
import { WorkflowEngineV1 } from "../../core/workflow-engine/workflow-engine.js";
import type { ApplicationDatabase } from "../../database/database.js";
import { companyBrainContent } from "../fixtures/phase-04.js";
import { createBaseWorkflow, createTestDatabase, TEST_NOW } from "../helpers/workflow-test-context.js";

// v2.3.3 A1 (Owner 11/07): a negation removes only its own clause; "别" inside 分别 / 区别 / 特别 is not a
// negation; with a pending approval a change request revises that draft first. Synthetic messages only
// (test sentences supplied by codeC); offline Stub agent, no Provider call.

class MarketingExecutor implements OrchestratedAgentExecutor {
  calls = 0;
  constructor(private readonly database: ApplicationDatabase) {}
  async execute(_agentId: string, taskId: string) {
    this.calls++;
    const result = await new WorkflowEngineV1(this.database, { now: () => TEST_NOW }).runAgentTask(taskId, new FakeMarketingAgent());
    return { ...result, providerKey: "offline", modelKey: "fixture", usage: { responseId: null, model: "fixture", serviceTier: null, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, totalTokens: 0 }, estimatedCostUsd: 0 };
  }
}

async function counts(database: ApplicationDatabase) {
  return (await database.query<{ campaigns: number; tasks: number; approvals: number; handoffs: number }>(
    `SELECT (SELECT count(*)::int FROM campaigns) campaigns,(SELECT count(*)::int FROM tasks) tasks,
      (SELECT count(*)::int FROM approvals) approvals,(SELECT count(*)::int FROM handoffs) handoffs`)).rows[0]!;
}

async function activeBrainDatabase() {
  const database = await createTestDatabase();
  const base = await createBaseWorkflow(database);
  const brain = new CompanyBrainRuntimeService(database, { now: () => TEST_NOW });
  const draft = await brain.createDraft(base.companyBrainId, companyBrainContent("Negation scope v2.3.3"));
  await brain.activate(base.companyBrainId, draft.versionNumber);
  const config = DeploymentConfigurationV1Schema.parse({ ...PortableConfigurationDefaults, language: { interface: "zh", aiWorking: "zh" }, business: { currency: "MYR" } });
  await database.query("INSERT INTO deployment_configuration(singleton,content,revision) VALUES(true,$1::jsonb,1)", [JSON.stringify(config)]);
  return database;
}

const scopes = [
  { conversationType: "EMPLOYEE_WORKSPACE" as const, workspaceAgentId: "marketing-manager" },
  {},
] as const;

// Each creates work that waits for Human Approval; the negated part (if any) is removed on its own.
const createsWork = [
  ["请帮我创建一个跟进任务，但不要执行", "请帮我创建一个跟进任务", "不要执行"],
  ["别发给客户，先帮我建一个报价草稿任务", "先帮我建一个报价草稿任务", "别发给客户"],
  ["这两个方案有什么区别？帮我建一个比较任务", "这两个方案有什么区别？帮我建一个比较任务", null],
  ["特别帮我注意一下这个客户，建一个跟进任务", "特别帮我注意一下这个客户，建一个跟进任务", null],
] as const;

test("A1: a negation removes only its own clause; 分别 / 区别 / 特别 are not negations", () => {
  for (const [message, kept, removed] of createsWork) {
    const actionText = affirmativeActionText(message);
    assert.ok(actionText.includes(kept), `${message} keeps "${kept}": ${actionText}`);
    if (removed) {
      assert.ok(!actionText.includes(removed), `${message} removes "${removed}": ${actionText}`);
      assert.match(actionText, /\[NEGATED_ACTION(?:_CLAUSE)?\]/, message);
    } else {
      assert.doesNotMatch(actionText, /NEGATED/, message);
    }
    assert.equal(negatedWorkInstruction(message), false, message);
    assert.equal(explicitNoActionRequest(message), false, message);
    assert.equal(resolveInteractionMode(message), "DRAFT", message);
  }
  // "分别…" is handled exactly like the same sentence without "分别".
  const separately = "分别帮我整理 A 和 B 的报价";
  assert.equal(affirmativeActionText(separately), separately);
  assert.equal(negatedWorkInstruction(separately), false);
  assert.equal(explicitNoActionRequest(separately), false);
  assert.equal(resolveInteractionMode(separately), resolveInteractionMode("帮我整理 A 和 B 的报价"));
  assert.equal(resolveInteractionMode(separately, { hasPendingApproval: true }), resolveInteractionMode("帮我整理 A 和 B 的报价", { hasPendingApproval: true }));
  // Other ordinary words with 别 / 建 stay ordinary words.
  for (const message of ["级别和类别有什么差别？", "这个客户的性别要记录吗？", "你建议什么任务比较好？"]) {
    assert.doesNotMatch(affirmativeActionText(message), /NEGATED/, message);
    assert.equal(negatedWorkInstruction(message), false, message);
    assert.notEqual(resolveInteractionMode(message), "DRAFT", message);
  }
  // A bare "别 + create" is still a negation of creating work.
  for (const message of ["别建任务，先聊聊", "先讨论，别创建任何任务"]) {
    assert.equal(negatedWorkInstruction(message), true, message);
    assert.equal(resolveInteractionMode(message), "DISCUSSION", message);
  }
});

// A negation that starts the sentence ("不要…", "Do not…") also ends at the clause boundary when the next
// clause opens a new request (Console 2 NO-GO on 27dfebf, 11/07).
const sentenceStartCreatesWork = [
  ["不要发给客户，先帮我建一个报价草稿任务", "先帮我建一个报价草稿任务", "不要发给客户"],
  ["Do not send it, please create a formal campaign brief", "please create a formal campaign brief", "Do not send it"],
  ["不要发给客户：请帮我建一个跟进任务", "请帮我建一个跟进任务", "不要发给客户"],
  ["不要发给客户；先帮我建一个报价草稿任务", "先帮我建一个报价草稿任务", "不要发给客户"],
  ["不要发给客户、但请帮我建一个报价草稿任务", "但请帮我建一个报价草稿任务", "不要发给客户"],
  ["Don't send it yet, but please create a formal campaign brief", "but please create a formal campaign brief", "Don't send it yet"],
  ["Never email it out: please create a formal campaign brief", "please create a formal campaign brief", "Never email it out"],
] as const;

test("A1: a sentence-start negation stops at the clause boundary before a new request (zh / en)", () => {
  for (const [message, kept, removed] of sentenceStartCreatesWork) {
    const actionText = affirmativeActionText(message);
    assert.ok(actionText.includes(kept), `${message} keeps "${kept}": ${actionText}`);
    assert.ok(!actionText.includes(removed), `${message} removes "${removed}": ${actionText}`);
    assert.match(actionText, /\[NEGATED_ACTION_CLAUSE\]/, message);
    assert.equal(negatedWorkInstruction(message), false, message);
    assert.equal(explicitNoActionRequest(message), false, message);
    assert.equal(resolveInteractionMode(message), "DRAFT", message);
    assert.equal(resolveInteractionMode(message), resolveInteractionMode(kept), message);
  }
  // The same request after a bare "别" or a mid-sentence "不要" is routed the same way.
  assert.equal(resolveInteractionMode("别发给客户，先帮我建一个报价草稿任务"), resolveInteractionMode("不要发给客户，先帮我建一个报价草稿任务"));
});

test("A1: a sentence-start negation still governs the next clause when it is a lead-in, a list, or names no new request", () => {
  // A time / condition lead-in, or a negation with no action yet, still negates creating the work.
  for (const message of [
    "不要在提交审批之前，创建任何任务",
    "不要在提交审批之前，请帮我创建任务",
    "Do not, under any circumstances, create a task",
    "Do not, please, create a task",
    "不要创建任务，先帮我想想",
    "Do not create a task, please just discuss",
  ]) {
    assert.equal(negatedWorkInstruction(message), true, message);
    assert.equal(explicitNoActionRequest(message), true, message);
    assert.equal(resolveInteractionMode(message), "DISCUSSION", message);
    assert.equal(resolveInteractionMode(message, { hasPendingApproval: true }), "DISCUSSION", message);
  }
  // A list of negated actions stays negated as a whole: no clause of it becomes a request.
  for (const message of ["不要发布、投放广告", "不要发布，投放广告", "Do not publish, launch or run anything", "Do not publish, launch ads"]) {
    assert.equal(affirmativeActionText(message).trim(), "[NEGATED_ACTION_CLAUSE]", message);
    assert.ok(!["DRAFT", "EXECUTION"].includes(resolveInteractionMode(message)), message);
  }
  // No request marker after the comma: kept fully negated (cannot tell a new request from a list).
  assert.equal(explicitNoActionRequest("不要发给客户，建一个报价草稿任务"), true);
});

test("A1: discussion-only and do-not-create messages stay read-only, with or without a pending approval", () => {
  for (const message of ["我们先讨论，不要建任何任务", "我们先讨论，不要创建任何任务", "Let's just discuss; do not create any task."]) {
    assert.equal(negatedWorkInstruction(message), true, message);
    assert.equal(explicitNoActionRequest(message), true, message);
    assert.equal(resolveInteractionMode(message), "DISCUSSION", message);
    assert.equal(resolveInteractionMode(message, { hasPendingApproval: true }), "DISCUSSION", message);
  }
});

test("A1: with a pending approval a change request is a Revision first (order as FIX6); a negated change keeps the old order", () => {
  for (const message of ["修改一下第二段", "修改一下第二段，不要新建任务", "调整一下预算，改好再开始", "Please change the second paragraph"]) {
    assert.equal(resolveInteractionMode(message, { hasPendingApproval: true }), "REVISION", message);
  }
  // Without a pending approval nothing changes.
  assert.notEqual(resolveInteractionMode("修改一下第二段"), "REVISION");
  // "不要修改 …" negates the change itself: the message is not moved ahead of the no-action check.
  for (const message of ["先不要修改，也不要创建任何任务", "Do not change anything and do not create any task."]) {
    assert.equal(resolveInteractionMode(message, { hasPendingApproval: true }), "DISCUSSION", message);
  }
  // "不要这么硬 / 不要太长" is change feedback, not a negated change.
  assert.equal(resolveInteractionMode("不要这么硬，再给一个版本", { hasPendingApproval: true }), "REVISION");
});

async function askOnce(message: string, scope: (typeof scopes)[number]) {
  const database = await activeBrainDatabase();
  try {
    const executor = new MarketingExecutor(database);
    const service = new AiTeamOrchestratorService(database, executor, () => TEST_NOW);
    const result = await service.ask({ message, uiLanguage: "zh", ...scope });
    const approvals = await database.query<{ status: string }>("SELECT status FROM approvals");
    return { result, approvals: approvals.rows.map((row) => row.status), executorCalls: executor.calls };
  } finally { await database.close(); }
}

test("A1: '创建…，但不要执行' style messages create the Task in an employee workspace, and it stops at Human Approval", async () => {
  for (const [message] of createsWork) {
    const { result, approvals } = await askOnce(message, scopes[0]);
    assert.equal(result.decision.metadata.noActionRequested, false, message);
    assert.equal(result.decision.metadata.negatedWorkInstruction, false, message);
    assert.notEqual(result.decision.createdTaskId, null, message);
    assert.equal(result.decision.nextAction, "REVIEW_APPROVAL", message);
    assert.equal(result.decision.approvalState, "PENDING", message);
    assert.deepEqual(approvals, ["PENDING"], message);
  }
});

test("A1: a sentence-start '不要… / Do not…, 请/please …' creates the Task end to end and it stops at Human Approval", async () => {
  for (const [message, kept] of sentenceStartCreatesWork) {
    const { result, approvals } = await askOnce(message, scopes[0]);
    assert.equal(result.decision.metadata.noActionRequested, false, message);
    assert.equal(result.decision.metadata.negatedWorkInstruction, false, message);
    assert.notEqual(result.decision.createdTaskId, null, message);
    assert.equal(result.decision.nextAction, "REVIEW_APPROVAL", message);
    assert.equal(result.decision.approvalState, "PENDING", message);
    assert.deepEqual(approvals, ["PENDING"], message);
    // AI Team chat: same route as the request without the negated clause.
    const negated = await askOnce(message, scopes[1]);
    const plain = await askOnce(kept, scopes[1]);
    assert.equal(negated.result.decision.metadata.noActionRequested, false, message);
    assert.equal(negated.result.interactionMode, plain.result.interactionMode, message);
    assert.equal(negated.result.decision.nextAction, plain.result.decision.nextAction, message);
    assert.equal(negated.result.decision.createdTaskId === null, plain.result.decision.createdTaskId === null, message);
  }
  // A lead-in negation still creates nothing.
  for (const message of ["不要在提交审批之前，创建任何任务", "Do not, under any circumstances, create a task"]) {
    const { result, approvals, executorCalls } = await askOnce(message, scopes[0]);
    assert.equal(result.decision.metadata.noActionRequested, true, message);
    assert.equal(result.decision.createdTaskId, null, message);
    assert.deepEqual(approvals, [], message);
    assert.equal(executorCalls, 0, message);
  }
});

test("A1: in AI Team chat the negated clause no longer blocks: the message follows the route of the same request without it", async () => {
  for (const [message, kept] of createsWork) {
    const negated = await askOnce(message, scopes[1]);
    const plain = await askOnce(kept, scopes[1]);
    assert.equal(negated.result.decision.metadata.noActionRequested, false, message);
    assert.equal(negated.result.interactionMode, plain.result.interactionMode, message);
    assert.equal(negated.result.decision.workflowState, plain.result.decision.workflowState, message);
    assert.equal(negated.result.decision.nextAction, plain.result.decision.nextAction, message);
    assert.equal(negated.result.decision.createdTaskId === null, plain.result.decision.createdTaskId === null, message);
  }
  // A request the AI Team can route creates the draft, which stops at Human Approval.
  const routed = await askOnce("请帮我创建一个正式营销方案，但不要执行", scopes[1]);
  assert.equal(routed.result.decision.metadata.noActionRequested, false);
  assert.notEqual(routed.result.decision.createdTaskId, null);
  assert.equal(routed.result.decision.nextAction, "REVIEW_APPROVAL");
  assert.deepEqual(routed.approvals, ["PENDING"]);
});

test("A1: '我们先讨论，不要建任何任务' creates no Campaign, Task, Approval or Handoff", async () => {
  const database = await activeBrainDatabase();
  try {
    const before = await counts(database);
    const executor = new MarketingExecutor(database);
    const service = new AiTeamOrchestratorService(database, executor, () => TEST_NOW);
    for (const scope of scopes) {
      const result = await service.ask({ message: "我们先讨论，不要建任何任务", uiLanguage: "zh", ...scope });
      assert.equal(result.decision.metadata.noActionRequested, true);
      assert.equal(result.decision.createdTaskId, null);
      assert.equal(result.execution, null);
    }
    assert.deepEqual(await counts(database), before);
    assert.equal(executor.calls, 0);
  } finally { await database.close(); }
});

test("A1: with a pending approval '修改一下第二段' revises that draft and creates no new Campaign; a workflow word does not turn it into new work", async () => {
  for (const message of ["修改一下第二段", "修改一下第二段，改好再开始"]) {
    const database = await activeBrainDatabase();
    try {
      const executor = new MarketingExecutor(database);
      const service = new AiTeamOrchestratorService(database, executor, () => TEST_NOW);
      const created = await service.ask({ message: "我要推广11号体验课。", conversationType: "EMPLOYEE_WORKSPACE", workspaceAgentId: "marketing-manager", uiLanguage: "zh" });
      assert.equal(created.decision.nextAction, "REVIEW_APPROVAL");
      const campaignId = created.decision.campaignId!;
      const pendingBefore = await database.query<{ id: string }>("SELECT id FROM approvals WHERE campaign_id=$1 AND status='PENDING'", [campaignId]);
      assert.equal(pendingBefore.rows.length, 1);
      const before = await counts(database);

      const revision = await service.ask({ message, conversationType: "EMPLOYEE_WORKSPACE", workspaceAgentId: "marketing-manager", uiLanguage: "zh", campaignId });
      assert.equal(revision.decision.campaignId, campaignId, message);
      const after = await counts(database);
      assert.equal(after.campaigns, before.campaigns, `${message}: no new Campaign`);
      const decided = await database.query<{ status: string }>("SELECT status FROM approvals WHERE id=$1", [pendingBefore.rows[0]!.id]);
      assert.notEqual(decided.rows[0]!.status, "PENDING", `${message}: the pending draft was sent back for revision`);
      assert.notEqual(decided.rows[0]!.status, "APPROVED", `${message}: a revision never approves`);
      const revised = await database.query<{ id: string }>("SELECT id FROM tasks WHERE id=$1 AND metadata->'revision'->>'instruction'=$2", [created.decision.createdTaskId, message]);
      assert.equal(revised.rows.length, 1, `${message}: the Owner's words became the revision instruction of the same Task`);
    } finally { await database.close(); }
  }
});
