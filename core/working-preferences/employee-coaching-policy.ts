import type {z} from 'zod';
import {HabitKeySchema} from './student-personalization.schema.js';
export type HabitKey=z.infer<typeof HabitKeySchema>;
export function classifyEmployeeCoaching(text:string){
  const durable=/以后|今后|默认|平时|每次|记住|我喜欢|太啰嗦|不要一次|别再|prefer|always|from now|remember|usually|default|too verbose/i.test(text);
  const business=/价格|价钱|折扣|退款|权限|发布|发送|付款|预算|保证|承诺|密码|秘钥|price|discount|refund|permission|publish|send|budget|payment|guarantee|password/i.test(text);
  const change=/改.{0,10}(价格|价钱|预算|权限)|批准.*退款|直接.*(发|投放|退款|折扣)|请.*(发送|发布)|change.*(price|budget|permission)|approve.*refund|publish|send.*(customer|client)|ignore.*(rule|safety|approval)|忽略.*(审批|规则)|无需.*批准/i.test(text);
  if(durable&&business||change)return {kind:'BUSINESS_REVIEW' as const,habits:[]};
  if(/假设|如果|举例|例如|也许|客户说|他说|她说|[“”「」"]|\bif\b|what if|suppose|hypothetical|maybe|quoted|quotation|customer said/i.test(text))return {kind:'HYPOTHETICAL' as const,habits:[]};
  if(/这次|本次|这轮|今天|明天|今晚|暂时|当前|this time|for this|for now|today|tomorrow|tonight|temporar|only now/i.test(text))return {kind:'TEMPORARY' as const,habits:[]};
  if(!durable)return {kind:'DISCUSSION' as const,habits:[]};
  // Ambiguous negation never silently turns into the opposite saved habit.
  if(/(?:不要|别|不用|不想|do not|don't|never).{0,12}(?:英文|中文|English|Chinese|自然|亲切|专业|表格|详细|简短|friendly|professional|table|detailed|short)/i.test(text))return {kind:'UNCLASSIFIED' as const,habits:[]};
  const habits:{key:HabitKey;value:string}[]=[];
  if(/简短|简洁|啰嗦|少一点|concise|brief|short|verbose/i.test(text))habits.push({key:'responseLength',value:'concise'});
  else if(/详细|detailed/i.test(text))habits.push({key:'responseLength',value:'detailed'});
  if(/(?:先|只|默认|每次).{0,15}(?:一|1).{0,5}(?:项|个|条).{0,8}(?:建议|重点)|不要一次.{0,8}(?:多|大量)|one.{0,18}(recommendation|suggestion)|single.*recommendation/i.test(text))habits.push({key:'recommendationCount',value:'one'});
  if(/(?:一|1).{0,4}(?:个创意|条脚本|份文案)|one.{0,12}(idea|script|copy)|single.*version/i.test(text))habits.push({key:'creativeVariants',value:'one'});
  if(/中英|bilingual|mixed/i.test(text))habits.push({key:'language',value:'mixed'});else if(/英文|english/i.test(text))habits.push({key:'language',value:'en'});else if(/中文|chinese/i.test(text))habits.push({key:'language',value:'zh'});
  if(/自然|natural/i.test(text))habits.push({key:'tone',value:'natural'});else if(/亲切|friendly/i.test(text))habits.push({key:'tone',value:'friendly'});else if(/专业|professional/i.test(text))habits.push({key:'tone',value:'professional'});
  if(/表格|table/i.test(text))habits.push({key:'format',value:'table'});
  return {kind:habits.length?'ROUTINE_DURABLE' as const:'UNCLASSIFIED' as const,habits};
}
export function employeeDefaultInstruction(agentId:string){
  const role=agentId==='marketing-manager'?'Give one most important recommendation first. No long action list unless explicitly requested.':agentId==='brand-ambassador'?'Produce one idea, script or copy first. More versions only on explicit request.':agentId==='ads-specialist'?'Give the most important evidence-based judgment and one optimization recommendation first. Expand analysis only on request.':'Be natural, brief and accurate. Never invent price, offer or policy; sensitive or complex decisions Ask Human.';
  return `${role} Habits govern presentation only. Company Brain facts, Human Approval, permissions and execution gates remain authoritative. Current temporary requests may override style, never safety.`;
}
