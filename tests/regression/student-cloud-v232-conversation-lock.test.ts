import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import test from "node:test";

import { createDashboardServer } from "../../apps/dashboard/server.js";
import { loadPreviewOwnerAuthConfig } from "../../apps/dashboard/preview-owner-auth.js";
import {
  conversationLockMarkup,
  isOpenConversation,
  newConversationButtonMarkup,
  startNewConversation,
} from "../../apps/dashboard/public/chat-session.js";
import { FakeMarketingAgent } from "../../core/agent-runtime/adapters/fake-marketing-agent.js";
import { resolveOwnerAdvisoryIntent } from "../../core/advisory/intent/owner-advisory-intent.js";
import { affirmativeActionText, explicitNoActionRequest, negatedWorkInstruction, workInformationQuestionOnly } from "../../core/collaboration/affirmative-action-text.js";
import { safeLocalDiscussionFailureCode } from "../../core/collaboration/discussion-failure-code.js";
import type {
  IndividualAgentDiscussionInput,
  IndividualAgentDiscussionPort,
} from "../../core/collaboration/individual-agent-discussion.service.js";
import { resolveInteractionMode } from "../../core/collaboration/interaction-mode.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import { DeploymentConfigurationV1Schema, PortableConfigurationDefaults } from "../../core/deployment-config/configuration.js";
import { StudentCloudConfigurationContract } from "../../core/deployment-config/student-cloud-contract.js";
import { AiTeamOrchestratorService } from "../../core/orchestrator/services/ai-team-orchestrator.service.js";
import type { OrchestratedAgentExecutor } from "../../core/orchestrator/services/configured-agent-executor.js";
import { OPENAI_OWNER_UAT_MODEL } from "../../core/provider-connection/openai-model-routing.js";
import { CloudUpgradeCoordinator } from "../../core/student-update/cloud-coordination.js";
import { WorkflowEngineV1 } from "../../core/workflow-engine/workflow-engine.js";
import type { ApplicationDatabase } from "../../database/database.js";
import { createCloudLicenseGateway } from "../../deploy/railway/license-gateway.js";
import { companyBrainContent } from "../fixtures/phase-04.js";
import { createBaseWorkflow, createTestDatabase, TEST_NOW } from "../helpers/workflow-test-context.js";

const employees = ["marketing-manager", "brand-ambassador", "ads-specialist", "sales-consultant"] as const;

// Sentences of the kind the student actually sent: a test / discussion question
// that explicitly forbids creating or executing any Task.
const noActionMessages = [
  "这是测试问题，不要创建或执行任何任务：你会怎么规划11号体验课的推广？",
  "营销经理，帮我想一下11号体验课怎么推广，不要创建或执行任何任务。",
  "帮我分析体验课推广思路，先不要建立营销活动，也不要执行任务。",
  "帮我想一下推广思路、不要创建任务",
  "请不要创建任务，先说说你会怎么准备正式方案？",
  "This is only a test. Please think about the workshop promotion, do not create or execute any task.",
] as const;

class MarketingExecutor implements OrchestratedAgentExecutor {
  calls = 0;
  constructor(private readonly database: ApplicationDatabase) {}
  async execute(_agentId: string, taskId: string) {
    this.calls++;
    const result = await new WorkflowEngineV1(this.database, { now: () => TEST_NOW }).runAgentTask(taskId, new FakeMarketingAgent());
    return { ...result, providerKey: "offline", modelKey: "fixture", usage: { responseId: null, model: "fixture", serviceTier: null, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, totalTokens: 0 }, estimatedCostUsd: 0 };
  }
}

class ControlledDiscussion implements IndividualAgentDiscussionPort {
  calls: IndividualAgentDiscussionInput[] = [];
  async discuss(input: IndividualAgentDiscussionInput) {
    this.calls.push(structuredClone(input));
    return input.participantAgentIds.map((agentId, index) => ({
      agentId,
      reply: `${agentId}: synthetic discussion ${this.calls.length}`,
      requiresHuman: false,
      groundingSourceRefs: [`test.${agentId}`],
      discussionStatus: "DISCUSSION" as const,
      provider: "openai" as const,
      model: OPENAI_OWNER_UAT_MODEL,
      reasoningEffort: "medium" as const,
      usage: { responseId: `resp-${this.calls.length}-${index}`, model: OPENAI_OWNER_UAT_MODEL, serviceTier: "default",
        inputTokens: 10, cachedInputTokens: 0, outputTokens: 5, totalTokens: 15 },
    }));
  }
}

async function counts(database: ApplicationDatabase) {
  return (await database.query<{ campaigns: number; tasks: number; approvals: number; handoffs: number }>(
    `SELECT (SELECT count(*)::int FROM campaigns) campaigns,(SELECT count(*)::int FROM tasks) tasks,
      (SELECT count(*)::int FROM approvals) approvals,(SELECT count(*)::int FROM handoffs) handoffs`)).rows[0]!;
}

async function activeBrainBase(database: Awaited<ReturnType<typeof createTestDatabase>>) {
  const base = await createBaseWorkflow(database);
  const brain = new CompanyBrainRuntimeService(database, { now: () => TEST_NOW });
  const draft = await brain.createDraft(base.companyBrainId, companyBrainContent("Conversation Lock v2.3.2"));
  await brain.activate(base.companyBrainId, draft.versionNumber);
  const config = DeploymentConfigurationV1Schema.parse({ ...PortableConfigurationDefaults, language: { interface: "zh", aiWorking: "zh" }, business: { currency: "MYR" } });
  await database.query("INSERT INTO deployment_configuration(singleton,content,revision) VALUES(true,$1::jsonb,1)", [JSON.stringify(config)]);
  return base;
}

/** Creates one Campaign Brief awaiting approval in a Marketing Manager workspace, then rejects it. */
async function rejectedWorkspaceCampaign(database: ApplicationDatabase, service: AiTeamOrchestratorService) {
  const created = await service.ask({ message: "我要推广11号体验课。", conversationType: "EMPLOYEE_WORKSPACE", workspaceAgentId: "marketing-manager", uiLanguage: "zh" });
  assert.ok(created.execution, "the explicit command still creates and runs the Campaign Brief");
  assert.equal(created.decision.nextAction, "REVIEW_APPROVAL");
  await new WorkflowEngineV1(database, { now: () => TEST_NOW }).decideApproval(created.execution!.approvalId, "REJECTED", "test-owner", "Reject synthetic brief.");
  const task = (await database.query<{ status: string }>("SELECT status FROM tasks WHERE id=$1", [created.decision.createdTaskId])).rows[0]!;
  assert.equal(task.status, "CANCELLED", "rejection cancels the Task (unchanged Workflow Engine behaviour)");
  return created;
}

const zhText = (key: string) => ({
  "chat.newConversation": "开始新对话",
  "chat.lockedTaskCancelled": "这个任务已取消，这个对话无法继续。",
  "chat.lockedCampaignClosed": "这个营销活动已结束或取消，这个对话无法继续。",
} as Record<string, string>)[key] ?? key;
const esc = (value: unknown = "") => String(value).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

test("negated create/execute clauses and test-only questions stay read-only; affirmative commands are unchanged", () => {
  for (const message of noActionMessages) {
    assert.equal(explicitNoActionRequest(message), true, message);
    assert.equal(resolveInteractionMode(message), "DISCUSSION", message);
    assert.equal(resolveInteractionMode(message, { hasPendingApproval: true }), "DISCUSSION", message);
    assert.notEqual(resolveOwnerAdvisoryIntent(message), "WORKFLOW_ACTION", message);
    assert.doesNotMatch(affirmativeActionText(message), /创建|执行任务|建立营销活动|create or execute/i, message);
  }
  // Affirmative requests keep their existing routes (no gate was widened or narrowed).
  for (const [message, mode] of [
    ["我要推广11号体验课。", "DRAFT"],
    ["好，按照这个方向准备正式方案。", "DRAFT"],
    ["如果预算不会太高，就帮我建立营销活动。", "DRAFT"],
    ["明确授权创建内部营销方案草案", "DRAFT"],
    ["我11号有一场AI体验课，我想开广告，你先和我讨论一下应该怎么做。", "DISCUSSION"],
    ["你觉得预算多少？", "RECOMMENDATION"],
  ] as const) {
    assert.equal(explicitNoActionRequest(message), false, message);
    assert.equal(resolveInteractionMode(message), mode, message);
  }
  assert.equal(resolveInteractionMode("预算改成RM30，受众缩小。", { hasPendingApproval: true }), "REVISION");
  // Removing an unrelated mid-sentence negation never removes the next affirmative clause.
  const kept = affirmativeActionText("先说重点，不要太长，帮我准备正式方案");
  assert.match(kept, /帮我准备正式方案/);
  assert.doesNotMatch(kept, /不要太长/);
  // A sentence-start negation ends at the clause boundary before a new request (v2.3.3 A1, Console 2 NO-GO 11/07).
  assert.equal(affirmativeActionText("不要发布，先帮我准备方案。"), " [NEGATED_ACTION_CLAUSE] ，先帮我准备方案。");
});

// Broad "just asking / test / discussion only" labels together with an explicit
// affirmative work request in the same message (Console 2 NEED_FIX, MEDIUM).
const labelledWorkRequests = [
  ["我只想问一下，然后请帮我创建一个正式营销方案", "请帮我创建一个正式营销方案"],
  ["Just asking: please create a formal campaign brief", "Please create a formal campaign brief"],
  ["只是讨论一下，然后请帮我创建一个营销任务", "请帮我创建一个营销任务"],
  ["这是测试，请帮我创建一个正式营销方案", "请帮我创建一个正式营销方案"],
  ["我只想问一下，然后创建一个正式营销方案", "创建一个正式营销方案"],
  ["Just asking: create a formal campaign brief", "Create a formal campaign brief"],
  ["Only discussing for now; please create a formal campaign brief", "Please create a formal campaign brief"],
  ["This is only a test. Please create a formal campaign brief.", "Please create a formal campaign brief."],
  ["我只想问问，请帮我立即发布广告", "请帮我立即发布广告"],
] as const;

test("mixed zh/en intent: an explicit affirmative request is not downgraded by 'just asking' labels; negation still wins", () => {
  for (const [labelled, plain] of labelledWorkRequests) {
    assert.equal(explicitNoActionRequest(labelled), false, labelled);
    assert.equal(resolveInteractionMode(labelled), resolveInteractionMode(plain), labelled);
    assert.notEqual(resolveInteractionMode(labelled), "DISCUSSION", labelled);
    assert.equal(resolveOwnerAdvisoryIntent(labelled), resolveOwnerAdvisoryIntent(plain), labelled);
  }
  // Other broad words were never no-action labels and never blocked a request.
  for (const message of [
    "请问，请帮我创建一个正式营销方案",
    "我想了解一下，请帮我建立营销活动",
    "我很好奇，请帮我准备一个正式营销方案",
    "Hypothetically speaking, please create a formal campaign brief",
    "I'm curious, could you prepare a formal campaign brief?",
    "Just wondering — please create a campaign brief",
  ]) {
    assert.equal(explicitNoActionRequest(message), false, message);
    assert.equal(resolveInteractionMode(message), "DRAFT", message);
  }
  // A label with only a question, or a request that is not a work command, stays read-only.
  for (const message of [
    "我只想问一下，创建营销活动需要多久？",
    "Just asking: how long does it take to create a campaign brief?",
    "Just asking: create a campaign brief?",
    "我只想问一下，帮我看看怎么创建任务",
    "只是讨论，请问怎么建立营销活动",
    "只是讨论一下，请帮我想想推广方向",
    "只是讨论，你觉得体验课怎么推广？",
    "Just brainstorming, please suggest some campaign ideas",
  ]) {
    assert.equal(explicitNoActionRequest(message), true, message);
    assert.equal(resolveInteractionMode(message), "DISCUSSION", message);
  }
  // Negating creation in the same message is a hard stop.
  for (const message of [
    "我只想问一下，请不要创建任务",
    "请帮我创建一个正式营销方案，但不要创建任务",
    "Just asking, please create a formal campaign brief, but do not create any task",
    "请帮我想推广思路，不要创建或执行任何任务",
  ]) {
    assert.equal(explicitNoActionRequest(message), true, message);
    assert.equal(resolveInteractionMode(message), "DISCUSSION", message);
    assert.equal(resolveInteractionMode(message, { hasPendingApproval: true }), "DISCUSSION", message);
  }
  // v2.3.3 A1 (Owner 11/07): negating only execution removes that clause; the request
  // still creates the draft, which waits for Human Approval before anything is executed.
  for (const message of [
    "Please create a formal campaign brief. Do not execute any task.",
    "我只想问一下，然后请帮我创建一个正式营销方案，先不要执行任务",
  ]) {
    assert.equal(explicitNoActionRequest(message), false, message);
    assert.equal(resolveInteractionMode(message), "DRAFT", message);
    assert.equal(resolveInteractionMode(message, { hasPendingApproval: true }), "DRAFT", message);
  }
});

test("employee workspace: a labelled explicit request follows the same route as the unlabelled request", async () => {
  for (const [labelled, plain] of labelledWorkRequests.slice(0, 2)) {
    const outcomes = [];
    for (const message of [labelled, plain]) {
      const database = await createTestDatabase();
      try {
        await createBaseWorkflow(database);
        const discussion = new ControlledDiscussion();
        const service = new AiTeamOrchestratorService(database, new MarketingExecutor(database), () => TEST_NOW, undefined, discussion);
        const result = await service.ask({ message, conversationType: "EMPLOYEE_WORKSPACE", workspaceAgentId: "marketing-manager", uiLanguage: "zh" });
        assert.equal(result.decision.metadata.noActionRequested, false, message);
        outcomes.push({ mode: result.interactionMode, state: result.decision.workflowState, next: result.decision.nextAction,
          createdTask: result.decision.createdTaskId !== null, ran: result.execution !== null, counts: await counts(database) });
      } finally { await database.close(); }
    }
    assert.deepEqual(outcomes[0], outcomes[1], labelled);
    assert.notEqual(outcomes[0]!.mode, "DISCUSSION", labelled);
  }
  // A request plus a negation in the same message creates no work at all.
  const database = await createTestDatabase();
  try {
    await createBaseWorkflow(database);
    const before = await counts(database);
    const executor = new MarketingExecutor(database);
    const service = new AiTeamOrchestratorService(database, executor, () => TEST_NOW, undefined, new ControlledDiscussion());
    for (const message of ["请帮我创建一个正式营销方案，但不要创建任务", "Just asking, please create a formal campaign brief, but do not create any task"]) {
      const result = await service.ask({ message, conversationType: "EMPLOYEE_WORKSPACE", workspaceAgentId: "marketing-manager", uiLanguage: "zh" });
      assert.equal(result.interactionMode, "DISCUSSION", message);
      assert.equal(result.decision.metadata.noActionRequested, true, message);
      assert.equal(result.decision.createdTaskId, null, message);
      assert.equal(result.execution, null, message);
    }
    assert.deepEqual(await counts(database), before);
    assert.equal(executor.calls, 0);
  } finally { await database.close(); }
});

test("all four employee workspaces answer the student's test question as discussion without Campaign, Task or Approval", async () => {
  const database = await createTestDatabase();
  try {
    await createBaseWorkflow(database);
    const before = await counts(database);
    const discussion = new ControlledDiscussion();
    const executor = new MarketingExecutor(database);
    const service = new AiTeamOrchestratorService(database, executor, () => TEST_NOW, undefined, discussion);
    for (const agentId of employees) {
      for (const message of noActionMessages) {
        const result = await service.ask({ message, conversationType: "EMPLOYEE_WORKSPACE", workspaceAgentId: agentId, uiLanguage: "zh" });
        assert.equal(result.interactionMode, "DISCUSSION", `${agentId}: ${message}`);
        assert.equal(result.decision.workflowState, "DISCUSSION_OPEN", `${agentId}: ${message}`);
        assert.equal(result.decision.createdTaskId, null);
        assert.equal(result.decision.campaignId, null);
        assert.equal(result.decision.metadata.noActionRequested, true);
        assert.equal(result.execution, null);
      }
    }
    assert.deepEqual(await counts(database), before, "no Campaign, Task, Approval or Handoff was created");
    assert.equal(executor.calls, 0, "no formal employee run was started");
    assert.equal(discussion.calls.length, employees.length * noActionMessages.length, "each question reached the read-only discussion path");
    assert.deepEqual([...new Set(discussion.calls.map(call => call.primaryAgentId))], [...employees]);
  } finally { await database.close(); }
});

test("AI Team chat (including an explicit @employee mention) answers the test question without creating work", async () => {
  const database = await createTestDatabase();
  try {
    await activeBrainBase(database);
    const executor = new MarketingExecutor(database);
    const service = new AiTeamOrchestratorService(database, executor, () => TEST_NOW);
    const before = await counts(database);
    for (const message of [...noActionMessages, "AI营销经理：这是测试问题，不要创建或执行任何任务，你觉得体验课该怎么推广？"]) {
      const result = await service.ask({ message, uiLanguage: "zh" });
      assert.equal(result.decision.createdTaskId, null, message);
      assert.notEqual(result.decision.nextAction, "RUN_AGENT", message);
      assert.notEqual(result.decision.nextAction, "REVIEW_APPROVAL", message);
    }
    assert.deepEqual(await counts(database), before);
    assert.equal(executor.calls, 0);
  } finally { await database.close(); }
});

// Long, qualified negations (Console 2 NEED_FIX on 9be3c8d, MEDIUM): the whole
// negated clause found by affirmativeActionText() is checked, not a short window.
const longNegatedWorkMessages = [
  "请帮我创建一个正式营销方案，但请不要在未获得审批之前执行任何任务",
  "Please create a formal campaign brief, but do not under any circumstances ever execute any task",
  "请帮我创建营销活动，绝对不要在我确认以前的任何时候提交审批",
  "请帮我创建一个正式营销方案，不过千万不要在老师看过之前就开始执行任何任务",
  "Please prepare a formal campaign brief; never, for any reason and at any time, create or start a task",
] as const;

test("long qualified negations of creating work are a hard stop; negating only execution, publishing or length keeps the draft", () => {
  const [executionOnlyZh, executionOnlyEn, submitNegated, startExecutionZh, createNegatedEn] = longNegatedWorkMessages;
  for (const message of [submitNegated, createNegatedEn]) {
    assert.equal(negatedWorkInstruction(message), true, message);
    assert.equal(explicitNoActionRequest(message), true, message);
    assert.equal(resolveInteractionMode(message), "DISCUSSION", message);
    assert.equal(resolveInteractionMode(message, { hasPendingApproval: true }), "DISCUSSION", message);
    assert.match(affirmativeActionText(message), /\[NEGATED_ACTION_CLAUSE\]/, message);
    assert.doesNotMatch(affirmativeActionText(message), /执行任何任务|提交审批|execute any task|create or start a task/i, message);
  }
  // v2.3.3 A1 (Owner 11/07): only the negated execution clause is removed; the request before it creates
  // the draft, which still waits for Human Approval.
  for (const message of [executionOnlyZh, executionOnlyEn, startExecutionZh]) {
    assert.equal(negatedWorkInstruction(message), false, message);
    assert.equal(explicitNoActionRequest(message), false, message);
    assert.equal(resolveInteractionMode(message), "DRAFT", message);
    assert.equal(resolveInteractionMode(message, { hasPendingApproval: true }), "DRAFT", message);
    assert.match(affirmativeActionText(message), /\[NEGATED_ACTION_CLAUSE\]/, message);
    assert.doesNotMatch(affirmativeActionText(message), /执行任何任务|execute any task/i, message);
    assert.match(affirmativeActionText(message), /创建一个正式营销方案|create a formal campaign brief/i, message);
  }
  // The earlier short negations stay a hard stop.
  for (const message of [...noActionMessages, "请帮我创建一个正式营销方案，但不要创建任务", "我们无需在今天之内创建任务"]) {
    assert.equal(explicitNoActionRequest(message), true, message);
  }
  // A negation that does not name work (publishing, length) is not a work stop.
  for (const [message, mode] of [
    ["请帮我准备正式方案，不要发布", "DRAFT"],
    ["先说重点，不要太长，帮我准备正式方案", "DRAFT"],
    ["Please create a formal campaign brief, and never publish anything", "DRAFT"],
  ] as const) {
    assert.equal(negatedWorkInstruction(message), false, message);
    assert.equal(explicitNoActionRequest(message), false, message);
    assert.equal(resolveInteractionMode(message), mode, message);
  }
});

test("long negations of creating work create no Campaign, Task, Approval or Handoff in workspace and AI Team chat", async () => {
  const [executionOnlyZh, executionOnlyEn, submitNegated, startExecutionZh, createNegatedEn] = longNegatedWorkMessages;
  // v2.3.3 A1 (Owner 11/07): negating only execution creates the draft, which stops at Human Approval.
  for (const message of [executionOnlyZh, executionOnlyEn, startExecutionZh]) for (const scope of [
    { conversationType: "EMPLOYEE_WORKSPACE" as const, workspaceAgentId: "marketing-manager" },
    {},
  ]) {
    const database = await createTestDatabase();
    try {
      await activeBrainBase(database);
      const executor = new MarketingExecutor(database);
      const service = new AiTeamOrchestratorService(database, executor, () => TEST_NOW, undefined, new ControlledDiscussion());
      const result = await service.ask({ message, uiLanguage: "zh", ...scope });
      assert.equal(result.decision.metadata.negatedWorkInstruction, false, message);
      assert.equal(result.decision.metadata.noActionRequested, false, message);
      assert.notEqual(result.decision.createdTaskId, null, message);
      assert.equal(result.decision.nextAction, "REVIEW_APPROVAL", message);
      assert.equal(result.decision.approvalState, "PENDING", message);
      const pending = await database.query<{ status: string }>("SELECT status FROM approvals");
      assert.deepEqual(pending.rows.map((row) => row.status), ["PENDING"], message);
    } finally { await database.close(); }
  }
  const database = await createTestDatabase();
  try {
    await activeBrainBase(database);
    const before = await counts(database);
    const executor = new MarketingExecutor(database);
    const service = new AiTeamOrchestratorService(database, executor, () => TEST_NOW, undefined, new ControlledDiscussion());
    for (const message of [submitNegated, createNegatedEn]) {
      for (const scope of [
        { conversationType: "EMPLOYEE_WORKSPACE" as const, workspaceAgentId: "marketing-manager" },
        {},
      ]) {
        const result = await service.ask({ message, uiLanguage: "zh", ...scope });
        assert.equal(result.decision.metadata.negatedWorkInstruction, true, message);
        assert.equal(result.decision.metadata.noActionRequested, true, message);
        assert.equal(result.decision.createdTaskId, null, message);
        assert.equal(result.decision.campaignId, null, message);
        assert.equal(result.execution, null, message);
        assert.notEqual(result.decision.nextAction, "RUN_AGENT", message);
        assert.notEqual(result.decision.nextAction, "REVIEW_APPROVAL", message);
      }
    }
    assert.deepEqual(await counts(database), before, "no Campaign, Task, Approval or Handoff was created");
    assert.equal(executor.calls, 0);
    // A normal request in the same service still records the flag as false.
    const plain = await service.ask({ message: "请帮我准备正式方案，不要发布", conversationType: "EMPLOYEE_WORKSPACE", workspaceAgentId: "marketing-manager", uiLanguage: "zh" });
    assert.equal(plain.decision.metadata.negatedWorkInstruction, false);
  } finally { await database.close(); }
});

// Pure information questions about work (Owner decision after FIX1): they must
// not enter the Draft / Execution routes. Explicit instructions keep them.
const workQuestions = [
  ["请问创建营销活动需要什么资料？", "DISCUSSION"],
  ["我想了解怎么建立营销活动", "DISCUSSION"],
  ["创建营销活动需要多久？", "DISCUSSION"],
  ["发布广告前要准备哪些素材？", "DISCUSSION"],
  ["执行任务的流程是怎样的？", "DISCUSSION"],
  ["为什么要立即投放广告？", "RECOMMENDATION"],
  ["你建议怎么创建营销活动？", "RECOMMENDATION"],
  ["How do I create a campaign brief?", "DISCUSSION"],
  ["How long does it take to create a formal campaign brief?", "DISCUSSION"],
  ["Should I create a campaign for the workshop?", "DISCUSSION"],
  ["Why would we publish the ads now?", "RECOMMENDATION"],
] as const;

test("pure work questions stay read-only; explicit instructions, labels with requests and negations keep their routes", () => {
  for (const [message, mode] of workQuestions) {
    assert.equal(workInformationQuestionOnly(message), true, message);
    assert.equal(resolveInteractionMode(message), mode, message);
    assert.equal(resolveInteractionMode(message, { hasPendingApproval: true }), mode, message);
  }
  // Explicit instructions (with or without a question in the same message) are unchanged.
  for (const [message, mode] of [
    ["我要推广11号体验课。", "DRAFT"],
    ["我要推广11号体验课，怎么做比较好？", "DRAFT"],
    ["好，按照这个方向准备正式方案。", "DRAFT"],
    ["按照这个方向准备正式方案，需要多久？", "DRAFT"],
    ["如果预算不会太高，就帮我建立营销活动。", "DRAFT"],
    ["明确授权创建内部营销方案草案", "DRAFT"],
    ["请帮我创建一个正式营销方案", "DRAFT"],
    ["请问能帮我创建一个营销活动吗？", "DRAFT"],
    ["可以帮我准备正式方案吗？", "DRAFT"],
    ["你能帮我创建营销活动吗？", "DRAFT"],
    ["我只想问一下，然后请帮我创建一个正式营销方案", "DRAFT"],
    ["Just asking: please create a formal campaign brief", "DRAFT"],
    ["Can you create a campaign brief?", "DRAFT"],
    ["Please create a formal campaign brief. How long will it take?", "DRAFT"],
    ["创建一个营销活动，预算RM300", "DRAFT"],
    ["create a campaign for the workshop", "DRAFT"],
    ["立即发布广告", "EXECUTION"],
    ["现在执行", "EXECUTION"],
  ] as const) {
    assert.equal(workInformationQuestionOnly(message), false, message);
    assert.equal(resolveInteractionMode(message), mode, message);
  }
  // Questions that never entered a work route keep their existing route.
  assert.equal(resolveInteractionMode("What do I need to prepare before launching a campaign?"), "CLARIFICATION");
  assert.equal(resolveInteractionMode("10月份应该如何推广？"), "CLARIFICATION");
  assert.equal(resolveInteractionMode("任务进度怎么样？"), "REVIEW");
  assert.equal(resolveInteractionMode("你觉得预算多少？"), "RECOMMENDATION");
  // Negating creation still wins over everything; negating only execution creates the draft (v2.3.3 A1, Owner 11/07).
  for (const message of ["请问创建营销活动需要什么资料？不要创建任务", longNegatedWorkMessages[2], longNegatedWorkMessages[4]]) {
    assert.equal(explicitNoActionRequest(message), true, message);
    assert.equal(resolveInteractionMode(message), "DISCUSSION", message);
  }
  for (const message of [longNegatedWorkMessages[0], longNegatedWorkMessages[1], longNegatedWorkMessages[3]]) {
    assert.equal(explicitNoActionRequest(message), false, message);
    assert.equal(resolveInteractionMode(message), "DRAFT", message);
  }
});

test("pure work questions create no Campaign, Task, Approval or Handoff; an explicit request in the same service still does", async () => {
  const database = await createTestDatabase();
  try {
    await activeBrainBase(database);
    const before = await counts(database);
    const executor = new MarketingExecutor(database);
    const service = new AiTeamOrchestratorService(database, executor, () => TEST_NOW, undefined, new ControlledDiscussion());
    for (const [message] of workQuestions) {
      for (const scope of [
        { conversationType: "EMPLOYEE_WORKSPACE" as const, workspaceAgentId: "marketing-manager" },
        {},
      ]) {
        const result = await service.ask({ message, uiLanguage: "zh", ...scope });
        assert.equal(result.decision.metadata.informationQuestionOnly, true, message);
        assert.equal(result.decision.createdTaskId, null, message);
        assert.equal(result.decision.campaignId, null, message);
        assert.equal(result.execution, null, message);
        assert.notEqual(result.decision.nextAction, "RUN_AGENT", message);
        assert.notEqual(result.decision.nextAction, "REVIEW_APPROVAL", message);
      }
    }
    assert.deepEqual(await counts(database), before, "no Campaign, Task, Approval or Handoff was created");
    assert.equal(executor.calls, 0);
    const request = await service.ask({ message: "我要推广11号体验课。", conversationType: "EMPLOYEE_WORKSPACE", workspaceAgentId: "marketing-manager", uiLanguage: "zh" });
    assert.equal(request.decision.metadata.informationQuestionOnly, false);
    assert.ok(request.execution, "an explicit command still creates and runs the Campaign Brief");
    assert.equal(request.decision.nextAction, "REVIEW_APPROVAL");
  } finally { await database.close(); }
});

// Console 2 NEED_FIX on aa892ac: "under no circumstances" style negations, and
// polite yes/no requests ("能不能创建…？") that were read as negations.
const formalNegatedWorkMessages = [
  "Prepare a formal campaign brief; under no circumstances should you create a task",
  "Please create a formal campaign brief, but under no circumstances create a task",
  "Please create a formal campaign brief. Under no circumstances should you execute any task.",
  "Please create a formal campaign brief; you must under no circumstances start a task",
  "Please create a formal campaign brief, and at no time create or run a task",
  "Please create a formal campaign brief, but on no account execute any task",
  "Please create a formal campaign brief, but in no case start a workflow",
] as const;
const politeWorkRequests = [
  "能不能创建一个营销活动？",
  "能不能帮我创建一个营销活动？",
  "可不可以创建一个营销活动？",
  "能否创建一个营销活动？",
  "可以创建一个营销活动吗？",
  "能创建一个营销活动吗？",
  "Can you create a campaign brief?",
] as const;

test("'under no circumstances' negations of creating work stop work; polite yes/no requests are requests, real negations still stop", () => {
  const [createZh, createEn, executeOnly, startOnly, createOrRun, executeOnAccount, startWorkflow] = formalNegatedWorkMessages;
  for (const message of [createZh, createEn, createOrRun]) {
    assert.equal(negatedWorkInstruction(message), true, message);
    assert.equal(explicitNoActionRequest(message), true, message);
    assert.equal(resolveInteractionMode(message), "DISCUSSION", message);
    assert.equal(resolveInteractionMode(message, { hasPendingApproval: true }), "DISCUSSION", message);
  }
  // v2.3.3 A1 (Owner 11/07): negating only execution / starting keeps the draft, which waits for Human Approval.
  for (const message of [executeOnly, startOnly, executeOnAccount, startWorkflow]) {
    assert.equal(negatedWorkInstruction(message), false, message);
    assert.equal(explicitNoActionRequest(message), false, message);
    assert.equal(resolveInteractionMode(message), "DRAFT", message);
    assert.equal(resolveInteractionMode(message, { hasPendingApproval: true }), "DRAFT", message);
  }
  // Negating only publishing or length keeps the draft.
  for (const message of [
    "Please create a formal campaign brief, but under no circumstances publish anything",
    "Please create a formal campaign brief; under no circumstances make it longer than one page",
  ]) {
    assert.equal(negatedWorkInstruction(message), false, message);
    assert.equal(resolveInteractionMode(message), "DRAFT", message);
  }
  for (const message of [...politeWorkRequests, "可不可以帮我准备正式营销方案？", "可否帮我建立营销活动？", "可以帮我准备一个正式营销方案吗？", "我只想问一下，能不能创建一个营销活动？"]) {
    assert.equal(negatedWorkInstruction(message), false, message);
    assert.equal(explicitNoActionRequest(message), false, message);
    assert.equal(workInformationQuestionOnly(message), false, message);
    assert.equal(resolveInteractionMode(message), "DRAFT", message);
    assert.equal(resolveOwnerAdvisoryIntent(message), "WORKFLOW_ACTION", message);
  }
  // A-not-A questions that are not requests stay read-only questions.
  for (const message of ["要不要创建营销活动？", "需不需要创建任务？", "会不会自动创建任务？", "能不能告诉我创建营销活动需要什么资料？", "Can you tell me how to create a campaign brief?"]) {
    assert.equal(negatedWorkInstruction(message), false, message);
    assert.equal(workInformationQuestionOnly(message), true, message);
    assert.equal(resolveInteractionMode(message), "DISCUSSION", message);
  }
  // Real negations still stop, including one inside a polite question.
  for (const message of ["不能创建任务", "请帮我想推广思路，不能创建任务", "不可以创建任务", "请不要创建任务", "能不能先不要创建任务？"]) {
    assert.equal(negatedWorkInstruction(message), true, message);
    assert.equal(resolveInteractionMode(message), "DISCUSSION", message);
  }
});

test("'under no circumstances' negations of creating work create no Campaign, Task, Approval or Handoff in workspace and AI Team chat", async () => {
  const [createZh, createEn, executeOnly, startOnly, createOrRun, executeOnAccount, startWorkflow] = formalNegatedWorkMessages;
  // v2.3.3 A1 (Owner 11/07): negating only execution / starting creates the draft, which stops at Human Approval.
  for (const message of [executeOnly, startOnly, executeOnAccount, startWorkflow]) for (const scope of [
    { conversationType: "EMPLOYEE_WORKSPACE" as const, workspaceAgentId: "marketing-manager" },
    {},
  ]) {
    const database = await createTestDatabase();
    try {
      await activeBrainBase(database);
      const service = new AiTeamOrchestratorService(database, new MarketingExecutor(database), () => TEST_NOW, undefined, new ControlledDiscussion());
      const result = await service.ask({ message, uiLanguage: "zh", ...scope });
      assert.equal(result.decision.metadata.negatedWorkInstruction, false, message);
      assert.equal(result.decision.metadata.noActionRequested, false, message);
      assert.notEqual(result.decision.createdTaskId, null, message);
      assert.equal(result.decision.nextAction, "REVIEW_APPROVAL", message);
      const pending = await database.query<{ status: string }>("SELECT status FROM approvals");
      assert.deepEqual(pending.rows.map((row) => row.status), ["PENDING"], message);
    } finally { await database.close(); }
  }
  const database = await createTestDatabase();
  try {
    await activeBrainBase(database);
    const before = await counts(database);
    const executor = new MarketingExecutor(database);
    const service = new AiTeamOrchestratorService(database, executor, () => TEST_NOW, undefined, new ControlledDiscussion());
    for (const message of [createZh, createEn, createOrRun]) {
      for (const scope of [
        { conversationType: "EMPLOYEE_WORKSPACE" as const, workspaceAgentId: "marketing-manager" },
        {},
      ]) {
        const result = await service.ask({ message, uiLanguage: "zh", ...scope });
        assert.equal(result.decision.metadata.negatedWorkInstruction, true, message);
        assert.equal(result.decision.metadata.noActionRequested, true, message);
        assert.equal(result.decision.createdTaskId, null, message);
        assert.equal(result.decision.campaignId, null, message);
        assert.equal(result.execution, null, message);
      }
    }
    assert.deepEqual(await counts(database), before, "no Campaign, Task, Approval or Handoff was created");
    assert.equal(executor.calls, 0);
  } finally { await database.close(); }
});

test("polite yes/no requests (能不能 / 可不可以 / 能否 / 可以…吗 / 能…吗 / can you) create the Campaign Brief in workspace and AI Team chat", async () => {
  for (const message of politeWorkRequests) for (const scope of [
    { conversationType: "EMPLOYEE_WORKSPACE" as const, workspaceAgentId: "marketing-manager" },
    {},
  ]) {
    const database = await createTestDatabase();
    try {
      await activeBrainBase(database);
      const executor = new MarketingExecutor(database);
      const service = new AiTeamOrchestratorService(database, executor, () => TEST_NOW, undefined, new ControlledDiscussion());
      const result = await service.ask({ message, uiLanguage: "zh", ...scope });
      assert.equal(result.decision.metadata.noActionRequested, false, message);
      assert.equal(result.decision.metadata.negatedWorkInstruction, false, message);
      assert.equal(result.decision.metadata.informationQuestionOnly, false, message);
      assert.notEqual(result.decision.createdTaskId, null, message);
      assert.ok(result.execution, message);
      assert.equal(result.decision.nextAction, "REVIEW_APPROVAL", message);
      const after = await counts(database);
      assert.ok(after.campaigns >= 1 && after.tasks >= 1 && after.approvals >= 1, message);
      assert.equal(executor.calls, 1, message);
    } finally { await database.close(); }
  }
});

// Console 2 NEED_FIX on ef29d4b: a capability question whose subject is the
// system itself is not a request; a request addressed to it still is.
const capabilityQuestions = [
  "这个系统可以创建营销活动吗？",
  "系统能创建营销活动吗？",
  "这个系统能不能创建营销活动？",
  "系统可不可以创建一个营销活动？",
  "平台能否创建营销活动？",
  "AI能创建营销活动吗？",
  "系统目前能不能创建营销活动？",
  "这套软件能创建任务吗？",
  "我只想问一下，这个系统能不能创建营销活动？",
  "Can this system create a campaign?",
  "Can the AI create a campaign for the workshop?",
] as const;
const addressedWorkRequests = [
  "这个系统可以帮我创建营销活动吗？",
  "系统能不能帮我创建营销活动？",
  "你能不能创建一个营销活动？",
  "请你创建一个营销活动",
  "能不能帮我创建一个营销活动？",
] as const;

test("capability questions about the system stay read-only; requests addressed to it still draft", () => {
  for (const message of capabilityQuestions) {
    assert.equal(workInformationQuestionOnly(message), true, message);
    assert.equal(resolveInteractionMode(message), "DISCUSSION", message);
    assert.equal(resolveInteractionMode(message, { hasPendingApproval: true }), "DISCUSSION", message);
  }
  for (const message of [...addressedWorkRequests, ...politeWorkRequests, "你可以创建一个营销活动吗？", "AI营销经理能不能创建一个营销活动？", "Could you create a campaign for the workshop?"]) {
    assert.equal(workInformationQuestionOnly(message), false, message);
    assert.equal(explicitNoActionRequest(message), false, message);
    assert.equal(resolveInteractionMode(message), "DRAFT", message);
  }
});

test("capability questions create no Campaign, Task, Approval or Handoff in workspace and AI Team chat", async () => {
  const database = await createTestDatabase();
  try {
    await activeBrainBase(database);
    const before = await counts(database);
    const executor = new MarketingExecutor(database);
    const service = new AiTeamOrchestratorService(database, executor, () => TEST_NOW, undefined, new ControlledDiscussion());
    for (const message of capabilityQuestions) {
      for (const scope of [
        { conversationType: "EMPLOYEE_WORKSPACE" as const, workspaceAgentId: "marketing-manager" },
        {},
      ]) {
        const result = await service.ask({ message, uiLanguage: "zh", ...scope });
        assert.equal(result.decision.metadata.informationQuestionOnly, true, message);
        assert.equal(result.decision.createdTaskId, null, message);
        assert.equal(result.decision.campaignId, null, message);
        assert.equal(result.execution, null, message);
        assert.notEqual(result.decision.nextAction, "RUN_AGENT", message);
        assert.notEqual(result.decision.nextAction, "REVIEW_APPROVAL", message);
      }
    }
    assert.deepEqual(await counts(database), before, "no Campaign, Task, Approval or Handoff was created");
    assert.equal(executor.calls, 0);
  } finally { await database.close(); }
});

test("requests addressed to the system (帮我 / 你能不能 / 请你) create the Campaign Brief in workspace and AI Team chat", async () => {
  for (const message of addressedWorkRequests) for (const scope of [
    { conversationType: "EMPLOYEE_WORKSPACE" as const, workspaceAgentId: "marketing-manager" },
    {},
  ]) {
    const database = await createTestDatabase();
    try {
      await activeBrainBase(database);
      const executor = new MarketingExecutor(database);
      const service = new AiTeamOrchestratorService(database, executor, () => TEST_NOW, undefined, new ControlledDiscussion());
      const result = await service.ask({ message, uiLanguage: "zh", ...scope });
      assert.equal(result.decision.metadata.informationQuestionOnly, false, message);
      assert.equal(result.decision.metadata.noActionRequested, false, message);
      assert.notEqual(result.decision.createdTaskId, null, message);
      assert.ok(result.execution, message);
      assert.equal(result.decision.nextAction, "REVIEW_APPROVAL", message);
      const after = await counts(database);
      assert.ok(after.campaigns >= 1 && after.tasks >= 1 && after.approvals >= 1, message);
      assert.equal(executor.calls, 1, message);
    } finally { await database.close(); }
  }
});

test("rejected brief: locked conversation explains in Chinese, closing keeps audit, new conversation does not inherit the cancelled Task", async () => {
  const database = await createTestDatabase();
  try {
    await createBaseWorkflow(database);
    const discussion = new ControlledDiscussion();
    const service = new AiTeamOrchestratorService(database, new MarketingExecutor(database), () => TEST_NOW, undefined, discussion);
    const created = await rejectedWorkspaceCampaign(database, service);
    const old = { conversationId: created.conversationId, campaignId: created.decision.campaignId!, taskId: created.decision.createdTaskId! };
    const afterReject = await counts(database);

    // Before v2.3.2 every work message here returned "Task is already CANCELLED".
    for (const message of ["继续", "帮我准备正式方案"]) {
      const locked = await service.ask({ message, conversationId: old.conversationId, conversationType: "EMPLOYEE_WORKSPACE", workspaceAgentId: "marketing-manager", uiLanguage: "zh" });
      assert.equal(locked.decision.nextAction, "BLOCKED", message);
      assert.match(locked.response, /任务已经取消.*开始新对话/, message);
      assert.doesNotMatch(locked.response, /Task is already/);
      assert.equal(locked.decision.metadata.conversationLock, "TASK_CANCELLED");
      const persisted = await service.conversation(old.conversationId) as any;
      const reply = persisted.messages.find((item: any) => item.id === locked.responseMessageId);
      assert.equal(reply.metadata.conversationLock, "TASK_CANCELLED");
      assert.match(conversationLockMarkup(reply, { t: zhText, esc }), /data-chat-new-conversation/);
    }
    // English UI gets the English fixed explanation.
    const lockedEn = await service.ask({ message: "continue", conversationId: old.conversationId, conversationType: "EMPLOYEE_WORKSPACE", workspaceAgentId: "marketing-manager", uiLanguage: "en" });
    assert.match(lockedEn.response, /was cancelled.*Start new conversation/);
    // Discussion is still possible in the old conversation and creates nothing.
    const talk = await service.ask({ message: "先和我讨论一下为什么被拒绝。", conversationId: old.conversationId, conversationType: "EMPLOYEE_WORKSPACE", workspaceAgentId: "marketing-manager", uiLanguage: "zh" });
    assert.equal(talk.decision.workflowState, "DISCUSSION_OPEN");
    assert.deepEqual(await counts(database), afterReject, "locked replies changed no workflow state");

    const auditBefore = await service.conversation(old.conversationId) as any;
    const closed = await service.closeConversation(old.conversationId) as any;
    assert.equal(closed.status, "CLOSED");
    assert.equal(closed.metadata.closedReason, "OWNER_STARTED_NEW_CONVERSATION");
    assert.equal(closed.campaignId, old.campaignId, "the old binding is kept for audit");
    assert.equal(closed.taskId, old.taskId);
    assert.deepEqual(closed.messages.map((item: any) => item.id), auditBefore.messages.map((item: any) => item.id), "all messages kept");
    assert.equal(closed.routingDecisions.length, auditBefore.routingDecisions.length, "all routing decisions kept");
    const events = await database.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM activity_events WHERE event_type='CONVERSATION_CLOSED' AND aggregate_id=$1", [old.conversationId]);
    assert.equal(events.rows[0]!.count, 1);
    assert.deepEqual(await counts(database), afterReject, "closing does not touch Campaign, Task, Approval or Handoff");
    const second = await service.closeConversation(old.conversationId) as any;
    assert.equal(second.status, "CLOSED");
    assert.equal((await database.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM activity_events WHERE event_type='CONVERSATION_CLOSED' AND aggregate_id=$1", [old.conversationId])).rows[0]!.count, 1, "closing twice is idempotent");
    assert.equal(await service.closeConversation("00000000-0000-4000-8000-00000000abcd"), null);

    // A closed conversation is read-only.
    const messagesBefore = closed.messages.length;
    await assert.rejects(
      () => service.ask({ message: "继续", conversationId: old.conversationId, conversationType: "EMPLOYEE_WORKSPACE", workspaceAgentId: "marketing-manager", uiLanguage: "zh" }),
      (error: unknown) => safeLocalDiscussionFailureCode(error) === "CONVERSATION_CLOSED",
    );
    await assert.rejects(() => service.changeParticipants(old.conversationId, { action: "INVITE", agentId: "brand-ambassador" }),
      (error: unknown) => safeLocalDiscussionFailureCode(error) === "CONVERSATION_CLOSED");
    assert.equal(((await service.conversation(old.conversationId)) as any).messages.length, messagesBefore);
    assert.equal(await service.latestConversation("EMPLOYEE_WORKSPACE", "marketing-manager"), null, "a closed conversation is never reopened as latest");

    // The new conversation starts clean and does not reuse the cancelled Campaign/Task,
    // even when the Human repeats the same request text.
    const fresh = await service.ask({ message: "我要推广11号体验课。", conversationType: "EMPLOYEE_WORKSPACE", workspaceAgentId: "marketing-manager", uiLanguage: "zh" });
    assert.notEqual(fresh.conversationId, old.conversationId);
    assert.ok(fresh.execution);
    assert.notEqual(fresh.decision.campaignId, old.campaignId);
    assert.notEqual(fresh.decision.createdTaskId, old.taskId);
    assert.equal(fresh.decision.nextAction, "REVIEW_APPROVAL");
    assert.equal((await service.latestConversation("EMPLOYEE_WORKSPACE", "marketing-manager") as any).id, fresh.conversationId);
  } finally { await database.close(); }
});

test("every employee bound to a cancelled Campaign line sees the cancelled explanation; Sales stays on its own route", async () => {
  const database = await createTestDatabase();
  try {
    await createBaseWorkflow(database);
    const service = new AiTeamOrchestratorService(database, new MarketingExecutor(database), () => TEST_NOW, undefined, new ControlledDiscussion());
    const created = await rejectedWorkspaceCampaign(database, service);
    const before = await counts(database);
    for (const [agentId, message] of [["brand-ambassador", "帮我准备创意方案"], ["ads-specialist", "帮我准备广告设置"]] as const) {
      const locked = await service.ask({ message, conversationType: "EMPLOYEE_WORKSPACE", workspaceAgentId: agentId, campaignId: created.decision.campaignId!, uiLanguage: "zh" });
      assert.equal(locked.decision.nextAction, "BLOCKED", agentId);
      assert.match(locked.response, /任务已经取消/, agentId);
      assert.doesNotMatch(locked.response, /当前阶段属于/, agentId);
      assert.equal(locked.decision.metadata.conversationLock, "TASK_CANCELLED", agentId);
    }
    const sales = await service.ask({ message: "帮我跟进客户", conversationType: "EMPLOYEE_WORKSPACE", workspaceAgentId: "sales-consultant", uiLanguage: "zh" });
    assert.equal(sales.decision.metadata.conversationLock, null);
    assert.deepEqual(await counts(database), before);
  } finally { await database.close(); }
});

test("a cancelled Campaign shows the Campaign explanation; a revision request keeps working without a lock", async () => {
  const database = await createTestDatabase();
  try {
    await activeBrainBase(database);
    const service = new AiTeamOrchestratorService(database, new MarketingExecutor(database), () => TEST_NOW);
    const v1 = await service.ask({ message: "我要推广11号体验课。", uiLanguage: "zh" });
    assert.ok(v1.execution);
    const v2 = await service.ask({ message: "预算改成RM30，受众缩小。", conversationId: v1.conversationId, uiLanguage: "zh" });
    assert.equal(v2.interactionMode, "PENDING_APPROVAL", "Request revision still runs the revision path");
    assert.equal(v2.decision.metadata.conversationLock, null);

    await new WorkflowEngineV1(database, { now: () => TEST_NOW }).decideApproval(v2.execution!.approvalId, "REJECTED", "test-owner", "Reject synthetic V2.");
    await database.query("UPDATE campaigns SET status='CANCELLED' WHERE id=$1", [v1.decision.campaignId]);
    const locked = await service.ask({ message: "继续", conversationId: v1.conversationId, uiLanguage: "zh" });
    assert.equal(locked.decision.nextAction, "BLOCKED");
    assert.match(locked.response, /营销活动已经结束或取消.*开始新对话/);
    assert.equal(locked.decision.metadata.conversationLock, "CAMPAIGN_CLOSED");
  } finally { await database.close(); }
});

test("dashboard close route uses the existing Owner gate and returns the public CONVERSATION_CLOSED code afterwards", async () => {
  const database = await createTestDatabase();
  let owner = true;
  try {
    await createBaseWorkflow(database);
    const service = new AiTeamOrchestratorService(database, null, () => TEST_NOW, undefined, new ControlledDiscussion());
    const started = await service.ask({ message: "先和我讨论一下你的看法。", conversationType: "EMPLOYEE_WORKSPACE", workspaceAgentId: "brand-ambassador", uiLanguage: "zh" });
    const cloudConfiguration = new StudentCloudConfigurationContract(database, new CloudUpgradeCoordinator({ assertReady() {} }));
    const server = createDashboardServer(database, undefined, { productionMode: true, ownerAuthorized: () => owner, cloudConfiguration, individualDiscussion: new ControlledDiscussion() });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as { port: number };
      const base = `http://127.0.0.1:${port}`;
      owner = false;
      const denied = await fetch(`${base}/api/conversations/${started.conversationId}/close`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      assert.equal(denied.status, 403);
      assert.equal(((await service.conversation(started.conversationId)) as any).status, "OPEN", "an unauthorized close changes nothing");
      owner = true;
      assert.equal((await fetch(`${base}/api/conversations/not-a-uuid/close`, { method: "POST", body: "{}" })).status, 404);
      const closed = await fetch(`${base}/api/conversations/${started.conversationId}/close`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
      assert.equal(closed.status, 200);
      assert.equal(((await closed.json()) as any).status, "CLOSED");
      const ask = await fetch(`${base}/api/ask`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
        message: "继续讨论", conversationId: started.conversationId, conversationType: "EMPLOYEE_WORKSPACE", workspaceAgentId: "brand-ambassador", uiLanguage: "zh" }) });
      assert.equal(ask.status, 400);
      const body = await ask.json() as any;
      assert.equal(body.code, "CONVERSATION_CLOSED");
      assert.equal(body.error, "Request could not be completed.", "production mode still hides internal messages");
    } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
  } finally { await database.close(); }
});

async function requestGateway(port: number, path: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const request = httpRequest({ host: "127.0.0.1", port, path, method: options.method ?? "GET", headers: options.headers }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    request.on("error", reject);
    request.end(options.body);
  });
}

test("Cloud gateway keeps Host 421, Origin and CSRF in front of the new close route (real HTTP on 127.0.0.1)", async () => {
  const authConfig = loadPreviewOwnerAuthConfig({
    PREVIEW_OWNER_USERNAME: "synthetic-owner",
    PREVIEW_OWNER_PASSWORD_SCRYPT: "scrypt$" + "a".repeat(32) + "$" + "b".repeat(128),
    PREVIEW_PUBLIC_ORIGIN: "https://student.local",
  });
  const license = {
    assertReady() {}, assertDispatchReady() {}, assertIdentity() { return { id: "synthetic-installation" }; },
    enableBusinessExecution() {}, pauseBusinessExecution() {}, maintenanceDue() { return false; },
    status() { return { active: true, state: "ACTIVE" }; },
  } as unknown as Parameters<typeof createCloudLicenseGateway>[0]["license"];
  let businessRequests = 0;
  const gateway = createCloudLicenseGateway({
    license, authConfig, runLicenseOperation: (work) => work(), validateStorage: async () => {},
    startBusiness: async () => ({ health: async () => {}, stop: async () => {},
      handleRequest(_request, response) { businessRequests++; response.writeHead(200); response.end("SYNTHETIC_BUSINESS"); } }),
  });
  await new Promise<void>((resolve) => gateway.server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = gateway.server.address() as { port: number };
    const path = "/api/conversations/00000000-0000-4000-8000-000000000001/close";
    const jsonPost = { "content-type": "application/json" };
    const wrongHost = await requestGateway(port, path, { method: "POST", body: "{}", headers: { ...jsonPost, host: "wrong.student.local", origin: "https://student.local", "sec-fetch-site": "same-origin" } });
    assert.equal(wrongHost.status, 421);
    assert.deepEqual(JSON.parse(wrongHost.body), { code: "CLOUD_HOST_REJECTED" });
    const wrongOrigin = await requestGateway(port, path, { method: "POST", body: "{}", headers: { ...jsonPost, host: "student.local", origin: "https://wrong.student.local", "sec-fetch-site": "cross-site" } });
    assert.equal(wrongOrigin.status, 403);
    assert.deepEqual(JSON.parse(wrongOrigin.body), { code: "CLOUD_ORIGIN_REJECTED" });
    // Correct Host and Origin but no Owner session: still rejected before business code.
    const noSession = await requestGateway(port, path, { method: "POST", body: "{}", headers: { ...jsonPost, host: "student.local", origin: "https://student.local", "sec-fetch-site": "same-origin" } });
    assert.equal(noSession.status, 401);
    assert.ok(!noSession.body.includes("SYNTHETIC_BUSINESS"));
    assert.equal(businessRequests, 0, "no rejected close request reaches business code");
  } finally { await gateway.stop(); }
});

test("chat-session presentation: new-conversation button, lock controls (including pre-v2.3.2 replies) and close call", async () => {
  assert.match(newConversationButtonMarkup({ t: zhText, esc }), /data-chat-new-conversation[^>]*>开始新对话</);
  assert.equal(conversationLockMarkup({ senderType: "SYSTEM", content: "普通回复", metadata: {} }, { t: zhText, esc }), "");
  assert.match(conversationLockMarkup({ senderType: "SYSTEM", content: "x", metadata: { conversationLock: "CAMPAIGN_CLOSED" } }, { t: zhText, esc }), /营销活动已结束或取消/);
  assert.match(conversationLockMarkup({ senderType: "SYSTEM", content: "Task is already CANCELLED.", metadata: {} }, { t: zhText, esc }), /任务已取消.*data-chat-new-conversation/);
  assert.equal(conversationLockMarkup({ senderType: "HUMAN", content: "Task is already CANCELLED.", metadata: {} }, { t: zhText, esc }), "");
  assert.equal(isOpenConversation({ id: "a", status: "CLOSED" }), false);
  assert.equal(isOpenConversation({ id: "a", status: "OPEN" }), true);

  const calls: string[] = [];
  const removed: string[] = [];
  const api = async (path: string, options?: { method?: string }) => { calls.push(`${options?.method ?? "GET"} ${path}`); return {}; };
  const storage = { removeItem: (key: string) => { removed.push(key); } };
  assert.equal(await startNewConversation({ api, conversation: { id: "11111111-1111-4111-8111-111111111111", status: "OPEN", createdAt: "2026-11-05" }, storage, storageKey: "nexrep-conversation-team" }), null);
  assert.deepEqual(calls, ["POST /api/conversations/11111111-1111-4111-8111-111111111111/close"]);
  // An unsent local placeholder or an already closed conversation needs no server call.
  await startNewConversation({ api, conversation: { id: "22222222-2222-4222-8222-222222222222", messages: [] }, storage, storageKey: "nexrep-conversation-team" });
  await startNewConversation({ api, conversation: { id: "33333333-3333-4333-8333-333333333333", status: "CLOSED", createdAt: "2026-11-05" }, storage, storageKey: "nexrep-conversation-team" });
  assert.equal(calls.length, 1);
  assert.deepEqual(removed, ["nexrep-conversation-team", "nexrep-conversation-team", "nexrep-conversation-team"]);
  await assert.rejects(() => startNewConversation({ api: async () => { throw new Error("SERVER_DOWN"); }, conversation: { id: "1", status: "OPEN", createdAt: "x" }, storage, storageKey: "k" }), /SERVER_DOWN/);
});
