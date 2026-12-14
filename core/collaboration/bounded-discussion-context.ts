import {createHash} from 'node:crypto';
import type {PortableCompanyBrainRoleProjection} from '../company-brain/projection/portable-company-brain-role-projection.service.js';
import {relevantFactTerms} from '../company-brain/retrieval-terms.js';

const BUSINESS_KNOWLEDGE_BYTES=12_000;
const BUSINESS_KNOWLEDGE_ITEMS=12;
const SAFETY_GUARDRAIL_BYTES=64*1024;
const roleSafetyModule:Readonly<Record<PortableCompanyBrainRoleProjection['role'],string>>={
  marketing:'emp_marketing',brand:'emp_brand',ads:'emp_ads',sales:'emp_sales',
};

function compactKnowledge(k:PortableCompanyBrainRoleProjection['knowledge'][number]){
  return {source:{moduleId:k.source.moduleId,questionId:k.source.questionId,sourceRef:k.source.sourceRef},
    mapping:k.mapping,targets:k.targets,state:k.state,value:k.value};
}

function compactBoundary(r:PortableCompanyBrainRoleProjection['restrictedBoundaries'][number]){
  return {source:{moduleId:r.source.moduleId,questionId:r.source.questionId,sourceRef:r.source.sourceRef},
    boundaryRule:r.boundaryRule,valueOmitted:true as const};
}

function safetyModule(projection:PortableCompanyBrainRoleProjection,moduleId:string){
  const employeeModule=roleSafetyModule[projection.role];
  return moduleId==='permissions'||moduleId==='claims'||(employeeModule!==undefined&&moduleId===employeeModule);
}

export function boundedDiscussionBrain(projection:PortableCompanyBrainRoleProjection,question:string,contextHint?:string){
  const terms=relevantFactTerms(question);
  // Owner WhatsApp playbook hint: facts it matches may enter the bounded context after current-question matches,
  // but they never become answerabilitySourceRefs (only the current question can authorize a P19 review).
  const hintTerms=contextHint?relevantFactTerms(contextHint).filter(term=>!terms.includes(term)):[];
  const directPrice=/(?:价格|价钱|多少钱|售价|收费|费用(?:是|为|多少)?|\b(?:price|pricing|cost)\b|how\s+much)/iu.test(question);
  const requiredPriceRefs=new Set(directPrice?["pricing.price","pricing.currency"]:[]);
  const safety=projection.knowledge.filter(k=>safetyModule(projection,k.source.moduleId));
  const safetyGuardrails=safety.filter(k=>k.state==='CONFIRMED'&&k.mapping!=='RESTRICTED').map(compactKnowledge);
  const unresolvedSafetySourceRefs=safety.filter(k=>k.state!=='CONFIRMED'||k.mapping==='RESTRICTED').map(k=>({
    sourceRef:k.source.sourceRef,moduleId:k.source.moduleId,state:k.state,mapping:k.mapping,valueOmitted:true as const,
  }));
  const restrictedBoundaries=projection.restrictedBoundaries.map(compactBoundary);
  const safetyEnvelope={safetyGuardrails,unresolvedSafetySourceRefs,restrictedBoundaries};
  const safetyBytes=Buffer.byteLength(JSON.stringify(safetyEnvelope));
  if(safetyBytes>SAFETY_GUARDRAIL_BYTES)throw new Error('BRAIN_SAFETY_CONTEXT_EXCEEDS_BOUND');
  const policy=(ref:string)=>/policy|restrict|refund|discount|foundation\.business_name|foundation\.business_intro/.test(ref);
  const matches=(k:PortableCompanyBrainRoleProjection['knowledge'][number],list:string[])=>list.reduce((n,t)=>n+Number(JSON.stringify(k.value).toLowerCase().includes(t)||k.source.sourceRef.includes(t)),0);
  const ranked=projection.knowledge.filter(k=>!safetyModule(projection,k.source.moduleId)&&k.state==='CONFIRMED'&&k.mapping!=='RESTRICTED').map(k=>({k:compactKnowledge(k),required:requiredPriceRefs.has(k.source.sourceRef),priority:policy(k.source.sourceRef),score:matches(k,terms),hint:matches(k,hintTerms)}))
    // Current-turn matches must enter the bounded business context before
    // generic priority facts. Safety/claims/permissions remain in their own
    // complete 64 KiB envelope and are therefore not weakened by this order.
    .sort((a,b)=>Number(b.required)-Number(a.required)||Number(b.score>0)-Number(a.score>0)||b.score-a.score||Number(b.hint>0)-Number(a.hint>0)||b.hint-a.hint||Number(b.priority)-Number(a.priority)||a.k.source.sourceRef.localeCompare(b.k.source.sourceRef));
  let bytes=0;const selected:ReturnType<typeof compactKnowledge>[]=[],answerabilitySourceRefs:string[]=[];for(const item of ranked){if(!item.required&&!item.priority&&item.score===0&&item.hint===0)continue;const size=Buffer.byteLength(JSON.stringify(item.k));
    if(selected.length>=BUSINESS_KNOWLEDGE_ITEMS||bytes+size>BUSINESS_KNOWLEDGE_BYTES)continue;selected.push(item.k);bytes+=size;
    // Priority facts remain useful safety/business context, but only facts
    // that matched the current question may authorize a P19 answerability
    // review. This prevents an unrelated confirmed fact from converting a
    // genuinely missing location/date/price into an AI answer.
    if(item.required||item.score>0)answerabilitySourceRefs.push(item.k.source.sourceRef);}
  if([...requiredPriceRefs].some(ref=>!selected.some(item=>item.source.sourceRef===ref)))throw new Error('BRAIN_REQUIRED_PRICE_FACT_EXCEEDS_BOUND');
  const safetyGuardrailDigest=createHash('sha256').update(JSON.stringify(safetyEnvelope)).digest('hex');
  const accounted=new Set([...selected.map(k=>k.source.sourceRef),...safety.map(k=>k.source.sourceRef)]);
  return {binding:projection.binding,projectionDigest:projection.projectionDigest,employeeId:projection.employeeId,
    knowledge:selected,safetyGuardrails,safetyGuardrailsComplete:true,safetyGuardrailDigest,
    safetyGuardrailBytes:safetyBytes,businessKnowledgeBytes:bytes,restrictedBoundaries,unresolvedSafetySourceRefs,
    answerabilitySourceRefs:[...new Set(answerabilitySourceRefs)].sort(),
    unresolvedSourceRefs:projection.knowledge.filter(k=>!safetyModule(projection,k.source.moduleId)&&k.state!=='CONFIRMED').map(k=>k.source.sourceRef).slice(0,40),
    omittedFactsAreUnknown:true,omittedCount:projection.knowledge.filter(k=>!accounted.has(k.source.sourceRef)).length};
}
export function boundedDiscussionHistory(rows:readonly {senderType:string;senderId:string;content:string}[]){
  let bytes=0;const kept=[];for(const row of [...rows].reverse()){const copy={...row,content:row.content.slice(0,1200)};const size=Buffer.byteLength(JSON.stringify(copy));if(bytes+size>8000)break;bytes+=size;kept.unshift(copy);}
  return kept;
}
