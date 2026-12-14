import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { AgentPackageLoader } from "../../core/agent-packages/agent-package-loader.js";
import { AdsSpecialistRuntimeAdapter } from "../../core/agent-runtime/adapters/ads-specialist-runtime.adapter.js";
import { FakeAdsAgent } from "../../core/agent-runtime/adapters/fake-ads-agent.js";
import { FakeBrandAgent } from "../../core/agent-runtime/adapters/fake-brand-agent.js";
import { FakeMarketingAgent } from "../../core/agent-runtime/adapters/fake-marketing-agent.js";
import {
  AdsHumanInputAuthorityError,
  assertAdsHumanInputAuthorityReady,
  assertProviderDidNotRepeatResolvedAdsInputs,
  reconcileProviderAdsChecklist,
  MissingBusinessInputError,
} from "../../core/agent-runtime/provider-request-boundary.js";
import { ControlledTestProviderAdapter } from "../../core/agent-runtime/providers/controlled-test-provider.adapter.js";
import type { ModelProviderRequest } from "../../core/agent-runtime/providers/model-provider.adapter.js";
import {
  AdsHumanInputResolutionEvidenceV1Schema,
  buildAdsAuthorizedHumanResolutions,
  createAdsHumanInputResolutionEvidence,
} from "../../core/missing-input/ads-human-input-authority.js";
import { MissingInputService } from "../../core/missing-input/missing-input.service.js";
import { ConfiguredAgentExecutor } from "../../core/orchestrator/services/configured-agent-executor.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";
import { createBaseWorkflow, createTestDatabase } from "../helpers/workflow-test-context.js";

const root=fileURLToPath(new URL("../../",import.meta.url));
const answers={
  cta_destination:{type:"WEBSITE" as const,value:"https://example.test/authorized-ads-destination"},
  campaign_schedule:{start:"2026-11-01T00:00:00Z",end:"2026-11-30T23:59:59Z"},
  tracking_configuration:{type:"LEAD_FORM" as const,details:"Synthetic lead-form event; no live tracking connector."},
  creative_paid_ads_authorization:{confirmed:true,assetReferences:["authorized-synthetic-creative"],
    scope:"This synthetic Ads Task only; no production, Meta publication, launch, or spend."},
};
const fourFields=["cta_destination","campaign_schedule","creative_paid_ads_authorization","tracking_configuration"] as const;

async function adsPayload(request:ModelProviderRequest,marketingOutputId:string,brandOutputId:string,blocked=false){
  const fake=await new FakeAdsAgent().run({agentRunId:randomUUID(),campaignId:request.context.campaign.id,
    campaignName:request.context.campaign.name,campaignObjective:request.context.campaign.objective,
    taskId:request.task.id,taskTitle:request.task.title,attempt:1});
  const payload:any=fake.payload;
  payload.sourceChecks.approvedCampaignBriefOutputId=marketingOutputId;
  payload.sourceChecks.approvedCreativePackageOutputId=brandOutputId;
  payload.budget.currency=request.context.deployment!.adsCurrency;
  if(blocked){
    payload.launchPreparation.readiness="BLOCKED_MISSING_INPUT";
    payload.launchPreparation.checklist=[
      {item:"CTA destination",status:"BLOCKED",note:"Owner must confirm destination.",fieldKey:"cta_destination",reasonCode:"MISSING_REQUIRED_INPUT",evidenceReference:null},
      {item:"Campaign schedule",status:"BLOCKED",note:"Owner must confirm campaign dates.",fieldKey:"campaign_schedule",reasonCode:"MISSING_REQUIRED_INPUT",evidenceReference:null},
      {item:"Tracking configuration",status:"BLOCKED",note:"Owner must confirm tracking.",fieldKey:"tracking_configuration",reasonCode:"MISSING_REQUIRED_INPUT",evidenceReference:null},
      {item:"Creative rights authorization",status:"BLOCKED",note:"Owner must confirm creative authorization.",fieldKey:"creative_paid_ads_authorization",reasonCode:"MISSING_REQUIRED_INPUT",evidenceReference:null},
    ];
  }
  return payload;
}

test("Ads blocked -> Human answers -> authorized resume exposes exact scoped authority and completes with zero network",async()=>{
  const db=await createTestDatabase();
  try{
    const base=await createBaseWorkflow(db);
    await activateSyntheticPortableCompanyBrain(db,base.companyBrainId,{businessName:"Synthetic Ads Authority Company"});
    const marketing=await base.engine.runAgentTask(base.marketingTaskId,new FakeMarketingAgent());
    const marketingRow=(await db.query<{payload:any}>("SELECT payload FROM agent_outputs WHERE id=$1",[marketing.outputId])).rows[0]!;
    marketingRow.payload.cta_destination="pending confirmation — exact URL required";
    marketingRow.payload.schedule={date_or_not_applicable:"pending confirmation",time_or_not_applicable:"pending confirmation",
      location_or_not_applicable:"Not applicable",deadline_or_no_deadline:"pending confirmation"};
    marketingRow.payload.asset_authorization={status:"pending confirmation — no media supplied or authorized",assets:[]};
    marketingRow.payload.dependencies=["Owner confirmation of the KPI definition, qualification criteria, baseline, target, source, reporting period, and attribution method."];
    await db.query("UPDATE agent_outputs SET payload=$2::jsonb WHERE id=$1",[marketing.outputId,JSON.stringify(marketingRow.payload)]);
    const marketingDecision=await base.engine.decideApproval(marketing.approvalId,"APPROVED","synthetic-authority-reviewer");
    const brand=await base.engine.runAgentTask(marketingDecision.nextTaskId!,new FakeBrandAgent());
    const brandDecision=await base.engine.decideApproval(brand.approvalId,"APPROVED","synthetic-authority-reviewer");
    const taskId=brandDecision.nextTaskId!;

    let providerCalls=0;
    const blockedProvider=new ControlledTestProviderAdapter(async request=>{
      providerCalls++;
      return adsPayload(request,marketing.outputId,brand.outputId,true);
    });
    const blockedAdapter=new AdsSpecialistRuntimeAdapter(db,new AgentPackageLoader(root),"agents/ads-specialist",blockedProvider);
    await assert.rejects(()=>base.engine.runAgentTask(taskId,blockedAdapter),MissingBusinessInputError);
    const sourceRunId=(await db.query<{id:string}>("SELECT id FROM agent_runs WHERE task_id=$1 ORDER BY attempt DESC LIMIT 1",[taskId])).rows[0]!.id;
    const inputService=new MissingInputService(db,[],()=>"2026-10-01T10:00:00.000Z");
    await inputService.register(taskId,sourceRunId,[...fourFields]);
    const incomplete=await inputService.provide(taskId,{cta_destination:answers.cta_destination});
    assert.equal(incomplete.ready,false);
    assert.deepEqual(new Set(incomplete.missingFields),new Set([
      "campaign_schedule","creative_paid_ads_authorization","tracking_configuration",
    ]));
    await assert.rejects(()=>new ConfiguredAgentExecutor(db,{}).execute("ads-specialist",taskId),/separately authorized/i);
    assert.equal(providerCalls,1);
    const supplied=await inputService.provide(taskId,answers);
    assert.equal(supplied.ready,true);
    assert.equal(supplied.agentExecuted,false);
    assert.equal(providerCalls,1);
    await assert.rejects(()=>new ConfiguredAgentExecutor(db,{}).execute("ads-specialist",taskId),/separately authorized/i);

    const authorizationService=new MissingInputService(db,[],()=>"2026-10-01T10:01:00.000Z");
    const exactMetadata=(await db.query<{metadata:any}>("SELECT metadata FROM tasks WHERE id=$1",[taskId])).rows[0]!.metadata;
    for(const tamper of [
      (evidence:any)=>({...evidence,sourceTaskId:randomUUID()}),
      (evidence:any)=>({...evidence,originalMissingRequest:{...evidence.originalMissingRequest,sourceRunId:randomUUID()}}),
      (evidence:any)=>({...evidence,answersDigestSha256:"0".repeat(64)}),
    ]){
      const metadata=structuredClone(exactMetadata);
      metadata.adsHumanInputResolutionEvidence=tamper(metadata.adsHumanInputResolutionEvidence);
      await db.query("UPDATE tasks SET metadata=$2::jsonb WHERE id=$1",[taskId,JSON.stringify(metadata)]);
      await assert.rejects(()=>authorizationService.authorizeProviderResume(taskId,"synthetic-authority-reviewer"),/does not bind/i);
      assert.equal(providerCalls,1);
    }
    await db.query("UPDATE tasks SET metadata=$2::jsonb WHERE id=$1",[taskId,JSON.stringify(exactMetadata)]);
    const authorized=await authorizationService.authorizeProviderResume(taskId,"synthetic-authority-reviewer");
    assert.equal(authorized.authorized,true);
    assert.equal(authorized.agentExecuted,false);

    let captured:ModelProviderRequest|undefined;
    const redeclaringProvider=new ControlledTestProviderAdapter(async request=>{
      providerCalls++;
      captured=request;
      return adsPayload(request,marketing.outputId,brand.outputId,true);
    });
    const redeclaringAdapter=new AdsSpecialistRuntimeAdapter(db,new AgentPackageLoader(root),"agents/ads-specialist",redeclaringProvider);
    const result=await base.engine.runAgentTask(taskId,redeclaringAdapter);
    assert.equal(providerCalls,2);
    assert.ok(result.outputId);assert.ok(result.approvalId);
    assert.equal((await db.query<{status:string}>("SELECT status FROM approvals WHERE id=$1",[result.approvalId])).rows[0]!.status,"PENDING");
    assert.equal((await db.query<{status:string}>("SELECT status FROM tasks WHERE id=$1",[taskId])).rows[0]!.status,"AWAITING_APPROVAL");
    assert.ok(captured);
    assert.equal(captured.context.task.authorizedHumanResolutions,undefined);
    const effective=captured.context.task.currentEffectiveAdsTaskInput!;
    assert.equal(effective.sourceTaskId,taskId);
    assert.deepEqual(effective.allowedUnresolvedFields,[]);
    assert.equal(effective.fields.length,4);
    assert.deepEqual(new Set(effective.fields.map(entry=>entry.field)),new Set(fourFields));
    for(const entry of effective.fields){
      assert.equal(entry.deterministicStatus,"RESOLVED_BY_HUMAN");
      assert.equal(entry.humanAuthority?.authorizedBy,"synthetic-authority-reviewer");
      assert.ok(entry.limitations.length>0);
    }
    assert.deepEqual(effective.fields.find(entry=>entry.field==="cta_destination")!.effectiveValue,answers.cta_destination);
    assert.deepEqual(effective.fields.find(entry=>entry.field==="campaign_schedule")!.effectiveValue,answers.campaign_schedule);
    const tracking=effective.fields.find(entry=>entry.field==="tracking_configuration")!;
    assert.deepEqual(tracking.effectiveValue,answers.tracking_configuration);
    assert.match(JSON.stringify(tracking.limitations),/not prove.*connected|absence of a live tracking connector/i);
    const creative=effective.fields.find(entry=>entry.field==="creative_paid_ads_authorization")!;
    assert.deepEqual(creative.effectiveValue,answers.creative_paid_ads_authorization);
    assert.match(creative.applicableScope!,/This synthetic Ads Task only/);
    assert.match(JSON.stringify(creative.limitations),/Does not grant unrestricted Brand rights/);
    assert.match(captured.instructions.content,/CURRENT EFFECTIVE ADS TASK INPUT/);
    assert.match(captured.instructions.content,/allowed_unresolved_fields=\[\]/);
    assert.match(captured.instructions.content,/does not override.*Human Approval gates/i);
    assert.equal(JSON.stringify(captured.context).includes("pending confirmation — exact URL required"),false);
    assert.equal(JSON.stringify(captured.context).split(answers.cta_destination.value).length-1,1);
    assert.ok(effective.historicalEvidenceReferences.some(reference=>reference.superseded));
    const preserved=(await db.query<{payload:any}>("SELECT payload FROM agent_outputs WHERE id=$1",[marketing.outputId])).rows[0]!.payload;
    assert.equal(preserved.cta_destination,"pending confirmation — exact URL required");
    const brain=captured.context.companyBrain;
    if("testFixtureOnly" in brain)assert.fail("Full Company Brain fallback must not enter the bound Ads Runtime");
    assert.equal(brain.runtimeBinding.role,"ads");
    const projection=brain.runtimeBinding.projection;
    assert.ok(projection&&typeof projection==="object"&&!Array.isArray(projection));
    assert.equal(Object.hasOwn(projection,"salesFacts"),false);
    const output=(await db.query<{payload:any}>("SELECT payload FROM agent_outputs WHERE id=$1",[result.outputId])).rows[0]!.payload;
    assert.equal(output.launchPreparation.readiness,"READY_FOR_HUMAN_REVIEW");
    assert.equal(output.launchPreparation.checklist.every((item:any)=>item.status==="READY"),true);
    assert.deepEqual(new Set(output.launchPreparation.checklist.map((item:any)=>item.note)),
      new Set(fourFields.map(field=>`SUPERSEDED_BY_AUTHORIZED_HUMAN_RESOLUTION:${field}`)));
    assert.equal(output.launchPreparation.metaWrite,"NOT_EXECUTED");
    assert.equal(output.launchPreparation.realAdsCreated,false);
    assert.equal(output.launchPreparation.realBudgetSpent,false);
    assert.equal(output.approvalGate.status,"REQUIRED");
    assert.equal(output.capabilityBoundary.metaWrite,"NOT_ENABLED");
    assert.equal(output.capabilityBoundary.metaLaunch,"NOT_ENABLED");
    assert.equal(Number((await db.query<{count:number}>("SELECT count(*)::int count FROM meta_sync_records")).rows[0]!.count),0);
  }finally{await db.close();}
});

test("Provider BLOCKED declaration without a structured BLOCKED item fails closed without Output or Approval",async()=>{
  const db=await createTestDatabase();
  try{
    const base=await createBaseWorkflow(db);
    await activateSyntheticPortableCompanyBrain(db,base.companyBrainId,{businessName:"Synthetic Ads Contradiction Company"});
    const marketing=await base.engine.runAgentTask(base.marketingTaskId,new FakeMarketingAgent());
    const marketingDecision=await base.engine.decideApproval(marketing.approvalId,"APPROVED","synthetic-contradiction-reviewer");
    const brand=await base.engine.runAgentTask(marketingDecision.nextTaskId!,new FakeBrandAgent());
    const brandDecision=await base.engine.decideApproval(brand.approvalId,"APPROVED","synthetic-contradiction-reviewer");
    const taskId=brandDecision.nextTaskId!;

    const blockedProvider=new ControlledTestProviderAdapter(request=>adsPayload(request,marketing.outputId,brand.outputId,true));
    await assert.rejects(()=>base.engine.runAgentTask(taskId,
      new AdsSpecialistRuntimeAdapter(db,new AgentPackageLoader(root),"agents/ads-specialist",blockedProvider)),MissingBusinessInputError);
    const sourceRunId=(await db.query<{id:string}>("SELECT id FROM agent_runs WHERE task_id=$1 ORDER BY attempt DESC LIMIT 1",[taskId])).rows[0]!.id;
    const service=new MissingInputService(db,[],()=>"2026-10-01T11:00:00.000Z");
    await service.register(taskId,sourceRunId,[...fourFields]);
    await service.provide(taskId,answers);
    await service.authorizeProviderResume(taskId,"synthetic-contradiction-reviewer");

    const beforeOutputs=Number((await db.query<{count:number}>("SELECT count(*)::int count FROM agent_outputs WHERE task_id=$1",[taskId])).rows[0]!.count);
    const beforeApprovals=Number((await db.query<{count:number}>("SELECT count(*)::int count FROM approvals WHERE subject_id IN (SELECT id FROM agent_outputs WHERE task_id=$1)",[taskId])).rows[0]!.count);
    const contradictoryProvider=new ControlledTestProviderAdapter(async request=>{
      const payload:any=await adsPayload(request,marketing.outputId,brand.outputId,false);
      payload.launchPreparation.readiness="BLOCKED_MISSING_INPUT";
      assert.equal(payload.launchPreparation.checklist.every((item:any)=>item.status==="READY"),true);
      return payload;
    });
    await assert.rejects(()=>base.engine.runAgentTask(taskId,
      new AdsSpecialistRuntimeAdapter(db,new AgentPackageLoader(root),"agents/ads-specialist",contradictoryProvider)),
    error=>error instanceof AdsHumanInputAuthorityError&&error.code==="UNAUTHORIZED_UNRESOLVED_FIELD");
    assert.equal(Number((await db.query<{count:number}>("SELECT count(*)::int count FROM agent_outputs WHERE task_id=$1",[taskId])).rows[0]!.count),beforeOutputs);
    assert.equal(Number((await db.query<{count:number}>("SELECT count(*)::int count FROM approvals WHERE subject_id IN (SELECT id FROM agent_outputs WHERE task_id=$1)",[taskId])).rows[0]!.count),beforeApprovals);
  }finally{await db.close();}
});

test("authority classifier preserves unresolved/out-of-scope fields and confirmed contradictions",()=>{
  const taskId=randomUUID(),sourceRunId=randomUUID();
  const request={schemaVersion:"1.0.0" as const,reason:"BLOCKED_MISSING_INPUT" as const,
    fields:[...fourFields],sourceRunId,resolved:false as const};
  const waiting=createAdsHumanInputResolutionEvidence({taskId,request,answers:{cta_destination:answers.cta_destination},resolvedAt:"2026-10-01T10:00:00.000Z"});
  const evidence=AdsHumanInputResolutionEvidenceV1Schema.parse({...waiting,authorizationStatus:"AUTHORIZED",
    authorizedBy:"synthetic-reviewer",authorizedAt:"2026-10-01T10:01:00.000Z"});
  const partial=buildAdsAuthorizedHumanResolutions({taskId,answers:{cta_destination:answers.cta_destination},evidence,approvedUpstreamOutputs:[]})!;
  assert.deepEqual(new Set(partial.unresolvedRequestedFields),new Set(["campaign_schedule","creative_paid_ads_authorization","tracking_configuration"]));

  const oneFieldRequest={...request,fields:["cta_destination" as const]};
  const outWaiting=createAdsHumanInputResolutionEvidence({taskId,request:oneFieldRequest,
    answers:{cta_destination:answers.cta_destination,campaign_schedule:answers.campaign_schedule},resolvedAt:"2026-10-01T10:00:00.000Z"});
  const outEvidence=AdsHumanInputResolutionEvidenceV1Schema.parse({...outWaiting,authorizationStatus:"AUTHORIZED",
    authorizedBy:"synthetic-reviewer",authorizedAt:"2026-10-01T10:01:00.000Z"});
  const out=buildAdsAuthorizedHumanResolutions({taskId,answers:{cta_destination:answers.cta_destination,campaign_schedule:answers.campaign_schedule},
    evidence:outEvidence,approvedUpstreamOutputs:[]})!;
  assert.deepEqual(out.outOfScopeFields,["campaign_schedule"]);
  assert.equal(out.entries.some(entry=>entry.field==="campaign_schedule"),false);

  const conflict=buildAdsAuthorizedHumanResolutions({taskId,answers:{cta_destination:answers.cta_destination},evidence,
    approvedUpstreamOutputs:[{id:randomUUID(),outputType:"campaign-brief",payload:{cta_destination:"https://example.test/confirmed-other"}}]})!;
  assert.deepEqual(conflict.conflictFields,["cta_destination"]);
  assert.equal(conflict.entries[0]!.state,"CONFLICT");
  assert.equal(conflict.entries[0]!.conflictingEvidence[0]!.classification,"CONFIRMED_CONTRADICTION");
});

test("authority classifier distinguishes confirmation-required evidence from confirmed contradictions",()=>{
  const taskId=randomUUID(),sourceRunId=randomUUID();
  const request={schemaVersion:"1.0.0" as const,reason:"BLOCKED_MISSING_INPUT" as const,
    fields:["tracking_configuration" as const],sourceRunId,resolved:false as const};
  const waiting=createAdsHumanInputResolutionEvidence({taskId,request,answers:{tracking_configuration:answers.tracking_configuration},resolvedAt:"2026-10-01T10:00:00.000Z"});
  const evidence=AdsHumanInputResolutionEvidenceV1Schema.parse({...waiting,authorizationStatus:"AUTHORIZED",
    authorizedBy:"synthetic-reviewer",authorizedAt:"2026-10-01T10:01:00.000Z"});
  const pendingExamples=[
    "Owner confirmation required for the attribution method.",
    "Awaiting Owner confirmation for tracking and attribution.",
    "Pending confirmation of the tracking method.",
    "任务输入中的配置声明尚未独立验证。",
    "任务输入称追踪已配置完成；该配置未经独立验证。",
    "本创意包不确认其已验证或可用。",
  ];
  for(const pendingText of pendingExamples){
    const result=buildAdsAuthorizedHumanResolutions({taskId,answers:{tracking_configuration:answers.tracking_configuration},evidence,
      approvedUpstreamOutputs:[{id:randomUUID(),outputType:"campaign-brief",payload:{dependencies:[pendingText]}}]})!;
    assert.deepEqual(result.conflictFields,[]);
    assert.equal(result.entries[0]!.state,"RESOLVED_BY_HUMAN");
    if(result.entries[0]!.supersededPendingEvidence.length){
      assert.equal(result.entries[0]!.supersededPendingEvidence[0]!.classification,"OLDER_PENDING_OR_MISSING");
    }
  }
  const structuredPending=buildAdsAuthorizedHumanResolutions({taskId,answers:{tracking_configuration:answers.tracking_configuration},evidence,
    approvedUpstreamOutputs:[{id:randomUUID(),outputType:"campaign-brief",payload:{dependencies:[{status:"ASK_HUMAN",detail:"Attribution method"}]}}]})!;
  assert.deepEqual(structuredPending.conflictFields,[]);
  assert.equal(structuredPending.entries[0]!.state,"RESOLVED_BY_HUMAN");
  assert.equal(structuredPending.entries[0]!.supersededPendingEvidence[0]!.classification,"OLDER_PENDING_OR_MISSING");

  const realCheckpointPhrase=buildAdsAuthorizedHumanResolutions({taskId,answers:{tracking_configuration:answers.tracking_configuration},evidence,
    approvedUpstreamOutputs:[{id:randomUUID(),outputType:"campaign-brief",payload:{dependencies:["Owner confirmation of the KPI definition, qualification criteria, baseline, target, source, reporting period, and attribution method."]}}]})!;
  assert.deepEqual(realCheckpointPhrase.conflictFields,[]);
  assert.equal(realCheckpointPhrase.entries[0]!.state,"RESOLVED_BY_HUMAN");

  // Owner decision 2026-11-08: a dependencies sentence is reference only, even when it says "Confirmed".
  const confirmedProse=buildAdsAuthorizedHumanResolutions({taskId,answers:{tracking_configuration:answers.tracking_configuration},evidence,
    approvedUpstreamOutputs:[{id:randomUUID(),outputType:"campaign-brief",payload:{dependencies:["Confirmed tracking configuration: Website Purchase Pixel"]}}]})!;
  assert.deepEqual(confirmedProse.conflictFields,[]);
  assert.equal(confirmedProse.entries[0]!.supersededPendingEvidence[0]!.classification,"OLDER_PENDING_OR_MISSING");
  // A structured, explicit tracking type that differs still fails closed.
  const genuineConflict=buildAdsAuthorizedHumanResolutions({taskId,answers:{tracking_configuration:answers.tracking_configuration},evidence,
    approvedUpstreamOutputs:[{id:randomUUID(),outputType:"campaign-brief",payload:{dependencies:[{item:"Tracking",trackingType:"META_PIXEL"}]}}]})!;
  assert.deepEqual(genuineConflict.conflictFields,["tracking_configuration"]);
  assert.equal(genuineConflict.entries[0]!.state,"CONFLICT");
  assert.equal(genuineConflict.entries[0]!.conflictingEvidence[0]!.classification,"CONFIRMED_CONTRADICTION");

  const unrelatedConfirmedFact=buildAdsAuthorizedHumanResolutions({taskId,answers:{tracking_configuration:answers.tracking_configuration},evidence,
    approvedUpstreamOutputs:[{id:randomUUID(),outputType:"campaign-brief",payload:{marketing_goal:"Confirmed workshop enquiries goal",dependencies:["Pending confirmation of attribution method"]}}]})!;
  assert.deepEqual(unrelatedConfirmedFact.conflictFields,[]);
  assert.equal(unrelatedConfirmedFact.entries[0]!.conflictingEvidence.length,0);
  assert.match(JSON.stringify(unrelatedConfirmedFact.entries[0]!.remainingLimitations),/live tracking connector|not prove.*connected/i);
});

test("runtime reconciliation converts only exact Owner-resolved missing fields into READY",()=>{
  const context:any={agentId:"ads-specialist",task:{
    authorizedHumanResolutions:{entries:fourFields.map(field=>({field,state:"RESOLVED_BY_HUMAN"})),
      outOfScopeFields:[],unresolvedRequestedFields:[],conflictFields:[]},
    currentEffectiveAdsTaskInput:{authorityEvidenceId:randomUUID(),authorityDigest:"a".repeat(64),allowedUnresolvedFields:[],historicalEvidenceReferences:[]},
  }};
  const reconciled=reconcileProviderAdsChecklist(context,[
    {item:"CTA destination",note:"Owner must provide destination again.",status:"BLOCKED",fieldKey:"cta_destination",reasonCode:"MISSING_REQUIRED_INPUT",evidenceReference:null},
    {item:"Tracking configuration",note:"Tracking is missing.",status:"BLOCKED",fieldKey:"tracking_configuration",reasonCode:"MISSING_REQUIRED_INPUT",evidenceReference:null},
  ]);
  assert.equal(reconciled.every(item=>item.status==="READY"),true);
  assert.deepEqual(new Set(reconciled.map(item=>item.note)),new Set([
    "SUPERSEDED_BY_AUTHORIZED_HUMAN_RESOLUTION:cta_destination",
    "SUPERSEDED_BY_AUTHORIZED_HUMAN_RESOLUTION:tracking_configuration",
  ]));
});

test("a deterministic confirmed contradiction blocks before any Provider call",()=>{
  let providerCalls=0;
  const context:any={agentId:"ads-specialist",task:{
    authorizedHumanResolutions:{outOfScopeFields:[],unresolvedRequestedFields:[],conflictFields:["tracking_configuration"]},
    currentEffectiveAdsTaskInput:{authorityEvidenceId:randomUUID(),authorityDigest:"b".repeat(64)},
  }};
  assert.throws(()=>{
    assertAdsHumanInputAuthorityReady(context);
    providerCalls++;
  },error=>error instanceof AdsHumanInputAuthorityError&&error.code==="ADS_HUMAN_INPUT_UPSTREAM_CONFLICT");
  assert.equal(providerCalls,0);
});

test("unresolved and out-of-scope deterministic authority states block before any Provider call",()=>{
  let providerCalls=0;
  for(const [authority,code] of [
    [{outOfScopeFields:[],unresolvedRequestedFields:["campaign_schedule"],conflictFields:[]},"HUMAN_INPUT_UNRESOLVED"],
    [{outOfScopeFields:["tracking_configuration"],unresolvedRequestedFields:[],conflictFields:[]},"HUMAN_INPUT_OUT_OF_SCOPE"],
  ] as const){
    const context:any={agentId:"ads-specialist",task:{authorizedHumanResolutions:authority,
      currentEffectiveAdsTaskInput:{authorityEvidenceId:randomUUID(),authorityDigest:"d".repeat(64)}}};
    assert.throws(()=>{
      assertAdsHumanInputAuthorityReady(context);
      providerCalls++;
    },error=>error instanceof AdsHumanInputAuthorityError&&error.code===code);
  }
  assert.equal(providerCalls,0);
});

test("a genuinely new structured conflict takes the Human conflict path without becoming missing",()=>{
  const sourceOutputId=randomUUID();
  const context:any={agentId:"ads-specialist",task:{
    authorizedHumanResolutions:{entries:[],outOfScopeFields:[],unresolvedRequestedFields:[],conflictFields:[]},
    currentEffectiveAdsTaskInput:{authorityEvidenceId:randomUUID(),authorityDigest:"c".repeat(64),allowedUnresolvedFields:[],historicalEvidenceReferences:[]},
  },approvedUpstreamOutputs:[{id:sourceOutputId,payload:{measurement:{current:"confirmed source A"}}}]};
  assert.throws(()=>assertProviderDidNotRepeatResolvedAdsInputs(context,[{
    item:"New approved-source conflict",note:"Two current approved sources disagree.",fieldKey:"tracking_configuration",
    reasonCode:"NEW_SEMANTIC_CONFLICT",evidenceReference:{sourceOutputId,sourcePath:"measurement.current"},
  }]),error=>error instanceof AdsHumanInputAuthorityError&&error.code==="NEW_SEMANTIC_CONFLICT_REQUIRES_HUMAN"
    &&error.fields[0]==="tracking_configuration");
});

test("a claimed new conflict without an approved source reference fails closed",()=>{
  const context:any={agentId:"ads-specialist",task:{},approvedUpstreamOutputs:[]};
  assert.throws(()=>assertProviderDidNotRepeatResolvedAdsInputs(context,[{
    item:"Unbound conflict",note:"No approved source.",fieldKey:"cta_destination",
    reasonCode:"NEW_SEMANTIC_CONFLICT",evidenceReference:{sourceOutputId:randomUUID(),sourcePath:"cta_destination"},
  }]),error=>error instanceof AdsHumanInputAuthorityError&&error.code==="INVALID_CONFLICT_EVIDENCE");
});
