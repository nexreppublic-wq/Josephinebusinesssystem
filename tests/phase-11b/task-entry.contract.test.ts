import test from 'node:test';
import assert from 'node:assert/strict';
import {createTestDatabase,createBaseWorkflow,markTestOpenAIConnected} from '../helpers/workflow-test-context.js';
import {DashboardDataService} from '../../apps/dashboard/dashboard-data.service.js';
import {taskDetailMarkup,taskText,campaignTaskCard} from '../../apps/dashboard/public/task-detail.js';
import {readFile} from 'node:fs/promises';
test('Task Detail is read-only; READY Run requires explicit confirmation, blocked task cannot reach executor',async()=>{
  const db=await createTestDatabase();try{await markTestOpenAIConnected(db);
  const f=await createBaseWorkflow(db);let calls=0;
  const data=new DashboardDataService(db,()=>new Date().toISOString(),{execute:async()=>{calls++;return {} as any;}});
  const before=await db.query('SELECT status,updated_at FROM tasks WHERE id=$1',[f.marketingTaskId]);
  const ready=await data.task(f.marketingTaskId);assert.equal(ready.canRun,true);assert.equal(calls,0);
  assert.deepEqual((await db.query('SELECT status,updated_at FROM tasks WHERE id=$1',[f.marketingTaskId])).rows,before.rows);
  await assert.rejects(data.runTask(f.marketingTaskId,{}));assert.equal(calls,0);
  await data.runTask(f.marketingTaskId,{confirmed:true});assert.equal(calls,1);
  await db.query("UPDATE tasks SET status='BLOCKED' WHERE id=$1",[f.marketingTaskId]);const blocked=await data.task(f.marketingTaskId);assert.equal(blocked.canRun,false);
  await assert.rejects(data.runTask(f.marketingTaskId,{confirmed:true}));assert.equal(calls,1);
  for(const language of ['zh','en']){
   const ctx={language,t:(s:string)=>s,taskDisplayName:(d:any)=>d.title,employeeName:(s:string)=>s,fmtDate:(s:string)=>s,pill:(s:string)=>s};
   assert.match(taskDetailMarkup(ready,ctx),/data-run-task/);assert.doesNotMatch(taskDetailMarkup(blocked,ctx),/data-run-task/);assert.ok(taskDetailMarkup(blocked,ctx).includes(taskText('blocked',language)));
  }
  assert.equal((await db.query('SELECT id FROM agent_runs')).rowCount,0);assert.equal((await db.query('SELECT id FROM approvals')).rowCount,0);
  const source=await readFile(new URL('../../apps/dashboard/public/app.js',import.meta.url),'utf8');assert.match(source,/#\/task\/\$\{task.id\}/);assert.match(source,/if\(route==='task'&&id\)/);
 }finally{await db.close();}
});
test('Campaign renderer directly includes READY and BLOCKED bilingual Task Detail links without post-render wiring',async()=>{
 for(const language of ['zh','en'])for(const status of ['READY','BLOCKED']){
  const ctx={language,t:(s:string)=>s,taskDisplayName:(d:any)=>d.title,employeeName:(s:string)=>s,pill:(s:string)=>s};
  const html=campaignTaskCard({id:'418259a6-fb03-4805-8928-19481c4db08b',title:'Create Campaign Brief',assignedAgentId:'marketing-manager',status},ctx);
  assert.match(html,/href="#\/task\/418259a6-fb03-4805-8928-19481c4db08b"/);assert.ok(html.includes(`${taskText('open',language)} →`));assert.doesNotMatch(html,/data-run-task|onclick/);
 }
 const source=await readFile(new URL('../../apps/dashboard/public/app.js',import.meta.url),'utf8');
 const renderer=source.slice(source.indexOf('async function campaign(id)'),source.indexOf('const taskFilters'));
 assert.match(renderer,/data.tasks.map\(task => campaignTaskCard/);assert.doesNotMatch(source,/link.textContent=.*taskText|querySelectorAll\('\.two-column \.detail-list'\)/);
});
