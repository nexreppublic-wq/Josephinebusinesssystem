import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp,readdir,rm,unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:http';
import {createTestDatabase,createBaseWorkflow} from '../helpers/workflow-test-context.js';
import {FakeMarketingAgent} from '../../core/agent-runtime/adapters/fake-marketing-agent.js';
import {FakeBrandAgent} from '../../core/agent-runtime/adapters/fake-brand-agent.js';
import {FakeAdsAgent} from '../../core/agent-runtime/adapters/fake-ads-agent.js';
import {AdsSpecialistRuntimeAdapter} from '../../core/agent-runtime/adapters/ads-specialist-runtime.adapter.js';
import {ControlledTestProviderAdapter} from '../../core/agent-runtime/providers/controlled-test-provider.adapter.js';
import {AgentPackageLoader} from '../../core/agent-packages/agent-package-loader.js';
import {CompanyBrainRuntimeService} from '../../core/company-brain/services/company-brain-runtime.service.js';
import {companyBrainContent} from '../fixtures/phase-04.js';
import {AssetService} from '../../core/assets/asset-service.js';
import {AdsAssetSelectionService} from '../../core/assets/ads-asset-selection.service.js';
import {selectedAdvertisingAsset,validateAdvertisingAsset,AdsAssetError} from '../../core/assets/ads-asset-reference.js';
import {LocalPrivateFilesystemAdapter} from '../../integrations/storage/local-filesystem.adapter.js';
import {createDashboardServer} from '../../apps/dashboard/server.js';
import {assetErrorText} from '../../apps/dashboard/public/asset-errors.js';
import {renderApprovalOutput} from '../../apps/dashboard/public/approval-renderers/registry.js';
import {eligibleAssetAction,campaignAssetText} from '../../apps/dashboard/public/campaign-assets.js';
import {DashboardDataService} from '../../apps/dashboard/dashboard-data.service.js';
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a3XcAAAAASUVORK5CYII=','base64');
async function* stream(){yield png;}
async function fixture(){
 const db=await createTestDatabase(),root=await mkdtemp(join(tmpdir(),'phase-11b-')),storage=new LocalPrivateFilesystemAdapter(root),assets=new AssetService(db,storage),selection=new AdsAssetSelectionService(db,assets,()=> '2026-09-15T00:00:00+08:00');
 await db.query("UPDATE agent_registry SET status='LIVE',package_version='1.0.0' WHERE agent_id='ads-specialist'");
 const base=await createBaseWorkflow(db),brain=new CompanyBrainRuntimeService(db),draft=await brain.createDraft(base.companyBrainId,companyBrainContent('DEVELOPMENT TEST DATA Phase 11B'));await brain.activate(base.companyBrainId,draft.versionNumber);
 const marketing=await base.engine.runAgentTask(base.marketingTaskId,new FakeMarketingAgent()),md=await base.engine.decideApproval(marketing.approvalId,'APPROVED','fixture-human');
 const brand=await base.engine.runAgentTask(md.nextTaskId!,new FakeBrandAgent()),bd=await base.engine.decideApproval(brand.approvalId,'APPROVED','fixture-human');
 const input=()=>({requestId:randomUUID(),filename:'fixture.png',source:'USER_UPLOADED',rightsConfirmed:true,consentRequired:false,consentConfirmed:false,paidAdsAllowed:true});
 const asset=await assets.upload(input(),'image/png',stream());
 const approve=async(id=asset.id)=>{const r=await assets.submit(id);await assets.decide(r.approvalId,'APPROVE','Offline Human fixture only');};
 const link=()=>selection.linkCampaign(asset.id,{campaignId:base.campaign.campaignId,confirmed:true});
 const choose=()=>selection.select(asset.id,{taskId:bd.nextTaskId!,confirmed:true});
 return {db,root,storage,assets,selection,base,marketing,brand,asset,taskId:bd.nextTaskId!,input,approve,link,choose,close:async()=>{await db.close();await rm(root,{recursive:true,force:true});}};
}
test('Human confirmation: optional campaign link and review; uploaded never approved; selection reuses IDs/file and is idempotent',async()=>{
 const f=await fixture();try{
  await assert.rejects(f.selection.linkCampaign(f.asset.id,{campaignId:f.base.campaign.campaignId,confirmed:false}));await f.link();
  await assert.rejects(f.choose(),e=>e instanceof AdsAssetError&&e.code==='ADS_ASSET_NOT_APPROVED');
  assert.equal((await f.assets.detail(f.asset.id)).status,'UPLOADED');await f.approve();
  await assert.rejects(f.selection.select(f.asset.id,{taskId:f.taskId,confirmed:false}));
  const before=(await f.db.query('SELECT id FROM tasks')).rowCount,a=await f.choose(),b=await f.choose();assert.deepEqual(a,b);
  assert.equal(a.selection.asset_id,f.asset.assetId);assert.equal(a.selection.asset_version,1);assert.equal(a.selection.reference.asset_version_id,f.asset.id);
  assert.equal((await f.db.query('SELECT id FROM tasks')).rowCount,before);assert.equal((await f.assets.list(true)).length,1);
  assert.equal((await readdir(f.root,{recursive:true})).filter(x=>x.endsWith('.png')).length,1);
  assert.equal((await selectedAdvertisingAsset(f.db,f.taskId,f.base.campaign.campaignId))?.selection.asset_version,1);
 }finally{await f.close();}
});
test('rights/paid/conditional consent/missing version/file/campaign gates fail with bilingual reasons, no substitution',async()=>{
 const f=await fixture();try{await f.link();await f.approve();
  for(const [sql,code]of [["rights_confirmed=false",'RIGHTS_MISSING'],["rights_confirmed=true,paid_ads_allowed=false",'PAID_ADS_RIGHTS_REQUIRED'],["paid_ads_allowed=true,consent_required=true,consent_confirmed=false",'CONSENT_MISSING']]as const){
   await f.db.query(`UPDATE asset_media_details SET ${sql} WHERE asset_reference_id=$1`,[f.asset.id]);await assert.rejects(f.choose(),e=>e instanceof AdsAssetError&&e.code===code);for(const lang of ['zh','en'])assert.notEqual(assetErrorText(code,lang),code);
  }
  await f.db.query("UPDATE asset_media_details SET consent_confirmed=true,rights_notes='Fixture consent evidence' WHERE asset_reference_id=$1",[f.asset.id]);await f.choose();
  await assert.rejects(validateAdvertisingAsset(f.db,randomUUID(),f.base.campaign.campaignId));await assert.rejects(validateAdvertisingAsset(f.db,f.asset.id,randomUUID()));
  await unlink(join(f.root,f.asset.objectKey));await assert.rejects(f.choose(),e=>e instanceof AdsAssetError&&e.code==='ADS_ASSET_MISSING');
  assert.equal((await f.db.query("SELECT id FROM agent_outputs WHERE agent_id='ads-specialist'")).rowCount,0);
 }finally{await f.close();}
});
test('controlled Ads runtime receives exact selected version; output/approval trace and replacement preserve old reference',async()=>{
 const f=await fixture();try{await f.link();await f.approve();await f.choose();let calls=0;
  const provider=new ControlledTestProviderAdapter(async request=>{calls++;const facts=(request.context.task.input as any).confirmedTaskFacts;assert.equal(facts.selectedAdvertisingAsset.reference.asset_version_id,f.asset.id);
   const result=await new FakeAdsAgent().run({agentRunId:randomUUID(),campaignId:f.base.campaign.campaignId,campaignName:'Fixture',campaignObjective:'Fixture',taskId:f.taskId,taskTitle:'Fixture',attempt:1});
   result.payload.sourceChecks.approvedCampaignBriefOutputId=f.marketing.outputId;result.payload.sourceChecks.approvedCreativePackageOutputId=f.brand.outputId;result.payload.budget.currency=request.context.deployment?.adsCurrency??'MYR';return result.payload;
  });
  const adapter=new AdsSpecialistRuntimeAdapter(f.db,new AgentPackageLoader(fileURLToPath(new URL('../../',import.meta.url))),'agents/ads-specialist',provider,[],f.storage);
  const run=await f.base.engine.runAgentTask(f.taskId,adapter);assert.equal(calls,1);
  const output=(await f.db.query<any>('SELECT metadata FROM agent_outputs WHERE id=$1',[run.outputId])).rows[0];assert.equal(output.metadata.advertisingAsset.reference.asset_version_id,f.asset.id);
  assert.equal((await f.db.query<any>('SELECT asset_reference_id FROM agent_output_assets WHERE agent_output_id=$1',[run.outputId])).rows[0].asset_reference_id,f.asset.id);
  assert.equal((await f.db.query<any>('SELECT status FROM approvals WHERE id=$1',[run.approvalId])).rows[0].status,'PENDING');
  const replacement=await f.assets.upload({...f.input(),campaignId:f.base.campaign.campaignId,replaceId:f.asset.id},'image/png',stream());assert.equal(replacement.version,2);
  const view=(await f.assets.enrichApprovals([{id:run.approvalId,outputId:run.outputId,outputType:'ads-setup-package'}]))[0];assert.equal(view.advertisingAssets[0].id,f.asset.id);assert.equal(view.advertisingAssets[0].version,1);
  for(const lang of ['zh','en']){const html=renderApprovalOutput({...view,payload:{}},lang);assert.ok(html.includes(`#/asset/${f.asset.id}`));assert.ok(html.includes(lang==='zh'?'广告素材':'Advertising Creative'));}
  assert.equal((await selectedAdvertisingAsset(f.db,f.taskId,f.base.campaign.campaignId))?.selection.asset_version,1);
  await assert.rejects(f.selection.select(replacement.id,{taskId:f.taskId,confirmed:true}));
 }finally{await f.close();}
});
test('invalid selected context/archive blocks output and pending Ads approval; no provider required',async()=>{
 const f=await fixture();try{await f.link();await f.approve();await f.choose();await f.assets.archive(f.asset.id);
  await assert.rejects(f.base.engine.runAgentTask(f.taskId,new FakeAdsAgent()));
  assert.equal((await f.db.query("SELECT id FROM agent_outputs WHERE agent_id='ads-specialist'")).rowCount,0);
  assert.equal((await f.db.query("SELECT id FROM approvals WHERE subject_type='AGENT_OUTPUT' AND subject_id IN(SELECT id FROM agent_outputs WHERE agent_id='ads-specialist')")).rowCount,0);
  await f.db.query("UPDATE tasks SET input=jsonb_set(input,'{confirmedTaskFacts,selectedAdvertisingAsset}','{}'::jsonb) WHERE id=$1",[f.taskId]);await assert.rejects(selectedAdvertisingAsset(f.db,f.taskId,f.base.campaign.campaignId));
 }finally{await f.close();}
});
test('protected real Dashboard HTTP selection route: explicit consent, same task, no auto run or approval',async()=>{
 const f=await fixture(),server=createDashboardServer(f.db,f.assets);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const address=server.address();assert.ok(address&&typeof address==='object');const base=`http://127.0.0.1:${address.port}`;
 try{const s=await fetch(base+'/api/assets/session'),cookie=s.headers.get('set-cookie')!.split(';')[0]!,post=(action:string,body:unknown)=>fetch(`${base}/api/assets/${f.asset.id}/${action}`,{method:'POST',headers:{cookie,'content-type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await post('campaign',{campaignId:f.base.campaign.campaignId,confirmed:true})).status,200);
  const blocked=await post('ads-selection',{taskId:f.taskId,confirmed:true});assert.equal((await blocked.json() as any).code,'ADS_ASSET_NOT_APPROVED');await f.approve();
  assert.equal((await post('ads-selection',{taskId:f.taskId,confirmed:true})).status,200);
  assert.equal((await f.db.query("SELECT id FROM agent_runs WHERE agent_id='ads-specialist'")).rowCount,0);
 }finally{await new Promise<void>(r=>server.close(()=>r()));await f.close();}
});
test('asset-required task without selection blocks controlled provider before generation; no Ads output/approval',async()=>{
 const f=await fixture();try{let calls=0;await f.db.query("UPDATE tasks SET input=jsonb_set(input,'{confirmedTaskFacts}','{\"advertisingAssetRequired\":true}'::jsonb) WHERE id=$1",[f.taskId]);
  const provider=new ControlledTestProviderAdapter(()=>{calls++;throw new Error('Must not generate');});
  const adapter=new AdsSpecialistRuntimeAdapter(f.db,new AgentPackageLoader(fileURLToPath(new URL('../../',import.meta.url))),'agents/ads-specialist',provider,[],f.storage);
  await assert.rejects(f.base.engine.runAgentTask(f.taskId,adapter));assert.equal(calls,0);
  assert.equal((await f.db.query("SELECT id FROM agent_outputs WHERE agent_id='ads-specialist'")).rowCount,0);
 }finally{await f.close();}
});
test('standalone rights review has no Campaign; paid eligibility independent; later task selection does not associate Asset',async()=>{
 const f=await fixture();try{
  assert.equal((await f.assets.detail(f.asset.id)).status,'UPLOADED');const count=(await f.db.query('SELECT id FROM campaigns')).rowCount;
  const review=await f.assets.submit(f.asset.id);assert.equal((await f.assets.detail(f.asset.id)).status,'IN_REVIEW');
  const approval=(await f.db.query<any>('SELECT campaign_id,status FROM approvals WHERE id=$1',[review.approvalId])).rows[0];assert.equal(approval.campaign_id,null);assert.equal(approval.status,'PENDING');
  await f.assets.decide(review.approvalId,'APPROVE','Offline Human only');await f.choose();assert.equal((await f.assets.detail(f.asset.id)).campaignId,null);
  assert.equal((await selectedAdvertisingAsset(f.db,f.taskId,f.base.campaign.campaignId))?.reference.campaign_id,f.base.campaign.campaignId);
  const other=await f.assets.upload({...f.input(),paidAdsAllowed:false},'image/png',stream()),r=await f.assets.submit(other.id);await f.assets.decide(r.approvalId,'APPROVE','Rights review does not grant paid rights');
  assert.equal((await f.assets.detail(other.id)).status,'APPROVED');await assert.rejects(validateAdvertisingAsset(f.db,other.id,f.base.campaign.campaignId),e=>e instanceof AdsAssetError&&e.code==='PAID_ADS_RIGHTS_REQUIRED');
  assert.equal((await f.db.query('SELECT id FROM campaigns')).rowCount,count);
  const bad=await f.assets.upload({...f.input(),rightsConfirmed:false},'image/png',stream());await assert.rejects(f.assets.submit(bad.id),/Usage rights/);
  const consent=await f.assets.upload({...f.input(),consentRequired:true,consentConfirmed:false},'image/png',stream());await assert.rejects(f.assets.submit(consent.id),/Required consent/);
 }finally{await f.close();}
});
test('standalone HTTP submit visible in Approval Inbox/Home count, same Detail, non-Asset approval still requires Campaign',async()=>{
 const f=await fixture(),server=createDashboardServer(f.db,f.assets);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const a=server.address();assert.ok(a&&typeof a==='object');const base=`http://127.0.0.1:${a.port}`;
 try{const session=await fetch(base+'/api/assets/session'),cookie=session.headers.get('set-cookie')!.split(';')[0]!,headers={cookie};
  const response=await fetch(`${base}/api/assets/${f.asset.id}/review`,{method:'POST',headers});assert.equal(response.status,200);const review=await response.json() as any;
  const rows=await (await fetch(base+'/api/approvals',{headers})).json() as any[],entry=rows.find(x=>x.id===review.approvalId);assert.ok(entry);assert.equal(entry.campaignId,null);assert.equal(entry.outputType,'creative-asset');assert.equal(entry.payload.id,f.asset.id);
  const home=await (await fetch(base+'/api/home',{headers})).json() as any;assert.equal(home.counts.pendingApprovals,rows.filter(x=>x.status==='PENDING').length);
  await assert.rejects(f.db.query("INSERT INTO approvals(id,schema_version,campaign_id,subject_type,subject_id,status,requested_by,requested_at) VALUES($1,'1.0.0',NULL,'AGENT_OUTPUT',$2,'PENDING','{}',CURRENT_TIMESTAMP)",[randomUUID(),randomUUID()]));
 }finally{await new Promise<void>(r=>server.close(()=>r()));await f.close();}
});
test('approved Asset entry: minimal Campaign → explicit fixed binding → blocked Ads preparation; upstream later reuses same Task',async()=>{
 const f=await fixture();try{
  assert.equal(Boolean(eligibleAssetAction(await f.assets.detail(f.asset.id))),false);await f.approve();assert.equal(Boolean(eligibleAssetAction(await f.assets.detail(f.asset.id))),true);
  const data=new DashboardDataService(f.db,()=> '2026-09-15T00:00:00+08:00'),c=await data.createCampaign({name:'DEVELOPMENT TEST DATA Entry Campaign',objective:'Prepare advertising with an existing approved asset'});
  await assert.rejects(f.selection.useForCampaign(f.asset.id,{campaignId:c.campaignId,confirmed:false}));
  const bound=await f.selection.useForCampaign(f.asset.id,{campaignId:c.campaignId,confirmed:true});assert.equal(bound.selection.asset_version,1);
  const a=await f.selection.prepareAds(f.asset.id,{campaignId:c.campaignId,confirmed:true}),b=await f.selection.prepareAds(f.asset.id,{campaignId:c.campaignId,confirmed:true});assert.equal(a.taskId,b.taskId);
  const task=(await f.db.query<any>('SELECT * FROM tasks WHERE id=$1',[a.taskId])).rows[0];assert.equal(task.status,'BLOCKED');assert.equal(task.input.confirmedTaskFacts.selectedAdvertisingAsset.asset_id,f.asset.assetId);
  const detail=await data.task(a.taskId);assert.equal(detail.canRun,false);assert.equal(detail.blockers.length,2);assert.equal(detail.selectedAssetReference.asset_version_id,f.asset.id);assert.equal(detail.selectedAssetReference.file_version,1);
  assert.equal((await f.db.query('SELECT id FROM agent_runs WHERE task_id=$1',[a.taskId])).rowCount,0);await assert.rejects(f.base.engine.runAgentTask(a.taskId,new FakeAdsAgent()));
  const listed=(await data.campaigns()).find(x=>x.id===c.campaignId);assert.equal(listed?.selectedAssetCount,1);assert.equal((await f.assets.detail(f.asset.id)).campaignId,null);
  const m=await f.base.engine.runAgentTask(c.taskId,new FakeMarketingAgent()),md=await f.base.engine.decideApproval(m.approvalId,'APPROVED','offline-human');
  const brand=await f.base.engine.runAgentTask(md.nextTaskId!,new FakeBrandAgent()),bd=await f.base.engine.decideApproval(brand.approvalId,'APPROVED','offline-human');
  assert.equal(bd.nextTaskId,a.taskId);assert.equal((await f.db.query<any>('SELECT status FROM tasks WHERE id=$1',[a.taskId])).rows[0].status,'READY');
  assert.equal((await f.db.query("SELECT id FROM tasks WHERE campaign_id=$1 AND assigned_agent_id='ads-specialist'",[c.campaignId])).rowCount,1);
  assert.equal((await f.assets.list(true)).length,1);assert.equal((await readdir(f.root,{recursive:true})).filter(x=>x.endsWith('.png')).length,1);
  for(const lang of ['zh','en'])assert.notEqual(campaignAssetText('use',lang),'use');
 }finally{await f.close();}
});
test('Campaign entry HTTP: no automatic Agent call; campaign detail reads original approved Asset Version',async()=>{
 const f=await fixture();await f.approve();const server=createDashboardServer(f.db,f.assets);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const addr=server.address();assert.ok(addr&&typeof addr==='object');const base=`http://127.0.0.1:${addr.port}`;
 try{const s=await fetch(base+'/api/assets/session'),cookie=s.headers.get('set-cookie')!.split(';')[0]!,headers={cookie,'content-type':'application/json'};
  const created=await fetch(base+'/api/campaigns',{method:'POST',headers,body:JSON.stringify({name:'DEVELOPMENT TEST DATA HTTP Campaign',objective:'Use existing approved image'})});assert.equal(created.status,201);const c=await created.json() as any;
  for(const action of ['use-for-campaign','prepare-ads']){const r=await fetch(`${base}/api/assets/${f.asset.id}/${action}`,{method:'POST',headers,body:JSON.stringify({campaignId:c.campaignId,confirmed:true})});assert.equal(r.status,200);assert.equal((await r.json() as any).agentExecuted,false);}
  const detail=await (await fetch(`${base}/api/campaigns/${c.campaignId}`,{headers})).json() as any;assert.equal(detail.advertisingAssets[0].id,f.asset.id);assert.equal(detail.advertisingAssets[0].version,1);
  assert.equal((await f.db.query('SELECT id FROM agent_runs WHERE campaign_id=$1',[c.campaignId])).rowCount,0);
 }finally{await new Promise<void>(r=>server.close(()=>r()));await f.close();}
});
