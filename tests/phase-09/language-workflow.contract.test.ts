import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { AgentPackageLoader } from "../../core/agent-packages/agent-package-loader.js";
import { MarketingManagerRuntimeAdapter } from "../../core/agent-runtime/adapters/marketing-manager-runtime.adapter.js";
import { BrandAmbassadorRuntimeAdapter } from "../../core/agent-runtime/adapters/brand-ambassador-runtime.adapter.js";
import { AdsSpecialistRuntimeAdapter } from "../../core/agent-runtime/adapters/ads-specialist-runtime.adapter.js";
import { FakeBrandAgent } from "../../core/agent-runtime/adapters/fake-brand-agent.js";
import { FakeAdsAgent } from "../../core/agent-runtime/adapters/fake-ads-agent.js";
import { ControlledTestProviderAdapter } from "../../core/agent-runtime/providers/controlled-test-provider.adapter.js";
import { AiTeamOrchestratorService } from "../../core/orchestrator/services/ai-team-orchestrator.service.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import { WorkflowEngineV1 } from "../../core/workflow-engine/workflow-engine.js";
import { campaignBrief,companyBrainContent } from "../fixtures/phase-04.js";
import { createTestDatabase,createBaseWorkflow } from "../helpers/workflow-test-context.js";

for(const language of ["zh","en"] as const) {
  test(`${language} DEVELOPMENT_TEST uses real Runtime/Context/Packages with controlled Provider through all Human gates; Ads MYR, Usage USD`,async()=>{
    const db=await createTestDatabase();try{
      const base=await createBaseWorkflow(db),brain=new CompanyBrainRuntimeService(db);
      const draft=await brain.createDraft(base.companyBrainId,companyBrainContent("Development Language Test"));await brain.activate(base.companyBrainId,draft.versionNumber);
      const engine=new WorkflowEngineV1(db),loader=new AgentPackageLoader(fileURLToPath(new URL("../../",import.meta.url)));
      const requests:Array<{agentId:string;language:string;currency:string}>=[];
      const provider=new ControlledTestProviderAdapter(async request=>{
        const preferences=request.context.deployment!;
        assert.equal(preferences.workingLanguage,language);assert.equal(preferences.adsCurrency,"MYR");assert.equal(preferences.providerBillingCurrency,"USD");
        assert.match(request.instructions.content,/DEPLOYMENT TASK PREFERENCES/);
        requests.push({agentId:request.context.agentId,language:preferences.workingLanguage,currency:preferences.adsCurrency});
        if(request.context.agentId==="marketing-manager")return {...campaignBrief(),language:language==="zh"?"Chinese":"English",core_message:language==="zh"?"开发测试：用清晰的业务系统提升工作效率。":"Development test: improve working efficiency with a clear business system."};
        const execution={agentRunId:randomUUID(),campaignId:request.context.campaign.id,campaignName:request.context.campaign.name,campaignObjective:request.context.campaign.objective,taskId:request.context.task.id,taskTitle:request.context.task.title,attempt:1};
        if(request.context.agentId==="brand-ambassador") {
          const output=await new FakeBrandAgent().run(execution);
          output.payload.sourceChecks.approvedCampaignBriefOutputId=request.context.approvedUpstreamOutputs.find(row=>row.outputType==="campaign-brief")!.id;
          output.payload.creativePlan.copyVariants[0]!.body=language==="zh"?"开发测试：让团队更轻松地协作。":"Development test: make teamwork easier.";
          // FIX6 formal Brand boundary: text-only production prompts are required, no generated assets.
          Object.assign(output.payload,{productionPrompts:[{kind:"IMAGE_PROMPT",prompt:"Text-only development test image prompt."}],assetsGenerated:false});
          return output.payload;
        }
        const output=await new FakeAdsAgent().run(execution);output.payload.budget.currency=preferences.adsCurrency;
        output.payload.budget.allocationRationale=language==="zh"?"开发测试：小规模学习预算，仅供审批。":"Development test: bounded learning budget for review only.";
        output.payload.sourceChecks.approvedCampaignBriefOutputId=request.context.approvedUpstreamOutputs.find(row=>row.outputType==="campaign-brief")!.id;
        output.payload.sourceChecks.approvedCreativePackageOutputId=request.context.approvedUpstreamOutputs.find(row=>row.outputType==="creative-package")!.id;
        return output.payload;
      });
      const orchestrator=new AiTeamOrchestratorService(db,{execute:async(agentId,taskId)=>{
        const adapter=agentId==="marketing-manager"?new MarketingManagerRuntimeAdapter(db,loader,"agents/marketing-manager",provider)
          :agentId==="brand-ambassador"?new BrandAmbassadorRuntimeAdapter(db,loader,"agents/brand-ambassador",provider):new AdsSpecialistRuntimeAdapter(db,loader,"agents/ads-specialist",provider);
        const run=await engine.runAgentTask(taskId,adapter);
        return {...run,providerKey:"controlled-test",modelKey:"zero-cost-fixture",usage:{responseId:null,model:"zero-cost-fixture",serviceTier:null,inputTokens:0,cachedInputTokens:0,outputTokens:0,totalTokens:0},estimatedCostUsd:0};
      }});
      const message=language==="zh"?"我要推广下个月的 Business System。":"Create a campaign for next month's Business System.";
      const marketing=await orchestrator.ask({message,uiLanguage:language==="zh"?"en":"zh"});assert.ok(marketing.execution);
      const repeat=await orchestrator.ask({message,conversationId:marketing.conversationId});assert.equal(repeat.execution,null);assert.equal(requests.length,1);
      const brandTask=await engine.decideApproval(marketing.execution.approvalId,"APPROVED","isolated-test-human");assert.ok(brandTask.handoffId);
      const brand=await orchestrator.ask({message:language==="zh"?"继续创意方案。":"Continue the creative package.",campaignId:marketing.decision.campaignId!,uiLanguage:language==="zh"?"en":"zh"});assert.ok(brand.execution);
      const adsTask=await engine.decideApproval(brand.execution.approvalId,"APPROVED","isolated-test-human");assert.ok(adsTask.handoffId);
      const ads=await orchestrator.ask({message:language==="zh"?"继续广告设置。":"Continue the ads setup.",campaignId:marketing.decision.campaignId!,uiLanguage:language==="zh"?"en":"zh"});assert.ok(ads.execution);
      const rows=await db.query<{status:string;currency:string}>("SELECT a.status,o.payload->'budget'->>'currency' AS currency FROM approvals a JOIN agent_outputs o ON o.id=a.subject_id WHERE a.id=$1",[ads.execution.approvalId]);assert.deepEqual(rows.rows[0],{status:"PENDING",currency:"MYR"});
      assert.deepEqual(requests.map(row=>row.agentId),["marketing-manager","brand-ambassador","ads-specialist"]);
      const traces=await db.query<{count:number}>("SELECT count(*)::int AS count FROM agent_run_context_traces WHERE campaign_id=$1",[marketing.decision.campaignId]);assert.equal(traces.rows[0]?.count,3);
      await assert.rejects(()=>engine.assertAdsLaunchAllowed(marketing.decision.campaignId!));
    }finally{await db.close();}
  });
}

test("wrong Ads currency fails safely without Approval; Human-authorized retry preserves the Task",async()=>{
  const db=await createTestDatabase();try{
    const base=await createBaseWorkflow(db),brain=new CompanyBrainRuntimeService(db);
    const draft=await brain.createDraft(base.companyBrainId,companyBrainContent("Currency Safety"));await brain.activate(base.companyBrainId,draft.versionNumber);
    const {FakeMarketingAgent}=await import("../../core/agent-runtime/adapters/fake-marketing-agent.js");
    const marketing=await base.engine.runAgentTask(base.marketingTaskId,new FakeMarketingAgent());
    const marketingDecision=await base.engine.decideApproval(marketing.approvalId,"APPROVED","isolated-test-human");
    const brand=await base.engine.runAgentTask(marketingDecision.nextTaskId!,new FakeBrandAgent());
    const brandDecision=await base.engine.decideApproval(brand.approvalId,"APPROVED","isolated-test-human");
    let wrong=true;
    const provider=new ControlledTestProviderAdapter(async request=>{
      const result=await new FakeAdsAgent().run({agentRunId:randomUUID(),campaignId:request.context.campaign.id,campaignName:request.context.campaign.name,campaignObjective:request.context.campaign.objective,taskId:request.context.task.id,taskTitle:request.context.task.title,attempt:1});
      result.payload.budget.currency=wrong?"USD":request.context.deployment!.adsCurrency;return result.payload;
    });
    const adapter=new AdsSpecialistRuntimeAdapter(db,new AgentPackageLoader(fileURLToPath(new URL("../../",import.meta.url))),"agents/ads-specialist",provider);
    await assert.rejects(()=>base.engine.runAgentTask(brandDecision.nextTaskId!,adapter),/Ads currency does not match/);
    const state=await db.query<{status:string;approvals:number}>("SELECT t.status,(SELECT count(*)::int FROM approvals a JOIN agent_outputs o ON o.id=a.subject_id WHERE o.task_id=t.id) AS approvals FROM tasks t WHERE t.id=$1",[brandDecision.nextTaskId]);
    assert.deepEqual(state.rows[0],{status:"BLOCKED",approvals:0});
    await base.engine.resumeBlockedTask(brandDecision.nextTaskId!,"isolated-test-human");wrong=false;
    const retry=await base.engine.runAgentTask(brandDecision.nextTaskId!,adapter);assert.equal(retry.taskId,brandDecision.nextTaskId);
  }finally{await db.close();}
});

test("Explicit Human language override on existing Brand Task reaches Context and continues Campaign, independent of UI",async()=>{
  const db=await createTestDatabase();try{
    const base=await createBaseWorkflow(db),brain=new CompanyBrainRuntimeService(db);
    const draft=await brain.createDraft(base.companyBrainId,companyBrainContent("Explicit Override"));await brain.activate(base.companyBrainId,draft.versionNumber);
    await db.query(`UPDATE campaigns SET metadata='{"working_language":"zh"}'::jsonb WHERE id=$1`,[base.campaign.campaignId]);
    const {FakeMarketingAgent}=await import("../../core/agent-runtime/adapters/fake-marketing-agent.js");
    const marketing=await base.engine.runAgentTask(base.marketingTaskId,new FakeMarketingAgent());await base.engine.decideApproval(marketing.approvalId,"APPROVED","isolated-test-human");
    let captured:string|null=null;
    const provider=new ControlledTestProviderAdapter(async request=>{
      captured=request.context.deployment!.workingLanguage;assert.equal(request.context.deployment!.languageSource,"EXPLICIT_TASK");
      const result=await new FakeBrandAgent().run({agentRunId:randomUUID(),campaignId:request.context.campaign.id,campaignName:request.context.campaign.name,campaignObjective:request.context.campaign.objective,taskId:request.context.task.id,taskTitle:request.context.task.title,attempt:1});
      result.payload.sourceChecks.approvedCampaignBriefOutputId=request.context.approvedUpstreamOutputs[0]!.id;
      Object.assign(result.payload,{productionPrompts:[{kind:"IMAGE_PROMPT",prompt:"Text-only development test image prompt."}],assetsGenerated:false});return result.payload;
    });
    const loader=new AgentPackageLoader(fileURLToPath(new URL("../../",import.meta.url)));
    const orchestrator=new AiTeamOrchestratorService(db,{execute:async(_agent,taskId)=>{
      const run=await base.engine.runAgentTask(taskId,new BrandAmbassadorRuntimeAdapter(db,loader,"agents/brand-ambassador",provider));
      return {...run,providerKey:"controlled-test",modelKey:"zero-cost-fixture",usage:{responseId:null,model:"zero-cost-fixture",serviceTier:null,inputTokens:0,cachedInputTokens:0,outputTokens:0,totalTokens:0},estimatedCostUsd:0};
    }});
    const result=await orchestrator.ask({message:"Please generate the creative package in English.",campaignId:base.campaign.campaignId,uiLanguage:"zh"});assert.ok(result.execution);assert.equal(captured,"en");
    const campaign=await db.query<{language:string}>("SELECT metadata->>'working_language' AS language FROM campaigns WHERE id=$1",[base.campaign.campaignId]);assert.equal(campaign.rows[0]?.language,"en");
  }finally{await db.close();}
});
