import {estimateProviderUsageCost} from "./provider-cost.js";
// Byte-level BPE cannot require more than one token per UTF-8 byte. This is an
// intentionally loose pre-request bound; actual ledger usage remains authoritative.
export function conservativeRequestTokens(text:string) { return Buffer.byteLength(text,"utf8")+512; }
export function assertTaskCostWithinLimit(input:{model:string;inputTokens:number;maxOutputTokens:number;maxCostUsd:number}) {
  if(!Number.isFinite(input.maxCostUsd)||input.maxCostUsd<=0)throw new Error("TASK_COST_LIMIT_INVALID");
  // No cache-read saving assumed; Sol is conservatively priced as all cache writes.
  const cost=estimateProviderUsageCost({model:input.model,inputTokens:input.inputTokens,cachedInputTokens:0,
    cacheWriteTokens:input.model.startsWith("gpt-5.4-mini")?0:input.inputTokens,outputTokens:input.maxOutputTokens});
  if(cost===null)throw new Error("TASK_COST_PRICE_UNKNOWN");
  if(cost>input.maxCostUsd)throw new Error("TASK_COST_LIMIT_EXCEEDED");
  return cost;
}
export function callAnomalies(records:readonly {taskId:string|null;timestamp:string|null;outcome:string}[],maximumCallsPerTask=4){
  const counts=new Map<string,number>();
  for(const record of records)if(record.taskId)counts.set(record.taskId,(counts.get(record.taskId)||0)+1);
  return [...counts].filter(([,count])=>count>maximumCallsPerTask).map(([taskId,count])=>({taskId,count,code:"EXCESS_TASK_CALLS"}));
}
