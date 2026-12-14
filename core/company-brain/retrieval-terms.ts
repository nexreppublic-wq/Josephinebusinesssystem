/** Bounded deterministic bilingual retrieval terms; never generates facts. */
// Generic quantity questions for any business (places, seats, tables, stock, people, limited items, sizes).
export const QUANTITY_QUESTION=/数量|名额|位子|座位|席位|库存|存货|人数|限量|限额|上限|最多|容量|容纳|规格|尺寸|几个人|几位|几份|几件|多少人|多少份|多少个|多少件|capacity|stock|inventory|quantity|limit|maximum|\bmax\b|how\s+many|\b(?:seats?|slots?|spots?|sizes?|specs?|specifications?)\b/i;
// Questions that need a live status (still available now, how many are left). A fixed limit is not a live status.
export const LIVE_AVAILABILITY_QUESTION=/还有(?:没有)?.{0,8}(?:位|名额|座|席|空|货|库存|房|票|桌|份|号)|还剩|剩(?:下|余)?(?:几|多少)|余(?:位|量|额)|有没有.{0,6}(?:位|名额|座|空|货|库存|房|票|桌)|有(?:没有)?库存|库存(?:还有|多少|够)|(?:有|没)货|卖完|售罄|满了|满员|客满|(?:现在|目前|今天|今晚|明天|这周|本周).{0,10}(?:还有|有没有|可以订|能订|有位|有空)|\bstill\s+(?:available|in\s+stock|open)|\b(?:any|are\s+there)\b.{0,24}\b(?:left|available|remaining)\b|\bhow\s+many\b.{0,24}\b(?:left|remaining|available)\b|\b(?:in|out\s+of)\s+stock\b|\bsold\s+out\b|\bfully\s+booked\b/i;
// Generic date and schedule questions for any business (when it starts, which day, the timetable). A schedule
// is a fixed fact, not a live status: these words never set liveAvailabilityQuestion.
export const TIME_QUESTION=/什么时候|何时|几时|几号|哪天|哪一天|日期|开始|开课|开班|开学|上课|班期|档期|时段|排期|\bwhen\b|\bdates?\b|\bstart(?:s|ing)?\b|\bschedul|\btimetable/i;
const QUANTITY_TERMS=['capacity','limit','stock','inventory','quantity','variants','上限','限量','名额','库存','人数','数量','容量','最多','规格'] as const;
export function relevantFactTerms(question:string){
  const text=(question.slice(0,512)+' '+question.slice(-512)).toLowerCase(),terms=new Set(text.match(/[a-z]{3,}/g)??[]);
  for(const run of text.match(/[\p{Script=Han}]{2,}/gu)??[])for(let i=0;i<run.length-1&&terms.size<60;i++)terms.add(run.slice(i,i+2));
  const aliases:readonly [RegExp,readonly string[]][]=[[/价格|价钱|多少钱|售价|收费|费用|price|pricing|cost|how\s+much/i,['pricing','price','currency']],[/产品|商品|服务|课程|product|service|workshop|training/i,['products','product','service']],[/营业|时间|hours|open/i,['operations','hours','availability']],[/客户|受众|customer|audience/i,['audience','customer','target']],[/广告|预算|ads|budget/i,['ads','budget']],
    [QUANTITY_QUESTION,QUANTITY_TERMS],[LIVE_AVAILABILITY_QUESTION,QUANTITY_TERMS],[TIME_QUESTION,['operations','hours','availability']]];
  for(const [pattern,words] of aliases)if(pattern.test(text))for(const word of words)terms.add(word);
  return [...terms].slice(0,80);
}
