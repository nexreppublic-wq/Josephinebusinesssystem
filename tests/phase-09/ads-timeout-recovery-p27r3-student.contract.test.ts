import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { DashboardDataService } from "../../apps/dashboard/dashboard-data.service.js";
import { mountTaskDetail, taskDetailMarkup } from "../../apps/dashboard/public/task-detail.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import { FakeBrandAgent } from "../../core/agent-runtime/adapters/fake-brand-agent.js";
import { FakeMarketingAgent } from "../../core/agent-runtime/adapters/fake-marketing-agent.js";
import {
  ADS_TIMEOUT_RECOVERY_CONFIRMATION_PHRASE,
  adsTimeoutRecoveryEvidence,
} from "../../core/missing-input/ads-timeout-recovery.js";
import { MissingInputService } from "../../core/missing-input/missing-input.service.js";
import {
  ADS_FORMAL_WORKFLOW_MAX_OUTPUT_TOKENS,
  ADS_FORMAL_WORKFLOW_PROVIDER_TIMEOUT_MS,
  FORMAL_WORKFLOW_MAX_INPUT_TOKENS,
  formalWorkflowProviderMaxOutputTokens,
  formalWorkflowProviderTimeoutMs,
} from "../../core/orchestrator/services/configured-agent-executor.js";
import { composeProviderRequestBoundary } from "../../core/agent-runtime/provider-request-boundary.js";
import { ProviderUsageService } from "../../core/usage/provider-usage.service.js";
import { assertTaskCostWithinLimit } from "../../core/usage/task-cost-guard.js";
import { companyBrainContent } from "../fixtures/phase-04.js";
import { createBaseWorkflow, createTestDatabase, markTestOpenAIConnected } from "../helpers/workflow-test-context.js";

const root=fileURLToPath(new URL("../../",import.meta.url));

const timeoutUsage=(taskId:string,campaignId:string)=>({schemaVersion:"1.0.0" as const,callKey:`student-p27r3:${taskId}`,
  timestamp:"2026-11-01T07:48:47.304Z",agentKey:"ads-specialist",provider:"openai",model:"gpt-6-luna",
  reasoningEffort:"high" as const,inputTokens:null,cachedInputTokens:null,cacheWriteTokens:null,outputTokens:null,totalTokens:null,
  estimatedCostUsd:null,actualCostUsd:null,billingCurrency:"USD" as const,usageCategory:"validation" as const,
  purpose:"Student P27R3 SYNTHETIC timeout recovery",taskId,campaignId,requestInputUpperBoundTokens:128000,
  requestDiagnostics:{requestedModel:"gpt-6-luna",projectRef:null,httpAttempted:true,httpStatus:null,providerCode:null,
    providerType:null,failureCode:"TIMEOUT",retryCount:0 as const},outcome:"failure" as const,providerResponseId:null,
  origin:"runtime" as const,source:"provider-adapter"});

const timeoutEvidence=(overrides:Partial<Parameters<typeof adsTimeoutRecoveryEvidence>[0]>={})=>{
  const taskId=randomUUID(),runId=randomUUID(),campaignId=randomUUID();
  return adsTimeoutRecoveryEvidence({taskId,assignedAgentId:"ads-specialist",taskStatus:"BLOCKED",stageStatus:"BLOCKED",
    upstreamApproved:true,sourceRunId:runId,sourceRunStartedAt:"2026-11-01T07:47:47.000Z",
    sourceRunFinishedAt:"2026-11-01T07:48:48.000Z",latestRunStatus:"FAILED",latestRunError:{details:{formalWorkflowFailure:{
      stage:"PROVIDER_HTTP",code:"TIMEOUT",httpAttempted:true,providerHttpStatus:null,
      providerModel:"gpt-6-luna",validationFieldPath:null}}},latestRunHasOutput:false,latestRunHasApproval:false,
    latestUsageRecord:timeoutUsage(taskId,campaignId),...overrides});
};

test("Student P27R3 SYNTHETIC: Ads alone gets the larger bounded output and timeout budgets",()=>{
  assert.equal(ADS_FORMAL_WORKFLOW_PROVIDER_TIMEOUT_MS,180_000);
  assert.equal(ADS_FORMAL_WORKFLOW_MAX_OUTPUT_TOKENS,16_384);
  assert.equal(formalWorkflowProviderTimeoutMs("ads-specialist",60_000),180_000);
  assert.equal(formalWorkflowProviderTimeoutMs("marketing-manager",60_000),60_000);
  assert.equal(formalWorkflowProviderTimeoutMs("brand-ambassador",undefined),undefined);
  assert.equal(formalWorkflowProviderMaxOutputTokens("ads-specialist"),16_384);
  assert.equal(formalWorkflowProviderMaxOutputTokens("marketing-manager"),8_192);
  assert.equal(formalWorkflowProviderMaxOutputTokens("brand-ambassador"),8_192);
  // Formal input bound is 192,000 tokens (Owner FIX6 parity); the worst case must stay under the unchanged US$0.25 gate.
  const conservativeMaximumCost=assertTaskCostWithinLimit({model:"gpt-6-luna",inputTokens:FORMAL_WORKFLOW_MAX_INPUT_TOKENS,
    maxOutputTokens:ADS_FORMAL_WORKFLOW_MAX_OUTPUT_TOKENS,maxCostUsd:.25});
  assert.ok(conservativeMaximumCost<.25);
  const adsBoundary=composeProviderRequestBoundary({agentId:"ads-specialist"} as any);
  assert.match(adsBoundary,/Keep the structured response concise without changing its contract/);
  assert.match(adsBoundary,/never omit required schema fields/);
  const source=readFileSync(`${root}/core/orchestrator/services/configured-agent-executor.ts`,"utf8");
  assert.match(source,/maxOutputTokens:formalWorkflowProviderMaxOutputTokens\(agentId\),maxInputTokens:FORMAL_WORKFLOW_MAX_INPUT_TOKENS/);
  assert.match(source,/safeFailureEvidence:\(\)=>provider\.safeFailureEvidence/);
  const ui=readFileSync(`${root}/apps/dashboard/public/task-detail.js`,"utf8");
  // v2.3.3 M7 (copied from Owner FIX6 task-detail.js:48-53): a button confirm() sends the phrase for the Owner;
  // the backend gate still requires the exact phrase (missing-input.service.ts).
  assert.match(ui,/if\(!confirm\(taskText\('timeoutConfirm',ctx\.language\)\)\)return;/);
  assert.match(ui,/confirmationPhrase:ADS_TIMEOUT_RECOVERY_CONFIRMATION_PHRASE/);
  assert.doesNotMatch(ui,/prompt\(/);
});

test("Student P27R3 SYNTHETIC: recovery evidence is exact and fails closed outside the approved TIMEOUT state",()=>{
  const accepted=timeoutEvidence();
  assert.equal(accepted?.latestFailure.stage,"PROVIDER_HTTP");
  assert.equal(accepted?.latestFailure.code,"TIMEOUT");
  assert.equal(accepted?.latestFailure.httpAttempted,true);
  assert.equal(accepted?.previousCostStatus,"UNKNOWN");
  assert.equal(timeoutEvidence({taskStatus:"READY"}),null);
  assert.equal(timeoutEvidence({stageStatus:"READY"}),null);
  assert.equal(timeoutEvidence({upstreamApproved:false}),null);
  assert.equal(timeoutEvidence({latestRunStatus:"SUCCEEDED"}),null);
  assert.equal(timeoutEvidence({latestRunHasOutput:true}),null);
  assert.equal(timeoutEvidence({latestRunHasApproval:true}),null);
  assert.equal(timeoutEvidence({latestRunError:{details:{formalWorkflowFailure:{stage:"PROVIDER_CONFIGURATION",code:"TIMEOUT",
    httpAttempted:false,providerHttpStatus:null,providerModel:"gpt-6-luna",validationFieldPath:null}}}}),null);
});

test("Student P27R3 SYNTHETIC: existing TIMEOUT Task without missing-input record is authorized once without Provider replay",async()=>{
  const db=await createTestDatabase();
  try{
    const base=await createBaseWorkflow(db),brain=new CompanyBrainRuntimeService(db);
    const draft=await brain.createDraft(base.companyBrainId,companyBrainContent("Student P27R3 timeout recovery"));
    await brain.activate(base.companyBrainId,draft.versionNumber);
    const marketing=await base.engine.runAgentTask(base.marketingTaskId,new FakeMarketingAgent());
    const marketingDecision=await base.engine.decideApproval(marketing.approvalId,"APPROVED","synthetic-reviewer");
    const brand=await base.engine.runAgentTask(marketingDecision.nextTaskId!,new FakeBrandAgent());
    const brandDecision=await base.engine.decideApproval(brand.approvalId,"APPROVED","synthetic-reviewer");
    const taskId=brandDecision.nextTaskId!,runId=randomUUID(),now="2026-11-01T07:48:47.304Z";
    const task=(await db.query<any>("SELECT campaign_id,campaign_stage_id,metadata FROM tasks WHERE id=$1",[taskId])).rows[0]!;
    const metadata={...task.metadata};
    delete metadata.missingInputRequest;
    delete metadata.missingInputResumeAwaitingAuthorization;
    await db.query("UPDATE tasks SET status='BLOCKED',metadata=$2::jsonb WHERE id=$1",[taskId,JSON.stringify(metadata)]);
    await db.query("UPDATE campaign_stages SET status='BLOCKED' WHERE id=$1",[task.campaign_stage_id]);
    await db.query(`INSERT INTO agent_runs(id,schema_version,agent_id,campaign_id,task_id,status,attempt,idempotency_key,input,
      started_at,finished_at,error,metadata,created_at) VALUES($1,'1.0.0','ads-specialist',$2,$3,'FAILED',1,$4,'{}'::jsonb,$5,$5,$6::jsonb,'{}'::jsonb,$5)`,
      [runId,task.campaign_id,taskId,`student-p27r3-${taskId}`,now,JSON.stringify({code:"TIMEOUT",message:"safe synthetic timeout",details:{
        formalWorkflowFailure:{stage:"PROVIDER_HTTP",code:"TIMEOUT",httpAttempted:true,providerHttpStatus:null,
          providerModel:"gpt-6-luna",validationFieldPath:null}}})]);
    await new ProviderUsageService(db).ingest(timeoutUsage(taskId,task.campaign_id));
    await markTestOpenAIConnected(db);
    const dashboard=new DashboardDataService(db,()=>"2026-11-01T07:50:00.000Z",null);
    const view=await dashboard.task(taskId);
    assert.equal(view.status,"BLOCKED");
    assert.equal(view.stageStatus,"BLOCKED");
    assert.equal(view.blockers.length,0);
    assert.equal(view.canRun,false);
    assert.equal(view.requiresRealResumeAuthorization,true);
    assert.equal(view.missingInputRequest,null);
    assert.equal(view.latestRunFailure?.stage,"PROVIDER_HTTP");
    assert.equal(view.latestRunFailure?.code,"TIMEOUT");
    assert.equal(view.adsTimeoutRecovery?.previousCostStatus,"UNKNOWN");
    const renderContext={language:"zh",t:(v:string)=>v,taskDisplayName:(v:any)=>v.title,
      employeeName:(v:string)=>v,fmtDate:(v:string)=>v,pill:(v:string)=>v};
    const markup=taskDetailMarkup(view,renderContext);
    assert.match(markup,/PROVIDER_HTTP \/ TIMEOUT/);
    assert.match(markup,/上一笔费用：UNKNOWN/);
    assert.match(markup,/data-authorize-ads-timeout/);
    assert.doesNotMatch(markup,/检查补充资料请求/);
    const service=new MissingInputService(db,[],()=>"2026-11-01T07:51:00.000Z");
    await assert.rejects(()=>service.authorizeProviderResume(taskId,"preview-owner"),/ADS_TIMEOUT_RECOVERY_CONFIRMATION_REQUIRED/);
    const beforeRuns=Number((await db.query<{count:number}>("SELECT count(*)::int count FROM agent_runs WHERE task_id=$1",[taskId])).rows[0]!.count);
    // M7: the Owner presses the button. Cancel sends nothing; OK sends the phrase, and the real backend gate decides.
    const posts:any[]=[];let uiResult:any=null;
    const nodes=new Map<string,any>();
    const app={html:"",set innerHTML(value:string){this.html=value;nodes.clear();},get innerHTML(){return this.html;},
      querySelector(selector:string){
        if(!this.html.includes(selector.slice(1,-1)))return null;
        if(!nodes.has(selector))nodes.set(selector,{dataset:{},textContent:"",disabled:false,onclick:null});
        return nodes.get(selector);
      }};
    const ctx={...renderContext,app,api:async(path:string,init?:{method?:string;body?:string})=>{
      if(path==="/api/assets/session")return {};
      if(path===`/api/tasks/${taskId}`&&!init)return view;
      if(path===`/api/tasks/${taskId}/missing-input/authorize`&&init?.method==="POST"){
        const body=JSON.parse(init.body!);posts.push(body);
        uiResult=await service.authorizeProviderResume(taskId,"preview-owner",{confirmationPhrase:body.confirmationPhrase});
        return uiResult;
      }
      throw new Error(`unexpected synthetic route ${path}`);
    }};
    const confirmed:string[]=[];const previousConfirm=(globalThis as any).confirm;
    try{
      (globalThis as any).confirm=(text:string)=>{confirmed.push(text);return false;};
      await mountTaskDetail(ctx,taskId);
      await app.querySelector("[data-authorize-ads-timeout]").onclick();
      assert.equal(posts.length,0,"Cancel sends no authorization request");
      assert.match(confirmed[0]!,/是否仅授权一次新的调用/);
      assert.equal(app.querySelector("[data-authorize-ads-timeout]").disabled,false);
      (globalThis as any).confirm=(text:string)=>{confirmed.push(text);return true;};
      await app.querySelector("[data-authorize-ads-timeout]").onclick();
    }finally{(globalThis as any).confirm=previousConfirm;}
    assert.deepEqual(posts,[{confirmed:true,confirmationPhrase:ADS_TIMEOUT_RECOVERY_CONFIRMATION_PHRASE}]);
    assert.equal(app.querySelector("[data-task-result]").dataset.state,"authorized");
    const result=uiResult;
    assert.equal(result.resumed,true);
    assert.equal(result.authorizedNewCalls,1);
    assert.equal(result.automaticReplayAllowed,false);
    assert.equal(result.agentExecuted,false);
    assert.equal(result.previousCostStatus,"UNKNOWN");
    assert.equal((await db.query<{status:string}>("SELECT status FROM tasks WHERE id=$1",[taskId])).rows[0]!.status,"READY");
    assert.equal(Number((await db.query<{count:number}>("SELECT count(*)::int count FROM agent_runs WHERE task_id=$1",[taskId])).rows[0]!.count),beforeRuns);
    const marker=(await db.query<{marker:any}>("SELECT metadata->'adsTimeoutRecoveryAuthorization' marker FROM tasks WHERE id=$1",[taskId])).rows[0]!.marker;
    assert.equal(marker.sourceRunId,runId);
    assert.equal(marker.previousCostStatus,"UNKNOWN");
    assert.equal(marker.authorizedNewCalls,1);
    assert.equal(marker.automaticReplayAllowed,false);
    const again=await service.authorizeProviderResume(taskId,"preview-owner",{confirmationPhrase:ADS_TIMEOUT_RECOVERY_CONFIRMATION_PHRASE});
    assert.equal(again.alreadyAuthorized,true);
    assert.equal(again.agentExecuted,false);
  }finally{await db.close();}
});
