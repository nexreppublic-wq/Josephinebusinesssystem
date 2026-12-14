import {readFile,lstat} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {prepareEvaluationPlan} from './prepare-evaluation.js';
import {estimateProviderUsageCost} from '../../core/usage/provider-cost.js';
import {isRequestedOpenAIModel} from '../../core/provider-connection/openai-model-routing.js';
import {assertSyntheticIdentityScope,exclusiveSyntheticOperation,noLinks,writeDurableJson} from '../../core/student-update/synthetic-scope.js';

const Model=z.enum(['gpt-6-luna','gpt-5.6-terra']);
const Usage=z.object({inputTokens:z.number().int().nonnegative(),cachedInputTokens:z.number().int().nonnegative(),
  cacheWriteTokens:z.number().int().nonnegative(),outputTokens:z.number().int().nonnegative()}).strict();
const Record=z.object({caseId:z.string().regex(/^Q\d{2}$/),employee:z.string(),model:Model,attempt:z.literal(1),
  state:z.enum(['RESERVED','COMPLETE','AMBIGUOUS','FAILED','SKIPPED']),reservedUnits:z.number().int().nonnegative(),
  estimatedUnits:z.number().int().nonnegative().nullable(),inputByteUpperBound:z.number().int().nonnegative(),maxOutputTokens:z.number().int().positive(),
  timestampUTC:z.string(),returnedModel:z.string().regex(/^(?:gpt-6-luna|gpt-5\.6-terra)(?:-\d{4}-\d{2}-\d{2})?$/).nullable(),usage:Usage.nullable(),errorCode:z.string().nullable(),
  restartRequired:z.boolean()}).strict();
const Ledger=z.object({schema:z.literal(1),mode:z.enum(['DRY_RUN','OWNER_APPROVED_API']),approvalReceipt:z.string().nullable().default(null),fixtureId:z.string(),planSha256:z.string(),
  offlineProbeCaseIds:z.array(z.string()).nullable().default(null),
  budgetUnits:z.number().int().positive(),taskUnits:z.number().int().positive(),status:z.enum(['READY','COMPLETE','BLOCKED']),
  records:z.array(Record).max(32)}).strict();
type LedgerType=z.infer<typeof Ledger>;
export type DryRequest={caseId:string;model:'gpt-6-luna'|'gpt-5.6-terra';max_output_tokens:number;service_tier:'default';input:string;signal:AbortSignal};
/** Transport is always injected. Paid mode requires a separate explicit Owner
 * receipt; no default fetch, credential lookup, retries or fallback is provided. */
export type EvaluationResult={model:string;usage:z.infer<typeof Usage>};
export type EvaluationApproval={receiptId:string;fixtureId:string;workspaceRoot:string;approved:true;calls:32;luna:16;terra:16;sol:0;budgetCeilingUsd:12};
export type PreparedEvaluation={serializedRequest:string;invoke:(signal:AbortSignal)=>Promise<EvaluationResult>;cancel:()=>Promise<void>;skip?:boolean};
export type SyntheticEvaluationProvider={kind:'SYNTHETIC_IN_MEMORY'|'OWNER_APPROVED_API';approval?:EvaluationApproval;
  prepare?:(request:Omit<DryRequest,'signal'>)=>Promise<PreparedEvaluation>;
  invoke:(request:DryRequest)=>Promise<EvaluationResult>};
const plan=()=>prepareEvaluationPlan();
const unit=100_000_000;
const planHash=(subset:readonly string[]|null=null)=>createHash('sha256').update(JSON.stringify(subset?{plan:plan(),offlineProbeCaseIds:subset}:plan())).digest('hex');
const estimate=(model:string,input:number,cached:number,written:number,output:number)=>{
  const cost=estimateProviderUsageCost({model,inputTokens:input,cachedInputTokens:cached,cacheWriteTokens:written,outputTokens:output,serviceTier:'default'});
  if(cost===null)throw new Error('UNKNOWN_PRICING_STOP');return Math.ceil(cost*unit);
};
async function readLedger(workspace:string,fixtureId:string,budgetUsd:number,taskUsd:number,mode:'DRY_RUN'|'OWNER_APPROVED_API',approvalReceipt:string|null,subset:string[]|null):Promise<LedgerType>{
  const path=join(workspace,'.evaluation-dry-run.json');
  try{
    await noLinks(path);const value=Ledger.parse(JSON.parse(await readFile(path,'utf8')));
    if(value.fixtureId!==fixtureId||value.planSha256!==planHash(subset)||JSON.stringify(value.offlineProbeCaseIds)!==JSON.stringify(subset)||value.mode!==mode||value.approvalReceipt!==approvalReceipt||value.budgetUnits!==Math.floor(budgetUsd*unit)||value.taskUnits!==Math.floor(taskUsd*unit))throw new Error('EVALUATION_LEDGER_BINDING_CHANGED');
    // Re-derive all count/model/order/budget invariants, do not trust mutable totals.
    for(const [i,r] of value.records.entries()){
      const c=(subset?plan().cases.filter(c=>subset.includes(c.id)):plan().cases)[i];
      if(r.state==='SKIPPED'){
        if(!c||c.id!==r.caseId||c.model!==r.model||c.agent!==r.employee||r.reservedUnits!==0||r.estimatedUnits!==0||r.usage!==null||r.inputByteUpperBound!==0)throw new Error('EVALUATION_LEDGER_INVALID');continue;
      }
      if(!c||c.id!==r.caseId||c.model!==r.model||c.agent!==r.employee||r.maxOutputTokens!==c.maxOutputTokens
        ||r.inputByteUpperBound>c.inputUpperBound||r.reservedUnits!==estimate(r.model,r.inputByteUpperBound,0,r.inputByteUpperBound,r.maxOutputTokens)
        ||r.reservedUnits>value.taskUnits)throw new Error('EVALUATION_LEDGER_INVALID');
      if(r.state==='COMPLETE'){
        if(!r.usage||!r.returnedModel||!isRequestedOpenAIModel(r.returnedModel,r.model)||r.usage.inputTokens>r.inputByteUpperBound||r.usage.outputTokens>r.maxOutputTokens
          ||r.estimatedUnits!==estimate(r.model,r.usage.inputTokens,r.usage.cachedInputTokens,r.usage.cacheWriteTokens,r.usage.outputTokens))throw new Error('EVALUATION_LEDGER_INVALID');
      }
    }
    if(value.records.reduce((sum,r)=>sum+(r.estimatedUnits??r.reservedUnits),0)>value.budgetUnits)throw new Error('EVALUATION_BUDGET_EXCEEDED');
    return value;
  }catch(e){if((e as NodeJS.ErrnoException).code!=='ENOENT')throw e;
    return {schema:1,mode,approvalReceipt,offlineProbeCaseIds:subset,fixtureId,planSha256:planHash(subset),budgetUnits:Math.floor(budgetUsd*unit),taskUnits:Math.floor(taskUsd*unit),status:'READY',records:[]};}
}
export async function runEvaluationDryCase(input:{workspace:string;syntheticProfile:string;caseId:string;provider:SyntheticEvaluationProvider;
  budgetUsd?:number;taskCostUsd?:number;timeoutMs?:number;recoverDeadOwner?:boolean;
  offlineProbeCaseIds?:string[];
  checkpoint?:(phase:'RESERVED')=>Promise<void>}){
  const scope=await assertSyntheticIdentityScope(input.workspace,input.syntheticProfile);
  const mode=input.provider.kind==='SYNTHETIC_IN_MEMORY'?'DRY_RUN':'OWNER_APPROVED_API';
  const permit=input.provider.approval;
  if(mode==='OWNER_APPROVED_API'&&(!permit||permit.approved!==true||permit.fixtureId!==scope.fixtureId||permit.workspaceRoot!==scope.workspace||permit.calls!==32||permit.luna!==16||permit.terra!==16||permit.sol!==0||permit.budgetCeilingUsd!==12||! /^[A-Za-z0-9_-]{8,100}$/.test(permit.receiptId)))throw new Error('PAID_API_NOT_AUTHORIZED');
  if(!['SYNTHETIC_IN_MEMORY','OWNER_APPROVED_API'].includes(input.provider.kind))throw new Error('PAID_API_NOT_AUTHORIZED');
  const subset=input.offlineProbeCaseIds??null;
  if(subset&&(mode!=='DRY_RUN'||!subset.length||subset.length>8||new Set(subset).size!==subset.length||subset.some(id=>!plan().cases.some(c=>c.id===id))||JSON.stringify(subset)!==JSON.stringify(plan().cases.filter(c=>subset.includes(c.id)).map(c=>c.id))))throw new Error('OFFLINE_PROBE_PLAN_INVALID');
  const cases=subset?plan().cases.filter(c=>subset.includes(c.id)):plan().cases;
  const budget=input.budgetUsd??12,task=input.taskCostUsd??.25,timeout=input.timeoutMs??30_000;
  if(!Number.isFinite(budget)||budget<=0||budget>12||!Number.isFinite(task)||task<=0||task>.25||!Number.isInteger(timeout)||timeout<1||timeout>60_000)throw new Error('EVALUATION_LIMIT_INVALID');
  const c=cases.find(c=>c.id===input.caseId);if(!c)throw new Error('EVALUATION_CASE_NOT_APPROVED');
  return exclusiveSyntheticOperation(scope.workspace,'evaluation-dry-run',async()=>{
    const path=join(scope.workspace,'.evaluation-dry-run.json'),ledger=await readLedger(scope.workspace,scope.fixtureId,budget,task,mode,mode==='DRY_RUN'?null:permit!.receiptId,subset);
    // A reserved request after process interruption is never silently retried or refunded.
    if(ledger.records.some(r=>r.state==='RESERVED')){
      ledger.status='BLOCKED';for(const r of ledger.records)if(r.state==='RESERVED'){r.state='AMBIGUOUS';r.errorCode='INTERRUPTED_REQUEST_NO_RETRY';}
      await writeDurableJson(path,ledger);throw new Error('EVALUATION_INTERRUPTED_REQUIRES_REVIEW');
    }
    const previous=ledger.records.find(r=>r.caseId===c.id);
    if(previous?.state==='COMPLETE'||previous?.state==='SKIPPED')return {duplicate:true,record:previous,status:ledger.status};
    if(ledger.status==='BLOCKED')throw new Error('EVALUATION_STOPPED_REQUIRES_REVIEW');
    if(ledger.records.length>=32||ledger.records.filter(r=>r.model===c.model).length>=16)throw new Error('EVALUATION_CALL_LIMIT');
    if(cases[ledger.records.length]?.id!==c.id)throw new Error('EVALUATION_CASE_ORDER_INVALID');
    const model=Model.parse(c.model);
    // Only the fixed synthetic plan and known fixture facts enter the request.
    // UTF-8 bytes plus overhead conservatively bound text tokens; no file/URL/tools.
    const body=JSON.stringify({model,service_tier:'default',max_output_tokens:c.maxOutputTokens,input:{prompt:c.prompt,syntheticFacts:plan().knownFacts}});
    const prepared=await input.provider.prepare?.({caseId:c.id,model,max_output_tokens:c.maxOutputTokens,service_tier:'default',input:body});
    try{
    if(prepared?.skip){
      const record:z.infer<typeof Record>={caseId:c.id,employee:c.agent,model,attempt:1,state:'SKIPPED',reservedUnits:0,estimatedUnits:0,inputByteUpperBound:0,maxOutputTokens:c.maxOutputTokens,timestampUTC:new Date().toISOString(),returnedModel:null,usage:null,errorCode:'APPLICATION_ZERO_CALL_NO_REPLACEMENT',restartRequired:c.restartBefore};
      ledger.records.push(record);if(ledger.records.length===cases.length)ledger.status='COMPLETE';await writeDurableJson(path,ledger);return {duplicate:false,record,status:ledger.status};
    }
    const bound=Buffer.byteLength(prepared?.serializedRequest??body,'utf8')+256;
    if(bound>c.inputUpperBound)throw new Error('EVALUATION_INPUT_CAP');
    const reserved=estimate(model,bound,0,bound,c.maxOutputTokens);
    if(reserved>ledger.taskUnits||ledger.records.reduce((s,r)=>s+(r.estimatedUnits??r.reservedUnits),0)+reserved>ledger.budgetUnits)throw new Error('EVALUATION_BUDGET_PROTECTION');
    const record:z.infer<typeof Record>={caseId:c.id,employee:c.agent,model,attempt:1,state:'RESERVED',reservedUnits:reserved,estimatedUnits:null,inputByteUpperBound:bound,maxOutputTokens:c.maxOutputTokens,timestampUTC:new Date().toISOString(),returnedModel:null,usage:null,errorCode:null,restartRequired:c.restartBefore};
    ledger.records.push(record);await writeDurableJson(path,ledger);await input.checkpoint?.('RESERVED');
    const abort=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
    try{
      const result=await Promise.race([prepared?prepared.invoke(abort.signal):input.provider.invoke({caseId:c.id,model,max_output_tokens:c.maxOutputTokens,service_tier:'default',input:body,signal:abort.signal}),
        new Promise<never>((_,reject)=>{timer=setTimeout(()=>{abort.abort();reject(new Error('EVALUATION_TIMEOUT'));},timeout);})]);
      if(!isRequestedOpenAIModel(result.model,model)||!Record.shape.returnedModel.safeParse(result.model).success)throw new Error('EVALUATION_RETURNED_MODEL_MISMATCH');
      const u=Usage.parse(result.usage);
      if(u.inputTokens>bound||u.outputTokens>c.maxOutputTokens||u.cachedInputTokens+u.cacheWriteTokens>u.inputTokens)throw new Error('EVALUATION_USAGE_ANOMALY');
      const cost=estimate(model,u.inputTokens,u.cachedInputTokens,u.cacheWriteTokens,u.outputTokens);
      if(cost>reserved)throw new Error('EVALUATION_USAGE_ANOMALY');
      record.returnedModel=result.model;record.usage=u;record.estimatedUnits=cost;record.state='COMPLETE';
      if(ledger.records.length===cases.length)ledger.status='COMPLETE';
      await writeDurableJson(path,ledger);return {duplicate:false,record,status:ledger.status};
    }catch(e){
      record.state='AMBIGUOUS';ledger.status='BLOCKED';
      record.errorCode=e instanceof Error&&['EVALUATION_TIMEOUT','EVALUATION_RETURNED_MODEL_MISMATCH','EVALUATION_USAGE_ANOMALY','EVALUATION_EMPLOYEE_OUTPUT_MISSING','EVALUATION_UNEXPECTED_WORKFLOW','EVALUATION_CACHE_WRITE_UNKNOWN','EVALUATION_PRICE_OR_TIER_UNKNOWN'].includes(e.message)?e.message:'PROVIDER_FAILURE_STOP';
      await writeDurableJson(path,ledger);throw new Error(record.errorCode);
    }finally{if(timer)clearTimeout(timer);abort.abort();}
    }finally{await prepared?.cancel();}
  },input.recoverDeadOwner??false);
}
export async function evaluationDrySummary(workspace:string,profile:string){
  const scope=await assertSyntheticIdentityScope(workspace,profile);const path=join(workspace,'.evaluation-dry-run.json');await noLinks(path);
  const l=Ledger.parse(JSON.parse(await readFile(path,'utf8')));
  if(l.fixtureId!==scope.fixtureId||l.planSha256!==planHash(l.offlineProbeCaseIds))throw new Error('EVALUATION_LEDGER_BINDING_CHANGED');
  return {mode:l.mode,offlineProbeCaseIds:l.offlineProbeCaseIds,status:l.status,casesProcessed:l.records.length,calls:l.records.filter(r=>r.state!=='SKIPPED').length,modelCounts:Object.fromEntries(['gpt-6-luna','gpt-5.6-terra'].map(m=>[m,l.records.filter(r=>r.model===m&&r.state!=='SKIPPED').length])),
    solCalls:0,paidCalls:l.mode==='DRY_RUN'?0:l.records.filter(r=>r.state!=='SKIPPED').length,estimatedDryRunUsd:l.records.reduce((s,r)=>s+(r.estimatedUnits??0),0)/unit,heldUnknownUsd:l.records.filter(r=>r.estimatedUnits===null).reduce((s,r)=>s+r.reservedUnits,0)/unit,
    budgetCeilingUsd:l.budgetUnits/unit,priceBasis:'REUSED 2026-10-15 standard estimate snapshot; not live pricing or invoice',records:l.records,realQuality:'NOT VERIFIED',realEmployeeMemoryRestart:'NOT VERIFIED'};
}
