// Human authorization: ONE final Ads call in the retained isolated context. No retry.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PGliteDatabase } from "../database/dev/pglite-database.js";
import { ConfiguredAgentExecutor } from "../core/orchestrator/services/configured-agent-executor.js";
import { WorkflowEngineV1 } from "../core/workflow-engine/workflow-engine.js";
import { assertNoSecrets } from "../core/agent-runtime/secret-guard.js";
import { AdsSetupPackagePayloadV1Schema } from "../agents/ads-specialist/output-schema/v1/ads-setup-package.schema.js";
import { formatBusinessMoney } from "./dashboard/public/business-currency.js";

const root=fileURLToPath(new URL("../",import.meta.url));
const directory=resolve(root,"storage/phase-09-final-runtime-74127677-adf7-4907-9940-34aa434ed21c");
assert.ok(existsSync(directory),"Retained isolated context required");
const evidenceDirectory=resolve(directory,"final-ads-certification");
// Exclusive marker prevents accidental re-execution across processes, including after timeout.
await mkdir(evidenceDirectory,{recursive:true});
assert.ok(!existsSync(resolve(evidenceDirectory,"call-started.json")),"The one authorized call has already started; no further execution allowed");
const attemptDirectory=resolve(evidenceDirectory,`inspection-${Date.now()}`);
await mkdir(attemptDirectory);
const secrets=[process.env.AI_PROVIDER_API_KEY,process.env.OPENAI_API_KEY].filter((s):s is string=>Boolean(s));
assert.ok(secrets.length,"Environment credential required");
const nativeFetch=globalThis.fetch;
const report:Record<string,any>={purpose:"PHASE 09 FINAL RUNTIME VALIDATION",certification:"FINAL REAL ADS CERTIFICATION",
  status:"FAIL",realCallCount:0,maxRealCalls:1,retry:false,metaAction:"NONE",providerBillingCurrency:"USD",checks:{}};
const safeWrite=async(name:string,value:unknown)=>{assertNoSecrets(value,"certification evidence",secrets);
  await writeFile(resolve(name==="call-started.json"?evidenceDirectory:attemptDirectory,name),JSON.stringify(value,null,2)+"\n",{flag:"wx"});};
const db=await PGliteDatabase.persistent(directory);
try {
  const previewBefore=await (await nativeFetch("http://localhost:3000/api/home")).json() as any;
  const tasks=await db.query<{id:string;campaign_id:string;status:string;metadata:Record<string,unknown>}>(`
    SELECT t.id,t.campaign_id,t.status,c.metadata FROM tasks t JOIN campaigns c ON c.id=t.campaign_id
    JOIN campaign_data_classifications d ON d.campaign_id=c.id
    WHERE t.assigned_agent_id='ads-specialist' AND d.classification='DEVELOPMENT_TEST' AND c.metadata->>'purpose'='PHASE 09 FINAL RUNTIME VALIDATION'`);
  assert.equal(tasks.rows.length,1,"Exactly one retained isolated Ads Task required");
  const task=tasks.rows[0]!;assert.equal(task.status,"BLOCKED");assert.equal(task.metadata.working_language,"zh");
  report.taskId=task.id;report.campaignId=task.campaign_id;
  const upstream=await db.query<{output_type:string;status:string}>(`SELECT o.output_type,a.status FROM agent_outputs o
    JOIN approvals a ON a.subject_id=o.id WHERE o.campaign_id=$1 AND a.status='APPROVED'`,[task.campaign_id]);
  assert.deepEqual(upstream.rows.map(r=>r.output_type).sort(),["campaign-brief","creative-package"]);
  const initial=await db.query(`SELECT (SELECT count(*)::int FROM campaigns) AS campaigns,
    (SELECT count(*)::int FROM tasks) AS tasks,(SELECT count(*)::int FROM handoffs) AS handoffs`);
  globalThis.fetch=async(input,init)=>{
    if(report.realCallCount!==0||String(input)!=="https://api.openai.com/v1/responses"||init?.method!=="POST")throw new Error("ONE_CALL_TRANSPORT_DENIED");
    const body=JSON.parse(String(init.body));const context=JSON.parse(body.input).context;
    assertNoSecrets({instructions:body.instructions,context},"Provider request context",secrets);
    assert.equal(context.agentId,"ads-specialist");assert.equal(context.campaign.id,task.campaign_id);
    assert.equal(context.deployment.workingLanguage,"zh");assert.equal(context.deployment.businessCurrency,"MYR");
    assert.equal(context.deployment.adsCurrency,"MYR");assert.equal(context.deployment.providerBillingCurrency,"USD");
    assert.match(body.instructions,/working_language = zh/);
    assert.match(body.instructions,/Business Currency = MYR; Human Display Symbol = RM; Provider Billing Currency = USD/);
    assert.match(body.instructions,/ANY launchPreparation.checklist item.*BLOCKED_MISSING_INPUT/);
    assert.equal(body.store,false);assert.equal(body.text.format.strict,true);
    assert.deepEqual(context.approvedUpstreamOutputs.map((o:any)=>o.outputType).sort(),["campaign-brief","creative-package"]);
    report.requestTrace={workingLanguage:"zh",businessCurrency:"MYR",humanDisplay:"RM",providerBillingCurrency:"USD",
      packageVersion:context.agentPackage.packageVersion,brainVersion:context.companyBrain.versionNumber,
      approvedUpstreamOutputIds:context.approvedUpstreamOutputs.map((o:any)=>o.id),
      contextDigest:createHash("sha256").update(JSON.stringify(context)).digest("hex")};
    report.model=body.model;
    report.realCallCount++;
    await safeWrite("call-started.json",{realCallCount:1,requestTrace:report.requestTrace,model:body.model});
    const response=await nativeFetch(input,init);
    report.httpStatus=response.status;report.checks.realProviderCall=response.ok?"SUCCESS":"FAIL";
    let envelope:any;
    try{envelope=await response.clone().json();}catch{envelope=null;}
    if(envelope?.usage){report.rawUsage=envelope.usage;report.model=envelope.model??body.model;report.serviceTier=envelope.service_tier??null;}
    const text=envelope?.output_text??envelope?.output?.flatMap((o:any)=>o.content??[]).find((c:any)=>c.type==="output_text")?.text;
    if(text){
      try{
        const candidate=JSON.parse(text);assertNoSecrets(candidate,"captured Ads response",secrets);
        await safeWrite("provider-candidate.json",candidate);
        const parsed=AdsSetupPackagePayloadV1Schema.safeParse(candidate);
        report.checks.structuredOutput=parsed.success?"VALID":"INVALID";
        report.schemaIssues=parsed.success?[]:parsed.error.issues;
        report.checks.crossFieldConsistency=parsed.success?"PASS":"FAIL";
        report.readiness=candidate.launchPreparation?.readiness;
        report.blockedChecklist=candidate.launchPreparation?.checklist?.filter((item:any)=>item.status==="BLOCKED")??[];
        report.returnedCurrency=candidate.budget?.currency;
      }catch(error){if(error instanceof Error&&error.name==="SecretExposureError")throw error;report.captureFailure=true;}
    }
    return response;
  };
  await new WorkflowEngineV1(db).resumeBlockedTask(task.id,"phase-09-human-authorized-one-final-ads-call");
  let execution:any=null;
  try{execution=await new ConfiguredAgentExecutor(db,process.env,{category:"validation",purpose:"PHASE 09 FINAL ADS CERTIFICATION"}).execute("ads-specialist",task.id);}
  catch(error){
    const reason=error instanceof Error?{name:error.name,message:error.message}: {name:"UNKNOWN",message:"Execution failed"};
    assertNoSecrets(reason,"failure evidence",secrets);report.failure=reason;
  }
  globalThis.fetch=nativeFetch;
  const run=(await db.query<{id:string;status:string;error:unknown;metadata:any}>("SELECT id,status,error,metadata FROM agent_runs WHERE task_id=$1 ORDER BY attempt DESC LIMIT 1",[task.id])).rows[0]!;
  report.agentRun={id:run.id,status:run.status,error:run.error};
  report.providerUsage=run.metadata?.providerResponse??null;
  if(execution){
    const output=(await db.query<{payload:unknown}>("SELECT payload FROM agent_outputs WHERE id=$1",[execution.outputId])).rows[0]!;
    const payload=AdsSetupPackagePayloadV1Schema.parse(output.payload);
    const humanTexts=[...payload.adsSetup.proposedStructure,payload.adsSetup.destinationRecommendation.recommendation,
      payload.adsSetup.destinationRecommendation.rationale,...payload.adsSetup.trackingAndMeasurementPlan,
      payload.audienceAndTargeting.approvedAudienceTranslation,...payload.audienceAndTargeting.segments.flatMap(r=>[r.recommendation,r.rationale]),
      ...payload.audienceAndTargeting.exclusions,payload.budget.allocationRationale,
      ...payload.placements.recommendations.flatMap(r=>[r.recommendation,r.rationale]),payload.biddingAndOptimization.deliveryObjective,
      payload.biddingAndOptimization.biddingRecommendation.recommendation,payload.biddingAndOptimization.biddingRecommendation.rationale,
      ...payload.biddingAndOptimization.optimizationLogic,...payload.launchPreparation.checklist.flatMap(r=>[r.item,r.note]),
      payload.monitoringAndKpi.primaryKpi,payload.monitoringAndKpi.reportingCadence,...payload.monitoringAndKpi.measurementLimitations,
      ...payload.optimizationRecommendations.flatMap(r=>[r.recommendation,r.rationale])];
    report.checks.chineseBusinessContent=humanTexts.every(t=>/[\u3400-\u9fff]/.test(t))?"PASS":"FAIL";
    report.nonChineseTexts=humanTexts.filter(t=>!/[\u3400-\u9fff]/.test(t));
    report.chineseExcerpt=payload.budget.allocationRationale;
    report.checks.myrCurrency=payload.budget.currency==="MYR"?"PASS":"FAIL";
    report.humanBudget={minimum:formatBusinessMoney(payload.budget.recommendedDailyMinimum,payload.budget.currency),
      maximum:formatBusinessMoney(payload.budget.recommendedDailyMaximum,payload.budget.currency)};
    report.checks.rmPresentation=Object.values(report.humanBudget).every(v=>String(v).startsWith("RM"))?"PASS":"FAIL";
    const gate=(await db.query("SELECT a.status,t.status AS task_status FROM approvals a JOIN agent_outputs o ON o.id=a.subject_id JOIN tasks t ON t.id=o.task_id WHERE a.id=$1",[execution.approvalId])).rows[0];
    assert.deepEqual(gate,{status:"PENDING",task_status:"AWAITING_APPROVAL"});
    report.approvalGate={...gate,approvalId:execution.approvalId,outputId:execution.outputId};report.checks.humanApprovalGate="PASS";
    assert.equal(payload.launchPreparation.readiness,"READY_FOR_HUMAN_REVIEW");
    assert.equal(payload.launchPreparation.metaWrite,"NOT_EXECUTED");assert.equal(payload.launchPreparation.realAdsCreated,false);assert.equal(payload.launchPreparation.realBudgetSpent,false);
    report.status=Object.values(report.checks).every(v=>["PASS","VALID","SUCCESS"].includes(String(v)))?"PASS":"FAIL";
  }
  const trace=(await db.query("SELECT context_digest_sha256 FROM agent_run_context_traces WHERE agent_run_id=$1",[run.id])).rows[0] as any;
  assert.equal(trace.context_digest_sha256,report.requestTrace?.contextDigest);report.contextTracePersisted=true;
  const after=(await db.query(`SELECT (SELECT count(*)::int FROM campaigns) AS campaigns,
    (SELECT count(*)::int FROM tasks) AS tasks,(SELECT count(*)::int FROM handoffs) AS handoffs`)).rows[0];
  assert.deepEqual(after,initial.rows[0]);
  const previewAfter=await (await nativeFetch("http://localhost:3000/api/home")).json() as any;
  report.dashboardUsageBefore=previewBefore.usage;report.dashboardUsageAfter=previewAfter.usage;
  report.dashboardUsageMeterIncludesThisCost=false;
  assert.deepEqual(previewAfter.usage,previewBefore.usage);assert.deepEqual(previewAfter.counts,previewBefore.counts);
  report.usageDifference="Cost persisted only in isolated validation Agent Run; Dashboard queries its separate Preview database and does not include this development call.";
  for(const table of ["tasks","agent_outputs","agent_runs","agent_run_context_traces","approvals","handoffs","activity_events"]){
    const rows=await db.query<{value:string}>(`SELECT row_to_json(x)::text AS value FROM ${table} x`);
    for(const row of rows.rows)assertNoSecrets(row.value,"isolated persisted data",secrets);
  }
  report.secretScan="PASS";
}catch(error){report.status="FAIL";report.failure={name:error instanceof Error?error.name:"UNKNOWN",message:error instanceof Error?error.message:"Validation failed"};}
finally{globalThis.fetch=nativeFetch;await db.close();await safeWrite("report.json",report);assertNoSecrets(report,"final report",secrets);process.stdout.write(JSON.stringify(report,null,2)+"\n");}
