import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {PGliteDatabase} from '../../database/dev/pglite-database.js';
import {applyDevelopmentMigrations,applyPortableSeed} from '../../database/dev/migration-runner.js';
import {createBaseWorkflow,markTestOpenAIConnected} from '../helpers/workflow-test-context.js';
import {FakeMarketingAgent} from '../../core/agent-runtime/adapters/fake-marketing-agent.js';
import {OpenAIProviderError} from '../../core/agent-runtime/providers/openai-responses-provider.adapter.js';
import {DashboardDataService} from '../../apps/dashboard/dashboard-data.service.js';
import {WorkflowEngineV1} from '../../core/workflow-engine/workflow-engine.js';
import {repairRecordedRevision} from '../../core/workflow-engine/repair-recorded-revision.js';
test('Recorded revision and transient failure retry survive database close/reopen; initial/schema gates stay blocked',async()=>{
 const root=await mkdtemp(join(tmpdir(),'revision-persistence-'));let db=await PGliteDatabase.persistent(root);
 try{
  await applyDevelopmentMigrations(db);await applyPortableSeed(db);await markTestOpenAIConnected(db);const f=await createBaseWorkflow(db),first=await f.engine.runAgentTask(f.marketingTaskId,new FakeMarketingAgent());
  const service=new DashboardDataService(db,()=> '2026-09-15T00:00:00+08:00');await service.decideApproval(first.approvalId,{action:'REQUEST_REVISION',note:'请使用中文修改。'});
  const original=(await db.query('SELECT row_to_json(o) AS value FROM agent_outputs o WHERE task_id=$1',[f.marketingTaskId])).rows;
  const transient={agentId:'marketing-manager',run:async()=>{throw new OpenAIProviderError('PROVIDER_ERROR');}};
  await assert.rejects(f.engine.runAgentTask(f.marketingTaskId,transient));assert.equal((await service.task(f.marketingTaskId)).canRun,true);
  // Reproduce only the old persisted failure path, then prove guarded repair.
  await db.query("UPDATE tasks SET status='BLOCKED' WHERE id=$1",[f.marketingTaskId]);await db.query("UPDATE campaign_stages SET status='BLOCKED' WHERE id=(SELECT campaign_stage_id FROM tasks WHERE id=$1)",[f.marketingTaskId]);
  assert.equal((await repairRecordedRevision(db,f.marketingTaskId,first.approvalId)).repaired,true);
  await db.close();db=await PGliteDatabase.persistent(root);const restored=await new DashboardDataService(db).task(f.marketingTaskId);
  assert.equal(restored.status,'REVISION_REQUESTED');assert.equal(restored.canRun,true);assert.equal(restored.stageStatus,'READY');assert.equal(restored.blockers.length,0);assert.equal(restored.revision.instruction,'请使用中文修改。');
  assert.deepEqual((await db.query('SELECT row_to_json(o) AS value FROM agent_outputs o WHERE task_id=$1',[f.marketingTaskId])).rows,original);assert.equal((await db.query('SELECT id FROM approvals')).rowCount,1);assert.equal((await db.query('SELECT id FROM tasks')).rowCount,1);
  assert.equal((await db.query<any>('SELECT status FROM agent_runs WHERE task_id=$1 ORDER BY attempt DESC LIMIT 1',[f.marketingTaskId])).rows[0].status,'FAILED');
  const engine=new WorkflowEngineV1(db,{now:()=> '2026-09-15T00:00:00+08:00'});
  await assert.rejects(engine.runAgentTask(f.marketingTaskId,{agentId:'marketing-manager',run:async()=>{throw new OpenAIProviderError('MALFORMED_STRUCTURED_OUTPUT');}}));assert.equal((await new DashboardDataService(db).task(f.marketingTaskId)).status,'BLOCKED');await assert.rejects(repairRecordedRevision(db,f.marketingTaskId,first.approvalId));
  const initial=await engine.createCampaign({companyBrainId:f.companyBrainId,name:'DEVELOPMENT TEST DATA Initial Failure',objective:'Offline initial task safety fixture'}),initialTask=await engine.createMarketingTask(initial.campaignId);
  await assert.rejects(engine.runAgentTask(initialTask,transient));assert.equal((await new DashboardDataService(db).task(initialTask)).status,'BLOCKED');
 }finally{await db.close();await rm(root,{recursive:true,force:true});}
});
