import assert from "node:assert/strict";
import { readFileSync,readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { MissingInputService,MissingInputAnswersV1Schema,reportedMissingFields } from "../../core/missing-input/missing-input.service.js";
import { MissingBusinessInputError } from "../../core/agent-runtime/provider-request-boundary.js";
import { AdsSpecialistRuntimeAdapter } from "../../core/agent-runtime/adapters/ads-specialist-runtime.adapter.js";
import { FakeMarketingAgent } from "../../core/agent-runtime/adapters/fake-marketing-agent.js";
import { FakeBrandAgent } from "../../core/agent-runtime/adapters/fake-brand-agent.js";
import { FakeAdsAgent } from "../../core/agent-runtime/adapters/fake-ads-agent.js";
import { capturedMissingInputEvidence } from "../fixtures/phase-09-missing-input.js";
import { ControlledTestProviderAdapter } from "../../core/agent-runtime/providers/controlled-test-provider.adapter.js";
import { ConfiguredAgentExecutor } from "../../core/orchestrator/services/configured-agent-executor.js";
import { AgentPackageLoader } from "../../core/agent-packages/agent-package-loader.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import { SqlContextBuilderRepository } from "../../core/context-builder/repositories/sql-context-builder.repository.js";
import { companyBrainContent } from "../fixtures/phase-04.js";
import { createTestDatabase,createBaseWorkflow,markTestOpenAIConnected } from "../helpers/workflow-test-context.js";
import { missingInputMarkup,missingInputValidationIssues } from "../../apps/dashboard/public/missing-input.js";
import { taskDetailMarkup } from "../../apps/dashboard/public/task-detail.js";
import { DashboardDataService } from "../../apps/dashboard/dashboard-data.service.js";
import { createDashboardServer } from "../../apps/dashboard/server.js";
import { StudentCloudConfigurationContract } from "../../core/deployment-config/student-cloud-contract.js";
import { CloudUpgradeCoordinator } from "../../core/student-update/cloud-coordination.js";
const root=fileURLToPath(new URL("../../",import.meta.url));
const runIdFixture="00000000-0000-4000-8000-000000000001";
const keys=reportedMissingFields(capturedMissingInputEvidence.checklist);
const answers={cta_destination:{type:"WEBSITE",value:"https://example.test/development-only"},campaign_schedule:{start:"2026-10-01T10:00:00+08:00",end:"2026-10-02T10:00:00+08:00"},
  creative_paid_ads_authorization:{confirmed:true,assetReferences:["development-only-fixture-asset"],scope:"Synthetic memory-test authorization only, not real assets"},tracking_configuration:{type:"META_PIXEL",details:"development-only tracking fixture"}};

test("real captured failure maps exactly four business requirements, not future Human Approval; bilingual compact cards and closed technical detail",()=>{
  assert.deepEqual(keys,["cta_destination","campaign_schedule","creative_paid_ads_authorization","tracking_configuration"]);
  for(const language of ["zh","en"]){const html=missingInputMarkup({agentId:"ads-specialist",campaignName:"Original Campaign",request:{fields:keys,reason:"BLOCKED_MISSING_INPUT",sourceRunId:"trace"},developmentTest:true},language);
    assert.equal((html.match(/missing-input-card/g)??[]).length,4);
    assert.equal(html.split("<details")[0]!.includes("BLOCKED_MISSING_INPUT"),false);
    assert.ok(!html.includes("<details open"));
    assert.match(html,language==="zh"?/AI 广告投手需要你补充资料/:/AI Ads Specialist needs additional information/);
    assert.match(html,language==="zh"?/等待你补充资料/:/Waiting for your input/);
    assert.match(html,/Original Campaign/);
    assert.equal(html.includes("NexRep"),false);
  }
  const one=missingInputMarkup({request:{fields:["cta_destination"]}},"zh");assert.equal(one.includes('name="rights"'),false);
});

test("missing input schema rejects invalid dates, URLs, unrequested/unknown fields and untyped answers",()=>{
  assert.ok(MissingInputAnswersV1Schema.safeParse(answers).success);
  assert.ok(!MissingInputAnswersV1Schema.safeParse({...answers,cta_destination:{type:"WEBSITE",value:"javascript:bad"}}).success);
  assert.ok(!MissingInputAnswersV1Schema.safeParse({...answers,campaign_schedule:{start:answers.campaign_schedule.end,end:answers.campaign_schedule.start}}).success);
  assert.ok(!MissingInputAnswersV1Schema.safeParse({...answers,secret:"bad"}).success);
});

test("field-specific browser validation identifies the exact invalid field and required format",()=>{
  const view={request:{fields:keys}};
  const invalid={
    cta_destination:{type:"WHATSAPP",value:"WhatsApp via a social link (not a phone number)"},
    campaign_schedule:{start:"",end:""},
    creative_paid_ads_authorization:{confirmed:false,assetReferences:[],scope:""},
    tracking_configuration:{type:"NOT_CONFIGURED_YET",details:""},
  };
  const issues=missingInputValidationIssues(invalid,view,"zh");
  assert.deepEqual(new Set(issues.map(issue=>issue.code)),new Set([
    "WHATSAPP_PHONE_ONLY","SCHEDULE_REQUIRED","CREATIVE_RIGHTS_REQUIRED","ASSET_REFERENCE_REQUIRED",
    "CREATIVE_SCOPE_REQUIRED","TRACKING_NOT_CONFIGURED",
  ]));
  assert.match(issues.find(issue=>issue.code==="WHATSAPP_PHONE_ONLY")!.message,/只能填写电话号码.*\+12025550143/);
  assert.deepEqual(missingInputValidationIssues(answers,view,"en"),[]);
});

test("captured failure through memory Runtime: persist Human answers, resume same Task once, retain approval/trace; zero real execution",async()=>{
  const db=await createTestDatabase();const nativeFetch=globalThis.fetch;let networkCalls=0;
  globalThis.fetch=async()=>{networkCalls++;throw new Error("NETWORK_FORBIDDEN");};
  try{
    const base=await createBaseWorkflow(db),brain=new CompanyBrainRuntimeService(db);
    const draft=await brain.createDraft(base.companyBrainId,companyBrainContent("DEVELOPMENT TEST DATA: Missing Input UX"));await brain.activate(base.companyBrainId,draft.versionNumber);
    const marketing=await base.engine.runAgentTask(base.marketingTaskId,new FakeMarketingAgent());
    const marketingDecision=await base.engine.decideApproval(marketing.approvalId,"APPROVED","memory-test-reviewer");
    const brand=await base.engine.runAgentTask(marketingDecision.nextTaskId!,new FakeBrandAgent());
    const brandDecision=await base.engine.decideApproval(brand.approvalId,"APPROVED","memory-test-reviewer");const taskId=brandDecision.nextTaskId!;
    const adapter=new AdsSpecialistRuntimeAdapter(db,new AgentPackageLoader(root),"agents/ads-specialist",new ControlledTestProviderAdapter(async()=>{
      const fake=await new FakeAdsAgent().run({agentRunId:runIdFixture,campaignId:base.campaign.campaignId,campaignName:"Memory Development Test",campaignObjective:"Missing input UX",taskId,taskTitle:"Ads",attempt:1});
      const payload:any=fake.payload;payload.budget.currency="MYR";payload.launchPreparation.readiness=capturedMissingInputEvidence.readiness;payload.launchPreparation.checklist=structuredClone(capturedMissingInputEvidence.checklist);
      payload.sourceChecks.approvedCampaignBriefOutputId=marketing.outputId;payload.sourceChecks.approvedCreativePackageOutputId=brand.outputId;return payload;
    }));
    await assert.rejects(()=>base.engine.runAgentTask(taskId,adapter),MissingBusinessInputError);
    const run=(await db.query<{id:string}>("SELECT id FROM agent_runs WHERE task_id=$1",[taskId])).rows[0]!;
    const service=new MissingInputService(db,["synthetic-sensitive-value"]);await service.register(taskId,run.id,keys);
    const before=(await db.query("SELECT (SELECT count(*)::int FROM campaigns) campaigns,(SELECT count(*)::int FROM tasks) tasks,(SELECT count(*)::int FROM approvals) approvals,(SELECT count(*)::int FROM handoffs) handoffs,(SELECT count(*)::int FROM agent_runs) runs")).rows;
    const traceBefore=(await db.query("SELECT * FROM agent_run_context_traces WHERE task_id=$1",[taskId])).rows;
    await assert.rejects(()=>service.provide(taskId,{...answers,cta_destination:{type:"WEBSITE",value:"javascript:invalid"}}));
    await assert.rejects(()=>service.provide(taskId,{...answers,tracking_configuration:{type:"META_PIXEL",details:"synthetic-sensitive-value"}}));
    const partial=await service.provide(taskId,{...answers,creative_paid_ads_authorization:{...answers.creative_paid_ads_authorization,confirmed:false},tracking_configuration:{type:"NOT_CONFIGURED_YET",details:""}});
    assert.equal(partial.ready,false);assert.equal((await service.view(taskId)).status,"BLOCKED");
    const complete=await service.provide(taskId,answers);assert.equal(complete.ready,true);assert.equal(complete.agentExecuted,false);
    const view=await new MissingInputService(db).view(taskId);assert.equal(view.status,"READY");assert.equal(view.requiresRealResumeAuthorization,true);assert.deepEqual(view.answers,answers);
    await service.provide(taskId,answers); // idempotent refresh / double click
    await assert.rejects(()=>service.provide(taskId,{...answers,tracking_configuration:{type:"NOT_CONFIGURED_YET",details:""}}));
    await markTestOpenAIConnected(db);
    let authorizedProviderCalls=0;
    const executor={execute:async()=>{authorizedProviderCalls++;await db.query("UPDATE tasks SET status='AWAITING_APPROVAL',updated_at=CURRENT_TIMESTAMP WHERE id=$1",[taskId]);return {approvalId:"00000000-0000-4000-8000-000000000099"} as any;}};
    const dashboard=new DashboardDataService(db,()=>"2026-10-28T12:00:00.000Z",executor);
    const waiting=await dashboard.task(taskId);assert.equal(waiting.canRun,false);assert.equal(waiting.requiresRealResumeAuthorization,true);assert.equal(waiting.missingInputRequest.resolved,true);
    const taskContext={language:"zh",t:(value:string)=>value,taskDisplayName:(value:any)=>value.title,employeeName:(value:string)=>value,fmtDate:(value:string)=>value,pill:(value:string)=>value};
    const waitingMarkup=taskDetailMarkup(waiting,taskContext);assert.match(waitingMarkup,/资料已完整保存，等待Owner授权/);assert.match(waitingMarkup,/data-authorize-missing-input/);assert.doesNotMatch(waitingMarkup,/等待你补充资料/);
    const source=await new SqlContextBuilderRepository(db).getTaskSource(taskId);assert.deepEqual((source!.taskInput as any).confirmedTaskFacts.humanProvidedInputs,answers);
    await assert.rejects(()=>new ConfiguredAgentExecutor(db,{}).execute("ads-specialist",taskId),/separately authorized real resume/);
    const cloudConfiguration=new StudentCloudConfigurationContract(db,new CloudUpgradeCoordinator({assertReady(){}}));
    const server=createDashboardServer(db,undefined,{productionMode:true,ownerAuthorized:()=>true,
      cloudConfiguration});await new Promise<void>(done=>server.listen(0,"127.0.0.1",done));
    let resumesBeforeRecovery=0;
    try{
      const address=server.address() as {port:number};const url=`http://127.0.0.1:${address.port}/api/tasks/${taskId}/missing-input`;
      const shown=await nativeFetch(url),shownBody=await shown.json() as any;assert.equal(shown.status,200,JSON.stringify(shownBody));assert.deepEqual(shownBody.answers,answers);
      const saved=await nativeFetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(answers)});assert.equal(saved.status,200);assert.equal((await saved.json() as any).agentExecuted,false);
      const invalid=await nativeFetch(url,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({unknown:"bad"})});assert.equal(invalid.status,400);
      const invalidBody=await invalid.json() as any;assert.equal(invalidBody.code,"MISSING_INPUT_VALIDATION_FAILED");assert.ok(Array.isArray(invalidBody.validation));
      const authorize=await nativeFetch(`${url}/authorize`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({confirmed:true})});assert.equal(authorize.status,200);assert.equal((await authorize.json() as any).agentExecuted,false);assert.equal(authorizedProviderCalls,0);
      const authorizedAgain=await nativeFetch(`${url}/authorize`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({confirmed:true})});assert.equal(authorizedAgain.status,200);assert.equal((await authorizedAgain.json() as any).alreadyAuthorized,true);assert.equal(authorizedProviderCalls,0);
      resumesBeforeRecovery=Number((await db.query<{count:number}>("SELECT count(*)::int count FROM activity_events WHERE event_type='WORKFLOW_RESUMED' AND payload->>'taskId'=$1",[taskId])).rows[0]!.count);
      await db.query("UPDATE tasks SET status='BLOCKED' WHERE id=$1",[taskId]);
      await db.query("UPDATE campaign_stages SET status='BLOCKED' WHERE id=(SELECT campaign_stage_id FROM tasks WHERE id=$1)",[taskId]);
      await db.query(`UPDATE agent_runs SET error=$2::jsonb WHERE id=(SELECT id FROM agent_runs WHERE task_id=$1 ORDER BY attempt DESC LIMIT 1)`,[
        taskId,JSON.stringify({code:"AGENT_EXECUTION_FAILED",message:"safe synthetic pre-provider block",details:{
          adsValidation:{reasonCode:"RESOLVED_FIELD_REPORTED_MISSING",normalizedFields:["tracking_configuration"],providerOutputValidated:false},
        }}),
      ]);
      const recovery=await (await nativeFetch(`http://127.0.0.1:${address.port}/api/tasks/${taskId}`)).json() as any;
      assert.equal(recovery.authorizedBlockedRecoveryReady,true,JSON.stringify(recovery));assert.equal(recovery.requiresRealResumeAuthorization,true);
      assert.equal(recovery.inputAuthorityFailure,null);assert.match(taskDetailMarkup(recovery,taskContext),/授权重新运行/);
      const recover=await nativeFetch(`${url}/authorize`,{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({confirmed:true})});
      assert.equal(recover.status,200);const recovered=await recover.json() as any;assert.equal(recovered.resumed,true);assert.equal(recovered.agentExecuted,false);assert.equal(authorizedProviderCalls,0);
      const runnable=await (await nativeFetch(`http://127.0.0.1:${address.port}/api/tasks/${taskId}`)).json() as any;assert.equal(runnable.canRun,true);assert.equal(runnable.requiresRealResumeAuthorization,false);
      const runnableMarkup=taskDetailMarkup(runnable,taskContext);assert.match(runnableMarkup,/data-run-task/);assert.doesNotMatch(runnableMarkup,/data-authorize-missing-input/);
      const run=await dashboard.runTask(taskId,{confirmed:true});assert.equal(run.approvalId,"00000000-0000-4000-8000-000000000099");assert.equal(authorizedProviderCalls,1);
      await assert.rejects(()=>dashboard.runTask(taskId,{confirmed:true}),/Task prerequisites are not ready/);assert.equal(authorizedProviderCalls,1);
      assert.equal((await dashboard.task(taskId)).status,"AWAITING_APPROVAL");
    }finally{await new Promise<void>(done=>server.close(()=>done()));}
    const after=(await db.query("SELECT (SELECT count(*)::int FROM campaigns) campaigns,(SELECT count(*)::int FROM tasks) tasks,(SELECT count(*)::int FROM approvals) approvals,(SELECT count(*)::int FROM handoffs) handoffs,(SELECT count(*)::int FROM agent_runs) runs")).rows;
    assert.deepEqual(after,before);assert.deepEqual((await db.query("SELECT * FROM agent_run_context_traces WHERE task_id=$1",[taskId])).rows,traceBefore);
    const resumes=await db.query<{count:number}>("SELECT count(*)::int count FROM activity_events WHERE event_type='WORKFLOW_RESUMED' AND payload->>'taskId'=$1",[taskId]);assert.equal(resumes.rows[0]!.count,resumesBeforeRecovery+1);
    assert.equal(networkCalls,0);
  }finally{globalThis.fetch=nativeFetch;await db.close();}
});

test("missing input UI posts only Human inputs, never routes or runs a provider; responsive card rules",()=>{
  const js=readFileSync(resolve(root,"apps/dashboard/public/missing-input.js"),"utf8"),css=readFileSync(resolve(root,"apps/dashboard/public/styles.css"),"utf8");
  assert.ok(!js.includes("/api/ask"));assert.ok(!js.includes("openai.com"));assert.ok(!js.includes("facebook.com"));assert.match(js,/novalidate/);
  assert.match(css,/@media\(max-width:900px\)\{\.missing-input-grid\{grid-template-columns:minmax\(0,1fr\)/);
});
