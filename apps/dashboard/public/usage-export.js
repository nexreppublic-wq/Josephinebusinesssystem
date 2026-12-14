const number=v=>Number.isFinite(v)&&v>=0?v:null;
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,160}$/.test(v)?v:null;
export function safeUsageExport(records){return {schema:1,generatedAt:new Date().toISOString(),source:'local_provider_usage_records',officialInvoice:'NOT_VERIFIED',records:records.map(r=>({
 timestamp:typeof r.timestamp==='string'&&/^\d{4}-\d\d-\d\dT/.test(r.timestamp)?r.timestamp:null,
 employee:id(r.agentKey),provider:id(r.provider),actualModel:id(r.model),requestId:id(r.taskId),conversationId:id(r.conversationId),providerResponseId:id(r.providerResponseId),
 inputTokens:number(r.inputTokens),cachedInputTokens:number(r.cachedInputTokens),cacheWriteTokens:number(r.cacheWriteTokens),outputTokens:number(r.outputTokens),totalTokens:number(r.totalTokens),
 estimatedCostUsd:number(r.estimatedCostUsd),actualCostUsd:number(r.actualCostUsd),outcome:['success','failure'].includes(r.outcome)?r.outcome:'UNKNOWN',
 request:r.requestDiagnostics?{requestedModel:id(r.requestDiagnostics.requestedModel),httpAttempted:r.requestDiagnostics.httpAttempted===true,httpStatus:number(r.requestDiagnostics.httpStatus),providerCode:id(r.requestDiagnostics.providerCode),failureCode:id(r.requestDiagnostics.failureCode),retryCount:number(r.requestDiagnostics.retryCount)}:null,
 contextBytes:r.requestContextBytes?Object.fromEntries(['instructionsBytes','contextBytes','brainBytes','historyBytes','memoryBytes'].map(k=>[k,number(r.requestContextBytes[k])])):null
 }))};}
