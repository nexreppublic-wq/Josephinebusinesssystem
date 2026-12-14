import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import type {
  IndividualAgentDiscussionInput,
  IndividualAgentDiscussionPort,
} from "../../core/collaboration/individual-agent-discussion.service.js";
import { AiTeamOrchestratorService } from "../../core/orchestrator/services/ai-team-orchestrator.service.js";
import { OPENAI_OWNER_UAT_MODEL } from "../../core/provider-connection/openai-model-routing.js";
import type { ApplicationDatabase } from "../../database/database.js";
import { createBaseWorkflow, createTestDatabase, TEST_NOW } from "../helpers/workflow-test-context.js";

const employees = ["marketing-manager", "brand-ambassador", "ads-specialist", "sales-consultant"] as const;

class ControlledDiscussion implements IndividualAgentDiscussionPort {
  calls: IndividualAgentDiscussionInput[] = [];
  async discuss(input: IndividualAgentDiscussionInput) {
    this.calls.push(structuredClone(input));
    return input.participantAgentIds.map((agentId, index) => ({
      agentId,
      reply: `${agentId}: discussion ${this.calls.length}`,
      requiresHuman: false,
      groundingSourceRefs: [`test.${agentId}`],
      discussionStatus: "DISCUSSION" as const,
      provider: "openai" as const,
      model: OPENAI_OWNER_UAT_MODEL,
      reasoningEffort: "medium" as const,
      usage: {
        responseId: `resp-${this.calls.length}-${index}`,
        model: OPENAI_OWNER_UAT_MODEL,
        serviceTier: "default",
        inputTokens: 10,
        cachedInputTokens: 0,
        outputTokens: 5,
        totalTokens: 15,
      },
    }));
  }
}

function service(database: ApplicationDatabase, discussion: IndividualAgentDiscussionPort) {
  return new AiTeamOrchestratorService(database, null, () => TEST_NOW, undefined, discussion);
}

test("four employee chats use exact primary identity, separate histories and persisted GPT-5.6 Sol evidence", async () => {
  const database = await createTestDatabase();
  try {
    await createBaseWorkflow(database);
    const discussion = new ControlledDiscussion();
    const conversationIds = new Set<string>();
    for (const agentId of employees) {
      const result = await service(database, discussion).ask({
        message: "先和我讨论一下你的看法和不同选择。",
        conversationType: "EMPLOYEE_WORKSPACE",
        workspaceAgentId: agentId,
        uiLanguage: "zh",
      });
      conversationIds.add(result.conversationId);
      assert.equal(result.decision.workspaceAgentId, agentId);
      assert.equal(result.decision.workflowState, "DISCUSSION_OPEN");
      assert.equal(result.decision.createdTaskId, null);
      const persisted = await service(database, discussion).conversation(result.conversationId) as any;
      assert.equal(persisted.workspaceAgentId, agentId);
      assert.deepEqual(persisted.metadata.participantAgentIds, [agentId]);
      assert.equal(persisted.messages.filter((item: any) => item.senderType === "HUMAN").length, 1);
      const reply = persisted.messages.find((item: any) => item.senderType === "AGENT");
      assert.equal(reply.senderId, agentId);
      assert.equal(reply.metadata.model, OPENAI_OWNER_UAT_MODEL);
      assert.equal(reply.metadata.reasoningEffort, "medium");
      assert.equal(reply.metadata.discussionOnly, true);
    }
    assert.equal(conversationIds.size, 4);
    assert.deepEqual(discussion.calls.map((call) => call.primaryAgentId), [...employees]);
    const sideEffects = await database.query<{ tasks: number; approvals: number }>(
      "SELECT count(*)::int AS tasks,(SELECT count(*)::int FROM approvals) AS approvals FROM tasks",
    );
    // createBaseWorkflow owns the only task; discussion created none.
    assert.equal(sideEffects.rows[0]?.tasks, 1);
    assert.equal(sideEffects.rows[0]?.approvals, 0);
  } finally { await database.close(); }
});

test("invite is explicit, produces visible multi-agent contributions, and can return to individual context", async () => {
  const database = await createTestDatabase();
  try {
    await createBaseWorkflow(database);
    const discussion = new ControlledDiscussion();
    const orchestrator = service(database, discussion);
    const first = await orchestrator.ask({
      message: "我11号有课，先跟我讨论广告怎么跑。",
      conversationType: "EMPLOYEE_WORKSPACE",
      workspaceAgentId: "ads-specialist",
      uiLanguage: "zh",
    });
    const invited = await orchestrator.changeParticipants(first.conversationId, { action: "INVITE", agentId: "brand-ambassador" }) as any;
    assert.deepEqual(invited.metadata.participantAgentIds, ["ads-specialist", "brand-ambassador"]);
    const second = await orchestrator.ask({
      message: "请从广告和创意两个角度继续讨论，不要执行。",
      conversationId: first.conversationId,
      conversationType: "EMPLOYEE_WORKSPACE",
      workspaceAgentId: "ads-specialist",
      uiLanguage: "zh",
    });
    assert.deepEqual(discussion.calls.at(-1)?.participantAgentIds, ["ads-specialist", "brand-ambassador"]);
    const multi = await orchestrator.conversation(first.conversationId) as any;
    const latestAgentMessages = multi.messages.filter((item: any) => item.senderType === "AGENT" && item.metadata.requestId === second.decision.requestId);
    assert.deepEqual(latestAgentMessages.map((item: any) => item.senderId).sort(), ["ads-specialist", "brand-ambassador"].sort());
    const returned = await orchestrator.changeParticipants(first.conversationId, { action: "REMOVE", agentId: "brand-ambassador" }) as any;
    assert.deepEqual(returned.metadata.participantAgentIds, ["ads-specialist"]);
    await assert.rejects(
      orchestrator.changeParticipants(first.conversationId, { action: "REMOVE", agentId: "ads-specialist" }),
      /primary AI employee/i,
    );
  } finally { await database.close(); }
});

test("Team Chat remains separate and never invokes the individual discussion provider", async () => {
  const database = await createTestDatabase();
  try {
    await createBaseWorkflow(database);
    const discussion = new ControlledDiscussion();
    const result = await service(database, discussion).ask({ message: "查看团队任务状态", conversationType: "AI_TEAM", uiLanguage: "zh" });
    assert.equal(result.decision.conversationType, "AI_TEAM");
    assert.equal(discussion.calls.length, 0);
    const team = await service(database, discussion).latestConversation("AI_TEAM", null) as any;
    assert.equal(team.workspaceAgentId, null);
    for (const agentId of employees) assert.equal(await service(database, discussion).latestConversation("EMPLOYEE_WORKSPACE", agentId), null);
  } finally { await database.close(); }
});

test("Dashboard exposes bilingual dual entry, explicit identity, invite controls and existing scroll UX", async () => {
  const [source, styles, zh, en] = await Promise.all([
    readFile("apps/dashboard/public/app.js", "utf8"),
    readFile("apps/dashboard/public/styles.css", "utf8"),
    readFile("apps/dashboard/public/locales/zh.json", "utf8").then(JSON.parse),
    readFile("apps/dashboard/public/locales/en.json", "utf8").then(JSON.parse),
  ]);
  assert.match(source, /#\/chat\/\$\{esc\(employee\.agentId\)\}/);
  assert.match(source, /data-chat-remove-agent/);
  assert.match(source, /chat-return-individual/);
  assert.match(source, /\/participants/);
  assert.match(source, /createChatFollowController/);
  assert.match(styles, /chat-participant-panel/);
  assert.equal(zh["team.chat"], "和我聊聊");
  assert.equal(en["team.chat"], "Chat");
  assert.equal(zh["chat.inviteAgent"], "邀请其他 AI 员工");
  assert.equal(en["chat.inviteAgent"], "Invite AI Employee");
  assert.match(zh["chat.talkingWith"], /正在与/);
  assert.match(en["chat.talkingWith"], /Talking with/);
});
