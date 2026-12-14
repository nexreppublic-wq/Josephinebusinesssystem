import type {ApplicationDatabase} from '../../database/database.js';
const tokenKeys=['inputTokens','cachedInputTokens','cacheWriteTokens','outputTokens','totalTokens'] as const;
const allowed=['callKey','timestamp','agentKey','model','inputTokens','cachedInputTokens','cacheWriteTokens','outputTokens','totalTokens','estimatedCostUsd','actualCostUsd','usageCategory','outcome','providerResponseId','taskId','campaignId','conversationId','advisoryRunId','requestInputUpperBoundTokens'] as const;
/** No prompts, messages, credentials, full metadata, purpose or source text. No
 * synchronization/import/ingest. Safe to use only with an already-authorized SQL
 * connection; this module never opens a runtime database itself. */
export async function readUsageAuditMetadata(db:ApplicationDatabase,agent='marketing-manager'){
  const fields=[...allowed,'requestContextBytes'].flatMap(k=>[`'${k}'`,`record->'${k}'`]).join(',');
  const result=await db.query<{item:Record<string,unknown>}>(`SELECT jsonb_build_object(${fields},'occurredAt',occurred_at::text,'runId',substring(record->>'source' from 'agent_runs:([a-f0-9-]{36})')) AS item FROM provider_usage_records WHERE record->>'agentKey'=$1 ORDER BY occurred_at,call_key`,[agent]);
  return auditUsageMetadata(result.rows.map(r=>r.item));
}
export function auditUsageMetadata(input:readonly Record<string,unknown>[]){
  // Whitelist before returning anything, even when given an untrusted JSON export.
  const records:Record<string,unknown>[]=input.map(r=>({...Object.fromEntries([...allowed,'occurredAt','runId'].map(k=>[k,r[k]??null])),requestContextBytes:Object.fromEntries(['instructionsBytes','contextBytes','brainBytes','historyBytes','memoryBytes'].map(k=>[k,typeof (r.requestContextBytes as Record<string,unknown>|undefined)?.[k]==='number'?(r.requestContextBytes as Record<string,unknown>)[k]:null]))}));
  const groups=new Map<string,typeof records>();for(const r of records){const date=String(r.occurredAt??r.timestamp??'UNKNOWN');const month=/^\d{4}-\d{2}/.test(date)?date.slice(0,7):'UNKNOWN';const key=`${r.agentKey}:${month}`;groups.set(key,[...(groups.get(key)??[]),r]);}
  const sum=(rows:typeof records,key:string)=>({knownSum:rows.reduce((n,r)=>n+(typeof r[key]==='number'?r[key] as number:0),0),unknown:rows.filter(r=>typeof r[key]!=='number').length});
  const seen=new Map<string,number>();for(const r of records)if(typeof r.providerResponseId==='string')seen.set(r.providerResponseId,(seen.get(r.providerResponseId)??0)+1);
  return {scope:'READ_ONLY_USAGE_METADATA',records,groups:[...groups].map(([agentMonth,rows])=>({agentMonth,calls:rows.length,tokens:Object.fromEntries(tokenKeys.map(k=>[k,sum(rows,k)])),estimatedCost:sum(rows,'estimatedCostUsd'),actualCost:sum(rows,'actualCostUsd'),failedCalls:rows.filter(r=>r.outcome==='failure').length,categories:[...new Set(rows.map(r=>r.usageCategory))]})),
    duplicateResponseIds:[...seen].filter(([,n])=>n>1).map(([id,count])=>({id,count})),
    inconsistentTotals:records.filter(r=>typeof r.inputTokens==='number'&&typeof r.outputTokens==='number'&&r.totalTokens!==r.inputTokens+r.outputTokens).map(r=>r.callKey),
    contextAttribution:'NOT VERIFIED unless per-call context-component counters were recorded',
    cachedInputPolicy:'cachedInputTokens is a subset of inputTokens; do not add it again to total',
    estimatedIsInvoice:false};
}
