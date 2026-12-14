export const STUDENT_MODEL_CATALOG = [
  {id:'gpt-6-luna',label:'GPT-6 Luna',input:0.1,cached:0.01,write:0.125,output:0.5,longContext:true},
  {id:'gpt-5.6-terra',label:'GPT-5.6 Terra',input:2,cached:0.2,write:2.5,output:12,longContext:true},
  {id:'gpt-5.4-mini',label:'GPT-5.4 Mini',input:0.75,cached:0.075,write:null,output:4.5,longContext:false},
  {id:'gpt-5.6-sol',label:'GPT-5.6 Sol',input:4,cached:0.4,write:5,output:20,longContext:true},
] as const;
export const StudentAgentIds=['marketing-manager','brand-ambassador','ads-specialist','sales-consultant','orchestrator'] as const;
export type StudentAgentId=typeof StudentAgentIds[number];
export function studentDefaultModel(_agentId:StudentAgentId){return 'gpt-6-luna';}
export function modelAgentForSchema(name:string):StudentAgentId{
  if(/marketing/.test(name))return 'marketing-manager';if(/ads/.test(name))return 'ads-specialist';
  if(/brand/.test(name))return 'brand-ambassador';if(/sales/.test(name))return 'sales-consultant';return 'orchestrator';
}
export function studentScopedModelEnvironment(environment:Readonly<Record<string,string|undefined>>,model:string){
  if(!STUDENT_MODEL_CATALOG.some(item=>item.id===model))throw new Error('STUDENT_MODEL_NOT_SUPPORTED');
  const scoped:Record<string,string|undefined>={...environment,AI_MODEL_NAME:model,AI_COST_POLICY:'quality'};delete scoped.OPENAI_UNIFIED_MODEL_POLICY;
  return scoped;
}
