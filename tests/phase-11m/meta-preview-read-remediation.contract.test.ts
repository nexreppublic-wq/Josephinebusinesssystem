import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {createTestDatabase} from '../helpers/workflow-test-context.js';
import {metaHttp} from '../../apps/dashboard/meta-http.js';
import {MetaRepository} from '../../integrations/meta-ads/repository.js';
import {dateRangeForPreset} from '../../integrations/meta-ads/performance-service.js';
import {metaPerformanceMarkup,mountMetaPerformance} from '../../apps/dashboard/public/meta.js';

const syntheticToken='SYNTHETIC_OFFLINE_META_TOKEN_DO_NOT_USE';
const environment:Record<string,string>={META_AD_ACCOUNT_ID:'act_10001',META_GRAPH_API_VERSION:'v99.0',META_EXPECTED_CURRENCY:'MYR',META_EXPECTED_TIMEZONE:'Asia/Kuala_Lumpur',META_SYSTEM_USER_ACCESS_TOKEN:syntheticToken};

test('owner-only secure-env bootstrap is atomic, idempotent and never contacts Meta',async()=>{
 const db=await createTestDatabase();let calls=0;
 const routes=metaHttp(db,{environment:{...environment},ownerAuthorized:r=>r.headers['x-offline-owner']==='yes'});
 const server=createServer(async(req,res)=>{calls++;await routes.handle(req,res,new URL(req.url??'/','http://localhost'));});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const address=server.address();assert.ok(address&&typeof address==='object');const base=`http://127.0.0.1:${address.port}`;
 try{
  const denied=await fetch(`${base}/api/meta/session`);assert.equal(denied.status,403);
  const session=await fetch(`${base}/api/meta/session`,{headers:{'x-offline-owner':'yes'}});assert.equal(session.status,200);
  const cookie=session.headers.get('set-cookie')?.split(';')[0];assert.ok(cookie);
  const headers={cookie,'x-offline-owner':'yes','content-type':'application/json'};
  const before=await (await fetch(`${base}/api/meta/connection`,{headers})).json() as Record<string,unknown>;
  assert.equal(before.status,'NOT_CONNECTED');assert.equal(before.secureReadSetupAvailable,true);assert.equal(before.secureReadPrepared,false);
  const unauthorized=await fetch(`${base}/api/meta/connection/prepare-secure-read`,{method:'POST',body:'{}'});assert.equal(unauthorized.status,403);
  const injection=await fetch(`${base}/api/meta/connection/prepare-secure-read`,{method:'POST',headers,body:JSON.stringify({accessToken:syntheticToken})});
  assert.equal(injection.status,400);assert.equal((await db.query('SELECT * FROM workspace_meta_connections')).rowCount,0);
  for(let i=0;i<2;i++){
   const prepared=await fetch(`${base}/api/meta/connection/prepare-secure-read`,{method:'POST',headers,body:'{}'});
   assert.equal(prepared.status,200);assert.deepEqual(await prepared.json(),{prepared:true,connected:false,readOnly:true});
  }
  const repo=new MetaRepository(db),workspace=await repo.deploymentWorkspaceId(),connection=await repo.connection(workspace);
  assert.equal(connection?.adAccountId,'10001');assert.equal(connection?.status,'NOT_CONNECTED');assert.equal(connection?.writeCapability,false);
  assert.ok(connection?.credentialReference);
  assert.equal((await db.query('SELECT * FROM workspace_meta_connections')).rowCount,1);
  assert.equal((await db.query('SELECT * FROM meta_credential_references')).rowCount,1);
  assert.equal((await db.query('SELECT * FROM meta_performance_snapshots')).rowCount,0);
  assert.equal((await db.query('SELECT * FROM meta_sync_records')).rowCount,0);
  assert.ok(!JSON.stringify((await db.query('SELECT * FROM meta_credential_references')).rows).includes(syntheticToken));
  const view=await (await fetch(`${base}/api/meta/performance/ads-specialist?preset=14`,{headers})).json() as Record<string,unknown>;
  assert.equal(view.state,'NOT_CONNECTED');assert.equal(view.refreshReady,true);assert.equal(view.requestedPreset,14);
  assert.equal(view.accountTimezone,'Asia/Kuala_Lumpur');assert.equal(view.expectedCurrency,'MYR');
  assert.deepEqual(view.requestedDateRange,dateRangeForPreset(14,'Asia/Kuala_Lumpur'));
  // Synthetic persisted snapshots exercise range selection, not live Meta evidence.
  const ids=new Map<number,string>();
  for(const [index,preset] of ([7,14,30] as const).entries()){
   const snapshotId=randomUUID();ids.set(preset,snapshotId);
   await repo.save({schemaVersion:'1.0.0',snapshotId,workspaceId:workspace,connectionId:connection!.connectionId,adAccountId:'10001',accountName:'Synthetic Offline Account',accountTimezone:'Asia/Kuala_Lumpur',capturedAt:new Date(Date.now()+index*1000).toISOString(),evidenceKind:'REAL',dateRange:dateRangeForPreset(preset,'Asia/Kuala_Lumpur'),entities:[]});
  }
  await repo.markConnected(workspace,connection!.connectionId,new Date().toISOString());
  for(const preset of [7,14,30] as const){
   const selected=await (await fetch(`${base}/api/meta/performance/ads-specialist?preset=${preset}`,{headers})).json() as Record<string,unknown>;
   assert.equal(selected.state,'READY');assert.equal(selected.snapshotId,ids.get(preset));assert.equal(selected.requestedPreset,preset);
  }
  assert.equal(calls,11); // Only this isolated HTTP server was contacted, never Graph API.
 }finally{await new Promise<void>((r,e)=>server.close(err=>err?e(err):r()));await db.close();}
});

test('missing or mismatched secure configuration cannot create or switch an account',async()=>{
 const db=await createTestDatabase();
 try{
  const repo=new MetaRepository(db),workspace=await repo.deploymentWorkspaceId();
  await assert.rejects(repo.prepareSecureEnvironmentRead(workspace,{adAccountId:'bad',graphVersion:'v99.0'}));
  assert.equal((await db.query('SELECT * FROM workspace_meta_connections')).rowCount,0);
  const first=await repo.prepareSecureEnvironmentRead(workspace,{adAccountId:'10001',graphVersion:'v99.0'});
  assert.ok(first?.credentialReference);
  await assert.rejects(repo.prepareSecureEnvironmentRead(workspace,{adAccountId:'20002',graphVersion:'v99.0'}));
  assert.equal((await repo.connection(workspace))?.adAccountId,'10001');
  assert.equal((await db.query('SELECT * FROM meta_credential_references')).rowCount,1);
 }finally{await db.close();}
});

test('incomplete server Meta configuration blocks owner bootstrap without a partial database write',async()=>{
 const db=await createTestDatabase(),routes=metaHttp(db,{environment:{...environment,META_SYSTEM_USER_ACCESS_TOKEN:''},ownerAuthorized:()=>true});
 const server=createServer(async(req,res)=>{await routes.handle(req,res,new URL(req.url??'/','http://localhost'));});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));const address=server.address();assert.ok(address&&typeof address==='object');const base=`http://127.0.0.1:${address.port}`;
 try{
  const session=await fetch(`${base}/api/meta/session`),cookie=session.headers.get('set-cookie')?.split(';')[0];assert.ok(cookie);
  const prepared=await fetch(`${base}/api/meta/connection/prepare-secure-read`,{method:'POST',headers:{cookie,'content-type':'application/json'},body:'{}'});
  assert.equal(prepared.status,400);assert.equal((await prepared.json() as {code:string}).code,'INVALID_INPUT');
  assert.equal((await db.query('SELECT * FROM workspace_meta_connections')).rowCount,0);
  assert.equal((await db.query('SELECT * FROM meta_credential_references')).rowCount,0);
 }finally{await new Promise<void>((r,e)=>server.close(err=>err?e(err):r()));await db.close();}
});

test('selected 7/14/30 period, no-data and disabled refresh render truthfully in both languages',()=>{
 const empty={allRows:[],state:'NO_DATA',connection:{status:'CONNECTED',lastSyncAt:null},capabilities:{aiRuntime:'LIVE',metaRead:'CONNECTED'},refreshReady:true,requestedPreset:14,requestedDateRange:{since:'2026-09-08',until:'2026-09-21'},accountTimezone:'Asia/Kuala_Lumpur',expectedCurrency:'MYR'};
 for(const language of ['zh','en']){
  const html=metaPerformanceMarkup(empty,'ads-specialist',language);
  assert.match(html,/meta-range active" data-days="14"/);
  assert.ok(html.includes('2026-09-08 – 2026-09-21'));
  assert.ok(html.includes('MYR · Asia/Kuala_Lumpur'));
  assert.ok(html.includes(language==='zh'?'此日期范围还没有已保存的数据':'No saved data for this period'));
  assert.ok(!html.includes('id="meta-refresh" disabled'));
  const blocked=metaPerformanceMarkup({...empty,refreshReady:false},'ads-specialist',language);
  assert.ok(blocked.includes('id="meta-refresh" disabled'));
  assert.ok(blocked.includes(language==='zh'?'请先准备只读连接':'Prepare the READ-only connection'));
 }
});

test('Ads Center range click fetches selected cache; explicit Refresh keeps that same preset',async()=>{
 const originalFetch=globalThis.fetch,requested:string[]=[],posted:number[]=[];let failNext=false;
 const target:any={section:null,_html:'',set innerHTML(html:string){this._html=html;const buttons=[7,14,30].map(days=>({dataset:{days:String(days)},click:async()=>{},addEventListener(_event:string,callback:()=>Promise<void>){this.click=callback;}}));const refresh={disabled:false,textContent:'',handler:async(_event:unknown)=>{},click(){return this.handler({currentTarget:this});},addEventListener(_event:string,callback:(event:unknown)=>Promise<void>){this.handler=callback;}};const error={hidden:true,textContent:''};this.section={buttons,refresh,error,querySelectorAll:(selector:string)=>selector==='.meta-range'?buttons:[],querySelector:(selector:string)=>selector==='.meta-operation-error'?error:selector==='#meta-refresh'?refresh:null};},get innerHTML(){return this._html;},querySelector:(selector:string)=>selector==='.meta-performance'?target.section:null};
 const app={querySelector:(selector:string)=>selector==='#meta-performance-slot'?target:null};
 globalThis.fetch=async(input,init)=>{
  const path=String(input);requested.push(path);
  if(path==='/api/meta/session')return Response.json({access:'LOCAL_WORKSPACE_OWNER'});
  if(path==='/api/meta/refresh'){posted.push(JSON.parse(String(init?.body)).preset);if(failNext)return Response.json({code:'PERMISSION_LIMITED',messages:{zh:'权限不足，请检查 Meta 授权',en:'Permission limited. Check Meta authorization.'}},{status:400});return Response.json({snapshotId:'offline-only'});}
  const preset=Number(new URL(path,'http://localhost').searchParams.get('preset'));
  return Response.json({allRows:[],state:'NO_DATA',connection:{status:'CONNECTED',lastSyncAt:null},capabilities:{aiRuntime:'LIVE',metaRead:'CONNECTED'},refreshReady:true,requestedPreset:preset,requestedDateRange:{since:`2026-09-${String(preset).padStart(2,'0')}`,until:'2026-09-21'}});
 };
 try{
  await mountMetaPerformance({app,api:()=>{throw new Error('Generic API should not be used');},language:'zh'},'ads-specialist');
  assert.ok(requested.includes('/api/meta/performance/ads-specialist?preset=7'));
  await target.section.buttons[1].click();
  assert.ok(requested.includes('/api/meta/performance/ads-specialist?preset=14'));
  assert.match(target.innerHTML,/meta-range active" data-days="14"/);
  await target.section.refresh.click();
  assert.deepEqual(posted,[14]);
  assert.equal(requested.filter(path=>path==='/api/meta/performance/ads-specialist?preset=14').length,2);
  assert.match(target.innerHTML,/meta-range active" data-days="14"/);
  failNext=true;await target.section.refresh.click();
  assert.equal(target.section.error.hidden,false);
  assert.equal(target.section.error.textContent,'权限不足，请检查 Meta 授权');
 }finally{globalThis.fetch=originalFetch;}
});

test('Ads Center can prepare the owner-only READ connection without a Meta refresh or false Connected status',async()=>{
 const browserGlobals=globalThis as typeof globalThis & {confirm?:()=>boolean};
 const originalFetch=globalThis.fetch,originalConfirm=browserGlobals.confirm,requests:string[]=[];let prepared=false;
 const prepareButton:any={disabled:false,handler:async()=>{},addEventListener(_event:string,callback:()=>Promise<void>){this.handler=callback;},click(){return this.handler({currentTarget:this});}};
 const error={hidden:true,textContent:''};
 const target:any={section:null,_html:'',set innerHTML(html:string){this._html=html;this.section={querySelectorAll:()=>[],querySelector:(selector:string)=>selector==='.meta-operation-error'?error:selector==='#meta-prepare-read'&&html.includes('id="meta-prepare-read"')?prepareButton:null};},get innerHTML(){return this._html;},querySelector:(selector:string)=>selector==='.meta-performance'?target.section:null};
 const app={querySelector:(selector:string)=>selector==='#meta-performance-slot'?target:null};
 browserGlobals.confirm=()=>true;
 globalThis.fetch=async(input,init)=>{
  const path=String(input);requests.push(path);
  if(path==='/api/meta/session')return Response.json({access:'PRODUCTION_OWNER'});
  if(path==='/api/meta/connection/prepare-secure-read'){assert.equal(init?.method,'POST');assert.equal(init?.body,'{}');prepared=true;return Response.json({prepared:true,connected:false,readOnly:true});}
  if(path==='/api/meta/performance/ads-specialist?preset=7')return Response.json({allRows:[],state:'NOT_CONNECTED',connection:{status:'NOT_CONNECTED',lastSyncAt:null},capabilities:{aiRuntime:'LIVE',metaRead:'NOT_CONNECTED'},refreshReady:prepared,requestedPreset:7,secureReadSetupAvailable:true,secureReadPrepared:prepared,secureReadAccountSuffix:'0001'});
  throw new Error('Unexpected offline request');
 };
 try{
  await mountMetaPerformance({app,api:()=>{throw new Error('Generic API should not be used');},language:'zh'},'ads-specialist');
  assert.match(target.innerHTML,/id="meta-prepare-read"/);assert.match(target.innerHTML,/Meta 尚未连接/);
  await prepareButton.click();
  assert.equal(prepared,true);assert.ok(target.innerHTML.includes('只读连接已准备'));
  assert.match(target.innerHTML,/Meta 尚未连接/);assert.ok(!target.innerHTML.includes('id="meta-refresh" disabled'));
  assert.equal(requests.filter(path=>path==='/api/meta/connection/prepare-secure-read').length,1);
  assert.ok(!requests.includes('/api/meta/refresh'));
 }finally{globalThis.fetch=originalFetch;if(originalConfirm)browserGlobals.confirm=originalConfirm;else delete browserGlobals.confirm;}
});
