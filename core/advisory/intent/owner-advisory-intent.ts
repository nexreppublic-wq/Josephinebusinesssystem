import { affirmativeActionText } from "../../collaboration/affirmative-action-text.js";

export type OwnerAdvisoryIntentResolution =
  | "OWNER_ADVISORY_QUERY"
  | "WORKFLOW_ACTION"
  | "UNRESOLVED";

const explicitWorkflowAction =
  /(?:创建|建立|开始|启动|执行|发布|上线|立即(?:做|制作|投放)|帮我(?:创建|建立|开始|执行|发布|投放)|我要(?:创建|建立|开始|执行|投放|推广|推出)|(?:准备|生成|制作).{0,16}(?:正式|内部).{0,8}(?:营销方案|campaign brief|草案))|\b(?:create|start|launch|publish|execute|run|set\s*up|go\s+live)\b/i;

const advisoryLanguage =
  /(?:应该|如何|怎样|怎么|建议|规划|策略|分析|诊断|有什么问题|给我意见|怎么看|what\s+should|how\s+should|recommend|recommendation|advise|advice|plan|planning|strategy|analyse|analyze|diagnose|review)/i;

const businessStrategySubject =
  /(?:推广|营销|广告|投放|内容|素材|品牌|表现|成效|销售|业务|客户|business|marketing|ads?\b|advertis|content|brand|performance|campaign|promotion|sales|customer)/i;

/**
 * This resolver only separates read-only Owner advisory intent from explicit
 * mutation intent. It does not select an employee or execute any workflow.
 * Uncertain input remains non-mutating and is clarified by the Orchestrator.
 */
export function resolveOwnerAdvisoryIntent(message: string): OwnerAdvisoryIntentResolution {
  const normalized = message.trim();
  if (!normalized) return "UNRESOLVED";
  if (explicitWorkflowAction.test(affirmativeActionText(normalized))) return "WORKFLOW_ACTION";
  if (advisoryLanguage.test(normalized) && businessStrategySubject.test(normalized)) {
    return "OWNER_ADVISORY_QUERY";
  }
  return "UNRESOLVED";
}

export function requestedMetaPreset(message: string): 7 | 14 | 30 | null {
  const match = /(?:最近|近|过去|last|past)\s*(7|14|30)\s*(?:天|日|days?)/i.exec(message);
  if (!match) return null;
  const value = Number(match[1]);
  return value === 7 || value === 14 || value === 30 ? value : null;
}

export function isMetaRelevantAdvisory(message: string): boolean {
  return /(?:广告|投放|广告表现|成效|meta|ads?\b|advertis|performance|campaign|cpl|lead)/i.test(
    message,
  );
}
