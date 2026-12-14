import {existsSync,lstatSync,mkdirSync,readFileSync,openSync,writeSync,fsyncSync,closeSync}from'node:fs';
import {isAbsolute,resolve,dirname,join}from'node:path';
import {safeLocalDiscussionFailureCode}from'./discussion-failure-code.js';
import {safeFormalWorkflowValidationFieldPath}from'./formal-workflow-failure.js';
const roles=new Set(['marketing-manager','brand-ambassador','ads-specialist','sales-consultant']);
const stages=new Set(['INPUT_VALIDATION','BRAIN_RESOLUTION','PROVIDER_CONFIGURATION','AGENT_PACKAGE_LOAD','CONTEXT_ASSEMBLY','REQUEST_VALIDATION','PROVIDER_CALL','PROVIDER_REQUEST','PROVIDER_HTTP','PROVIDER_RESPONSE_PARSE','OUTPUT_SCHEMA_VALIDATION','POST_RESPONSE_VALIDATION','WORKFLOW_PERSISTENCE','USAGE_EVIDENCE','REQUEST_PREPARATION','HTTP_REQUEST','HTTP_RESPONSE','RESPONSE_BODY','STRUCTURED_OUTPUT','ADS_EVIDENCE','BRAND_DIRECTION','MARKETING_SYNTHESIS','ADVISORY_EXECUTION','ROUTING_RECOVERY_GATE','UNKNOWN']);
const origins=new Set(['CURRENT_REQUEST','PRIOR_RUN','ROUTING_GATE']);
const uuid=(s:unknown)=>typeof s==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(s)?s:null;
let queue:Promise<unknown>=Promise.resolve();
export function safeExecutionTrace(input:{requestId:string;employee?:string|null;taskId?:string|null;workflowState?:string|null;error:unknown;httpStatus?:number|null;failureStage?:string|null;failureCode?:string|null;failureOrigin?:string|null;providerModel?:string|null;validationFieldPath?:string|null;priorFailureStage?:string|null;priorFailureCode?:string|null;priorValidationFieldPath?:string|null;estimatedInputTokens?:number|null;tokenHardLimitTokens?:number|null;httpAttempted?:boolean|null;providerHttpStatus?:number|null}){
 const work=queue.then(()=>{
  try{
   const root=process.env.NEXREP_DIAGNOSTIC_ROOT;
   if(!root||!isAbsolute(root))return {saved:false,reason:'TRACE_NOT_CONFIGURED'};
   for(let q=resolve(root);;q=dirname(q)){if(existsSync(q)&&lstatSync(q).isSymbolicLink())return {saved:false,reason:'TRACE_LINK_REJECTED'};if(dirname(q)===q)break;}
   mkdirSync(root,{recursive:true,mode:0o700});const p=join(root,'ai-first-errors.jsonl');
   if(existsSync(p)){const s=lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1)return {saved:false,reason:'TRACE_FILE_REVIEW_REQUIRED'};if(s.size>=1024**2)return {saved:false,reason:'TRACE_CAP_REACHED_EXPORT_BEFORE_CONTINUING'};
    if(s.size){const first=JSON.parse(readFileSync(p,'utf8').split('\n')[0]!);if(first.schema!==1||first.kind!=='SAFE_AI_FAILURE_METADATA')return {saved:false,reason:'TRACE_FILE_REVIEW_REQUIRED'};}}
   const event={schema:1,kind:'SAFE_AI_FAILURE_METADATA',at:new Date().toISOString(),requestId:uuid(input.requestId),employee:roles.has(input.employee??'')?input.employee:null,taskId:uuid(input.taskId),workflowState:typeof input.workflowState==='string'&&/^[A-Za-z][A-Za-z0-9_:-]{1,119}$/.test(input.workflowState)?input.workflowState:null,failureCode:typeof input.failureCode==='string'&&/^[A-Z][A-Z0-9_]{2,79}$/.test(input.failureCode)?input.failureCode:safeLocalDiscussionFailureCode(input.error),failureStage:stages.has(input.failureStage??'')?input.failureStage:'UNKNOWN',httpAttempted:typeof input.httpAttempted==='boolean'?input.httpAttempted:null,httpStatus:Number.isInteger(input.httpStatus)&&input.httpStatus!>=100&&input.httpStatus!<=599?input.httpStatus:null,providerHttpStatus:Number.isInteger(input.providerHttpStatus)&&input.providerHttpStatus!>=100&&input.providerHttpStatus!<=599?input.providerHttpStatus:null,
    ...(input.failureOrigin!==undefined?{failureOrigin:origins.has(input.failureOrigin??'')?input.failureOrigin:null}:{}),
    ...(input.validationFieldPath!==undefined?{validationFieldPath:safeFormalWorkflowValidationFieldPath(input.validationFieldPath)}:{}),
    ...(input.priorFailureStage!==undefined?{priorFailureStage:stages.has(input.priorFailureStage??'')?input.priorFailureStage:null}:{}),
    ...(input.priorFailureCode!==undefined?{priorFailureCode:typeof input.priorFailureCode==='string'&&/^[A-Z][A-Z0-9_]{2,79}$/.test(input.priorFailureCode)?input.priorFailureCode:null}:{}),
    ...(input.priorValidationFieldPath!==undefined?{priorValidationFieldPath:safeFormalWorkflowValidationFieldPath(input.priorValidationFieldPath)}:{}),
    ...(input.providerModel!==undefined?{providerModel:typeof input.providerModel==='string'&&/^[a-z0-9][a-z0-9._-]{0,119}$/i.test(input.providerModel)?input.providerModel:null}:{}),
    ...(input.estimatedInputTokens!==undefined?{estimatedInputTokens:Number.isInteger(input.estimatedInputTokens)&&input.estimatedInputTokens!>=0?input.estimatedInputTokens:null}:{}),
    ...(input.tokenHardLimitTokens!==undefined?{tokenHardLimitTokens:Number.isInteger(input.tokenHardLimitTokens)&&input.tokenHardLimitTokens!>=0?input.tokenHardLimitTokens:null}:{}),
   };
   const fd=openSync(p,'a',0o600);try{writeSync(fd,JSON.stringify(event)+'\n');fsyncSync(fd);}finally{closeSync(fd);}return {saved:true,reason:'FIXED_METADATA_ONLY'};
  }catch{return {saved:false,reason:'TRACE_UNAVAILABLE_PRIMARY_ERROR_PRESERVED'};}
 });queue=work;return work;
}
