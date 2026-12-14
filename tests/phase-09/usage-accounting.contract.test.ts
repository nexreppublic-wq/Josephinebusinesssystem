import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { ProviderUsageService,ProviderUsageRecordV1Schema,type ProviderUsageRecordV1 } from "../../core/usage/provider-usage.service.js";
import { OpenAIResponsesProviderAdapter } from "../../core/agent-runtime/providers/openai-responses-provider.adapter.js";
import type { ModelProviderRequest } from "../../core/agent-runtime/providers/model-provider.adapter.js";
import { DashboardDataService } from "../../apps/dashboard/dashboard-data.service.js";
import { budgetState,DeploymentConfigurationService } from "../../core/deployment-config/configuration.js";
import { estimateProviderUsageCost, providerUsagePricingBasis } from "../../core/usage/provider-cost.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";

const now=new Date("2026-09-17T00:00:00Z");
const record=(key:string,category:ProviderUsageRecordV1["usageCategory"],cost=1,agentKey="marketing-manager"):ProviderUsageRecordV1=>({schemaVersion:"1.0.0",callKey:key,timestamp:now.toISOString(),agentKey,provider:"openai",model:"gpt-5.4-mini",inputTokens:100,cachedInputTokens:20,outputTokens:10,totalTokens:110,estimatedCostUsd:cost,actualCostUsd:null,billingCurrency:"USD",usageCategory:category,purpose:"OFFLINE USAGE FIXTURE",taskId:null,campaignId:null,outcome:"success",providerResponseId:key,origin:category?"runtime":"historical",source:"offline-fixture"});

test("GPT-5.6 Sol standard-tier usage has the centrally approved estimate and pricing basis",()=>{
 const metrics={model:"gpt-5.6-sol",serviceTier:"default",inputTokens:1000,cachedInputTokens:200,outputTokens:100};
 assert.equal(estimateProviderUsageCost(metrics),.00528);
 assert.equal(providerUsagePricingBasis(metrics.model,metrics.serviceTier),"USD per 1M tokens: input 4, cached input 0.4, output 20");
 assert.equal(estimateProviderUsageCost({...metrics,serviceTier:"priority"}),null);
});

test("shared monthly ledger counts all categories, failed billable calls, future agents, and reconciles totals",async()=>{
 const db=await createTestDatabase();try{const service=new ProviderUsageService(db);
  for(const [key,category,cost,agent] of [["b","business",3,"marketing-manager"],["d","development",2,"brand-ambassador"],["v","validation",11,"ads-specialist"],["p","preview",1,"orchestrator"],["demo","demo",3,"sales-consultant"]] as const){await service.ingest({...record(key,category,cost,agent),outcome:key==="v"?"failure":"success"});}
  const result=await service.summary(now);assert.equal(result.usage.costUsd,20);assert.equal(result.developmentValidationCostUsd,13);assert.equal(result.failedCostUsd,11);assert.equal(result.billingCurrency,"USD");assert.equal(result.callCount,5);
  assert.equal(result.perAgentUsage.reduce((sum,r)=>sum+r.costUsd,0),result.usage.costUsd);
  assert.equal(budgetState(result.usage.costUsd,20).status,"EXCEEDED");
  assert.equal(budgetState(result.categories.business!+result.developmentValidationCostUsd,20).status,"WARNING");
  const dashboard=new DashboardDataService(db,()=>now.toISOString());
  assert.deepEqual((await dashboard.home()).usage,(await dashboard.providerUsage()).usage);
  assert.equal((await dashboard.employee("ads-specialist")).agentUsage?.costUsd,11);
  assert.equal((await new DeploymentConfigurationService(db).get()).business.currency,"MYR");
  assert.equal((await dashboard.providerUsage()).billingCurrency,"USD");
 }finally{await db.close();}
});

test("same trace, restart, refresh and reconciliation counted once; failure updates outcome without adding cost",async()=>{
 const db=await createTestDatabase();try{const service=new ProviderUsageService(db),r=record("duplicate","validation");
  assert.equal(await service.ingest(r),true);assert.equal(await service.ingest(r),false);
  const restarted=new ProviderUsageService(db);await restarted.ingest({...r,outcome:"failure"});await restarted.ingest(r);
  await restarted.ingest({...r,origin:"historical",usageCategory:null,inputTokens:null,cachedInputTokens:null,outputTokens:null,totalTokens:null,estimatedCostUsd:null});
  const summary=await restarted.summary(now);assert.equal(summary.callCount,1);assert.equal(summary.usage.costUsd,1);assert.equal(summary.failedCostUsd,1);assert.equal(summary.unreconciledRecords,0);assert.equal(summary.usage.totalTokens,110);
  await assert.rejects(()=>restarted.ingest({...r,estimatedCostUsd:2}),/conflict/);
  await assert.rejects(()=>restarted.ingest({...r,usageCategory:"business"}),/conflict/);
 }finally{await db.close();}
});

test("historical unknown category / amount are explicitly unreconciled, not invented or assigned by campaign name",async()=>{
 const db=await createTestDatabase();try{const service=new ProviderUsageService(db);
  await service.ingest(record("known-unclassified",null,.11624295));
  await service.ingest({...record("unknown","validation"),inputTokens:null,cachedInputTokens:null,outputTokens:null,totalTokens:null,estimatedCostUsd:null,outcome:"failure"});
  const result=await service.summary(now);assert.equal(result.usage.costUsd,.11624295);assert.equal(result.categories.business,0);assert.equal(result.categories.unclassified,.11624295);assert.equal(result.unreconciledRecords,2);assert.equal(result.records.find(r=>r.callKey==="unknown")?.estimatedCostUsd,null);
  await service.ingest({...record("previous-month","validation",9),timestamp:"2026-08-31T23:59:59Z"});assert.equal((await service.summary(now)).callCount,2);
  assert.equal(ProviderUsageRecordV1Schema.safeParse({...record("invalid","business"),billingCurrency:"MYR"}).success,false);
  assert.equal(ProviderUsageRecordV1Schema.safeParse({...record("invalid","business"),usageCategory:null}).success,false);
  await assert.rejects(()=>service.ingest({...record("secret","validation"),purpose:"sk-"+"offline_secret_marker_123456"}),/Credential/);
 }finally{await db.close();}
});

const request={instructions:{content:"OFFLINE TEST"},task:{id:"offline-task"},context:{agentId:"ads-specialist",campaign:{id:"offline-campaign"}}} as ModelProviderRequest;
for(const [name,status,text,expected] of [["success","completed","{}","success"],["malformed","completed","not-json","failure"],["incomplete","incomplete","{}","failure"],["invalid-content","completed",null,"failure"]] as const){
 test(`mock fetch ${name}: provider tokens captured before output validation`,async()=>{
  const captured:ProviderUsageRecordV1[]=[];let calls=0;
  const provider=new OpenAIResponsesProviderAdapter({apiKey:"offline-placeholder",modelKey:"gpt-5.4-mini",structuredOutputName:"offline",structuredOutputSchema:{type:"object"},usageExecutionContext:{category:"validation",purpose:"OFFLINE MOCK FETCH"},usageSink:async r=>{captured.push(r);}},async()=>{calls++;return new Response(JSON.stringify({id:`offline-${name}`,model:"gpt-5.4-mini",service_tier:"default",status,usage:{input_tokens:100,input_tokens_details:{cached_tokens:20},output_tokens:10,total_tokens:110},...(text===null?{}:{output_text:text})}));});
  if(expected==="success")await provider.generateStructured(request);else await assert.rejects(()=>provider.generateStructured(request));
  assert.equal(calls,1);assert.equal(captured.length,1);assert.equal(captured[0]?.outcome,expected);assert.equal(captured[0]?.totalTokens,110);assert.equal(captured[0]?.estimatedCostUsd,.0001065);assert.equal(captured[0]?.usageCategory,"validation");assert.equal(captured[0]?.billingCurrency,"USD");
 });
}

test("mock provider failure without token evidence creates unknown cost record, never zero and never retries",async()=>{
 const captured:ProviderUsageRecordV1[]=[];let calls=0;
 const provider=new OpenAIResponsesProviderAdapter({apiKey:"offline-placeholder",modelKey:"gpt-5.4-mini",structuredOutputName:"offline",structuredOutputSchema:{type:"object"},usageExecutionContext:{category:"development",purpose:"OFFLINE FAILURE"},usageSink:async r=>{captured.push(r);}},async()=>{calls++;throw new Error("Never persist raw errors");});
 await assert.rejects(()=>provider.generateStructured(request));assert.equal(calls,1);assert.equal(captured.length,1);assert.equal(captured[0]?.outcome,"failure");assert.equal(captured[0]?.estimatedCostUsd,null);assert.equal(captured[0]?.inputTokens,null);assert.equal(JSON.stringify(captured).includes("raw errors"),false);
});

test("Chinese / English shared usage labels and USD presentation; no business money formatter",async()=>{
 for(const language of ["zh","en"]){const locale=JSON.parse(await readFile(`apps/dashboard/public/locales/${language}.json`,"utf8"));for(const key of ["business","developmentValidation","total","failed","incomplete","unclassified"])assert.ok(locale[`usageAccounting.${key}`]);}
 const source=await readFile("apps/dashboard/public/app.js","utf8");assert.match(source,/api\("\/api\/usage"\)/);assert.match(source,/employeeUsageCard\(data\)/);assert.match(source,/compactUsageCard\(data.usage,data.usageAccounting\)/);assert.match(source,/usageAccountingNotice\(accounting\)/);assert.match(source,/US\$/);
});
