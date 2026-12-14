export const INTERACTION_MODES = [
  "DISCUSSION", "CLARIFICATION", "RECOMMENDATION", "DRAFT", "REVISION",
  "PENDING_APPROVAL", "APPROVED", "EXECUTION", "REVIEW",
] as const;

export type InteractionMode = typeof INTERACTION_MODES[number];

const DRAFT_PATTERN = /(?:准备|整理|生成|建立|制作).{0,12}(?:正式|完整).{0,8}(?:方案|计划|草稿|brief)|(?:准备|创建|建立|生成|制作|执行|建(?!议)).{0,18}(?:内部)?(?:营销方案|campaign brief|campaign|营销活动|任务).{0,12}(?:草案)?|(?:prepare|create|generate|execute).{0,20}(?:formal|final|internal).{0,10}(?:plan|proposal|draft|brief|campaign)/i;
const EXPLICIT_AUTHORIZED_DRAFT_PATTERN = /(?:明确授权|确认授权|正式授权|批准).{0,32}(?:创建|建立|准备|生成|制作|执行).{0,36}(?:内部)?(?:营销方案|campaign brief|campaign|营销活动|任务|草案)|(?:explicitly authorize|approve).{0,36}(?:create|prepare|generate|execute).{0,36}(?:internal )?(?:marketing plan|campaign brief|campaign|task|draft)/i;
const EXPLICIT_FORMAL_WORKFLOW_PATTERN = /(?:继续|生成|准备|制作).{0,16}(?:创意方案|广告设置|营销方案|campaign brief)|(?:please\s+)?(?:continue|generate|create|prepare).{0,24}(?:creative package|ads setup|campaign brief)|(?:按照这个方向|按这个方向).{0,12}(?:做|准备|生成)|(?:可以|确认).{0,8}(?:下一步|准备审批)/i;
const REVISION_PATTERN = /(?:改成|预算改|修改|调整|换成|缩小|扩大|提前|延后|重新给|不要这么|太硬|再给)|(?:revise|change|adjust|replace|narrow|broaden|rewrite|move the date)/i;
// "不要修改 / 别改 / do not change" negates the change itself ("不要这么硬", "不要太长" are change requests).
const NEGATED_REVISION_PATTERN = /(?:(?<!要)不要|不用|不必|无需|无须|请勿|勿|暂不|先别|(?<![分区特级类告差识辨鉴性个])别)\s*(?:再|先)?\s*(?:修改|调整|改动|更改|改成|改|换成)|\b(?:do\s+not|don't|dont|never|no\s+need\s+to)\s+(?:revise|change|adjust|edit|modify|rewrite)\b/i;
const RECOMMENDATION_PATTERN = /(?:你觉得|你建议|建议多少|哪一个更好|怎么比较|为什么|其他方案|两个方案|分析一下|报名.{0,20}预算|预算.{0,12}(?:RM|MYR|\d))|(?:what do you think|recommend|suggest|compare|alternative|why|how much|registration.{0,20}budget|budget.{0,12}(?:RM|MYR|\d))/i;
const DISCUSSION_PATTERN = /(?:讨论|聊聊|解释|怎么看|一起想|先看看)|(?:discuss|talk through|explain|think through|brainstorm)/i;
const PREFERENCE_PATTERN = /(?:以后|今后|每次|都喜欢|工作偏好|记住以后)|(?:from now on|in future|every time|working preference|remember that)/i;
const EXECUTION_PATTERN = /(?:^继续$|继续处理|完成当前|立即|直接投放|现在执行|开始投放|发布|activate|publish|execute now|send now|launch now|^continue(?: current)?$)/i;
const REVIEW_PATTERN = /(?:系统|团队|任务|活动).*(?:状态|进度|情况)|(?:status|progress|what.*pending|team.*doing)/i;

export function isWorkingPreferenceCandidate(message: string): boolean {
  return PREFERENCE_PATTERN.test(message);
}

export function resolveInteractionMode(message: string, options: { hasPendingApproval?: boolean } = {}): InteractionMode {
  const text = message.trim();
  const actionText = affirmativeActionText(text);
  // A change request while an approval is pending revises that draft first and
  // never creates new work (v2.3.3 A1, order as FIX6). A negated change
  // ("不要修改…", "do not change…") keeps the order below.
  if (options.hasPendingApproval && REVISION_PATTERN.test(text) && !NEGATED_REVISION_PATTERN.test(text)) return "REVISION";
  // "Test question / discussion only / do not create any Task" stays read-only
  // conversation; no later pattern may turn it into a Draft or Revision.
  if (explicitNoActionRequest(text)) return "DISCUSSION";
  if (options.hasPendingApproval && REVISION_PATTERN.test(text)) return "REVISION";
  if (REVIEW_PATTERN.test(text)) return "REVIEW";
  // A pure information question about work ("请问创建营销活动需要什么资料？",
  // "How do I create a campaign brief?") never enters the Draft or Execution
  // routes; any explicit instruction in the message keeps them. Only a question
  // that would have entered those routes is moved to discussion; every other
  // question keeps its existing route.
  const questionOnly = workInformationQuestionOnly(text);
  const workRoute = EXECUTION_PATTERN.test(actionText) ? "EXECUTION"
    : EXPLICIT_AUTHORIZED_DRAFT_PATTERN.test(actionText) || DRAFT_PATTERN.test(actionText) || EXPLICIT_FORMAL_WORKFLOW_PATTERN.test(actionText) ? "DRAFT"
    : null;
  if (workRoute && !questionOnly) return workRoute;
  if (RECOMMENDATION_PATTERN.test(text)) return "RECOMMENDATION";
  if (DISCUSSION_PATTERN.test(text)) return "DISCUSSION";
  if (isWorkingPreferenceCandidate(text)) return "CLARIFICATION";
  if (workRoute) return "DISCUSSION";

  // Early-stage intent is intentionally conversational. A concrete event/ad wish
  // is not authorization to manufacture a Campaign or Approval.
  if (/(?:我想|想要|考虑|计划).{0,18}(?:开广告|投广告|做广告|推广)|(?:thinking|want|plan).{0,22}(?:run ads|advertise)/i.test(text)) {
    return "CLARIFICATION";
  }

  // Existing explicit work commands remain backwards compatible and can enter
  // DRAFT. Approval still gates every execution boundary.
  if (/(?:我要推广|(?:请|让).*(?:制作|完成|建立|跟进)|帮我.*(?:制作|建立|宣传|推广)|create a campaign|prepare a campaign brief)/i.test(actionText)) return questionOnly ? "DISCUSSION" : "DRAFT";
  return options.hasPendingApproval ? "DISCUSSION" : "CLARIFICATION";
}

export function interactionClarifyingQuestion(message: string, language: "zh" | "en"): string {
  const isAds = /广告|投放|ads?\b|campaign/i.test(message);
  if (language === "en") return isAds
    ? "Before I prepare a formal plan, which result matters most for this campaign: registrations, WhatsApp enquiries, or awareness?"
    : "What outcome should the team help you clarify before a formal draft is prepared?";
  return isAds
    ? "在我整理正式方案前，这次最重要的结果是报名、WhatsApp 咨询，还是曝光？"
    : "在准备正式方案前，你希望团队先一起确认什么目标或限制？";
}
import { affirmativeActionText, explicitNoActionRequest, workInformationQuestionOnly } from "./affirmative-action-text.js";

