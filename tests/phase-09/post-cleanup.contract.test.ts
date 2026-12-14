import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {createBaseWorkflow,createTestDatabase} from "../helpers/workflow-test-context.js";
import {DevelopmentCleanupService} from "../../core/deployment-config/development-cleanup.js";
import {FakeMarketingAgent} from "../../core/agent-runtime/adapters/fake-marketing-agent.js";
import {DashboardDataService} from "../../apps/dashboard/dashboard-data.service.js";
import {assertCapturedValidationVisible,ArchivedValidationFixtureError} from "../../apps/dashboard/missing-input-validation.js";
import {DeploymentConfigurationService} from "../../core/deployment-config/configuration.js";

test("limited recoverable cleanup hides only selected records, preserves pending decisions, and cannot reopen archived Missing Input fixture",async()=>{
 const db=await createTestDatabase();try{
  const selected=await createBaseWorkflow(db);
  const retainedCampaign=await selected.engine.createCampaign({companyBrainId:selected.companyBrainId,name:"Retained Campaign",objective:"Retained Human business context"});
  const retained={campaign:retainedCampaign,marketingTaskId:await selected.engine.createMarketingTask(retainedCampaign.campaignId),engine:selected.engine};
  const selectedRun=await selected.engine.runAgentTask(selected.marketingTaskId,new FakeMarketingAgent());
  await retained.engine.runAgentTask(retained.marketingTaskId,new FakeMarketingAgent());
  const config=await new DeploymentConfigurationService(db).snapshot();
  const unchanged=(await db.query("SELECT row_to_json(t) value FROM tasks t WHERE campaign_id=$1 ORDER BY id",[retained.campaign.campaignId])).rows;
  await assertCapturedValidationVisible(db,selected.marketingTaskId);
  const cleanup=new DevelopmentCleanupService(db),campaignIds=[selected.campaign.campaignId];
  const classified=await cleanup.classify({campaignIds,classification:"DEVELOPMENT_TEST",humanConfirmed:true});
  await cleanup.archive({campaignIds,previewDigest:classified.previewDigest,humanConfirmed:true});
  const data=new DashboardDataService(db);assert.equal((await data.home()).counts.pendingApprovals,1);
  assert.equal((await data.campaigns()).length,1);assert.equal((await data.approvals()).length,1);assert.equal((await data.tasks()).length,1);
  assert.deepEqual((await db.query("SELECT row_to_json(t) value FROM tasks t WHERE campaign_id=$1 ORDER BY id",[retained.campaign.campaignId])).rows,unchanged);
  assert.deepEqual(await new DeploymentConfigurationService(db).snapshot(),config);
  assert.equal((await db.query<{status:string}>("SELECT status FROM approvals WHERE id=$1",[selectedRun.approvalId])).rows[0]?.status,"PENDING");
  await assert.rejects(()=>assertCapturedValidationVisible(db,selected.marketingTaskId),ArchivedValidationFixtureError);
  await assertCapturedValidationVisible(db,retained.marketingTaskId);
  await cleanup.restore({campaignIds,humanConfirmed:true});await assertCapturedValidationVisible(db,selected.marketingTaskId);
  assert.equal((await data.approvals()).length,2);
 }finally{await db.close();}
});
test("all routes refresh pending badge from shared visible Approval query; zh/en resources retained",async()=>{
 const source=await readFile("apps/dashboard/public/app.js","utf8");assert.match(source,/const visibleApprovals=await api\("\/api\/approvals"\)/);
 for(const lang of ["zh","en"]){const dict=JSON.parse(await readFile(`apps/dashboard/public/locales/${lang}.json`,"utf8"));assert.ok(dict["common.noData"]);assert.ok(dict["approvals.pendingCount"]);}
});
