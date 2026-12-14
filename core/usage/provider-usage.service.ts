import { z } from "zod";
import {isDeepStrictEqual} from "node:util";
import { createHash,randomUUID } from "node:crypto";
import { mkdir,readdir,readFile,writeFile,rename } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import type { ApplicationDatabase } from "../../database/database.js";
import { assertNoSecrets } from "../agent-runtime/secret-guard.js";
const token=z.number().int().nonnegative().nullable();
export const UsageCategorySchema=z.enum(["business","development","validation","preview","demo"]);
export type UsageExecutionContext={category:z.infer<typeof UsageCategorySchema>;purpose:string};
export const ProviderUsageRecordV1Schema=z.object({schemaVersion:z.literal("1.0.0"),callKey:z.string().min(1),timestamp:z.iso.datetime({offset:true}).nullable(),
  agentKey:z.string().min(1),provider:z.string().min(1),model:z.string().min(1),reasoningEffort:z.enum(["low","medium","high"]).nullable().optional(),inputTokens:token,cachedInputTokens:token,cacheWriteTokens:token.optional(),outputTokens:token,totalTokens:token,
  estimatedCostUsd:z.number().nonnegative().nullable(),actualCostUsd:z.number().nonnegative().nullable().default(null),billingCurrency:z.literal("USD"),
  usageCategory:UsageCategorySchema.nullable(),purpose:z.string().min(1),taskId:z.string().nullable(),campaignId:z.string().nullable(),
  conversationId:z.string().min(1).nullable().optional(),
  requestInputUpperBoundTokens:token.optional(),
  requestDiagnostics:z.object({requestedModel:z.string().min(1).max(120),projectRef:z.string().regex(/^[a-f0-9]{24}$/).nullable(),httpAttempted:z.boolean(),httpStatus:z.number().int().nullable(),providerCode:z.string().nullable(),providerType:z.string().nullable(),failureCode:z.string().nullable(),retryCount:z.literal(0)}).strict().optional(),
  requestContextBytes:z.object({instructionsBytes:token,contextBytes:token,brainBytes:token,historyBytes:token,memoryBytes:token}).strict().optional(),
  advisoryRunId:z.uuid().nullable().optional(),contributionId:z.uuid().nullable().optional(),advisoryPurpose:z.string().min(1).nullable().optional(),
  outcome:z.enum(["success","failure"]),providerResponseId:z.string().nullable(),origin:z.enum(["runtime","historical"]),source:z.string().min(1),
}).strict().superRefine((v,c)=>{
  if(v.origin==="runtime"&&(!v.timestamp||!v.usageCategory))c.addIssue({code:"custom",message:"Runtime execution category and timestamp required"});
  if(v.inputTokens!==null&&v.cachedInputTokens!==null&&v.cachedInputTokens>v.inputTokens)c.addIssue({code:"custom",message:"Cached tokens exceed input"});
  if(v.inputTokens!==null&&v.cachedInputTokens!==null&&v.cacheWriteTokens!=null&&v.cachedInputTokens+v.cacheWriteTokens>v.inputTokens)c.addIssue({code:"custom",message:"Cache partitions exceed input"});
  if(v.inputTokens!==null&&v.outputTokens!==null&&v.totalTokens!==v.inputTokens+v.outputTokens)c.addIssue({code:"custom",message:"Token totals inconsistent"});
});
export type ProviderUsageRecordV1=z.infer<typeof ProviderUsageRecordV1Schema>;
const outboxDirectory=resolve(process.env.PROVIDER_USAGE_OUTBOX_ROOT?.trim()||resolve(fileURLToPath(new URL("../../",import.meta.url)),"storage/provider-usage-outbox"));
export interface ProviderUsageOutboxScope {readonly directory:string;readonly closed:boolean;run<T>(work:()=>Promise<T>):Promise<T>}
let cloudOutbox:ProviderUsageOutboxScope|undefined;
/** Explicit joint-process binding. A closed Cloud writer remains bound and
 * rejects; it must NEVER fall back to an unguarded Desktop directory. */
export function installProviderUsageOutboxScope(scope:ProviderUsageOutboxScope){
  if(cloudOutbox&&!cloudOutbox.closed)throw new Error('USAGE_OUTBOX_ALREADY_BOUND');cloudOutbox=scope;
}
async function withOutbox<T>(work:(directory:string)=>Promise<T>){const scope=cloudOutbox;return scope?scope.run(()=>work(scope.directory)):work(outboxDirectory);}
export async function writeProviderUsageOutbox(raw:ProviderUsageRecordV1){
  const record=ProviderUsageRecordV1Schema.parse(raw);assertNoSecrets(record,"provider usage outbox");
  return withOutbox(async directory=>{await mkdir(directory,{recursive:true});
  const name=createHash("sha256").update(record.callKey).digest("hex")+".json";
  const temporary=resolve(directory,`${name}.${randomUUID()}.tmp`);
  await writeFile(temporary,JSON.stringify(record),{flag:'wx'});await rename(temporary,resolve(directory,name));});
}
export class ProviderUsageService {
  constructor(readonly db:ApplicationDatabase){}
  async ingest(raw:unknown){
    const record=ProviderUsageRecordV1Schema.parse(raw);assertNoSecrets(record,"provider usage ledger");
    return this.db.transaction(async tx=>{
      const old=(await tx.query<{record:ProviderUsageRecordV1}>("SELECT record FROM provider_usage_records WHERE call_key=$1 FOR UPDATE",[record.callKey])).rows[0]?.record;
      if(old){
        for(const key of ["agentKey","taskId","campaignId","conversationId","provider","model","reasoningEffort","inputTokens","cachedInputTokens","cacheWriteTokens","outputTokens","totalTokens","estimatedCostUsd"] as const){
          if(old[key]!=null&&record[key]!=null&&old[key]!==record[key])throw new Error("Usage evidence conflict; reconciliation required");
        }
        if(old.usageCategory&&record.usageCategory&&old.usageCategory!==record.usageCategory)throw new Error("Usage category conflict; reconciliation required");
        const merged={...old,...record,usageCategory:record.usageCategory??old.usageCategory,outcome:old.outcome==="failure"?"failure" as const:record.outcome};
        for(const key of ["inputTokens","cachedInputTokens","outputTokens","totalTokens","estimatedCostUsd","actualCostUsd"] as const)merged[key]=record[key]??old[key];
        merged.cacheWriteTokens=record.cacheWriteTokens??old.cacheWriteTokens??null;
        merged.timestamp=record.timestamp??old.timestamp;
        // Historical Run metadata is a backfill, not a replacement for richer
        // directly metered runtime provenance. Avoid alternating source/time
        // rewrites on every Dashboard read. Token conflicts and actual-cost
        // corrections above retain their existing reconciliation rules.
        if(old.origin==="runtime"&&record.origin==="historical")for(const key of ["timestamp","origin","source","purpose","providerResponseId","conversationId","taskId","campaignId","reasoningEffort","requestDiagnostics","requestContextBytes"] as const){if(old[key]!=null)Object.assign(merged,{[key]:old[key]});}
        if(isDeepStrictEqual(old,merged))return false;
        await tx.query("UPDATE provider_usage_records SET record=$2::jsonb,occurred_at=$3 WHERE call_key=$1",[record.callKey,JSON.stringify(merged),merged.timestamp]);return false;
      }
      const inserted=await tx.query("INSERT INTO provider_usage_records(call_key,occurred_at,record) VALUES($1,$2,$3::jsonb) ON CONFLICT(call_key) DO NOTHING",[record.callKey,record.timestamp,JSON.stringify(record)]);
      return inserted.rowCount===1;
    });
  }
  async synchronizeOutbox(){
    return withOutbox(async directory=>{let names:string[];try{names=await readdir(directory);}catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return;throw error;}
    for(const name of names.filter(n=>/^[a-f0-9]{64}\.json$/.test(n))){await this.ingest(JSON.parse(await readFile(resolve(directory,name),"utf8")));}});
  }
  async importRunEvidence(source:ApplicationDatabase,sourceName:string,context:UsageExecutionContext|null){
    const rows=await source.query<any>("SELECT id,agent_id,status,created_at,task_id,campaign_id,metadata->'providerResponse' AS evidence FROM agent_runs WHERE metadata ? 'providerResponse'");
    let imported=0;
    for(const r of rows.rows){const e=r.evidence;if(!e?.usage)continue;
      const record={schemaVersion:"1.0.0",callKey:e.callKey??(e.responseId?`openai:${e.responseId}`:`trace:${r.id}`),timestamp:new Date(r.created_at).toISOString(),agentKey:r.agent_id,
        provider:"openai",model:e.model??"UNRECORDED",reasoningEffort:e.reasoningEffort??null,inputTokens:e.usage.inputTokens??null,cachedInputTokens:e.usage.cachedInputTokens??null,cacheWriteTokens:e.usage.cacheWriteTokens??null,outputTokens:e.usage.outputTokens??null,totalTokens:e.usage.totalTokens??(e.usage.inputTokens!=null&&e.usage.outputTokens!=null?e.usage.inputTokens+e.usage.outputTokens:null),
        estimatedCostUsd:e.estimatedCostUsd??null,actualCostUsd:e.actualCostUsd??null,billingCurrency:"USD",usageCategory:e.executionContext?.category??context?.category??null,
        purpose:e.executionContext?.purpose??context?.purpose??"Historical execution purpose not recorded",taskId:r.task_id,campaignId:r.campaign_id,outcome:r.status==="SUCCEEDED"?"success":"failure",
        providerResponseId:e.responseId??null,origin:"historical",source:`${sourceName}:agent_runs:${r.id}`};
      if(await this.ingest(record))imported++;
    }return imported;
  }
  async summary(now=new Date()){
    const start=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth(),1)),end=new Date(Date.UTC(now.getUTCFullYear(),now.getUTCMonth()+1,1));
    const rows=await this.db.query<{record:ProviderUsageRecordV1}>("SELECT record FROM provider_usage_records WHERE occurred_at >= $1 AND occurred_at < $2",[start.toISOString(),end.toISOString()]);
    const usage={inputTokens:0,cachedInputTokens:0,cacheWriteTokens:0,outputTokens:0,totalTokens:0,costUsd:0};
    const categories:Record<string,number>={business:0,development:0,validation:0,preview:0,demo:0,unclassified:0};
    const agents=new Map<string,{agentId:string;totalTokens:number;costUsd:number}>();
    const tasks=new Map<string,{id:string;calls:number;totalTokens:number;costUsd:number;unknownCosts:number}>();
    const conversations=new Map<string,{id:string;calls:number;totalTokens:number;costUsd:number;unknownCosts:number}>();
    let failedCostUsd=0,unreconciledRecords=0;
    for(const {record:r} of rows.rows){const cost=r.actualCostUsd??r.estimatedCostUsd;
      if(cost===null||r.usageCategory===null||r.inputTokens===null||r.outputTokens===null)unreconciledRecords++;
      for(const key of ["inputTokens","cachedInputTokens","cacheWriteTokens","outputTokens","totalTokens"] as const)usage[key]+=r[key]??0;
      usage.costUsd+=cost??0;categories[r.usageCategory??"unclassified"]!+=cost??0;
      const a=agents.get(r.agentKey)??{agentId:r.agentKey,totalTokens:0,costUsd:0};a.totalTokens+=r.totalTokens??0;a.costUsd+=cost??0;agents.set(r.agentKey,a);
      if(r.outcome==="failure")failedCostUsd+=cost??0;
      for(const [id,target] of [[r.taskId,tasks],[r.conversationId,conversations]] as const)if(id){
        const group=target.get(id)??{id,calls:0,totalTokens:0,costUsd:0,unknownCosts:0};
        group.calls++;group.totalTokens+=r.totalTokens??0;group.costUsd+=cost??0;group.unknownCosts+=Number(cost===null);target.set(id,group);
      }
    }
    usage.costUsd=Number(usage.costUsd.toFixed(8));for(const key of Object.keys(categories))categories[key]=Number(categories[key]!.toFixed(8));
    const issues=(await this.db.query<{issue_key:string;detail:string}>("SELECT issue_key,detail FROM provider_usage_reconciliation_issues ORDER BY issue_key")).rows;
    return {usage,categories,perAgentUsage:[...agents.values()].map(a=>({...a,costUsd:Number(a.costUsd.toFixed(8))})),failedCostUsd:Number(failedCostUsd.toFixed(8)),callCount:rows.rows.length,
      perTaskUsage:[...tasks.values()],perConversationUsage:[...conversations.values()],
      costDomains:{openai:{estimatedUsd:usage.costUsd,unknownRecords:unreconciledRecords},metaWhatsApp:{status:"NOT_RECONCILED"},railway:{status:"NOT_RECONCILED"}},
      anomalousTaskCalls:[...tasks.values()].filter(t=>t.calls>4).map(t=>({taskId:t.id,count:t.calls,code:"EXCESS_TASK_CALLS"})),
      unreconciledRecords,reconciliationIssues:issues,records:rows.rows.map(r=>r.record),billingCurrency:"USD",sourceOfTruth:"provider_usage_records",monthBoundary:"UTC",developmentValidationCostUsd:Number((categories.development!+categories.validation!).toFixed(8))};
  }
}
