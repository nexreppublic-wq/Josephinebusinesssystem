/** Conservative equivalence: normalize wording, not business targets, dates, or negation. */
export function requestResolutionKey(message: string): string {
  return message.normalize("NFKC").toLowerCase()
    .replace(/(?:ai\s*)?(?:marketing manager|brand ambassador|ads specialist|sales consultant|营销经理|品牌大使|广告投手|销售顾问)/g, "")
    .replace(/(?:please|could you|can you|i want to|i would like to|帮我|麻烦|请|我要|我想要|我想)/g, "")
    .replace(/(?:宣传|促销|推广)/g, "推广")
    .replace(/下月/g, "下个月")
    .replace(/next month(?:['’]s)?/g, "nextmonth")
    .replace(/(?:promotion|promoting|promote)/g, "promote")
    .replace(/programmes?\b|programs?\b/g, "programme")
    .replace(/\b(?:the|a|an|for|of|to)\b/g, "")
    .replace(/[\p{P}\p{Z}\s@]/gu, "")
    .trim();
}
