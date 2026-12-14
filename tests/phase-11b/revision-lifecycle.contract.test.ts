import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createTestDatabase,createBaseWorkflow} from '../helpers/workflow-test-context.js';
import {FakeMarketingAgent} from '../../core/agent-runtime/adapters/fake-marketing-agent.js';
import {DashboardDataService} from '../../apps/dashboard/dashboard-data.service.js';
import {repairRecordedRevision} from '../../core/workflow-engine/repair-recorded-revision.js';
import {ContextBuilderV1} from '../../core/context-builder/services/context-builder.service.js';
import {AgentPackageLoader} from '../../core/agent-packages/agent-package-loader.js';
import {CompanyBrainRuntimeService} from '../../core/company-brain/services/company-brain-runtime.service.js';
import {companyBrainContent} from '../fixtures/phase-04.js';
import {taskDetailMarkup} from '../../apps/dashboard/public/task-detail.js';
test('Request Revision distinct from Reject; same Task, full revision context, immutable V1, fresh V2 approval',async()=>{
 const previousKey=process.env.AI_PROVIDER_API_KEY;process.env.AI_PROVIDER_API_KEY=['sk','offline','test-key-000000000000'].join('-');const db=await createTestDatabase();try{
  await db.query("INSERT INTO openai_provider_connections(singleton,status,credential_source,credential_id,ciphertext,nonce,auth_tag,key_fingerprint_sha256,masked_hint,model_policy) VALUES(true,'CONNECTED','SERVER_ENVIRONMENT',$1,NULL,NULL,NULL,$2,'sk-...0000','SYSTEM_ROUTING')",[crypto.randomUUID(),'0'.repeat(64)]);
  const f=await createBaseWorkflow(db),brain=new CompanyBrainRuntimeService(db),draft=await brain.createDraft(f.companyBrainId,companyBrainContent('DEVELOPMENT TEST DATA Revision'));
  await brain.activate(f.companyBrainId,draft.versionNumber);const first=await f.engine.runAgentTask(f.marketingTaskId,new FakeMarketingAgent());
  const original=(await db.query('SELECT row_to_json(o) AS value FROM agent_outputs o WHERE task_id=$1',[f.marketingTaskId])).rows;
  const data=new DashboardDataService(db,()=> '2026-09-15T00:00:00+08:00');await data.decideApproval(first.approvalId,{action:'REQUEST_REVISION',note:'请使用中文修改，不要假设未确认的日期。'});
  const detail=await data.task(f.marketingTaskId);assert.equal(detail.status,'REVISION_REQUESTED');assert.equal(detail.canRun,true);assert.equal(detail.revision.instruction,'请使用中文修改，不要假设未确认的日期。');
  assert.equal((await db.query<any>('SELECT status FROM approvals WHERE id=$1',[first.approvalId])).rows[0].status,'REQUEST_REVISION');
  for(const language of ['zh','en']){const ctx={language,t:(s:string)=>s,taskDisplayName:(d:any)=>d.title,employeeName:()=> 'AI 营销经理',fmtDate:(s:string)=>s,pill:(s:string)=>s};assert.ok(taskDetailMarkup(detail,ctx).includes(language==='zh'?'重新运行 AI 营销经理':'Run Revision'));}
  const pkg=await new AgentPackageLoader(fileURLToPath(new URL('../../',import.meta.url))).load('agents/marketing-manager');let captured:any;
  const revised=await f.engine.runAgentTask(f.marketingTaskId,{agentId:'marketing-manager',run:async ex=>{captured=await new ContextBuilderV1(db).build({agentRunId:ex.agentRunId,taskId:ex.taskId,agentPackage:pkg,providerKey:'controlled-test',modelKey:'deterministic-fixture',controlledTestFixture:true});return new FakeMarketingAgent().run(ex);}});
  assert.equal(captured.revision.previousOutput.id,(original[0] as any).value.id);assert.ok(captured.revision.humanFeedback.note.includes('请使用中文'));assert.equal(captured.deployment.workingLanguage,'zh');assert.equal(captured.companyBrain.id,f.companyBrainId);assert.equal(captured.campaign.id,f.campaign.campaignId);
  assert.deepEqual((await db.query('SELECT row_to_json(o) AS value FROM agent_outputs o WHERE id=$1',[(original[0] as any).value.id])).rows,original);assert.notEqual(revised.approvalId,first.approvalId);assert.equal((await db.query('SELECT id FROM agent_outputs WHERE task_id=$1',[f.marketingTaskId])).rowCount,2);
  await data.decideApproval(revised.approvalId,{action:'REJECT',note:'Stop this draft.'});const rejected=await data.task(f.marketingTaskId);assert.equal(rejected.canRun,false);assert.equal(rejected.status,'REJECTED');await assert.rejects(data.runTask(f.marketingTaskId,{confirmed:true}));
 }finally{if(previousKey===undefined)delete process.env.AI_PROVIDER_API_KEY;else process.env.AI_PROVIDER_API_KEY=previousKey;await db.close();}
});
test('Exact legacy recorded revision repair is recoverable/idempotent and creates no output, approval or run',async()=>{
 const db=await createTestDatabase();try{
  const f=await createBaseWorkflow(db),v=await f.engine.runAgentTask(f.marketingTaskId,new FakeMarketingAgent());
  await db.query("UPDATE approvals SET status='REJECTED',decided_by='{"+'"type":"HUMAN","id":"dashboard-human-reviewer"'+"}'::jsonb,decided_at=requested_at,decision_note='Revision requested: 请中文修改' WHERE id=$1",[v.approvalId]);
  await db.query("UPDATE tasks SET status='IN_PROGRESS' WHERE id=$1",[f.marketingTaskId]);await db.query("UPDATE campaign_stages SET status='IN_PROGRESS' WHERE id=(SELECT campaign_stage_id FROM tasks WHERE id=$1)",[f.marketingTaskId]);
  const before=(await db.query('SELECT row_to_json(o) AS value FROM agent_outputs o')).rows;
  assert.equal((await repairRecordedRevision(db,f.marketingTaskId,v.approvalId)).repaired,true);assert.equal((await repairRecordedRevision(db,f.marketingTaskId,v.approvalId)).alreadyRepaired,true);
  assert.deepEqual((await db.query('SELECT row_to_json(o) AS value FROM agent_outputs o')).rows,before);assert.equal((await db.query('SELECT id FROM approvals')).rowCount,1);assert.equal((await db.query('SELECT id FROM agent_runs')).rowCount,1);
  assert.equal((await new DashboardDataService(db).task(f.marketingTaskId)).revision.instruction,'请中文修改');
 }finally{await db.close();}
});
