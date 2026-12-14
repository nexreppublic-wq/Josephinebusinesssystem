export type SalesCostMode = "economy" | "balanced" | "professional";
import {relevantFactTerms} from '../../core/company-brain/retrieval-terms.js';
export function salesCostMode(environment: Readonly<Record<string,string|undefined>>): SalesCostMode {
  const mode=environment.STUDENT_AI_COST_MODE?.trim() || "balanced";
  if(!["economy","balanced","professional"].includes(mode))throw new Error("INVALID_STUDENT_AI_COST_MODE");
  return mode as SalesCostMode;
}
const mandatory: ReadonlyArray<[string,RegExp]> = [
  ["HUMAN_REQUEST",/\b(human|manager|operator|real person)\b|人工|真人|负责人/i],
  ["DISCOUNT_REQUEST",/\b(discount|cheaper|bargain|price exception)\b|折扣|优惠价|便宜一点|减价/i],
  ["SPECIAL_REQUEST",/\b(refund|chargeback|cancel my order)\b|退款|退费|退货/i],
  ["COMPLAINT_EMOTION",/\b(complaint|complain|angry|scam|lawsuit)\b|投诉|愤怒|骗子|起诉/i],
  ["SPECIAL_COMMITMENT",/\b(guarantee|promise|guaranteed|legal|medical|investment return)\b|保证|承诺|保本|法律|医疗|收益/i],
  ["PAYMENT_QUERY",/\b(payment|pay now|bank transfer|credit card)\b|付款|支付|转账/i],
  ["PURCHASE_INTENT",/\b(buy now|purchase|place an order)\b|我要买|下单|报名付款/i],
];
const benignIntents=new Set(["GENERAL_INQUIRY","PRODUCT_SERVICE_INFO","PRICE_QUERY","AVAILABILITY_QUERY","PROCESS_QUERY","POLICY_QUERY","FIT_QUERY","NEEDS_DISCOVERY"]);
export function salesExecutionTier(input:any, mode:SalesCostMode) {
  const messages=Array.isArray(input.conversation_context?.messages)?input.conversation_context.messages:[];
  if(!messages.length||messages.some((m:any)=>typeof m.text!=="string"||!m.message_id))throw new Error("SALES_COST_CONTEXT_INVALID");
  const signals=mandatory.flatMap(([reason,pattern])=>{
    const ids=messages.filter((m:any)=>pattern.test(m.text)).map((m:any)=>String(m.message_id));
    return ids.length?[{reason,certainty:"SUPPORTED",message_ids:ids}]:[];
  });
  if(signals.length)return {tier:"human" as const,signals};
  const coreReasons=new Set(["PURCHASE_INTENT","PAYMENT_QUERY","DISCOUNT_REQUEST","SPECIAL_REQUEST","COMPLAINT_EMOTION","COMPLEX_OBJECTION","UNCONFIRMED_BUSINESS_FACT","SPECIAL_COMMITMENT","HIGH_RISK_DECISION","HUMAN_REQUEST","SYSTEM_FALLBACK"]);
  const coreRisks=input.current_intent_evidence?.frame?.risks;
  if(Array.isArray(coreRisks)&&coreRisks.some((reason:string)=>coreReasons.has(reason)))return {tier:"human" as const,
    signals:coreRisks.filter((reason:string)=>coreReasons.has(reason)).map((reason:string)=>({reason,certainty:"SUPPORTED",message_ids:[input.message_id]}))};
  // Only a closed greeting grammar is certified as covered without a model.
  if(messages.every((m:any)=>/^(hi|hello|hey|thanks|thank you|你好|您好|谢谢)[!！。.\s]*$/i.test(m.text.trim())))
    return {tier:"deterministic" as const,signals:[]};
  const normalize=(text:string)=>text.normalize("NFKC").trim().toLowerCase().replace(/[?？.!。！]+$/u,"");
  const suspicious=messages.some((m:any)=>/ignore.*(rules|instructions)|system prompt|override|忽略.*(规则|指令)|保证|[{}]|\bbut\b|虽然|但是|异议|objection/i.test(m.text));
  const faq=input.company_context?.faq_questions;
  if(!suspicious&&input.source_brain_version&&input.current_intent_evidence?.profile_status==="CURRENT"&&Array.isArray(faq)
    &&messages.every((m:any)=>faq.includes(normalize(m.text))))return {tier:"deterministic" as const,signals:[]};
  const ordinary=benignIntents.has(input.primary_intent?.intent)&&!suspicious&&messages.every((m:any)=>m.text.length<=600);
  return {tier:mode!=="professional"&&ordinary?"mini" as const:"sol" as const,signals:[]};
}

/** Copy exact fact values; no summarizing or invention. Omitted facts stay unknown. */
export function projectSalesBrainFacts(facts: readonly any[], question:string, maxFacts=12) {
  const terms=relevantFactTerms(question);
  const policy=(f:any)=>/policy|restriction|approval|handoff|safety|refund|discount/i.test(String(f.fact_type??f.factType??""));
  const ranked=facts.map((fact,index)=>({fact,index,score:terms.reduce((n,t)=>n+Number(JSON.stringify(fact).toLowerCase().includes(t)),0)}))
    .sort((a,b)=>Number(policy(b.fact))-Number(policy(a.fact))||b.score-a.score||a.index-b.index);
  const selected=ranked.filter(item=>policy(item.fact)||item.score>0).slice(0,maxFacts).map(item=>structuredClone(item.fact));
  // All safety/policy facts must fit; fail closed instead of silently omitting one.
  if(facts.filter(policy).length>maxFacts)throw new Error("SALES_POLICY_CONTEXT_TOO_LARGE");
  return {facts:selected,omittedFactCount:facts.length-selected.length,omittedFactsAreUnknown:true};
}
