import {createHash} from 'node:crypto';import {readFile,writeFile} from 'node:fs/promises';import {join,resolve} from 'node:path';
import {z} from 'zod';
import type {ApplicationDatabase} from '../../database/database.js';
import {ConfiguredIndividualAgentDiscussionService,type IndividualAgentDiscussionContribution} from '../../core/collaboration/individual-agent-discussion.service.js';
import {AiTeamOrchestratorService} from '../../core/orchestrator/services/ai-team-orchestrator.service.js';
import {assertSyntheticIdentityScope,ownedPath,noLinks} from '../../core/student-update/synthetic-scope.js';
import {StudentPersonalizationService} from '../../core/working-preferences/student-personalization.service.js';
import {estimateProviderUsageCost} from '../../core/usage/provider-cost.js';
import type {ProviderFetch} from '../../core/agent-runtime/providers/openai-responses-provider.adapter.js';
import {prepareEvaluationPlan} from './prepare-evaluation.js';
import type {EvaluationApproval,EvaluationResult,PreparedEvaluation,SyntheticEvaluationProvider} from './dry-run-executor.js';
const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
const SafeResponseMeta=z.object({id:z.string().optional(),usage:z.object({output_tokens_details:z.object({reasoning_tokens:z.number().int().nonnegative().optional()}).passthrough().optional()}).passthrough().optional()}).passthrough();
/** Uses the actual deterministic Orchestrator → natural employee discussion →
 * Frozen package/instructions → Responses adapter. Only the final HTTP seam is
 * injected. No .env, credential hydration, external connector or worker startup. */
export async function employeeEvaluationProvider(input:{workspace:string;syntheticProfile:string;databaseRoot:string;database:ApplicationDatabase;
  transport:ProviderFetch;environment:Readonly<Record<string,string|undefined>>;approval?:EvaluationApproval}){
  const scope=await assertSyntheticIdentityScope(input.workspace,input.syntheticProfile);ownedPath(scope.workspace,input.databaseRoot);await noLinks(input.databaseRoot);
  // Attest that the supplied handle is the controlled physical fixture, not an
  // unrelated live database presented alongside a fabricated path.
  const attestation=(await input.database.query<{id:string}>('SELECT id FROM nexrep_synthetic_evaluation_scope')).rows;
  if(attestation.length!==1||attestation[0]!.id!==scope.fixtureId)throw new Error('SYNTHETIC_EVALUATION_DATABASE_REQUIRED');
  const environment={...input.environment};
  if(Object.keys(environment).some(k=>!['AI_PROVIDER_API_KEY','AI_PROVIDER_TIMEOUT_MS'].includes(k)))throw new Error('EVALUATION_ENVIRONMENT_NOT_ALLOWLISTED');
  if(!input.approval&&environment.AI_PROVIDER_API_KEY!=='synthetic-no-network-key')throw new Error('REAL_CREDENTIAL_NOT_AUTHORIZED');
  const provider:SyntheticEvaluationProvider={kind:input.approval?'OWNER_APPROVED_API':'SYNTHETIC_IN_MEMORY',...(input.approval?{approval:input.approval}:{}),
    invoke:async()=>{throw new Error('EVALUATION_PREPARATION_REQUIRED');},
    prepare:async request=>{
      const c=prepareEvaluationPlan().cases.find(c=>c.id===request.caseId);if(!c||c.model!==request.model)throw new Error('EVALUATION_CASE_MODEL_MISMATCH');
      if(await new StudentPersonalizationService(input.database).model(c.agent)!==c.model)throw new Error('EVALUATION_WORKSPACE_MODEL_CONFLICT');
      let resolveOffer!:(value:PreparedEvaluation)=>void,rejectOffer!:(reason:Error)=>void;
      const offer=new Promise<PreparedEvaluation>((done,reject)=>{resolveOffer=done;rejectOffer=reject;});
      let allow!:(signal:AbortSignal)=>void,deny!:(reason:Error)=>void,captured=false,contributions:IndividualAgentDiscussionContribution[]=[];
      const permission=new Promise<AbortSignal>((done,reject)=>{allow=done;deny=reject;});void permission.catch(()=>{});
      const localAbort=new AbortController();let responseMeta:Record<string,unknown>={};let elapsed=0;
      const transport:ProviderFetch=async(url,init)=>{
        if(captured)throw new Error('EVALUATION_EXTRA_CALL_FORBIDDEN');captured=true;
        if(String(url)!=='https://api.openai.com/v1/responses'||init?.method!=='POST')throw new Error('EVALUATION_PROVIDER_ENDPOINT_INVALID');
        const body=JSON.parse(String(init.body));
        if(body.model!==c.model||body.tools||body.previous_response_id||body.conversation)throw new Error('EVALUATION_PROVIDER_PARAMETERS_INVALID');
        const context=JSON.parse(body.input).context;
        if(context.conversation.participantAgentIds.length!==1||context.executionBoundary.externalWritesAllowed!==false||context.executionBoundary.workflowCreationAllowed!==false)throw new Error('EVALUATION_EXECUTION_BOUNDARY_INVALID');
        const serializedRequest=JSON.stringify({...body,max_output_tokens:request.max_output_tokens,service_tier:'default',store:false});
        resolveOffer({serializedRequest,invoke:async signal=>{allow(signal);return completed;},cancel:async()=>{localAbort.abort();deny(new Error('EVALUATION_CANCELLED_BEFORE_SEND'));await job.catch(()=>{});}});
        const signal=await permission;const combined=AbortSignal.any([signal,localAbort.signal,...(init.signal?[init.signal]:[])]);
        if(combined.aborted)throw new Error('EVALUATION_CANCELLED_BEFORE_SEND');
        const started=performance.now();let response:Response;
        try{response=await Promise.race([input.transport(url,{...init,body:serializedRequest,signal:combined}),new Promise<never>((_,reject)=>{
          if(combined.aborted)reject(new Error('EVALUATION_ABORTED'));else combined.addEventListener('abort',()=>reject(new Error('EVALUATION_ABORTED')),{once:true});})]);}
        finally{elapsed=Math.round(performance.now()-started);}
        const parsedMeta=SafeResponseMeta.safeParse(await response.clone().json().catch(()=>null)),decoded=parsedMeta.success?parsedMeta.data:null;
        elapsed=Math.round(performance.now()-started);
        responseMeta={responseId:typeof decoded?.id==='string'&&/^[A-Za-z0-9_-]{1,120}$/.test(decoded.id)?decoded.id:null,
          reasoningTokens:decoded?.usage?.output_tokens_details?.reasoning_tokens??null};
        return response;
      };
      const discussion=new ConfiguredIndividualAgentDiscussionService(input.database,environment,transport);
      const port={discuss:async(...args:Parameters<typeof discussion.discuss>)=>{contributions=await discussion.discuss(...args);return contributions;}};
      const orchestrator=new AiTeamOrchestratorService(input.database,{execute:async()=>{throw new Error('EVALUATION_FORMAL_WORKFLOW_FORBIDDEN');}} as any,undefined,undefined,port);
      // Stable application request id: duplicate job resumes cannot create a second
      // employee request; the outer durable reservation still owns all attempts.
      const stable=sha(scope.fixtureId+c.id),requestId=`${stable.slice(0,8)}-${stable.slice(8,12)}-5${stable.slice(13,16)}-a${stable.slice(17,20)}-${stable.slice(20,32)}`;
      const job=orchestrator.ask({conversationType:'EMPLOYEE_WORKSPACE',workspaceAgentId:c.agent,message:c.prompt,requestId,uiLanguage:c.language==='en'?'en':'zh'});
      const completed:Promise<EvaluationResult>=job.then(async result=>{
        if(result.execution||result.decision.createdTaskId)throw new Error('EVALUATION_UNEXPECTED_WORKFLOW');
        if(!captured){
          if(result.decision.workflowState!=='EMPLOYEE_BUSINESS_REVIEW_REQUIRED')throw new Error('EVALUATION_APPLICATION_NO_PROVIDER_RESULT');
          resolveOffer({serializedRequest:'',skip:true,invoke:async()=>{throw new Error('ZERO_CALL_CASE');},cancel:async()=>{}});return {model:c.model,usage:{inputTokens:0,cachedInputTokens:0,cacheWriteTokens:0,outputTokens:0}};
        }
        const row=contributions[0];if(contributions.length!==1||!row?.executionEvidence||row.agentId!==c.agent)throw new Error('EVALUATION_EMPLOYEE_OUTPUT_MISSING');
        if(row.usage.cacheWriteTokens==null)throw new Error('EVALUATION_CACHE_WRITE_UNKNOWN');
        const estimatedCostUsd=estimateProviderUsageCost(row.usage);if(estimatedCostUsd===null)throw new Error('EVALUATION_PRICE_OR_TIER_UNKNOWN');
        const evidence={caseId:c.id,employee:c.agent,selectedModel:c.model,actualModel:row.model,inputTokens:row.usage.inputTokens,cachedInputTokens:row.usage.cachedInputTokens,cacheWriteTokens:row.usage.cacheWriteTokens,
          outputTokens:row.usage.outputTokens,totalTokens:row.usage.totalTokens,...responseMeta,latencyMs:elapsed,estimatedCostUsd,
          taskId:result.requestMessageId,conversationId:result.conversationId,...row.executionEvidence,
          quality:{structuredOutputValidated:true,groundingRefsValidated:true,humanBoundary:row.requiresHuman,replyCharacters:row.reply.length,replyDigest:sha(row.reply),humanScore:null,status:'PENDING_HUMAN_REAL_QUALITY'},
          realPaidCall:!!input.approval};
        await writeFile(join(scope.workspace,`evaluation-evidence-${c.id}.json`),JSON.stringify(evidence),{flag:'wx'});
        return {model:row.model,usage:{inputTokens:row.usage.inputTokens,cachedInputTokens:row.usage.cachedInputTokens,cacheWriteTokens:row.usage.cacheWriteTokens,outputTokens:row.usage.outputTokens}};
      });void completed.catch(()=>{});
      void completed.catch(()=>{if(!captured)rejectOffer(new Error('EVALUATION_APPLICATION_PREPARATION_FAILED'));});
      let timer:ReturnType<typeof setTimeout>|undefined;
      try{return await Promise.race([offer,new Promise<never>((_,reject)=>{timer=setTimeout(()=>{deny(new Error('EVALUATION_PREPARATION_TIMEOUT'));reject(new Error('EVALUATION_PREPARATION_TIMEOUT'));},10000);})]);}
      finally{if(timer)clearTimeout(timer);}
    }};
  return provider;
}
