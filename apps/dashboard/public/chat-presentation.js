import { outputDisplayName } from "./output-display.js";
import {providerFailureText} from './provider-diagnostics.js';
export function chatInputError(message, language) {
  return typeof message === "string" && message.trim() ? "" : language === "en"
    ? "Tell your AI Team what you need help with."
    : "请输入你希望 AI 团队协助的内容。";
}

export function chatVisibleContent(item, language, t = null) {
  if (item.senderType === "HUMAN") return item.content;
  if(item.metadata?.providerFailureCode)return `${language==='en'?'Execution stopped':'执行已停止'} · ${item.metadata.providerFailureCode}\n${providerFailureText(item.metadata.providerFailureCode,language)}\n${language==='en'?'Requested model':'实际请求模型'}: ${item.metadata.model??(language==='en'?'NOT VERIFIED':'未验证')}`;
  if(item.metadata?.missingInputTaskId||String(item.content).includes("BLOCKED_MISSING_INPUT"))return language==="en"?"Additional information required. Your AI employee is waiting for your input.":"需要补充资料。AI 员工正在等待你补充资料。";
  if (item.metadata?.approvalId || item.metadata?.nextAction === "REVIEW_APPROVAL") {
    const type = item.metadata?.approvalOutputType;
    const subject = t ? outputDisplayName(type || "campaign-brief", t) : type === "creative-package" ? "Creative Package"
      : type === "ads-setup-package" ? "Ads Setup Package" : "Campaign Brief";
    const status = item.metadata?.approvalStatus || "PENDING";
    if (status === "APPROVED") return language === "en"
      ? `${subject} was approved. The exact approved version can proceed through its execution boundary.`
      : `${subject} 已批准；只有这个 exact version 可以进入执行边界。`;
    if (status === "REQUEST_REVISION") return language === "en"
      ? `${subject} has a revision request. Its previous version remains in history while the revised draft is prepared.`
      : `${subject} 已要求修改；旧版本会保留，新版本准备后必须重新审批。`;
    if (status === "REJECTED") return language === "en" ? `${subject} was rejected and cannot execute.` : `${subject} 已拒绝，不能执行。`;
    return language === "en" ? `${subject} is awaiting approval. Execution is paused, but you can keep discussing or request revisions.`
      : `${subject} 正在等待审批。真实执行已暂停，但你仍可以继续讨论或要求修改。`;
  }
  // Older persisted replies may contain technical IDs. Keep originals in DB;
  // hide them only in the ordinary-user presentation layer.
  return String(item.content).replace(/\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi, "…");
}
