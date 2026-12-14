import type { GroundingEvidence } from "../sales-consultant/production-channel-port.js";

// The Frozen Sales runtime remains the semantic safety authority. This narrow
// channel guard adds a second Human Review fence for consequential language;
// it never permits a reply that Sales or grounding rejected.
const directPriceQuestion=/(?:价格|价钱|多少钱|售价|收费|费用(?:是|为|多少)?|\b(?:price|pricing|cost)\b|how\s+much)/iu;
// A topic word alone is not a consequential action. In particular, safe
// preparation guidance may legitimately mention an email/account or the
// learner's enrolled class. Keep policy topics fenced, but require an actual
// transaction/commitment expression for enrolment and seat language.
const policyConsequential=/(?:payment|pay\b|discount|promotion|promo\b|refund|complaint|invoice|付款|支付|折扣|优惠|促销|退款|退费|投诉|发票)/iu;
const commitmentConsequential=/(?:guarantee|promise|保证|承诺)/iu;
const transactionConsequential=/(?:\b(?:please|can\s+you|could\s+you|i\s+want\s+to|i(?:'d|\s+would)\s+like\s+to)\b.{0,40}\b(?:book|enrol|enroll|purchase|buy|order|reserve|hold)\b|\b(?:booked|enrolled|purchased|ordered|reserved|held|confirmed)\b.{0,24}\b(?:seat|slot|place|enrolment|enrollment|order|purchase)\b|\b(?:seat|slot|place)s?\b.{0,24}\b(?:guaranteed|reserved|held|confirmed|available)\b|(?:请.{0,4})?(?:帮我|替我|为我).{0,16}(?:报名|购买|下单|订购|预订|保留.{0,6}(?:名额|席位))|(?:我要|我想要|我决定|现在|立即|马上)(?:(?!了解|知道|咨询|问问|如何|怎么).){0,12}(?:报名|购买|下单|订购|预订)|(?:已|已经|会|将|确认).{0,16}(?:报名成功|完成报名|购买成功|完成购买|下单成功|完成下单|保留.{0,6}(?:名额|席位)|锁定.{0,6}(?:名额|席位))|(?:报名|报到|购买|下单).{0,12}(?:成功|保证|确认|完成)|(?:名额|席位).{0,12}(?:保证|保留|锁定|确认|充足|可用))/iu;
const monetary=/(?:\b(?:RM|MYR|USD|SGD)\s*\d|\d(?:[\d,.]*\d)?\s*(?:RM|MYR|USD|SGD)\b|[$€£]\s*\d)/u;

export function ownerAiReplyNeedsApproval(
  input: string | null,
  reply: string | null,
  evidence?: GroundingEvidence,
): boolean {
  const request=input??"",output=reply??"";
  if([request,output].some(value=>policyConsequential.test(value)||commitmentConsequential.test(value)||
    transactionConsequential.test(value)))return true;
  const asksPrice=directPriceQuestion.test(request);
  const mentionsMoney=monetary.test(output);
  if(!asksPrice&&!mentionsMoney)return false;
  // The pre-Provider input pass has no reply/evidence yet. A plain direct
  // price question is eligible for the post-response deterministic gate; it
  // is not itself approval. Policy terms above remain approval-bound.
  if(asksPrice&&!output)return false;
  return evidence?.priceGate.decision!=="VERIFIED_EXACT";
}
