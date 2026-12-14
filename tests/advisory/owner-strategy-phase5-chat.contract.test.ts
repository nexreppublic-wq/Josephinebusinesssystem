import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createDashboardServer } from "../../apps/dashboard/server.js";
import { ownerStrategySessionMarkup } from "../../apps/dashboard/public/owner-strategy-chat.js";
import { ControlledAdvisoryProviderFactory } from "../../core/advisory/providers/controlled-advisory-provider.adapter.js";
import { OwnerStrategyRunWorker } from "../../core/advisory/workers/owner-strategy-run.worker.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import { DeploymentConfigurationV1Schema, PortableConfigurationDefaults } from "../../core/deployment-config/configuration.js";
import { AdvisoryProviderInputV1Schema } from "../../schemas/advisory/v1/advisory-provider.schema.js";
import type { AdsEvidenceContributionV1, BrandDirectionContributionV1 } from "../../schemas/advisory/v1/strategy-contribution.schema.js";
import type { MarketingSynthesisProviderOutputV1 } from "../../schemas/advisory/v1/marketing-synthesis-provider-output.schema.js";
import { OwnerStrategyChatViewV1Schema } from "../../schemas/advisory/v1/owner-strategy-chat.schema.js";
import { companyBrainContent } from "../fixtures/phase-04.js";
import { createBaseWorkflow, createTestDatabase } from "../helpers/workflow-test-context.js";

const NOW="2026-09-30T06:00:00.000Z";

function outputFor(value:unknown){
  const input=AdvisoryProviderInputV1Schema.parse(value);
  const common={schemaVersion:"1.0.0" as const,contributionId:input.contributionId,sessionId:input.sessionId,runId:input.runId,workingLanguage:input.context.workspace.aiWorkingLanguage,sourceReferences:input.context.sourceReferences,generatedAt:NOW,metadata:{}};
  if(input.contributionType==="ADS_EVIDENCE")return {schemaVersion:"1.0.0" as const,contributionType:"ADS_EVIDENCE" as const,agentId:"ads-specialist" as const,workingLanguage:"zh" as const,evidenceObservations:[],findings:["已保存证据有限。"],recommendations:["先做小规模受控广告测试。"],limitations:["Leads/CPL 不可用。"],leadCplSafetyStatement:"Leads/CPL unavailable.",writeCapabilityUsed:false as const,metaActionsExecuted:false as const};
  if(input.contributionType==="BRAND_DIRECTION")return {...common,contributionType:"BRAND_DIRECTION" as const,agentId:"brand-ambassador" as const,audienceInterpretation:["需要实用 AI 流程的企业主。"],contentPillars:["教育","实证"],channelDirections:["短内容"],creativeGuardrails:["不夸大成果"],productionPrompts:[{kind:"IMAGE_PROMPT" as const,prompt:"文字版课堂场景制作提示词。"}],assumptions:[],unknowns:["日期待确认"],assetsGenerated:false as const} satisfies BrandDirectionContributionV1;
  const ads=input.specialistContributions.find((item):item is AdsEvidenceContributionV1=>item.contributionType==="ADS_EVIDENCE");
  const brand=input.specialistContributions.find((item):item is BrandDirectionContributionV1=>item.contributionType==="BRAND_DIRECTION");
  assert.ok(ads);assert.ok(brand);
  return {schemaVersion:"1.0.0" as const,workingLanguage:"zh" as const,answer:{schemaVersion:"1.0.0" as const,workingLanguage:"zh" as const,title:"十月 Content + Ads Strategy",executiveSummary:"先用教育内容建立信任，再以受控广告验证。",businessContextUsed:["Company Brain 已保存业务方向"],recommendedStrategy:"内容与广告采用同一信息主轴。",priorityActions:[{priority:1,action:"确认受众",rationale:"避免猜测。",ownerDecisionRequired:true}],contentStrategy:{summary:"教育内容优先。",directions:brand.contentPillars},adsStrategy:{summary:"小规模验证。",recommendations:ads.recommendations,evidenceLimitations:ads.limitations},measurementPlan:[{metric:"CTR",target:null,dataSource:"已保存 Meta 资料",limitation:"Leads/CPL 不可用"}],assumptions:[],unknowns:brand.unknowns,risks:["不把点击当 Leads"],ownerDecisionsRequired:["确认十月日期"],campaignProposal:null}} satisfies MarketingSynthesisProviderOutputV1;
}

async function fixture(){
  const database=await createTestDatabase();const base=await createBaseWorkflow(database);
  const brain=new CompanyBrainRuntimeService(database,{now:()=>NOW});const draft=await brain.createDraft(base.companyBrainId,companyBrainContent("Phase Five"));await brain.activate(base.companyBrainId,draft.versionNumber);
  const config=DeploymentConfigurationV1Schema.parse({...PortableConfigurationDefaults,language:{interface:"zh",aiWorking:"zh"},business:{currency:"MYR"}});
  await database.query("INSERT INTO deployment_configuration(singleton,content,revision) VALUES(true,$1::jsonb,1)",[JSON.stringify(config)]);
  // This is an offline feature-contract fixture. Production-mode Cloud License
  // enforcement has its own tests and would correctly block this synthetic DB.
  const server=createDashboardServer(database,undefined,{productionMode:false,ownerAuthorized:()=>true});await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  const address=server.address();if(!address||typeof address==="string")throw new Error("Test server unavailable.");
  const request=async(path:string,init?:RequestInit)=>{const response=await fetch(`http://127.0.0.1:${address.port}${path}`,{...init,headers:{"content-type":"application/json"}});const body=await response.json();assert.equal(response.ok,true,JSON.stringify(body));return {status:response.status,body:body as any};};
  const api=async(path:string,init?:RequestInit)=>(await request(path,init)).body;
  return {database,server,api,request};
}

test("Phase 5 Team Chat acknowledges durable QUEUED work before asynchronous execution, delivers exactly once, and resumes after reload",async t=>{
  const value=await fixture();
  try{
    const before=(await value.database.query<Record<string,number>>(`SELECT (SELECT count(*)::int FROM campaigns) campaigns,(SELECT count(*)::int FROM tasks) tasks,(SELECT count(*)::int FROM approvals) approvals,(SELECT count(*)::int FROM handoffs) handoffs`)).rows[0];
    const requestId=crypto.randomUUID(),conversationId=crypto.randomUUID();
    let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve;});let first=true;
    const factory=new ControlledAdvisoryProviderFactory(async(_definition,request)=>{if(first){first=false;await gate;}return outputFor(request.context);},()=>NOW);
    const responseStarted=performance.now();
    const response=await value.request("/api/ask",{method:"POST",body:JSON.stringify({message:"根据最近广告表现，为十月制定 Content + Ads Strategy。",requestId,conversationId,conversationType:"AI_TEAM",uiLanguage:"zh",outputLanguage:null})});
    const responseMs=performance.now()-responseStarted,ask=response.body;
    t.diagnostic(`Owner Strategy acknowledgement diagnostic: ${responseMs.toFixed(3)}ms (telemetry only; not a product SLA)`);
    assert.equal(response.status,201);assert.ok(ask.advisorySessionId);assert.equal(ask.advisoryStatus,"QUEUED");assert.equal(factory.providers.length,0);
    const staged=(await value.database.query<{sessionStatus:string;runStatus:string;sourceCount:number;contributionCount:number;finalContributionId:string|null;finalResponseMessageId:string|null}>(`SELECT s.status AS "sessionStatus",r.status AS "runStatus",
      (SELECT count(*)::int FROM owner_strategy_context_sources x WHERE x.run_id=r.run_id) AS "sourceCount",
      (SELECT count(*)::int FROM owner_strategy_contributions c WHERE c.run_id=r.run_id) AS "contributionCount",
      s.final_contribution_id AS "finalContributionId",s.final_response_message_id AS "finalResponseMessageId"
      FROM owner_strategy_sessions s JOIN owner_strategy_runs r ON r.session_id=s.session_id
      WHERE s.session_id=$1 AND r.attempt=1`,[ask.advisorySessionId])).rows[0];
    assert.ok(staged);assert.equal(staged.sessionStatus,"QUEUED");assert.equal(staged.runStatus,"QUEUED");assert.ok(staged.sourceCount>=3);
    assert.equal(staged.contributionCount,0);assert.equal(staged.finalContributionId,null);assert.equal(staged.finalResponseMessageId,null);
    const acknowledgement=(await value.database.query<{messages:number;decisions:number}>(`SELECT
      (SELECT count(*)::int FROM messages WHERE conversation_id=$1 AND metadata->>'advisorySessionId'=$2) AS messages,
      (SELECT count(*)::int FROM routing_decisions WHERE request_id=$3 AND metadata->>'advisorySessionId'=$2) AS decisions`,
      [conversationId,ask.advisorySessionId,requestId])).rows[0];
    assert.deepEqual(acknowledgement,{messages:1,decisions:1});
    const worker=new OwnerStrategyRunWorker(value.database,factory,{workerId:"phase5"});const running=worker.runOnce();
    let inFlight:any=null;
    for(let attempt=0;attempt<100;attempt++){
      inFlight=await value.api(`/api/advisory-sessions/${(ask as any).advisorySessionId}`);
      if(inFlight.progress.find((item:any)=>item.key==="ADS_EVIDENCE").state==="RUNNING")break;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    assert.equal(inFlight.progress.find((item:any)=>item.key==="ADS_EVIDENCE").state,"RUNNING");
    assert.equal(inFlight.progress.find((item:any)=>item.key==="BRAND_DIRECTION").state,"PENDING");
    assert.equal(inFlight.answer,null);
    release();assert.equal((await running).status,"SUCCEEDED");
    const completed=await value.api(`/api/advisory-sessions/${(ask as any).advisorySessionId}`);
    assert.equal(completed.status,"SUCCEEDED");assert.match(completed.answer.executiveSummary,/教育内容/);
    assert.deepEqual(completed.contributors,["ads-specialist","brand-ambassador","marketing-manager"]);
    const reload=await value.api(`/api/conversations/${conversationId}`);
    assert.equal(reload.advisorySessions.length,1);assert.equal(reload.advisorySessions[0].answer.title,"十月 Content + Ads Strategy");
    assert.equal(reload.messages.filter((message:any)=>message.metadata.messageKind==="OWNER_STRATEGY_FINAL").length,1);
    const duplicate=await value.api("/api/ask",{method:"POST",body:JSON.stringify({message:"根据最近广告表现，为十月制定 Content + Ads Strategy。",requestId,conversationId,conversationType:"AI_TEAM",uiLanguage:"zh",outputLanguage:null})});
    assert.equal(duplicate.duplicate,true);assert.equal(duplicate.advisorySessionId,(ask as any).advisorySessionId);
    assert.equal((await worker.runOnce()).status,"IDLE");assert.equal(factory.providers.reduce((sum,provider)=>sum+provider.calls,0),3);
    const after=(await value.database.query<Record<string,number>>(`SELECT (SELECT count(*)::int FROM campaigns) campaigns,(SELECT count(*)::int FROM tasks) tasks,(SELECT count(*)::int FROM approvals) approvals,(SELECT count(*)::int FROM handoffs) handoffs`)).rows[0];
    assert.deepEqual(after,before);

    await value.database.query(`UPDATE owner_strategy_sessions SET
      metadata=jsonb_set(metadata || $2::jsonb,'{phase2Context,metaEvidence}',$3::jsonb,true) WHERE session_id=$1`,[(ask as any).advisorySessionId,JSON.stringify({companyBrainCertificationSource:"TEMP 0.1 / HUMAN_REVIEW_PENDING / NEXREP_ONLY",companyBrainDisplayVersion:"TEMP 0.1",requestedMetaRange:{since:"2026-09-01",until:"2026-09-30"},actualMetaRange:{since:"2026-09-15",until:"2026-09-21"},leadCplSafety:{leadsAvailable:false,cplAvailable:false}}),JSON.stringify({used:true,dateRange:{since:"2026-09-15",until:"2026-09-21"},freshness:"STALE"})]);
    const warned=await value.api(`/api/advisory-sessions/${(ask as any).advisorySessionId}`);
    assert.deepEqual(warned.warnings,["COMPANY_BRAIN_REVIEW_PENDING","META_STALE","META_RANGE_INCOMPLETE","LEADS_UNAVAILABLE","CPL_UNAVAILABLE"]);
    assert.equal(JSON.stringify(warned).includes("sourceDigestSha256"),false);
  }finally{await new Promise<void>(resolve=>value.server.close(()=>resolve()));await value.database.close();}
});

test("Phase 5 failed advisory has no fake answer and explicit Human retry uses the Phase 4 contract",async()=>{
  const value=await fixture();
  try{
    const ask=await value.api("/api/ask",{method:"POST",body:JSON.stringify({message:"请规划十月 Content + Ads Strategy。",requestId:crypto.randomUUID(),conversationId:crypto.randomUUID(),conversationType:"AI_TEAM",uiLanguage:"zh",outputLanguage:null})});
    const factory=new ControlledAdvisoryProviderFactory(()=>({invalid:true}),()=>NOW);
    const worker=new OwnerStrategyRunWorker(value.database,factory);assert.equal((await worker.runOnce()).status,"FAILED");
    const failed=await value.api(`/api/advisory-sessions/${ask.advisorySessionId}`);assert.equal(failed.status,"FAILED");assert.equal(failed.answer,null);assert.equal(failed.retry.allowed,true);
    const runsBefore=(await value.database.query<{count:number}>("SELECT count(*)::int count FROM owner_strategy_runs WHERE session_id=$1",[ask.advisorySessionId])).rows[0]!.count;
    const retry=await value.api(`/api/advisory-sessions/${ask.advisorySessionId}/retry`,{method:"POST",body:JSON.stringify({confirm:true,possiblePriorCostAcknowledged:true})});
    assert.equal(retry.status,"QUEUED");assert.equal(factory.providers.reduce((sum,provider)=>sum+provider.calls,0),1);
    const runsAfter=(await value.database.query<{count:number}>("SELECT count(*)::int count FROM owner_strategy_runs WHERE session_id=$1",[ask.advisorySessionId])).rows[0]!.count;
    assert.equal(runsAfter,runsBefore+1);
  }finally{await new Promise<void>(resolve=>value.server.close(()=>resolve()));await value.database.close();}
});

test("Phase 5 presentation is bilingual, mobile-safe, sanitized, and exposes no Phase 6 conversion action",async()=>{
  const [source,css,zh,en]=await Promise.all([
    readFile(new URL("../../apps/dashboard/public/owner-strategy-chat.js",import.meta.url),"utf8"),
    readFile(new URL("../../apps/dashboard/public/styles.css",import.meta.url),"utf8"),
    readFile(new URL("../../apps/dashboard/public/locales/zh.json",import.meta.url),"utf8"),
    readFile(new URL("../../apps/dashboard/public/locales/en.json",import.meta.url),"utf8"),
  ]);
  const zhDictionary=JSON.parse(zh),enDictionary=JSON.parse(en);
  for(const key of ["strategy.progressState.RUNNING","strategy.executiveSummary","strategy.retryConfirm","strategy.warning.CPL_UNAVAILABLE"]){assert.ok(key in zhDictionary);assert.ok(key in enDictionary);}
  assert.equal(zhDictionary["strategy.step.BRAND_DIRECTION"],"AI品牌大使准备文字内容方向与制作提示词");
  assert.doesNotMatch(zhDictionary["strategy.step.BRAND_DIRECTION"],/数字人/);
  assert.match(css,/\.owner-strategy-session/);assert.match(css,/@media\(max-width:719px\)[\s\S]*\.strategy-failure \.button\{width:100%\}/);
  assert.match(css,/\.strategy-failure\{[^}]*color:#56251f/);assert.match(css,/\.strategy-failure h3\{[^}]*color:#451c18/);
  assert.doesNotMatch(source,/Create Campaign|创建营销活动|sourceReference|sha256|provider response/i);
  const translate=(dictionary:Record<string,string>)=>(key:string,variables:Record<string,string>={})=>Object.entries(variables).reduce((value,[name,replacement])=>value.replaceAll(`{${name}}`,replacement),dictionary[key]??key);
  const view=OwnerStrategyChatViewV1Schema.parse({schemaVersion:"1.0.0",sessionId:crypto.randomUUID(),conversationId:crypto.randomUUID(),status:"SUCCEEDED",workingLanguage:"zh",createdAt:NOW,updatedAt:NOW,progress:[{key:"ADS_EVIDENCE",state:"SUCCEEDED"},{key:"BRAND_DIRECTION",state:"SUCCEEDED"},{key:"MARKETING_SYNTHESIS",state:"SUCCEEDED"},{key:"COMPLETE",state:"SUCCEEDED"}],contributors:["ads-specialist","brand-ambassador","marketing-manager"],evidence:{companyBrain:{versionLabel:"TEMP 0.1",reviewStatus:"HUMAN_REVIEW_PENDING"},meta:{used:true,since:"2026-09-15",until:"2026-09-21",freshness:"STALE"}},warnings:["COMPANY_BRAIN_REVIEW_PENDING","META_STALE","LEADS_UNAVAILABLE","CPL_UNAVAILABLE"],answer:{title:"十月策略",executiveSummary:"安全摘要",businessContextUsed:["公司资料"],recommendedStrategy:"建议",priorityActions:[{priority:1,action:"确认",rationale:"避免猜测",ownerDecisionRequired:true}],contentStrategy:{summary:"内容",directions:["教育"]},adsStrategy:{summary:"广告",recommendations:["测试"],evidenceLimitations:["范围有限"]},measurementPlan:[],assumptions:[],unknowns:["日期"],risks:["风险"],ownerDecisionsRequired:["确认"]},failure:null,retry:{allowed:false,requiresExplicitConfirmation:true,possiblePriorCostAcknowledgementRequired:false}});
  const markupZh=ownerStrategySessionMarkup(view,{t:translate(zhDictionary),esc:(value:unknown)=>String(value),employeeName:(id:string)=>id});
  const markupEn=ownerStrategySessionMarkup({...view,workingLanguage:"en"},{t:translate(enDictionary),esc:(value:unknown)=>String(value),employeeName:(id:string)=>id});
  assert.match(markupZh,/安全摘要/);assert.match(markupZh,/部分公司资料仍待你确认/);assert.match(markupZh,/15–21 Sep|2026-09-15/);assert.match(markupEn,/Executive Summary/);assert.doesNotMatch(markupZh,new RegExp(view.sessionId.replaceAll('-','\\-')));
  const unknown=OwnerStrategyChatViewV1Schema.parse({...view,status:"UNKNOWN_PROVIDER_OUTCOME",answer:null,failure:{kind:"UNKNOWN_PROVIDER_OUTCOME",possiblePriorCost:true},retry:{allowed:true,requiresExplicitConfirmation:true,possiblePriorCostAcknowledgementRequired:true},progress:view.progress.map(item=>item.key==="COMPLETE"?{...item,state:"UNKNOWN_PROVIDER_OUTCOME"}:item)});
  const unknownMarkup=ownerStrategySessionMarkup(unknown,{t:translate(zhDictionary),esc:(value:unknown)=>String(value),employeeName:(id:string)=>id});
  assert.match(unknownMarkup,/结果无法确认/);assert.match(unknownMarkup,/额外 API 使用费用/);assert.match(unknownMarkup,/data-strategy-retry/);assert.doesNotMatch(unknownMarkup,/安全摘要/);
});
