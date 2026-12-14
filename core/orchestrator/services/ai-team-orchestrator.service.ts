import { createHash, randomUUID } from "node:crypto";

import { z } from "zod";

import type { ApplicationDatabase } from "../../../database/database.js";
import { ActivityEventV1Schema } from "../../../schemas/activity/v1/activity-event.schema.js";
import { ConversationV1Schema } from "../../../schemas/conversation/v1/conversation.schema.js";
import { MessageV1Schema } from "../../../schemas/conversation/v1/message.schema.js";
import {
  ConversationTypeSchema,
  RoutingDecisionV1Schema,
  type ConversationType,
  type OrchestratorIntent,
  type OrchestratorNextAction,
  type RoutingDecisionV1,
} from "../../../schemas/orchestrator/v1/routing-decision.schema.js";
import { SqlConversationService } from "../../conversations/services/sql-conversation.service.js";
import { WorkflowEngineV1 } from "../../workflow-engine/workflow-engine.js";
import { SqlActivityEventService } from "./sql-activity-event.service.js";
import { SqlRoutingDecisionRepository } from "../repositories/sql-routing-decision.repository.js";
import { requestResolutionKey } from "../request-resolution.js";
import { DeploymentConfigurationService } from "../../deployment-config/configuration.js";
import { resolveWorkingLanguage, normalizeWorkingLanguage, explicitWorkingLanguage } from "../../deployment-config/working-language.js";
import type {
  OrchestratedAgentExecution,
  OrchestratedAgentExecutor,
} from "./configured-agent-executor.js";
import { resolveOwnerAdvisoryIntent } from "../../advisory/intent/owner-advisory-intent.js";
import {
  OwnerStrategyContextError,
  OwnerStrategyContextService,
} from "../../advisory/services/owner-strategy-context.service.js";
import {
  interactionClarifyingQuestion,
  isWorkingPreferenceCandidate,
  resolveInteractionMode,
  type InteractionMode,
} from "../../collaboration/interaction-mode.js";
import { AgentWorkingPreferenceService } from "../../working-preferences/agent-working-preference.service.js";
import {StudentPersonalizationService} from '../../working-preferences/student-personalization.service.js';
import {
  IndividualAgentIdSchema,
  individualDiscussionFailureCode,
  individualDiscussionFailureDiagnostics,
  type IndividualAgentDiscussionContribution,
  type IndividualAgentDiscussionPort,
  type IndividualAgentId,
} from "../../collaboration/individual-agent-discussion.service.js";
import {safeExecutionTrace} from "../../collaboration/safe-execution-trace.js";
import { affirmativeActionText, explicitNoActionRequest, negatedWorkInstruction, workInformationQuestionOnly } from "../../collaboration/affirmative-action-text.js";
import { resolveAuthoritativeActiveCompanyBrain } from "../../company-brain/active-company-brain-resolver.js";
import { formalWorkflowFailureDiagnostic } from "../../collaboration/formal-workflow-failure.js";

const AskAiTeamInputSchema = z.object({
  message: z.string().trim().min(1).max(10_000),
  requestId: z.uuid().optional(),
  conversationId: z.uuid().optional(),
  conversationType: ConversationTypeSchema.default("AI_TEAM"),
  workspaceAgentId: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).optional(),
  campaignId: z.uuid().optional(),
  uiLanguage: z.enum(["zh", "en"]).default("zh"),
  outputLanguage: z.string().trim().min(1).max(80).nullable().default(null),
}).strict().check((context) => {
  if (context.value.conversationType === "EMPLOYEE_WORKSPACE" && !context.value.workspaceAgentId) {
    context.issues.push({ code: "custom", input: context.value, path: ["workspaceAgentId"], message: "Employee Workspace requires an AI employee." });
  }
});

const ConversationParticipantInputSchema = z.object({
  action: z.enum(["INVITE", "REMOVE"]),
  agentId: IndividualAgentIdSchema,
}).strict();

export type AskAiTeamInput = z.input<typeof AskAiTeamInputSchema>;

// One deployment shares one database instance. Serialize resolution + execution so
// concurrent equivalent sends cannot both observe "no campaign" and create work.
const requestQueues = new WeakMap<ApplicationDatabase, Promise<void>>();

export class AiTeamInputError extends Error {}

interface WorkflowSnapshot {
  campaignId: string;
  campaignName: string;
  campaignStatus: string;
  stageKey: string;
  stageStatus: string;
  assignedAgentId: string;
  taskId: string | null;
  taskStatus: string | null;
  approvalId: string | null;
  approvalStatus: string;
}

interface DraftDecision {
  userIntent: OrchestratorIntent;
  campaignId: string | null;
  resolvedAgent: string | null;
  routingReason: string;
  requiredInputs: string[];
  missingInputs: string[];
  workflowState: string;
  approvalState: string;
  nextAction: OrchestratorNextAction;
  blockedReason: string | null;
  createdTaskId: string | null;
}

export interface AskAiTeamResult {
  conversationId: string;
  requestMessageId: string;
  responseMessageId: string;
  response: string;
  decision: RoutingDecisionV1;
  execution: OrchestratedAgentExecution | null;
  advisorySessionId: string | null;
  advisoryStatus: "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED" | "UNKNOWN_PROVIDER_OUTCOME" | null;
  interactionMode: InteractionMode;
  duplicate: boolean;
}

const AGENT_INTENTS: Readonly<Record<string, OrchestratorIntent>> = {
  "marketing-manager": "MARKETING_CAMPAIGN",
  "brand-ambassador": "CREATIVE_PRODUCTION",
  "ads-specialist": "ADS_SETUP",
  "sales-consultant": "SALES",
};

// Narrow, truthful local information replies. These do not impersonate a model
// completion, consume tokens, or authorize any workflow. Substantive input must
// continue to the existing advisory/model path instead of matching this helper.
function coordinatorInformationReply(message: string, language: "zh" | "en"):
  { kind: "GREETING" | "IDENTITY"; text: string } | null {
  const text = message.normalize("NFKC").trim().replace(/[\s?!！。.,，、:：;；]+$/gu, "");
  if (/^(?:(?:hi|hello|hey|你好|您好|嗨|哈[喽啰])[\s,，、!！。.]*)+$/iu.test(text)) {
    return { kind: "GREETING", text: language === "zh"
      ? "你好，我是AI团队协调员。你可以直接说说你的想法，也可以继续上一个话题；正式执行仍需你的审批。"
      : "Hello, I am your AI team coordinator. You can share an idea or continue our conversation; formal execution still needs your approval." };
  }
  if (/^(?:你(?:是(?:ai|人工智能|机器人|真人|谁|什么)|是谁)(?:吗)?|你能做什么|你的(?:身份|角色)是什么|are you (?:an? )?(?:ai|bot|human)|who are you|what can you do)$/iu.test(text)) {
    return { kind: "IDENTITY", text: language === "zh"
      ? "我是本系统的AI团队协调员，不是真人。我可以协助梳理需求、讨论方案并协调现有员工；正式执行仍须Human Approval。"
      : "I am this system's AI team coordinator, not a human. I help clarify ideas, discuss plans, and coordinate the existing employees. Formal execution still requires Human Approval." };
  }
  return null;
}

function explicitAgent(message: string): string | null {
  const patterns: ReadonlyArray<[string, RegExp]> = [
    ["marketing-manager", /(?:@?marketing manager|ai\s*营销经理|营销经理)/i],
    ["brand-ambassador", /(?:@?brand ambassador|ai\s*品牌大使|品牌大使)/i],
    ["ads-specialist", /(?:@?ads specialist|ai\s*广告投手|广告投手)/i],
    ["sales-consultant", /(?:@?sales consultant|ai\s*销售顾问|销售顾问)/i],
  ];
  return patterns.find(([, pattern]) => pattern.test(message))?.[0] ?? null;
}

function classifyIntent(
  message: string,
  selectedAgent: string | null,
  allowAdvisory: boolean,
): OrchestratorIntent {
  const actionText = affirmativeActionText(message);
  if (allowAdvisory && resolveOwnerAdvisoryIntent(message) === "OWNER_ADVISORY_QUERY") {
    return "OWNER_ADVISORY_QUERY";
  }
  if (selectedAgent) return AGENT_INTENTS[selectedAgent] ?? "AMBIGUOUS";
  if (/(?:系统|团队|任务|活动).*(?:状态|进度|情况)|(?:status|progress|what.*pending|team.*doing)/i.test(message)) return "SYSTEM_STATUS";
  if (/(?:销售|sales|lead|whatsapp|waba|crm|跟进客户)/i.test(actionText)) return "SALES";
  if (/(?:广告|投放|ads?\b|campaign setup|media buy)/i.test(actionText)) return "ADS_SETUP";
  if (/(?:创意|素材|视觉|文案|creative|caption|storyboard|brand content)/i.test(actionText)) return "CREATIVE_PRODUCTION";
  if (/(?:推广|营销|宣传|campaign|promote|launch|programme|program|课程|活动)/i.test(actionText)) return "MARKETING_CAMPAIGN";
  return "AMBIGUOUS";
}

type ConversationLockKind = "TASK_CANCELLED" | "CAMPAIGN_CLOSED";

/** Fixed explanation for a conversation bound to finished work. It changes no
 * state; the Human recovers by explicitly starting a new conversation. */
function conversationLockText(kind: ConversationLockKind, language: "zh" | "en"): string {
  if (language === "en") return kind === "TASK_CANCELLED"
    ? "The Task linked to this conversation was cancelled (for example, after its brief was rejected), so this conversation cannot continue. Its history is kept. Select \"Start new conversation\" to begin again; the new conversation will not reuse the cancelled Task."
    : "The Campaign linked to this conversation has ended or was cancelled, so this conversation cannot continue. Its history is kept. Select \"Start new conversation\" to begin again.";
  return kind === "TASK_CANCELLED"
    ? "这个对话绑定的任务已经取消（例如简报被拒绝后，系统会取消该任务），所以不能在这个对话继续。旧的对话记录会完整保留。请按「开始新对话」重新开始，新对话不会沿用这个已取消的任务。"
    : "这个对话绑定的营销活动已经结束或取消，所以不能在这个对话继续。旧的对话记录会完整保留。请按「开始新对话」重新开始。";
}

function conversationLockKind(draft: DraftDecision): ConversationLockKind | null {
  if (draft.nextAction !== "BLOCKED" || !draft.campaignId) return null;
  if (draft.workflowState === "CANCELLED" || draft.workflowState === "COMPLETED") return "CAMPAIGN_CLOSED";
  return /:CANCELLED$/.test(draft.workflowState) ? "TASK_CANCELLED" : null;
}

function stableKey(conversationId: string, requestId: string): string {
  return createHash("sha256").update(`ai-team:${conversationId}:${requestId}`).digest("hex");
}

function safeFailure(error: unknown): string {
  const code = individualDiscussionFailureCode(error);
  if (code !== 'SYSTEM_ERROR') return `AI employee execution failed safely (${code}). The task is recoverable; review this code before any manual retry.`;
  return "The request could not be completed. No approval or handoff was created for an invalid result.";
}

function conversationParticipants(metadata: unknown, primary: string | null): IndividualAgentId[] {
  const candidates = metadata && typeof metadata === "object" && Array.isArray((metadata as { participantAgentIds?: unknown }).participantAgentIds)
    ? (metadata as { participantAgentIds: unknown[] }).participantAgentIds
    : [];
  const parsed = candidates.flatMap((candidate) => {
    const result = IndividualAgentIdSchema.safeParse(candidate);
    return result.success ? [result.data] : [];
  });
  const primaryResult = IndividualAgentIdSchema.safeParse(primary);
  return [...new Set([...(primaryResult.success ? [primaryResult.data] : []), ...parsed])];
}

export class AiTeamOrchestratorService {
  constructor(
    readonly database: ApplicationDatabase,
    readonly executor: OrchestratedAgentExecutor | null = null,
    readonly now: () => string = () => new Date().toISOString(),
    readonly generateId: () => string = randomUUID,
    readonly individualDiscussion: IndividualAgentDiscussionPort | null = null,
  ) {}

  async ask(raw: AskAiTeamInput): Promise<AskAiTeamResult> {
    if (typeof raw?.message === "string" && !raw.message.trim()) {
      throw new AiTeamInputError(raw.uiLanguage === "en"
        ? "Tell your AI Team what you need help with."
        : "请输入你希望 AI 团队协助的内容。");
    }
    const previous = requestQueues.get(this.database) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => { release = resolve; });
    requestQueues.set(this.database, current);
    await previous;
    try { return await this.#askResolved(raw); }
    finally {
      release();
      if (requestQueues.get(this.database) === current) requestQueues.delete(this.database);
    }
  }

  async #askResolved(raw: AskAiTeamInput): Promise<AskAiTeamResult> {
    const input = AskAiTeamInputSchema.parse(raw);
    const requestId = input.requestId ?? this.generateId();
    const conversationId = input.conversationId ?? this.generateId();
    const idempotencyKey = stableKey(conversationId, requestId);
    const repository = new SqlRoutingDecisionRepository(this.database);
    const prior = await repository.findByRequestId(requestId);
    if (prior) {
      // Retries may omit conversationId, but must never retrieve another
      // employee's history/cost by reusing its requestId.
      if ((input.conversationId && input.conversationId !== prior.conversationId)
        || input.conversationType !== prior.conversationType
        || (input.workspaceAgentId ?? null) !== prior.workspaceAgentId) {
        throw new AiTeamInputError("CONVERSATION_WORKSPACE_BINDING_MISMATCH");
      }
      return this.#existingResult(prior);
    }

    const now = this.now();
    const requestMessageId = this.generateId();
    const conversation = await this.#ensureConversation(conversationId, input, now);
    await new SqlConversationService(this.database).appendMessage(MessageV1Schema.parse({
      schemaVersion: "1.0.0", id: requestMessageId, conversationId,
      senderType: "HUMAN", senderId: "dashboard-user", content: input.message,
      assetReferenceIds: [], metadata: {
        uiLanguage: input.uiLanguage,
        outputLanguage: input.outputLanguage,
        conversationType: conversation.conversationType,
      }, createdAt: now,
    }));

    // The workspace supplies the default employee while an explicit Human
    // mention remains eligible for the existing, stage-validated formal route.
    // Discussion participants themselves are still changed only by the
    // explicit invite/remove action.
    let selectedAgent = explicitAgent(input.message) ?? conversation.workspaceAgentId ?? input.workspaceAgentId ?? null;
    const coordinatorInfo = conversation.conversationType === "AI_TEAM"
      ? coordinatorInformationReply(input.message, input.uiLanguage) : null;
    let interactionMode = resolveInteractionMode(input.message);
    const priorConversationDecisions = await repository.listByConversation(conversationId);
    const latestPriorDecision = priorConversationDecisions.at(-1) ?? null;
    let naturalConversation = interactionMode === "DISCUSSION"
      || (interactionMode === "RECOMMENDATION" && latestPriorDecision?.workflowState === "DISCUSSION_OPEN");
    let userIntent = classifyIntent(
      input.message,
      selectedAgent,
      !naturalConversation && ["DISCUSSION", "RECOMMENDATION"].includes(interactionMode)
        || (input.conversationType === "AI_TEAM" && !input.campaignId && !conversation.campaignId),
    );
    if (!naturalConversation && ["DISCUSSION", "RECOMMENDATION"].includes(interactionMode)) userIntent = "OWNER_ADVISORY_QUERY";
    let equivalentCampaigns = input.campaignId || userIntent === "OWNER_ADVISORY_QUERY"
      ? []
      : await this.#resolveEquivalentCampaigns(input.message);
    const pendingMatches = equivalentCampaigns.filter((candidate) => candidate.hasPendingApproval);
    if (pendingMatches.length) equivalentCampaigns = pendingMatches;
    if (conversation.campaignId) {
      const contextualMatch = equivalentCampaigns.find((candidate) => candidate.id === conversation.campaignId);
      if (contextualMatch) equivalentCampaigns = [contextualMatch];
    }
    const campaignId = input.campaignId ?? equivalentCampaigns[0]?.id ?? conversation.campaignId ?? null;
    const hasPendingApproval = campaignId ? Boolean((await this.database.query(
      "SELECT 1 FROM approvals WHERE campaign_id=$1 AND status='PENDING' LIMIT 1", [campaignId])).rows[0]) : false;
    interactionMode = resolveInteractionMode(input.message, { hasPendingApproval });
    naturalConversation = interactionMode === "DISCUSSION"
      || (interactionMode === "RECOMMENDATION" && latestPriorDecision?.workflowState === "DISCUSSION_OPEN");
    // An explicit "test / discussion only / do not create any Task" message can
    // never be promoted to a workflow action by a later keyword match.
    const noActionRequested = explicitNoActionRequest(input.message);
    const negatedWork = negatedWorkInstruction(input.message);
    // A pure information question about work is not a workflow action either.
    const informationQuestionOnly = workInformationQuestionOnly(input.message);
    const rawAdvisoryResolution = resolveOwnerAdvisoryIntent(input.message);
    const advisoryResolution = (noActionRequested || informationQuestionOnly) && rawAdvisoryResolution === "WORKFLOW_ACTION" ? "UNRESOLVED" : rawAdvisoryResolution;
    // A Revision of the pending draft is never turned into new work (v2.3.3 A1).
    if (advisoryResolution === "WORKFLOW_ACTION" && interactionMode !== "EXECUTION" && interactionMode !== "REVISION") {
      interactionMode = "DRAFT";
      naturalConversation = false;
    }
    if (naturalConversation) {
      userIntent = classifyIntent(input.message, selectedAgent, false);
    } else if (["DISCUSSION", "RECOMMENDATION"].includes(interactionMode)
      || (interactionMode === "CLARIFICATION" && advisoryResolution === "OWNER_ADVISORY_QUERY")) {
      interactionMode = "RECOMMENDATION";
      userIntent = "OWNER_ADVISORY_QUERY";
    }
    else userIntent = classifyIntent(input.message, selectedAgent, false);
    if (interactionMode === "DRAFT" && userIntent === "AMBIGUOUS") {
      const priorContext = await this.database.query<{ content: string }>(
        `SELECT content FROM messages WHERE conversation_id=$1 AND sender_type='HUMAN' AND id<>$2
         ORDER BY created_at DESC,id DESC LIMIT 6`, [conversationId, requestMessageId]);
      const contextText = priorContext.rows.map(row => row.content).reverse().join("\n");
      if (/(?:广告|投放|营销|推广|体验课|ads?\b|campaign|marketing|workshop)/i.test(contextText)) {
        userIntent = "MARKETING_CAMPAIGN";
        selectedAgent ??= "marketing-manager";
      }
    }
    // Every substantive conversational turn uses the existing read-only queue.
    // A short answer need not repeat a business keyword to retain its context.
    // Formal commands, status, revision and preference approval keep their routes.
    const unresolvedActiveBrain = advisoryResolution === 'UNRESOLVED'
      && conversation.conversationType === 'AI_TEAM'
      ? await resolveAuthoritativeActiveCompanyBrain(this.database, { includeContent: false })
      : null;
    const teamAdvisoryDiscussion = conversation.conversationType === 'AI_TEAM'
      && !coordinatorInfo
      && ['DISCUSSION','CLARIFICATION','RECOMMENDATION'].includes(interactionMode)
      && advisoryResolution !== 'WORKFLOW_ACTION'
      && (advisoryResolution === 'OWNER_ADVISORY_QUERY'
        || unresolvedActiveBrain !== null
        || latestPriorDecision?.workflowState === 'ADVISORY_CONTEXT_READY'
        || latestPriorDecision?.workflowState === 'DISCUSSION_OPEN')
      && !isWorkingPreferenceCandidate(input.message);
    if (teamAdvisoryDiscussion) { userIntent = 'OWNER_ADVISORY_QUERY'; naturalConversation = false; }
    const preferenceService = new AgentWorkingPreferenceService(this.database, this.now, this.generateId);
    let activeWorkingPreferences: Awaited<ReturnType<AgentWorkingPreferenceService["activeFor"]>> = [];
    try { activeWorkingPreferences = await preferenceService.activeFor(selectedAgent); }
    catch { /* Conversation can still clarify before an ACTIVE Company Brain exists. */ }
    let advisorySessionId: string | null = null;
    let workingPreferenceProposalId: string | null = null;
    let draft: DraftDecision;
    const employeeCoaching=conversation.conversationType==='EMPLOYEE_WORKSPACE'&&conversation.workspaceAgentId
      ?selectedAgent!==conversation.workspaceAgentId
        ?{kind:'UNCLASSIFIED' as const,saved:false}
        :await new StudentPersonalizationService(this.database).teach(conversation.workspaceAgentId,input.message,requestMessageId):null;
    if (coordinatorInfo) {
      draft = {
        userIntent: "AMBIGUOUS", campaignId, resolvedAgent: null,
        routingReason: "A narrow coordinator information reply; no model or workflow execution is claimed.",
        requiredInputs: [], missingInputs: [], workflowState: "COORDINATOR_INFORMATION",
        approvalState: hasPendingApproval ? "PENDING_CONVERSATION_OPEN" : "NOT_APPLICABLE",
        nextAction: "ANSWER_STATUS", blockedReason: null, createdTaskId: null,
      };
      interactionMode = "DISCUSSION";
    } else if (employeeCoaching?.kind==='BUSINESS_REVIEW') {
      draft={userIntent:'AMBIGUOUS',campaignId,resolvedAgent:selectedAgent,routingReason:'Business facts, budget, permissions and external actions cannot become employee habits.',requiredInputs:['human_business_review'],missingInputs:['human_business_review'],workflowState:'EMPLOYEE_BUSINESS_REVIEW_REQUIRED',approvalState:'HUMAN_REVIEW_REQUIRED',nextAction:'ASK_CLARIFYING_QUESTION',blockedReason:null,createdTaskId:null};
      interactionMode='CLARIFICATION';
    } else if (employeeCoaching?.saved) {
      draft={userIntent:'AMBIGUOUS',campaignId,resolvedAgent:selectedAgent,routingReason:'Low-risk Owner coaching saved as typed presentation habits; no facts/permissions changed.',requiredInputs:[],missingInputs:[],workflowState:'DISCUSSION_OPEN',approvalState:'NOT_APPLICABLE',nextAction:'ASK_CLARIFYING_QUESTION',blockedReason:null,createdTaskId:null};
      interactionMode='DISCUSSION';
    } else if (isWorkingPreferenceCandidate(input.message)&&!employeeCoaching) {
      const proposal = await new AgentWorkingPreferenceService(this.database, this.now, this.generateId).propose({
        conversationId, sourceMessageId: requestMessageId, instruction: input.message, agentId: selectedAgent,
      });
      workingPreferenceProposalId = proposal.proposalId;
      draft = {
        userIntent: "AMBIGUOUS", campaignId, resolvedAgent: selectedAgent,
        routingReason: "A possible working preference was proposed, but no persistent rule was created without Human confirmation.",
        requiredInputs: ["human_preference_confirmation"], missingInputs: ["human_preference_confirmation"],
        workflowState: "WORKING_PREFERENCE_PROPOSED", approvalState: "NOT_APPLICABLE",
        nextAction: "ASK_CLARIFYING_QUESTION", blockedReason: null, createdTaskId: null,
      };
      interactionMode = "CLARIFICATION";
    } else if (!teamAdvisoryDiscussion && (naturalConversation || interactionMode === "CLARIFICATION" || conversation.conversationType==='EMPLOYEE_WORKSPACE'&&interactionMode==='RECOMMENDATION')) {
      draft = {
        userIntent, campaignId, resolvedAgent: selectedAgent,
        routingReason: "The business intent remains in conversation until the Human explicitly asks for a formal draft.",
        requiredInputs: ["business_goal"], missingInputs: ["business_goal"], workflowState: "DISCUSSION_OPEN",
        approvalState: hasPendingApproval ? "PENDING_CONVERSATION_OPEN" : "NOT_CREATED",
        nextAction: "ASK_CLARIFYING_QUESTION", blockedReason: null, createdTaskId: null,
      };
    } else if (interactionMode === "REVISION" && campaignId) {
      const pending = await this.database.query<{ id: string }>(
        "SELECT id FROM approvals WHERE campaign_id=$1 AND status='PENDING' ORDER BY requested_at DESC,id DESC LIMIT 1", [campaignId]);
      if (!pending.rows[0]) {
        draft = { userIntent, campaignId, resolvedAgent: selectedAgent, routingReason: "No pending approval was available for this revision request.",
          requiredInputs: ["pending_approval"], missingInputs: ["pending_approval"], workflowState: "REVISION_NOT_RESOLVED",
          approvalState: "NOT_FOUND", nextAction: "ASK_CLARIFYING_QUESTION", blockedReason: null, createdTaskId: null };
      } else {
        await new WorkflowEngineV1(this.database, { now: this.now, generateId: this.generateId })
          .decideApproval(pending.rows[0].id, "REQUEST_REVISION", "dashboard-human-reviewer", input.message);
        draft = await this.#routeExistingCampaign(userIntent, selectedAgent, campaignId, input.uiLanguage);
      }
    } else if (userIntent === "OWNER_ADVISORY_QUERY") {
      try {
        // Prior conversation is already selected and bounded by the advisory
        // context service. Keep ownerQuestion bound to the exact Human message.
        const advisory = await new OwnerStrategyContextService(
          this.database,
          this.now,
          this.generateId,
        ).prepare({
          requestId,
          conversationId,
          requestMessageId,
          ownerQuestion: input.message,
          workingPreferences: activeWorkingPreferences,
        });
        advisorySessionId = advisory.session.sessionId;
        draft = {
          userIntent,
          campaignId,
          resolvedAgent: selectedAgent,
          routingReason: "Owner strategy question was separated from Campaign execution and its bounded read-only context was persisted.",
          requiredInputs: ["active_company_brain", "owner_question"],
          missingInputs: [],
          workflowState: "ADVISORY_CONTEXT_READY",
          approvalState: "CONTEXT_ONLY",
          nextAction: "ADVISORY_CONTEXT_READY",
          blockedReason: null,
          createdTaskId: null,
        };
      } catch (error) {
        const code = error instanceof OwnerStrategyContextError ? error.code : "CONTEXT_PREPARATION_FAILED";
        draft = {
          userIntent,
          campaignId,
          resolvedAgent: selectedAgent,
          routingReason: "Owner advisory context preparation failed safely without creating Campaign work.",
          requiredInputs: ["active_company_brain", "deployment_configuration"],
          missingInputs: [code],
          workflowState: "ADVISORY_CONTEXT_MISSING",
          approvalState: "NOT_APPLICABLE",
          nextAction: "ASK_CLARIFYING_QUESTION",
          blockedReason: code,
          createdTaskId: null,
        };
      }
    } else if (equivalentCampaigns.length > 1 && !input.campaignId) {
      draft = { userIntent, campaignId: null, resolvedAgent: null,
          routingReason: "Multiple unfinished Campaigns match this request; no new work was created.",
          requiredInputs: ["campaign_selection"], missingInputs: ["campaign_selection"],
          workflowState: "MULTIPLE_MATCHES", approvalState: "NOT_RESOLVED", nextAction: "ASK_CLARIFYING_QUESTION",
          blockedReason: null, createdTaskId: null };
    } else {
      draft = await this.#route(userIntent, selectedAgent, campaignId, input.message, input.uiLanguage);
    }
    let execution: OrchestratedAgentExecution | null = null;
    let formalWorkflowFailure: ReturnType<typeof formalWorkflowFailureDiagnostic> = null;

    if (draft.nextAction === "RUN_AGENT" && draft.createdTaskId && draft.resolvedAgent && this.executor) {
      try {
        const override=explicitWorkingLanguage(input.message) ?? normalizeWorkingLanguage(input.outputLanguage);
        if(override) {
          await this.database.query("UPDATE tasks SET metadata=metadata || $2::jsonb WHERE id=$1",[draft.createdTaskId,JSON.stringify({working_language:override,explicit_working_language:override})]);
          if(draft.campaignId) await this.database.query("UPDATE campaigns SET metadata=metadata || $2::jsonb WHERE id=$1",[draft.campaignId,JSON.stringify({working_language:override})]);
        }
        if(activeWorkingPreferences.length) await this.database.query(
          `UPDATE tasks SET input=jsonb_set(COALESCE(input,'{}'::jsonb),'{humanConfirmedWorkingPreferences}',$2::jsonb,true)
           WHERE id=$1`, [draft.createdTaskId, JSON.stringify(activeWorkingPreferences)]);
        execution = await this.executor.execute(draft.resolvedAgent, draft.createdTaskId);
        draft = {
          ...draft,
          workflowState: "AWAITING_APPROVAL",
          approvalState: "PENDING",
          nextAction: "REVIEW_APPROVAL",
          routingReason: `${draft.routingReason} The selected AI employee completed the valid structured output and stopped at Human Approval.`,
        };
        interactionMode = "PENDING_APPROVAL";
      } catch (error) {
        formalWorkflowFailure=formalWorkflowFailureDiagnostic(error);
        draft = {
          ...draft,
          workflowState: "BLOCKED_RECOVERABLE",
          approvalState: "NOT_CREATED",
          nextAction: "RETRY_TASK",
          blockedReason: safeFailure(error),
          routingReason: `${draft.routingReason} Runtime failed safely; the recoverable task was preserved.`,
        };
      }
    }

    let discussionContributions: IndividualAgentDiscussionContribution[] = [];
    let discussionFailure: string | null = null;
    let discussionProviderModel:string|null=null;
    if (conversation.conversationType === "EMPLOYEE_WORKSPACE"
      && draft.workflowState === "DISCUSSION_OPEN"
      && this.individualDiscussion
      && selectedAgent) {
      const primary = IndividualAgentIdSchema.safeParse(conversation.workspaceAgentId ?? selectedAgent);
      if (primary.success) {
        try {
          discussionContributions = await this.individualDiscussion.discuss({
            conversationId,
            requestMessageId,
            primaryAgentId: primary.data,
            participantAgentIds: conversationParticipants(conversation.metadata, primary.data),
            humanMessage: input.message,
            uiLanguage: input.uiLanguage,
          });
          if (!discussionContributions.length) throw new Error("EMPTY_DISCUSSION_RESPONSE");
        } catch (error) {
          discussionFailure = individualDiscussionFailureCode(error);
          const diagnostic=individualDiscussionFailureDiagnostics(error);
          discussionProviderModel=diagnostic.providerModel;
          await safeExecutionTrace({requestId:requestMessageId,employee:primary.data,taskId:null,
            workflowState:'DISCUSSION_PROVIDER_FAILED',error,httpStatus:201,failureStage:diagnostic.stage,
            httpAttempted:diagnostic.httpAttempted,providerHttpStatus:diagnostic.providerHttpStatus});
          draft = {
            ...draft,
            workflowState: "DISCUSSION_PROVIDER_FAILED",
            nextAction: "ASK_CLARIFYING_QUESTION",
            blockedReason: discussionFailure,
            routingReason: "The individual employee provider failed closed. No fallback model, workflow execution, or external action was used.",
          };
        }
      }
    }

    const missingRequest=draft.createdTaskId?(await this.database.query<{request:any}>("SELECT metadata->'missingInputRequest' AS request FROM tasks WHERE id=$1",[draft.createdTaskId])).rows[0]?.request:null;
    if(missingRequest&&!missingRequest.resolved){
      draft={...draft,workflowState:"BLOCKED_MISSING_INPUT",nextAction:"ASK_CLARIFYING_QUESTION",requiredInputs:missingRequest.fields,missingInputs:missingRequest.fields};
    }
    const conversationLock = conversationLockKind(draft);
    const fallbackResponse = coordinatorInfo ? coordinatorInfo.text
      : draft.workflowState==='EMPLOYEE_BUSINESS_REVIEW_REQUIRED'
      ? input.uiLanguage==='en'?'Business facts, prices, permissions, budgets and external actions require the Company Brain or Human Approval review path. Nothing was changed or saved as a habit.':'企业事实、价格、权限、预算及对外动作须走 Company Brain 或 Human Approval 审核。没有修改业务资料，也没有保存为员工习惯。'
      : workingPreferenceProposalId
      ? (input.uiLanguage === "en" ? "Should I save this as a Human-confirmed working preference for future relevant work? It will not be saved unless you confirm."
        : "要不要把这个做法保存为以后相关工作的「工作偏好」？只有你确认后才会保存。")
      : discussionFailure
        ? (input.uiLanguage === "en"
          ? `Your selected model stopped safely (${discussionFailure}). Check AI Model Management; no fallback or external execution occurred.`
          : `你选择的模型已安全停止（${discussionFailure}）。请检查模型管理；没有自动切换模型或外部执行。`)
      : draft.workflowState === "DISCUSSION_OPEN"
        ? interactionClarifyingQuestion(input.message, input.uiLanguage)
      : missingRequest&&!missingRequest.resolved
      ?input.uiLanguage==="en"?"Additional information required. Your AI employee is waiting for your input. Provide information before continuing.":"需要补充资料。AI 员工正在等待你补充资料，请先完成资料后再继续。"
      :await this.#responseText(draft, input.uiLanguage, execution);
    const pendingApproval = await this.#pendingApproval(draft.createdTaskId);
    let responseMessageId = this.generateId();
    let response = fallbackResponse;
    const messages = new SqlConversationService(this.database);
    if (discussionContributions.length) {
      response = discussionContributions.map((item) => item.reply).join("\n\n");
      for (const [index, contribution] of discussionContributions.entries()) {
        const id = index === discussionContributions.length - 1 ? responseMessageId : this.generateId();
        await messages.appendMessage(MessageV1Schema.parse({
          schemaVersion: "1.0.0", id, conversationId,
          senderType: "AGENT", senderId: contribution.agentId,
          content: contribution.reply, assetReferenceIds: [], metadata: {
            requestId, nextAction: draft.nextAction, interactionMode,
            discussionOnly: true,
            employeeMemorySaved:employeeCoaching?.saved??false,
            collaborationParticipantIds: discussionContributions.map(item => item.agentId),
            requiresHuman: contribution.requiresHuman,
            discussionStatus: contribution.discussionStatus,
            groundingSourceRefs: contribution.groundingSourceRefs,
            provider: contribution.provider,
            model: contribution.model,
            reasoningEffort: contribution.reasoningEffort,
            usage: contribution.usage,
            executionEvidence:contribution.executionEvidence??null,
            workingPreferenceVersionIds: activeWorkingPreferences.map(item => item.versionId),
          }, createdAt: this.now(),
        }));
      }
    } else {
      await messages.appendMessage(MessageV1Schema.parse({
        schemaVersion: "1.0.0", id: responseMessageId, conversationId,
        senderType: execution ? "AGENT" : "SYSTEM", senderId: execution ? draft.resolvedAgent : "ai-team-orchestrator",
        content: response, assetReferenceIds: [], metadata: {
          requestId,
          campaignId: draft.campaignId,
          taskId: draft.createdTaskId,
          outputId: execution?.outputId ?? null,
          approvalId: execution?.approvalId ?? pendingApproval?.approvalId ?? null,
          approvalOutputType: pendingApproval?.outputType ?? null,
          nextAction: draft.nextAction,
          missingInputTaskId:missingRequest&&!missingRequest.resolved?draft.createdTaskId:null,
          advisorySessionId,
          interactionMode,
          workingPreferenceProposalId,
          coordinatorInformationKind: coordinatorInfo?.kind ?? null,
          workingPreferenceVersionIds: activeWorkingPreferences.map(item => item.versionId),
          conversationLock,
          ...(discussionFailure ? { provider: "openai", model: discussionProviderModel, providerFailureCode: discussionFailure, providerFailureAgentId:conversation.workspaceAgentId, silentFallback: false, retryAutomatically:false } : {}),
        }, createdAt: this.now(),
      }));
    }

    const decision = RoutingDecisionV1Schema.parse({
      schemaVersion: "1.0.0", id: this.generateId(), requestId, idempotencyKey,
      conversationId, requestMessageId, responseMessageId,
      conversationType: conversation.conversationType,
      workspaceAgentId: conversation.workspaceAgentId,
      ...draft,
      modelUsage: null,
      metadata: {
        routingMode: "DETERMINISTIC",
        orchestratorModelCalled: false,
        coordinatorInformationKind: coordinatorInfo?.kind ?? null,
        individualDiscussionModelCalled: discussionContributions.length > 0,
        individualDiscussionModels: discussionContributions.map(item => ({ agentId: item.agentId, model: item.model, reasoningEffort: item.reasoningEffort })),
        silentFallback: false,
        uiLanguage: input.uiLanguage,
        outputLanguage: input.outputLanguage,
        agentRunId: execution?.runId ?? null,
        agentOutputId: execution?.outputId ?? null,
        approvalId: execution?.approvalId ?? pendingApproval?.approvalId ?? null,
        advisorySessionId,
        interactionMode,
        workingPreferenceProposalId,
        workingPreferenceVersionIds: activeWorkingPreferences.map(item => item.versionId),
        requestResolutionKey: requestResolutionKey(input.message),
        campaignResolution: input.campaignId ? "EXPLICIT_CAMPAIGN" : equivalentCampaigns.length === 1 ? "EQUIVALENT_REQUEST" : "CONVERSATION_OR_NEW",
        formalWorkflowFailure,
        noActionRequested,
        negatedWorkInstruction: negatedWork,
        informationQuestionOnly,
        conversationLock,
      },
      timestamp: this.now(),
    });
    await repository.save(decision);
    await this.database.query(
      `UPDATE conversations SET campaign_id = COALESCE($2, campaign_id), task_id = COALESCE($3, task_id), updated_at = $4 WHERE id = $1`,
      [conversationId, draft.campaignId, draft.createdTaskId, this.now()],
    );
    await new SqlActivityEventService(this.database).record(ActivityEventV1Schema.parse({
      schemaVersion: "1.0.0", id: this.generateId(),
      aggregateType: draft.campaignId ? "campaign" : "conversation",
      aggregateId: draft.campaignId ?? conversationId,
      eventType: "ORCHESTRATOR_ROUTING_DECIDED", actor: { type: "SYSTEM", id: "ai-team-orchestrator" },
      payload: {
        requestId, decisionId: decision.id, intent: decision.userIntent,
        resolvedAgent: decision.resolvedAgent, nextAction: decision.nextAction,
        taskId: decision.createdTaskId,
        advisorySessionId,
      }, occurredAt: this.now(),
    }));
    return { conversationId, requestMessageId, responseMessageId, response, decision, execution,
      advisorySessionId,advisoryStatus:advisorySessionId?"QUEUED":null,interactionMode,duplicate: false };
  }

  async conversation(conversationId: string) {
    const conversation = await this.database.query<Record<string, unknown>>(
      `SELECT id, campaign_id AS "campaignId", task_id AS "taskId",
        conversation_type AS "conversationType", workspace_agent_id AS "workspaceAgentId",
        title, status, metadata, created_at::text AS "createdAt", updated_at::text AS "updatedAt"
       FROM conversations WHERE id = $1`, [conversationId],
    );
    if (!conversation.rows[0]) return null;
    const [messages, decisions] = await Promise.all([
      this.database.query<Record<string, unknown>>(
        `SELECT m.id, m.sender_type AS "senderType", m.sender_id AS "senderId", m.content,
          m.metadata
            || CASE WHEN o.output_type IS NOT NULL THEN jsonb_build_object('approvalOutputType', o.output_type) ELSE '{}'::jsonb END
            || CASE WHEN a.id IS NOT NULL THEN jsonb_build_object('approvalStatus', a.status, 'approvalDecisionNote', a.decision_note,
              'approvalDecidedAt', a.decided_at) ELSE '{}'::jsonb END
            || CASE WHEN wp.id IS NOT NULL THEN jsonb_build_object('workingPreferenceProposalStatus',wp.status) ELSE '{}'::jsonb END AS metadata,
          m.created_at::text AS "createdAt" FROM messages m
          LEFT JOIN approvals a ON a.id::text=m.metadata->>'approvalId'
          LEFT JOIN agent_outputs o ON a.subject_type='AGENT_OUTPUT' AND o.id=a.subject_id
          LEFT JOIN agent_working_preference_proposals wp ON wp.id::text=m.metadata->>'workingPreferenceProposalId'
          WHERE m.conversation_id = $1 ORDER BY m.created_at, m.id`,
        [conversationId],
      ),
      new SqlRoutingDecisionRepository(this.database).listByConversation(conversationId),
    ]);
    return { ...conversation.rows[0], messages: messages.rows, routingDecisions: decisions };
  }

  async changeParticipants(conversationId: string, raw: unknown) {
    const input = ConversationParticipantInputSchema.parse(raw);
    await this.database.transaction(async transaction => {
      const row = (await transaction.query<{ conversationType: ConversationType; workspaceAgentId: string | null; metadata: unknown; status: string }>(
        `SELECT conversation_type AS "conversationType",workspace_agent_id AS "workspaceAgentId",metadata,status
         FROM conversations WHERE id=$1 FOR UPDATE`, [conversationId],
      )).rows[0];
      if (!row || row.conversationType !== "EMPLOYEE_WORKSPACE" || !row.workspaceAgentId) {
        throw new AiTeamInputError("Individual employee conversation not found.");
      }
      if (row.status !== "OPEN") throw new AiTeamInputError("CONVERSATION_CLOSED");
      const registry = await transaction.query<{ status: string }>("SELECT status FROM agent_registry WHERE agent_id=$1", [input.agentId]);
      if (registry.rows[0]?.status !== "LIVE") throw new AiTeamInputError("Invited AI employee is not available.");
      const current = conversationParticipants(row.metadata, row.workspaceAgentId);
      if (input.action === "REMOVE" && input.agentId === row.workspaceAgentId) {
        throw new AiTeamInputError("The primary AI employee cannot be removed from its own conversation.");
      }
      const participantAgentIds = input.action === "INVITE"
        ? [...new Set([...current, input.agentId])]
        : current.filter((agentId) => agentId !== input.agentId);
      await transaction.query(
        `UPDATE conversations SET metadata=jsonb_set(metadata,'{participantAgentIds}',$2::jsonb,true),updated_at=$3 WHERE id=$1`,
        [conversationId, JSON.stringify(participantAgentIds), this.now()],
      );
    });
    return this.conversation(conversationId);
  }

  /** Closes one conversation at the Human's explicit request. Messages, routing
   * decisions, Campaigns, Tasks and Approvals are left unchanged for audit. */
  async closeConversation(conversationId: string) {
    const closed = await this.database.transaction(async transaction => {
      const row = (await transaction.query<{ status: string; campaignId: string | null; taskId: string | null }>(
        `SELECT status,campaign_id AS "campaignId",task_id AS "taskId" FROM conversations WHERE id=$1 FOR UPDATE`, [conversationId],
      )).rows[0];
      if (!row) return null;
      if (row.status !== "OPEN") return { changed: false, ...row };
      const now = this.now();
      await transaction.query(
        `UPDATE conversations SET status='CLOSED',
          metadata=metadata || jsonb_build_object('closedAt',$2::text,'closedBy','dashboard-owner','closedReason','OWNER_STARTED_NEW_CONVERSATION'),
          updated_at=$2::timestamptz WHERE id=$1`, [conversationId, now],
      );
      await new SqlActivityEventService(transaction).record(ActivityEventV1Schema.parse({
        schemaVersion: "1.0.0", id: this.generateId(), aggregateType: "conversation", aggregateId: conversationId,
        eventType: "CONVERSATION_CLOSED", actor: { type: "HUMAN", id: "dashboard-owner" },
        payload: { reason: "OWNER_STARTED_NEW_CONVERSATION", campaignId: row.campaignId, taskId: row.taskId },
        occurredAt: now,
      }));
      return { changed: true, ...row };
    });
    if (!closed) return null;
    return this.conversation(conversationId);
  }

  async latestConversation(conversationType: ConversationType, workspaceAgentId: string | null) {
    const result = await this.database.query<{ id: string }>(
      `SELECT id FROM conversations WHERE conversation_type=$1
        AND (($2::text IS NULL AND workspace_agent_id IS NULL) OR workspace_agent_id=$2)
        AND status='OPEN' ORDER BY updated_at DESC,id DESC LIMIT 1`, [conversationType, workspaceAgentId]);
    return result.rows[0] ? this.conversation(result.rows[0].id) : null;
  }

  async #ensureConversation(conversationId: string, input: z.output<typeof AskAiTeamInputSchema>, now: string) {
    const existing = await this.database.query<{ campaignId: string | null; conversationType: ConversationType; workspaceAgentId: string | null; metadata: unknown; status: string }>(
      `SELECT campaign_id AS "campaignId", conversation_type AS "conversationType",
        workspace_agent_id AS "workspaceAgentId",metadata,status FROM conversations WHERE id = $1`, [conversationId],
    );
    if (existing.rows[0]) {
      if(existing.rows[0].conversationType !== input.conversationType || existing.rows[0].workspaceAgentId !== (input.workspaceAgentId ?? null)) {
        throw new AiTeamInputError("CONVERSATION_WORKSPACE_BINDING_MISMATCH");
      }
      // A closed conversation is kept read-only for audit; new messages must
      // start a new conversation that does not inherit its Campaign or Task.
      if (existing.rows[0].status !== "OPEN") throw new AiTeamInputError("CONVERSATION_CLOSED");
      const { status: _status, ...row } = existing.rows[0];
      return row;
    }
    const created = ConversationV1Schema.parse({
      schemaVersion: "1.0.0", id: conversationId, campaignId: input.campaignId ?? null, taskId: null,
      conversationType: input.conversationType, workspaceAgentId: input.workspaceAgentId ?? null,
      title: input.conversationType === "AI_TEAM" ? "Ask Your AI Team" : "AI Employee Workspace",
      status: "OPEN", metadata: {
        source: "dashboard",
        uiLanguage: input.uiLanguage,
        participantAgentIds: input.workspaceAgentId ? [input.workspaceAgentId] : [],
      }, createdAt: now, updatedAt: now,
    });
    await new SqlConversationService(this.database).create(created);
    return { campaignId: created.campaignId, conversationType: created.conversationType, workspaceAgentId: created.workspaceAgentId, metadata: created.metadata };
  }

  async #route(intent: OrchestratorIntent, selectedAgent: string | null, campaignId: string | null, message: string, language: "zh" | "en"): Promise<DraftDecision> {
    // Status and explanation are read-only conversation, so a pending Approval
    // must not hide them. The Approval still wins before any execution path.
    if (intent === "SYSTEM_STATUS") return this.#statusDecision(campaignId, language);
    if (campaignId) {
      const state = await this.#workflowSnapshot(campaignId);
      if (state?.approvalStatus === "PENDING" || state?.taskStatus === "AWAITING_APPROVAL" || state?.stageStatus === "AWAITING_APPROVAL") {
        return this.#routeExistingCampaign(intent, selectedAgent, campaignId, language);
      }
    }
    if (selectedAgent === "sales-consultant" || intent === "SALES") {
      return { userIntent: "SALES", campaignId, resolvedAgent: "sales-consultant",
        routingReason: "Sales v0.3.1 is installed; production execution remains gated by Company Brain, provider, and channel requirements.",
        requiredInputs: ["active_company_brain", "provider_connection", "production_channel"],
        missingInputs: ["active_company_brain", "provider_connection", "production_channel"],
        workflowState: "SALES_WAITING_FOR_REQUIREMENTS", approvalState: "NOT_APPLICABLE",
        nextAction: "BLOCKED", blockedReason: language === "zh" ? "AI 销售顾问已安装，但尚未配置 Company Brain、Provider 与生产渠道。生产渠道连接前不会处理真实客户消息。" : "AI Sales Consultant is installed, but Company Brain, provider, and production channel requirements are not configured. Real customer messages remain blocked until a production channel is connected.", createdTaskId: null };
    }
    if (campaignId) return this.#routeExistingCampaign(intent, selectedAgent, campaignId, language);
    if (intent === "MARKETING_CAMPAIGN") {
      const brain = await this.database.query<{ id: string }>("SELECT id FROM company_brains LIMIT 1");
      if (!brain.rows[0]) return { userIntent: intent, campaignId: null, resolvedAgent: "marketing-manager",
        routingReason: "A new marketing request requires an active Company Brain reference.", requiredInputs: ["active_company_brain", "campaign_objective"], missingInputs: ["active_company_brain"],
        workflowState: "NOT_STARTED", approvalState: "NOT_CREATED", nextAction: "BLOCKED", blockedReason: "Active Company Brain is missing.", createdTaskId: null };
      const engine = new WorkflowEngineV1(this.database, { now: this.now, generateId: this.generateId });
      const campaign = await engine.createCampaign({ companyBrainId: brain.rows[0].id,
        name: message.length > 72 ? `${message.slice(0, 69)}...` : message, objective: message });
      const taskId = await engine.createMarketingTask(campaign.campaignId);
      await this.database.query("UPDATE campaigns SET metadata = metadata || $2::jsonb WHERE id = $1",
        [campaign.campaignId, JSON.stringify({ requestResolutionKey: requestResolutionKey(message),
          working_language:resolveWorkingLanguage({instruction:message,defaultLanguage:(await new DeploymentConfigurationService(this.database).get()).language.aiWorking,userRequest:message}).language })]);
      return { userIntent: intent, campaignId: campaign.campaignId, resolvedAgent: "marketing-manager",
        routingReason: "New campaign intent created one Campaign and its owned Marketing Task through the Workflow Engine.",
        requiredInputs: ["active_company_brain", "campaign_objective"], missingInputs: [], workflowState: "MARKETING_READY",
        approvalState: "NOT_CREATED", nextAction: "RUN_AGENT", blockedReason: null, createdTaskId: taskId };
    }
    if (intent === "CREATIVE_PRODUCTION" || intent === "ADS_SETUP") {
      const agent = intent === "CREATIVE_PRODUCTION" ? "brand-ambassador" : "ads-specialist";
      return { userIntent: intent, campaignId: null, resolvedAgent: agent,
        routingReason: "The requested specialist requires an existing Campaign with approved upstream work.",
        requiredInputs: ["campaign_id", intent === "CREATIVE_PRODUCTION" ? "approved_campaign_brief" : "approved_creative_package"],
        missingInputs: ["campaign_id"], workflowState: "NOT_RESOLVED", approvalState: "NOT_APPLICABLE",
        nextAction: "BLOCKED", blockedReason: language === "zh" ? "请先选择一个营销活动。" : "Please select a Campaign first.", createdTaskId: null };
    }
    return { userIntent: "AMBIGUOUS", campaignId: null, resolvedAgent: selectedAgent,
      routingReason: "The request does not contain enough information for a safe role and workflow decision.",
      requiredInputs: ["business_goal_or_requested_deliverable"], missingInputs: ["business_goal_or_requested_deliverable"],
      workflowState: "NOT_RESOLVED", approvalState: "NOT_APPLICABLE", nextAction: "ASK_CLARIFYING_QUESTION",
      blockedReason: null, createdTaskId: null };
  }

  async #routeExistingCampaign(intent: OrchestratorIntent, selectedAgent: string | null, campaignId: string, language: "zh" | "en"): Promise<DraftDecision> {
    const state = await this.#workflowSnapshot(campaignId);
    if (!state) return { userIntent: intent, campaignId, resolvedAgent: selectedAgent,
      routingReason: "The supplied Campaign could not be resolved.", requiredInputs: ["valid_campaign_id"], missingInputs: ["valid_campaign_id"],
      workflowState: "NOT_FOUND", approvalState: "NOT_APPLICABLE", nextAction: "BLOCKED", blockedReason: "Campaign not found.", createdTaskId: null };
    if (state.approvalStatus === "PENDING" || state.taskStatus === "AWAITING_APPROVAL" || state.stageStatus === "AWAITING_APPROVAL") return { userIntent: intent, campaignId, resolvedAgent: state.assignedAgentId,
      routingReason: "A pending Human Approval has priority; no duplicate Task, Approval, or Handoff was created.",
      requiredInputs: [], missingInputs: [], workflowState: `${state.stageKey}:${state.stageStatus}`,
      approvalState: "PENDING", nextAction: "REVIEW_APPROVAL", blockedReason: null, createdTaskId: state.taskId };
    if (state.campaignStatus !== "ACTIVE") return { userIntent: intent, campaignId, resolvedAgent: state.assignedAgentId,
      routingReason: "Existing Campaign state does not authorize execution.", requiredInputs: [], missingInputs: [],
      workflowState: state.campaignStatus, approvalState: state.approvalStatus, nextAction: "BLOCKED",
      blockedReason: ["CANCELLED", "COMPLETED"].includes(state.campaignStatus)
        ? conversationLockText("CAMPAIGN_CLOSED", language)
        : `Campaign is ${state.campaignStatus}.`, createdTaskId: state.taskId };
    // A rejected/cancelled current stage ends this Campaign line for every
    // employee. Explain it before any stage-ownership message; nothing changes.
    if (state.taskStatus === "CANCELLED" || state.stageStatus === "CANCELLED") return { userIntent: intent, campaignId, resolvedAgent: state.assignedAgentId,
      routingReason: "The current Workflow Task was cancelled; this conversation cannot continue it.", requiredInputs: ["new_conversation"], missingInputs: ["new_conversation"],
      workflowState: `${state.stageKey}:CANCELLED`, approvalState: state.approvalStatus,
      nextAction: "BLOCKED", blockedReason: conversationLockText("TASK_CANCELLED", language), createdTaskId: state.taskId };
    if (selectedAgent && selectedAgent !== state.assignedAgentId) return { userIntent: intent, campaignId, resolvedAgent: selectedAgent,
      routingReason: "The explicit employee selection was validated against the Campaign's real current Workflow stage.",
      requiredInputs: ["current_workflow_stage", "approved_upstream_output"], missingInputs: ["approved_upstream_output_or_stage_ownership"],
      workflowState: `${state.stageKey}:${state.stageStatus}`, approvalState: state.approvalStatus,
      nextAction: "BLOCKED", blockedReason: language === "zh" ? `当前阶段属于 ${state.assignedAgentId}，不能跳过。` : `The current stage belongs to ${state.assignedAgentId} and cannot be bypassed.`, createdTaskId: state.taskId };
    if (!state.taskId) return { userIntent: intent, campaignId, resolvedAgent: state.assignedAgentId,
      routingReason: "The current Workflow stage does not have its required owned Task.", requiredInputs: ["stage_task"], missingInputs: ["stage_task"],
      workflowState: `${state.stageKey}:${state.stageStatus}`, approvalState: state.approvalStatus,
      nextAction: "BLOCKED", blockedReason: "Current Workflow Task is missing.", createdTaskId: null };
    if (state.taskStatus === "BLOCKED") return { userIntent: intent, campaignId, resolvedAgent: state.assignedAgentId,
      routingReason: "The recoverable Task is blocked and requires an explicit retry action.", requiredInputs: ["retry_authorization"], missingInputs: ["retry_authorization"],
      workflowState: `${state.stageKey}:BLOCKED`, approvalState: "NOT_CREATED", nextAction: "RETRY_TASK",
      blockedReason: "The previous Agent Run failed safely.", createdTaskId: state.taskId };
    if (state.taskStatus !== "READY") return { userIntent: intent, campaignId, resolvedAgent: state.assignedAgentId,
      routingReason: "The current Task cannot be started again in its present state.", requiredInputs: [], missingInputs: [],
      workflowState: `${state.stageKey}:${state.taskStatus ?? state.stageStatus}`, approvalState: state.approvalStatus,
      nextAction: "BLOCKED", blockedReason: `Task is already ${state.taskStatus ?? state.stageStatus}.`, createdTaskId: state.taskId };
    const missingUpstream = await this.#missingApprovedUpstream(state);
    if (missingUpstream.length) return { userIntent: intent, campaignId, resolvedAgent: state.assignedAgentId,
      routingReason: "Specialist execution requires approved upstream output and its authorized Handoff.",
      requiredInputs: ["approved_upstream_outputs", "approved_handoff"], missingInputs: missingUpstream,
      workflowState: `${state.stageKey}:BLOCKED`, approvalState: "UPSTREAM_REQUIRED", nextAction: "BLOCKED",
      blockedReason: language === "zh" ? "上游内容尚未完成人工审批，不能进入下一阶段。" : "Upstream work requires Human Approval before the next stage.", createdTaskId: state.taskId };
    return { userIntent: intent, campaignId, resolvedAgent: state.assignedAgentId,
      routingReason: "The existing Campaign was routed from its real current Workflow stage and owned Task.",
      requiredInputs: ["approved_upstream_outputs"], missingInputs: [], workflowState: `${state.stageKey}:READY`,
      approvalState: "NOT_CREATED", nextAction: "RUN_AGENT", blockedReason: null, createdTaskId: state.taskId };
  }

  async #workflowSnapshot(campaignId: string): Promise<WorkflowSnapshot | null> {
    // A campaign-wide pending gate wins even if current_stage_id is stale, or
    // the current Task has an older output preceding the pending revision.
    const pending = await this.database.query<WorkflowSnapshot>(
      `SELECT c.id AS "campaignId", c.name AS "campaignName", c.status AS "campaignStatus",
        s.stage_key AS "stageKey", s.status AS "stageStatus", o.agent_id AS "assignedAgentId",
        t.id AS "taskId", t.status AS "taskStatus", a.id AS "approvalId", a.status AS "approvalStatus"
       FROM campaigns c JOIN approvals a ON a.campaign_id=c.id AND a.status='PENDING'
       JOIN agent_outputs o ON a.subject_type='AGENT_OUTPUT' AND o.id=a.subject_id AND o.campaign_id=c.id
       JOIN tasks t ON t.id=o.task_id AND t.campaign_id=c.id
       JOIN campaign_stages s ON s.id=t.campaign_stage_id
       WHERE c.id=$1 ORDER BY a.requested_at, a.id LIMIT 1`, [campaignId],
    );
    if (pending.rows[0]) return pending.rows[0];
    const result = await this.database.query<WorkflowSnapshot>(
      `SELECT c.id AS "campaignId", c.name AS "campaignName", c.status AS "campaignStatus",
        s.stage_key AS "stageKey", s.status AS "stageStatus", s.assigned_agent_id AS "assignedAgentId",
        t.id AS "taskId", t.status AS "taskStatus",
        NULL::uuid AS "approvalId", 'NOT_CREATED' AS "approvalStatus"
       FROM campaigns c JOIN campaign_stages s ON s.id = c.current_stage_id
       LEFT JOIN tasks t ON t.campaign_stage_id = s.id
       WHERE c.id = $1 LIMIT 1`, [campaignId],
    );
    return result.rows[0] ?? null;
  }

  async #statusDecision(campaignId: string | null, language: "zh" | "en"): Promise<DraftDecision> {
    if (campaignId) {
      const state = await this.#workflowSnapshot(campaignId);
      return { userIntent: "SYSTEM_STATUS", campaignId, resolvedAgent: state?.assignedAgentId ?? null,
        routingReason: "Read-only Campaign status query; no Campaign or Task was created.", requiredInputs: [], missingInputs: state ? [] : ["valid_campaign_id"],
        workflowState: state ? `${state.stageKey}:${state.taskStatus ?? state.stageStatus}` : "NOT_FOUND",
        approvalState: state?.approvalStatus ?? "NOT_APPLICABLE", nextAction: state ? "ANSWER_STATUS" : "BLOCKED",
        blockedReason: state ? null : (language === "zh" ? "找不到这个营销活动。" : "Campaign not found."), createdTaskId: state?.taskId ?? null };
    }
    return { userIntent: "SYSTEM_STATUS", campaignId: null, resolvedAgent: null,
      routingReason: "Read-only AI Team status query; no Campaign or Task was created.", requiredInputs: [], missingInputs: [],
      workflowState: "TEAM_4_OF_4_INSTALLED", approvalState: "READ_ONLY", nextAction: "ANSWER_STATUS", blockedReason: null, createdTaskId: null };
  }

  async #responseText(draft: DraftDecision, language: "zh" | "en", execution: OrchestratedAgentExecution | null): Promise<string> {
    const zh = language === "zh";
    if (draft.nextAction === "ADVISORY_CONTEXT_READY") {
      return zh
        ? "策略咨询资料已安全准备完成。当前尚未运行任何 AI 员工，也没有创建营销活动、任务或审批。"
        : "The read-only strategy context is ready. No AI employee has run, and no Campaign, Task, or Approval was created.";
    }
    if (draft.nextAction === "REVIEW_APPROVAL") {
      const pending = await this.#pendingApproval(draft.createdTaskId);
      const subject = pending?.outputType === "creative-package" ? "Creative Package"
        : pending?.outputType === "ads-setup-package" ? "Ads Setup Package" : "Campaign Brief";
      return zh
        ? `${subject} 正在等待你的审批。审批只会暂停真实执行；你仍可以继续提问、比较方案或要求修改。`
        : `${subject} is awaiting approval. Approval pauses execution only; you can keep discussing, comparing, or requesting revisions.`;
    }
    if (draft.nextAction === "ANSWER_STATUS") {
      if (draft.campaignId) return zh ? `当前营销活动状态：${draft.workflowState}；审批：${draft.approvalState}。` : `Current Campaign state: ${draft.workflowState}; approval: ${draft.approvalState}.`;
      const counts = await this.database.query<{ campaigns: number; tasks: number; approvals: number }>(
        `SELECT (SELECT count(*)::int FROM campaigns WHERE status='ACTIVE') AS campaigns,
          (SELECT count(*)::int FROM tasks WHERE status NOT IN ('COMPLETED','CANCELLED')) AS tasks,
          (SELECT count(*)::int FROM approvals WHERE status='PENDING') AS approvals`,
      );
      const row = counts.rows[0] ?? { campaigns: 0, tasks: 0, approvals: 0 };
      return zh ? `AI 团队 4/4 已安装；${row.campaigns} 个进行中活动、${row.tasks} 个开放任务、${row.approvals} 项待审批。销售顾问正在等待必要配置，尚未连接生产渠道。`
        : `AI Team is 4/4 installed: ${row.campaigns} active Campaigns, ${row.tasks} open Tasks, and ${row.approvals} pending Approvals. Sales Consultant is waiting for required configuration and has no production channel connection.`;
    }
    if (draft.nextAction === "ASK_CLARIFYING_QUESTION") return draft.workflowState === "MULTIPLE_MATCHES"
      ? (zh ? "有多个未完成活动符合这个请求，请先选择要继续的营销活动。" : "Several unfinished Campaigns match. Which Campaign should the team continue?")
      : draft.workflowState === "ADVISORY_CONTEXT_MISSING"
        ? (zh ? "开始策略咨询前，请先确认已有有效的 Company Brain 与系统设置。" : "Before strategy advisory can begin, confirm that Company Brain and system settings are available.")
      : (zh ? "你希望团队完成什么结果：营销活动简报、品牌创意，还是广告设置？" : "What outcome should the team produce: a Campaign Brief, brand creative, or Ads Setup?");
    if (draft.nextAction === "RUN_AGENT") return zh ? "任务已建立并准备交给对应 AI 员工运行。" : "The Task was created and is ready for its assigned AI employee.";
    if (draft.nextAction === "RETRY_TASK") return zh ? "本次运行已安全停止，任务可恢复。请明确确认重试。" : "This run stopped safely and the Task is recoverable. Please explicitly confirm retry.";
    return draft.blockedReason ?? (zh ? "请求已安全阻止。" : "The request was safely blocked.");
  }

  async #pendingApproval(taskId: string | null) {
    if (!taskId) return null;
    const result = await this.database.query<{ approvalId: string; outputType: string }>(
      `SELECT a.id AS "approvalId", o.output_type AS "outputType" FROM approvals a JOIN agent_outputs o ON o.id = a.subject_id
       WHERE a.subject_type='AGENT_OUTPUT' AND o.task_id=$1 AND a.status='PENDING'
       ORDER BY a.requested_at DESC LIMIT 1`, [taskId],
    );
    return result.rows[0] ?? null;
  }

  async #resolveEquivalentCampaigns(message: string) {
    const key = requestResolutionKey(message);
    if (!key) return [];
    const candidates = await this.database.query<{ id: string; objective: string; hasPendingApproval: boolean }>(
      `SELECT c.id, c.objective, EXISTS(SELECT 1 FROM approvals a WHERE a.campaign_id=c.id AND a.status='PENDING') AS "hasPendingApproval"
       FROM campaigns c WHERE c.status IN ('DRAFT','ACTIVE','PAUSED') AND COALESCE(c.metadata->>'cleanupArchived','false')<>'true'
         AND NOT EXISTS(SELECT 1 FROM campaign_stages s WHERE s.id=c.current_stage_id AND s.status='CANCELLED')
       ORDER BY c.created_at DESC, c.id`,
    );
    return candidates.rows.filter((candidate) => requestResolutionKey(candidate.objective) === key);
  }

  async #missingApprovedUpstream(state: WorkflowSnapshot): Promise<string[]> {
    const required = state.assignedAgentId === "brand-ambassador" ? ["campaign-brief"]
      : state.assignedAgentId === "ads-specialist" ? ["campaign-brief", "creative-package"] : [];
    const missing: string[] = [];
    for (const type of required) {
      const approved = await this.database.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM agent_outputs o JOIN approvals a
          ON a.subject_type='AGENT_OUTPUT' AND a.subject_id=o.id AND a.campaign_id=o.campaign_id AND a.status='APPROVED'
         WHERE o.campaign_id=$1 AND o.output_type=$2`, [state.campaignId, type],
      );
      if (!approved.rows[0]?.count) missing.push(`approved_${type.replaceAll("-", "_")}`);
    }
    if (required.length) {
      const handoff = await this.database.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM handoffs h JOIN approvals a ON a.id=h.approval_id AND a.status='APPROVED'
         WHERE h.campaign_id=$1 AND h.to_agent_id=$2 AND h.status IN ('ACCEPTED','COMPLETED') AND a.campaign_id=h.campaign_id`,
        [state.campaignId, state.assignedAgentId],
      );
      if (!handoff.rows[0]?.count) missing.push("approved_handoff");
    }
    return missing;
  }

  async #existingResult(prior: RoutingDecisionV1): Promise<AskAiTeamResult> {
    const response = await this.database.query<{ content: string }>("SELECT content FROM messages WHERE id=$1", [prior.responseMessageId]);
    const advisorySessionId=typeof prior.metadata.advisorySessionId==="string"?prior.metadata.advisorySessionId:null;
    const advisoryStatus=advisorySessionId?(await this.database.query<{status:AskAiTeamResult["advisoryStatus"]}>("SELECT status FROM owner_strategy_sessions WHERE session_id=$1",[advisorySessionId])).rows[0]?.status??null:null;
    const interactionMode = typeof prior.metadata.interactionMode === "string" ? prior.metadata.interactionMode as InteractionMode : "DISCUSSION";
    return { conversationId: prior.conversationId, requestMessageId: prior.requestMessageId,
      responseMessageId: prior.responseMessageId ?? prior.requestMessageId,
      response: response.rows[0]?.content ?? "Request already processed.", decision: prior, execution: null,
      advisorySessionId,advisoryStatus,interactionMode,duplicate: true };
  }
}
