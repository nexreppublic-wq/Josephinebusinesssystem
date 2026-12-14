import type {PortableCompanyBrainProjectionRole} from './projection/portable-company-brain-role-projection.service.js';
import {affirmativeActionText} from '../collaboration/affirmative-action-text.js';
import {LIVE_AVAILABILITY_QUESTION,QUANTITY_QUESTION,TIME_QUESTION} from './retrieval-terms.js';

/** Retrieval intent is a deterministic scope hint, never permission or facts.
 * Ambiguous follow-ups fail toward company scope; omitted facts remain unknown. */
export function discussionBrainDemand(message:string){
  const text=message.trim();
  const actionText=affirmativeActionText(text);
  const company=/我们|我司|本公司|咱们|本店|本品牌|我的(?:公司|品牌|客户|产品)|公司资料|企业资料|company\s*brain|\b(?:our|my)\s+(?:company|business|brand|product|service|price|customer|policy|refund|discount|payment|offer|permission|budget)|\b(?:company|customer|client|CRM)\b/i.test(text);
  // Explicit translation payload is supplied text, not a request to look up
  // company facts. "Translate and use our price" remains company-scoped.
  const suppliedTranslation=/^(?:(?:请|帮我|请帮我|麻烦)\s*)?(?:翻译|翻譯)\s*[:：]|^(?:please\s+)?translate\s*[:：]/i.test(text);
  const general=suppliedTranslation||!company&&(
    /^(?:hi|hello|hey|thanks|thank you|good morning|good evening|你好|嗨|早上好|谢谢|再见)[!！,.，。\s]*$/i.test(text)||
    /^(?:(?:请|帮我|请帮我|麻烦|please)\s*)?(?:翻译|翻譯|translate|translation\b)/i.test(text)||
    // "What is the maximum…/Are there any … left/What is the schedule" asks about this business, not a definition.
    /^(?:请)?(?:解释|科普|什么是|explain\b|what (?:is|are)\b|define\b)/i.test(text)&&!QUANTITY_QUESTION.test(text)&&!LIVE_AVAILABILITY_QUESTION.test(text)&&!TIME_QUESTION.test(text)||
    /^(?:请)?(?:计算|calculate\b|solve\b)/i.test(text)||
    /以后.*(?:简短|简洁|建议|语气|回复)|from now on.*(?:concise|brief|suggestion|tone)/i.test(text)
  );
  const sensitive=/折扣|退款|承诺|保证|权限|审批|批准|发布|发送|预算|discount|refund|promise|guarantee|permission|approv|publish|send\b|budget/i.test(actionText);
  const approvalAction=/(?:给|提供|批准).{0,16}(?:折扣|退款|权限)|发送|发布|对外发送|立即退款|执行退款|(?:调整|修改|增加|减少).{0,8}预算|give.{0,20}discount|issue.{0,20}refund|grant.{0,20}permission|approve|publish|send.{0,20}(?:customer|client|message|email)|(?:change|increase|decrease|set).{0,20}budget|promise.{0,20}(?:client|customer|that)|guarantee.{0,20}(?:client|customer|that)/i.test(actionText);
  const rules:readonly [RegExp,readonly string[]][]=[
    [/价|多少钱|售价|收费|费用|优惠|付款|price|pricing|cost|how\s+much|payment|refund|discount/i,['pricing','products']],
    [/产品|服务|课程|商品|product|service|offer|course/i,['products','faq']],
    // Generic prerequisites and suitability, for any business (no product or course names).
    [/(?:需要|是否|要不要|有没有).{0,12}(?:基础|经验|准备|条件|资格)|零基础|新手|适合|prerequisite|preparation|prepare|requirement|experience|beginner|suitable/i,['products','faq']],
    [/品牌|配色|文案|创意|脚本|brand|colou?r|copy|creative|script/i,['brand','positioning','emp_brand']],
    [/营销|推广|策略|marketing|strategy/i,['marketing','customers','needs','emp_marketing']],
    [/广告|预算|投放|转化|ads?\b|advertis|budget|CPL|CTR|ROAS/i,['ads','marketing','emp_ads']],
    [/客户|销售|跟进|异议|customer|client|sales|follow.?up|objection/i,['sales','customers','faq','emp_sales']],
    [/营业|时间|配送|交付|hours|availability|deliver/i,['operations','journey','products']],
    [QUANTITY_QUESTION,['operations','products']],
    [LIVE_AVAILABILITY_QUESTION,['operations','products']],
    [TIME_QUESTION,['operations','journey','products']],
    [/承诺|保证|证明|promise|guarantee|claim|evidence/i,['claims']],
  ];
  const modules=new Set<string>(general?[]:['foundation','permissions']);
  if(!general)for(const [pattern,ids] of rules)if(pattern.test(text))for(const id of ids)modules.add(id);
  return {scope:general?'GENERAL' as const:'COMPANY' as const,modules:[...modules].sort(),requiresHumanApproval:!general&&sensitive&&approvalAction,
    needsWorkflow:!general&&/工作流|任务进度|workflow|task status|active tasks/i.test(text),
    needsConnectedData:!general&&/实际|数据|表现|花费|performance|metrics|spend|statistics|snapshot/i.test(text),
    priceQuestion:!general&&/价格|价钱|多少钱|售价|\bprice\b|pricing|how much/i.test(text),
    liveAvailabilityQuestion:!general&&LIVE_AVAILABILITY_QUESTION.test(text)};
}
export type DiscussionBrainDemand=ReturnType<typeof discussionBrainDemand>;
export const discussionRole:Readonly<Record<string,PortableCompanyBrainProjectionRole>>={
  'marketing-manager':'marketing','brand-ambassador':'brand','ads-specialist':'ads','sales-consultant':'sales',
};
