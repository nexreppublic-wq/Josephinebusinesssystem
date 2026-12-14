import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {EventEmitter} from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {pathToFileURL} from 'node:url';

const root=process.cwd();
const load=file=>import(pathToFileURL(path.join(root,file)));
const {classifyCloudRequest,strictUuid}=await load('apps/dashboard/cloud-request-admission.ts');
const {FrozenStaticAssetCatalog}=await load('apps/dashboard/static-assets.ts');
const {CloudUpgradeCoordinator}=await load('core/student-update/cloud-coordination.ts');
const {assertCloudReadOnlyQuery,OWNER_STRATEGY_READY_WORK_SQL,HEALTH_READINESS_SQL,
  ADVISORY_SESSION_VIEW_SESSION_SQL,ADVISORY_SESSION_VIEW_RUN_SQL,ADVISORY_SESSION_VIEW_CONTRIBUTIONS_SQL}=await load('core/student-update/cloud-read-only-query.ts');
const {createCachedReadinessProbe}=await load('apps/dashboard/cloud-health.ts');
const {createDashboardServer}=await load('apps/dashboard/server.ts');
const {createProductionPreviewServer}=await load('apps/dashboard/production-server.ts');
const {fetchDashboardJson,CLOUD_STARTUP_RETRY_DELAYS_MS}=await load('apps/dashboard/public/cloud-request-retry.js');
const {OwnerStrategyRunWorker}=await load('core/advisory/workers/owner-strategy-run.worker.ts');
const {runScheduledCloudLicenseMaintenance,createCloudGatewayReadiness,createCloudLicenseGateway,isConfirmedFatalReadinessFailure,isConfirmedFatalMaintenanceObservationFailure}=await load('deploy/railway/license-gateway.ts');
const {loadPreviewOwnerAuthConfig}=await load('apps/dashboard/preview-owner-auth.ts');
const {PersistentCloudMaintenanceFence}=await load('core/student-update/persistent-cloud-fence.ts');
const {prepareVerifiedInitialCloudRecovery}=await load('core/student-update/cloud-clean-restart.ts');

const sha=value=>createHash('sha256').update(value).digest('hex');
class SyntheticResponse extends EventEmitter{
  headersSent=false;statusCode=0;body=Buffer.alloc(0);headers=new Map();
  setHeader(name,value){this.headers.set(String(name).toLowerCase(),value);}
  writeHead(status,headers={}){this.statusCode=status;this.headersSent=true;for(const [name,value] of Object.entries(headers))this.setHeader(name,value);return this;}
  end(value=''){this.body=Buffer.isBuffer(value)?value:Buffer.from(String(value));this.headersSent=true;queueMicrotask(()=>this.emit('finish'));return this;}
  destroy(){queueMicrotask(()=>this.emit('close'));}
}
async function syntheticRequest(server,url,{method='GET',host='student.local'}={}){
  const request=Object.assign(new EventEmitter(),{method,url,headers:{host},socket:{remoteAddress:'127.0.0.1'}});
  const response=new SyntheticResponse();const done=new Promise(resolve=>{response.once('finish',resolve);response.once('close',resolve);});
  server.emit('request',request,response);await done;return response;
}
async function fixture(){
  const directory=await fsp.mkdtemp(path.join(os.tmpdir(),'nexrep-v23-static-'));
  await fsp.mkdir(path.join(directory,'assets'));
  const bytes=Buffer.from('export const ok=true;\n');
  await fsp.writeFile(path.join(directory,'assets','xxx.js'),bytes);
  const manifest={schemaVersion:'1.0.0',root:'apps/dashboard/public',files:[{path:'/assets/xxx.js',bytes:bytes.length,sha256:sha(bytes)}]};
  return{directory,bytes,manifest,catalog:new FrozenStaticAssetCatalog(directory,manifest)};
}

test('static path matrix rejects ambiguity and admits only a frozen manifest member',async()=>{
  const value=await fixture();
  try{
    const cases=[
      ['/../app.js','PERSISTENT'],['/assets/../app.js','PERSISTENT'],['/%2e%2e/app.js','PERSISTENT'],
      ['/%2E%2E%2Fapp.js','PERSISTENT'],['/..%2fapp.js','PERSISTENT'],['/%252e%252e/app.js','PERSISTENT'],
      ['/%25252e%25252e/app.js','PERSISTENT'],['//app.js','PERSISTENT'],['/assets//x.js','PERSISTENT'],
      ['/assets\\..\\x.js','PERSISTENT'],['/assets∕x.js','PERSISTENT'],['/assets/x.js.','PERSISTENT'],
      ['/ASSETS/XXX.JS','PERSISTENT'],['/assets/xxx.js?../','PERSISTENT'],['/assets/xxx.js?v=1','STATIC'],
      ['/assets/xxx.js?v=workflow-p0-1','STATIC'],['/assets/xxx.js?v=owner_2.3','STATIC'],
      ['/assets/xxx.js?v=','PERSISTENT'],['/assets/xxx.js?v=x&v=y','PERSISTENT'],['/assets/xxx.js?x=1','PERSISTENT'],
      ['/api/xxx.js','PERSISTENT'],['/index.html','PERSISTENT'],['/assets/xxx.js','STATIC'],
    ];
    for(const [url,expected] of cases)assert.equal(classifyCloudRequest({method:'GET',url},value.catalog).kind,expected,url);
    assert.equal(classifyCloudRequest({method:'POST',url:'/assets/xxx.js'},value.catalog).kind,'PERSISTENT');
    assert.equal(strictUuid('11111111-1111-4111-8111-111111111111'),true);
    for(const id of ['11111111-1111-4111-1111-111111111111','11111111-1111-4111-8111-11111111111','not-a-uuid'])assert.equal(strictUuid(id),false,id);
  }finally{await fsp.rm(value.directory,{recursive:true,force:true});}
});

test('frozen static catalog rejects final and ancestor symlinks',async t=>{
  const installedModules=path.join(root,'node_modules');
  if(fs.existsSync(installedModules)&&fs.lstatSync(installedModules).isSymbolicLink()){
    const finalManifest={schemaVersion:'1.0.0',root:'apps/dashboard/public',files:[{path:'/node_modules',bytes:0,sha256:'0'.repeat(64)}]};
    assert.throws(()=>new FrozenStaticAssetCatalog(root,finalManifest),/STATIC_ASSET_LINK_REJECTED/);
    const target=path.join(installedModules,'typescript','package.json'),bytes=await fsp.readFile(target);
    const ancestorManifest={schemaVersion:'1.0.0',root:'apps/dashboard/public',files:[{path:'/node_modules/typescript/package.json',bytes:bytes.length,sha256:sha(bytes)}]};
    assert.throws(()=>new FrozenStaticAssetCatalog(root,ancestorManifest),/STATIC_ASSET_LINK_REJECTED/);
    return;
  }
  const outside=await fsp.mkdtemp(path.join(os.tmpdir(),'nexrep-v23-outside-'));
  const rootDirectory=await fsp.mkdtemp(path.join(os.tmpdir(),'nexrep-v23-links-'));
  const bytes=Buffer.from('safe');
  const manifest={schemaVersion:'1.0.0',root:'apps/dashboard/public',files:[{path:'/assets/x.js',bytes:bytes.length,sha256:sha(bytes)}]};
  try{
    await fsp.mkdir(path.join(rootDirectory,'assets'));
    await fsp.writeFile(path.join(outside,'x.js'),bytes);
    try{await fsp.symlink(path.join(outside,'x.js'),path.join(rootDirectory,'assets','x.js'),'file');}
    catch(error){if(error?.code==='EPERM'){t.skip('Host does not permit creation of a synthetic file symlink.');return;}throw error;}
    assert.throws(()=>new FrozenStaticAssetCatalog(rootDirectory,manifest),/STATIC_ASSET_LINK_REJECTED|ELOOP/);
    await fsp.rm(path.join(rootDirectory,'assets'),{recursive:true,force:true});
    try{await fsp.symlink(outside,path.join(rootDirectory,'assets'),'junction');}
    catch(error){if(error?.code==='EPERM'){t.skip('Host does not permit creation of a synthetic ancestor link.');return;}throw error;}
    assert.throws(()=>new FrozenStaticAssetCatalog(rootDirectory,manifest),/STATIC_ASSET_LINK_REJECTED|STATIC_ASSET_ROOT_ESCAPE/);
  }finally{await fsp.rm(rootDirectory,{recursive:true,force:true});await fsp.rm(outside,{recursive:true,force:true});}
});

test('same open handle and hash prevent check-then-replace static disclosure',async()=>{
  const value=await fixture(),file=path.join(value.directory,'assets','xxx.js'),replacement=Buffer.from('malicious replacement');
  try{
    let catalog,error;
    try{
      catalog=new FrozenStaticAssetCatalog(value.directory,value.manifest,()=>{
        try{fs.renameSync(file,`${file}.old`);fs.writeFileSync(file,replacement);}catch{fs.writeFileSync(file,replacement);}
      });
    }catch(caught){error=caught;}
    if(error)assert.match(String(error),/STATIC_ASSET_MANIFEST_MISMATCH|EPERM|EBUSY/);
    else assert.deepEqual(catalog.get('/assets/xxx.js').bytes,value.bytes);
    assert.notDeepEqual(catalog?.get('/assets/xxx.js')?.bytes,replacement);
  }finally{await fsp.rm(value.directory,{recursive:true,force:true});}
});

test('manifest lookup is cached and does not touch slow or removed disk per request',async()=>{
  const value=await fixture();
  try{
    await fsp.rm(path.join(value.directory,'assets','xxx.js'));
    for(let index=0;index<120;index++)assert.equal(classifyCloudRequest({method:'GET',url:'/assets/xxx.js'},value.catalog).kind,'STATIC');
  }finally{await fsp.rm(value.directory,{recursive:true,force:true});}
});

test('read-only coordinator requires an exact Query ID and exact reviewed SQL',async()=>{
  let assertions=0;const license={assertReady(){assertions++;}};const gate=new CloudUpgradeCoordinator(license);
  assert.equal(await gate.runReadOnly('HEALTH_READINESS',async()=>{assert.equal(gate.readOnlyQueryId,'HEALTH_READINESS');assertCloudReadOnlyQuery(gate.readOnlyQueryId,HEALTH_READINESS_SQL);return 7;}),7);
  assert.equal(gate.readOnlyQueryId,undefined);assert.equal(assertions,1);
  assert.doesNotThrow(()=>assertCloudReadOnlyQuery('OWNER_STRATEGY_READY_WORK',OWNER_STRATEGY_READY_WORK_SQL));
  for(const sql of [ADVISORY_SESSION_VIEW_SESSION_SQL,ADVISORY_SESSION_VIEW_RUN_SQL,ADVISORY_SESSION_VIEW_CONTRIBUTIONS_SQL])
    assert.doesNotThrow(()=>assertCloudReadOnlyQuery('ADVISORY_SESSION_VIEW',sql));
  for(const sql of ['SELECT setval(\'x\',1)','SELECT nextval(\'x\')','SELECT pg_notify(\'x\',\'y\')','SELECT pg_advisory_lock(1)','SELECT custom_volatile_function()','SELECT 1'])
    assert.throws(()=>assertCloudReadOnlyQuery('OWNER_STRATEGY_READY_WORK',sql),/CLOUD_READ_ONLY_QUERY_REQUIRED/);
});

test('authenticated frozen static and exact advisory reads bypass durable gate; writes and onboarding remain fail closed',async()=>{
  let durable=0,readOnly=0,licenseChecks=0;
  const database={query:async()=>({rows:[],rowCount:0}),exec:async()=>{},transaction:async work=>work(database),close:async()=>{}};
  const gate={license:{assertReady(){licenseChecks++;}},run:async work=>{durable++;return work();},runReadOnly:async(id,work)=>{assert.equal(id,'ADVISORY_SESSION_VIEW');readOnly++;return work();}};
  const server=createDashboardServer(database,undefined,{productionMode:true,ownerAuthorized:()=>true,cloudConfiguration:{db:database,gate}});
  assert.equal((await syntheticRequest(server,'/app.js?v=owner-uat-consolidation-p0')).statusCode,200);assert.equal(durable,0);assert.equal(licenseChecks,1);
  assert.equal((await syntheticRequest(server,'/api/advisory-sessions/11111111-1111-4111-8111-111111111111')).statusCode,404);assert.equal(durable,0);assert.equal(readOnly,1);
  assert.equal((await syntheticRequest(server,'/app.js?x=1')).statusCode,404);assert.equal(durable,1);
  await syntheticRequest(server,'/api/config');assert.equal(durable,2);

  const unauth=createDashboardServer(database,undefined,{productionMode:true,ownerAuthorized:()=>false,cloudConfiguration:{db:database,gate}});
  assert.equal((await syntheticRequest(unauth,'/app.js')).statusCode,403);
  const expiredGate={license:{assertReady(){throw new Error('LICENSE_EXPIRED');}},run:async work=>work()};
  const expired=createDashboardServer(database,undefined,{productionMode:true,ownerAuthorized:()=>true,cloudConfiguration:{db:database,gate:expiredGate}});
  assert.equal((await syntheticRequest(expired,'/app.js')).statusCode,403);
});

test('100+ static resources and homepage polls classify once without static durable admission',async()=>{
  let durable=0,readOnly=0;const database={query:async()=>({rows:[],rowCount:0}),exec:async()=>{},transaction:async work=>work(database),close:async()=>{}};
  const gate={license:{assertReady(){}},run:async work=>{durable++;return work();},runReadOnly:async(id,work)=>{assert.equal(id,'ADVISORY_SESSION_VIEW');readOnly++;return work();}};
  const server=createDashboardServer(database,undefined,{productionMode:true,ownerAuthorized:()=>true,cloudConfiguration:{db:database,gate}});
  const staticResponses=await Promise.all(Array.from({length:120},()=>syntheticRequest(server,'/app.js')));
  assert.ok(staticResponses.every(response=>response.statusCode===200));assert.equal(durable,0);
  const polls=await Promise.all(Array.from({length:20},()=>syntheticRequest(server,'/api/advisory-sessions/11111111-1111-4111-8111-111111111111')));
  assert.ok(polls.every(response=>response.statusCode===404));assert.equal(durable,0);assert.equal(readOnly,20);
});

test('one shared startup gate bounds 100 concurrent callers below 1.2x and honors Retry-After',async()=>{
  let calls=0;const sleeps=[];
  const fetcher=async()=>{calls++;const attempt=calls;return{ok:attempt===3,status:attempt===3?200:503,headers:{get:name=>name==='retry-after'&&attempt===1?'1':null},json:async()=>attempt===3?{ok:true}:{code:'CLOUD_LICENSE_OR_UPGRADE_NOT_READY'}};};
  const values=await Promise.all(Array.from({length:100},()=>fetchDashboardJson(fetcher,'/api/config',{},async ms=>{sleeps.push(ms);},()=>0)));
  assert.equal(calls,3);assert.ok(calls/100<=1.2);assert.deepEqual(sleeps,[1000,CLOUD_STARTUP_RETRY_DELAYS_MS[1]]);assert.ok(values.every(value=>value.data.ok));
  calls=0;const mutation=await fetchDashboardJson(fetcher,'/api/config',{method:'POST'},async()=>{throw new Error('MUTATION_RETRY_FORBIDDEN');});assert.equal(calls,1);assert.equal(mutation.response.status,503);
  calls=0;const nonStartup=await fetchDashboardJson(fetcher,'/api/home',{},async()=>{throw new Error('NON_STARTUP_RETRY_FORBIDDEN');});assert.equal(calls,1);assert.equal(nonStartup.response.status,503);
  calls=0;const controller=new AbortController();const cancelled=await fetchDashboardJson(fetcher,'/api/config',{signal:controller.signal},async()=>{throw new Error('CANCELLED_RETRY_FORBIDDEN');});assert.equal(calls,1);assert.equal(cancelled.response.status,503);
});

test('readiness is bounded, shared, positive-cached and fail closed for closed, corrupt and migration failures',async()=>{
  let now=0,calls=0;
  const ready=createCachedReadinessProbe({now:()=>now,cacheMs:1000,timeoutMs:20,check:async()=>{calls++;}});
  await Promise.all([ready(),ready(),ready()]);assert.equal(calls,1);await ready();assert.equal(calls,1);now=1001;await ready();assert.equal(calls,2);
  for(const code of ['PGLITE_CLOSED','PGLITE_CORRUPT','MIGRATION_CHECKSUM_MISMATCH']){
    const failed=createCachedReadinessProbe({timeoutMs:20,check:async()=>{throw new Error(code);}});await assert.rejects(failed,new RegExp(code));
  }
  let release;let active=0,maxActive=0,hungCalls=0;
  const hung=createCachedReadinessProbe({timeoutMs:5,negativeCacheMs:20,check:()=>{hungCalls++;active++;maxActive=Math.max(maxActive,active);return new Promise(resolve=>{release=()=>{active--;resolve();};});}});
  await Promise.all(Array.from({length:20},()=>assert.rejects(hung(),/CLOUD_READINESS_TIMEOUT/)));
  await assert.rejects(hung(),/CLOUD_READINESS_TIMEOUT/);assert.equal(hungCalls,1);assert.equal(maxActive,1);
  release();await new Promise(resolve=>setTimeout(resolve,0));await hung();assert.equal(hungCalls,1);

  let failures=0;const failed=createCachedReadinessProbe({negativeCacheMs:50,check:async()=>{failures++;throw new Error('PGLITE_CLOSED');}});
  await assert.rejects(failed,/PGLITE_CLOSED/);await assert.rejects(failed,/PGLITE_CLOSED/);assert.equal(failures,1);
});

test('gateway readiness bounds storage, identity and runtime as one single-flight probe',async()=>{
  let release,storage=0,identity=0,runtime=0,active=0,maxActive=0;
  const probe=createCloudGatewayReadiness({timeoutMs:5,negativeCacheMs:20,validateStorage:async()=>{storage++;active++;maxActive=Math.max(maxActive,active);await new Promise(resolve=>{release=resolve;});active--;},assertIdentity:()=>{identity++;},runtimeReadiness:async()=>{runtime++;}});
  await Promise.all(Array.from({length:12},()=>assert.rejects(probe(),/CLOUD_READINESS_TIMEOUT/)));
  await assert.rejects(probe(),/CLOUD_READINESS_TIMEOUT/);assert.equal(storage,1);assert.equal(maxActive,1);assert.equal(identity,0);assert.equal(runtime,0);
  release();await new Promise(resolve=>setTimeout(resolve,0));await probe();assert.equal(storage,1);assert.equal(identity,1);assert.equal(runtime,1);
});

test('gateway readiness timeouts stay recoverable without pausing business or multiplying probes',async()=>{
  const authConfig=loadPreviewOwnerAuthConfig({PREVIEW_OWNER_USERNAME:'synthetic-owner',PREVIEW_OWNER_PASSWORD_SCRYPT:'scrypt$'+'a'.repeat(32)+'$'+'b'.repeat(128),PREVIEW_PUBLIC_ORIGIN:'https://student.local'});
  let release,storage=0,identity=0,runtimeHealth=0,active=0,maxActive=0,paused=0,enabled=0;
  const license={assertReady(){},assertIdentity(){identity++;return{id:'synthetic-installation'};},enableBusinessExecution(){enabled++;},pauseBusinessExecution(){paused++;},maintenanceDue(){return false;},status(){return{active:true,state:'ACTIVE'};}};
  const gateway=createCloudLicenseGateway({license,authConfig,runLicenseOperation:work=>work(),validateStorage:()=>{storage++;active++;maxActive=Math.max(maxActive,active);return new Promise(resolve=>{release=()=>{active--;resolve();};});},startBusiness:async()=>({health:async()=>{runtimeHealth++;},stop:async()=>{},handleRequest(_request,response){response.writeHead(200);response.end('SYNTHETIC_BUSINESS');}})});
  try{
    await gateway.startVerifiedBusiness();assert.equal(enabled,1);assert.equal(paused,0);
    const first=await Promise.all(Array.from({length:8},()=>syntheticRequest(gateway.server,'/healthz')));
    assert.ok(first.every(response=>response.statusCode===503&&JSON.parse(response.body.toString()).code==='CLOUD_READINESS_NOT_READY'));
    const repeated=await Promise.all(Array.from({length:4},()=>syntheticRequest(gateway.server,'/healthz')));
    assert.ok(repeated.every(response=>response.statusCode===503));assert.equal(storage,1);assert.equal(maxActive,1);assert.equal(paused,0);
    assert.equal((await syntheticRequest(gateway.server,'/livez')).statusCode,200);
    release();await new Promise(resolve=>setTimeout(resolve,0));
    assert.equal((await syntheticRequest(gateway.server,'/healthz')).statusCode,200);
    assert.equal(storage,1);assert.equal(maxActive,1);assert.equal(identity,1);assert.equal(runtimeHealth,1);assert.equal(paused,0);
    assert.equal((await syntheticRequest(gateway.server,'/livez')).statusCode,200);
  }finally{await gateway.stop();}
});

test('gateway readiness promotes only confirmed corruption or identity failures to Fatal',async()=>{
  const fatalCodes=['PGLITE_CORRUPT','MIGRATION_CHECKSUM_MISMATCH','CLOUD_PROFILE_INVALID'];
  for(const code of fatalCodes){
    let paused=0;const authConfig=loadPreviewOwnerAuthConfig({PREVIEW_OWNER_USERNAME:'synthetic-owner',PREVIEW_OWNER_PASSWORD_SCRYPT:'scrypt$'+'a'.repeat(32)+'$'+'b'.repeat(128),PREVIEW_PUBLIC_ORIGIN:'https://student.local'});
    const license={assertReady(){},assertIdentity(){return{id:'synthetic-installation'};},enableBusinessExecution(){},pauseBusinessExecution(){paused++;},maintenanceDue(){return false;},status(){return{active:true,state:'ACTIVE'};}};
    const gateway=createCloudLicenseGateway({license,authConfig,runLicenseOperation:work=>work(),validateStorage:async()=>{throw new Error(code);},startBusiness:async()=>{throw new Error('START_NOT_EXPECTED');}});
    try{assert.equal(isConfirmedFatalReadinessFailure(new Error(code)),true);assert.equal((await syntheticRequest(gateway.server,'/healthz')).statusCode,503);assert.equal(paused,1);assert.equal((await syntheticRequest(gateway.server,'/livez')).statusCode,503);}
    finally{await gateway.stop();}
  }
  assert.equal(isConfirmedFatalReadinessFailure(new Error('CLOUD_READINESS_TIMEOUT')),false);
  assert.equal(isConfirmedFatalReadinessFailure(new Error('PGLITE_CLOSED')),false);
  let paused=0;const authConfig=loadPreviewOwnerAuthConfig({PREVIEW_OWNER_USERNAME:'synthetic-owner',PREVIEW_OWNER_PASSWORD_SCRYPT:'scrypt$'+'a'.repeat(32)+'$'+'b'.repeat(128),PREVIEW_PUBLIC_ORIGIN:'https://student.local'});
  const license={assertReady(){},assertIdentity(){return{id:'synthetic-installation'};},enableBusinessExecution(){},pauseBusinessExecution(){paused++;},maintenanceDue(){return false;},status(){return{active:true,state:'ACTIVE'};}};
  const transient=createCloudLicenseGateway({license,authConfig,runLicenseOperation:work=>work(),validateStorage:async()=>{throw new Error('PGLITE_CLOSED');},startBusiness:async()=>{throw new Error('START_NOT_EXPECTED');}});
  try{assert.equal((await syntheticRequest(transient.server,'/healthz')).statusCode,503);assert.equal(paused,0);assert.equal((await syntheticRequest(transient.server,'/livez')).statusCode,200);}
  finally{await transient.stop();}
});

test('maintenance observation skips active lock contention without leases and later observes maintenance',async()=>{
  const directory=await fsp.mkdtemp(path.join(root,'tests','.tmp-v23-maintenance-observe-')),control=path.join(directory,'upgrade-control');
  const license={assertReady(){}};
  try{
    const fence=await PersistentCloudMaintenanceFence.initializeNew(control,'b'.repeat(64),license);
    const lock=path.join(control,'.coordination-lock');await fsp.mkdir(lock);
    await fsp.writeFile(path.join(lock,'owner.json'),JSON.stringify({nonce:randomUUID(),pid:process.ppid}));
    await new Promise(resolve=>setTimeout(resolve,1100));
    for(let index=0;index<4;index++)assert.equal(await fence.maintenancePendingSnapshot(),false);
    let state=JSON.parse(await fsp.readFile(path.join(control,'state.json'),'utf8'));assert.equal(state.leases.length,0);
    await fsp.rm(lock,{recursive:true,force:true});await fence.beginMaintenance();
    assert.equal(await fence.maintenancePendingSnapshot(),true);
    state=JSON.parse(await fsp.readFile(path.join(control,'state.json'),'utf8'));assert.equal(state.leases.length,0);
  }finally{await fsp.rm(directory,{recursive:true,force:true});}
});

test('maintenance polling keeps transient errors live but promotes corrupt or unowned lock state to Fatal',async()=>{
  const authConfig=loadPreviewOwnerAuthConfig({PREVIEW_OWNER_USERNAME:'synthetic-owner',PREVIEW_OWNER_PASSWORD_SCRYPT:'scrypt$'+'a'.repeat(32)+'$'+'b'.repeat(128),PREVIEW_PUBLIC_ORIGIN:'https://student.local'});
  const create=(observeMaintenance)=>{
    let paused=0,stopped=0;const license={assertReady(){},assertIdentity(){return{id:'synthetic-installation'};},enableBusinessExecution(){},pauseBusinessExecution(){paused++;},maintenanceDue(){return false;},status(){return{active:true,state:'ACTIVE'};}};
    const gateway=createCloudLicenseGateway({license,authConfig,runLicenseOperation:work=>work(),validateStorage:async()=>{},startBusiness:async()=>({health:async()=>{},stop:async()=>{stopped++;},observeMaintenance,handleRequest(_request,response){response.writeHead(200);response.end('SYNTHETIC_BUSINESS');}})});
    return{gateway,get paused(){return paused;},get stopped(){return stopped;}};
  };
  let polls=0;const transient=create(async()=>{polls++;throw new Error(polls%2?'CLOUD_COORDINATION_BUSY_OR_INTERRUPTED':'EIO_TRANSIENT');});
  try{await transient.gateway.startVerifiedBusiness();for(let index=0;index<6;index++)await transient.gateway.maintain();assert.equal((await syntheticRequest(transient.gateway.server,'/livez')).statusCode,200);assert.equal(transient.stopped,0);}
  finally{await transient.gateway.stop();}
  for(const code of ['CLOUD_FENCE_LOCK_INVALID','CLOUD_FENCE_LOCK_UNOWNED']){
    const corrupt=create(async()=>{throw new Error(code);});
    try{await corrupt.gateway.startVerifiedBusiness();await corrupt.gateway.maintain();assert.equal(isConfirmedFatalMaintenanceObservationFailure(new Error(code)),true);assert.equal((await syntheticRequest(corrupt.gateway.server,'/livez')).statusCode,503);assert.ok(corrupt.paused>=1);}
    finally{await corrupt.gateway.stop();}
  }
  assert.equal(isConfirmedFatalMaintenanceObservationFailure(new Error('CLOUD_COORDINATION_BUSY_OR_INTERRUPTED')),false);
  assert.equal(isConfirmedFatalMaintenanceObservationFailure(new Error('EIO_TRANSIENT')),false);

  for(const fixture of [
    {owner:{nonce:'not-a-uuid',pid:process.pid},expected:'CLOUD_FENCE_LOCK_INVALID'},
    {owner:{nonce:randomUUID(),pid:2147483647},expected:'CLOUD_FENCE_LOCK_UNOWNED'},
  ]){
    const directory=await fsp.mkdtemp(path.join(root,'tests','.tmp-v23-maintenance-corrupt-')),control=path.join(directory,'upgrade-control');
    try{
      const fence=await PersistentCloudMaintenanceFence.initializeNew(control,'c'.repeat(64),{assertReady(){}}),lock=path.join(control,'.coordination-lock');
      await fsp.mkdir(lock);await fsp.writeFile(path.join(lock,'owner.json'),JSON.stringify(fixture.owner));
      await assert.rejects(()=>fence.maintenancePendingSnapshot(),new RegExp(fixture.expected));
    }finally{await fsp.rm(directory,{recursive:true,force:true});}
  }
});

test('liveness is independent while readiness performs the bounded database probe',async()=>{
  const database={query:async()=>({rows:[{ready:1}],rowCount:1}),exec:async()=>{},transaction:async work=>work(database),close:async()=>{}};
  let liveness=0,readiness=0,failReadiness=false;
  const auth={config:{publicOrigin:'https://student.local'},handle:async()=>false,authorized:()=>true,reject(_request,response){response.writeHead(401);response.end();}};
  const server=createProductionPreviewServer(database,auth,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,{
    liveness:async()=>{liveness++;},readiness:async()=>{readiness++;if(failReadiness)throw new Error('PGLITE_CLOSED');},
  });
  assert.equal((await syntheticRequest(server,'/livez')).statusCode,200);assert.equal(liveness,1);assert.equal(readiness,0);
  assert.equal((await syntheticRequest(server,'/healthz')).statusCode,200);assert.equal(readiness,1);
  failReadiness=true;assert.equal((await syntheticRequest(server,'/healthz')).statusCode,503);assert.equal(liveness,1);assert.equal(readiness,2);
});

test('idle Owner Strategy poll is the only reviewed worker read capability',async()=>{
  let readOnly=0,persistent=0,queryId;
  const database={query:async(sql)=>{assert.equal(sql,OWNER_STRATEGY_READY_WORK_SQL);return{rows:[],rowCount:0};},transaction:async()=>{throw new Error('IDLE_TRANSACTION_FORBIDDEN');}};
  const worker=new OwnerStrategyRunWorker(database,{create(){throw new Error('IDLE_PROVIDER_FORBIDDEN');}},
    {readOnlyOperation:async(id,work)=>{readOnly++;queryId=id;return work();},operationScope:{closed:false,run:async work=>{persistent++;return work();}}});
  assert.deepEqual(await worker.runOnce(),{claimed:false,runId:null,status:'IDLE',recoveredExpiredLease:false});
  assert.equal(queryId,'OWNER_STRATEGY_READY_WORK');assert.equal(readOnly,1);assert.equal(persistent,0);
});

test('License no-op is lease-free; due refresh and business writes remain durable',async()=>{
  let admission=0,maintain=0,due=false;
  const license={assertReady(){},maintenanceDue(){return due;},async maintain(){maintain++;}};
  assert.deepEqual(await runScheduledCloudLicenseMaintenance(license,async work=>{admission++;return work();}),{refreshAttempted:false});assert.equal(admission,0);
  due=true;assert.deepEqual(await runScheduledCloudLicenseMaintenance(license,async work=>{admission++;return work();}),{refreshAttempted:true});assert.equal(admission,1);assert.equal(maintain,1);
});

test('synthetic termination: static/idle mint no durable lease; in-flight License refresh remains fail closed without data damage',async()=>{
  let durableAdmissions=0;const license={assertReady(){}};const persistent={license,hasAdmittedOperation:false,runAdmitted:async work=>{durableAdmissions++;return work();}};const gate=new CloudUpgradeCoordinator(license,persistent);
  await assert.rejects(()=>gate.runReadOnly('OWNER_STRATEGY_READY_WORK',async()=>{throw new Error('IDLE_WORKER_SIGKILL');}),/IDLE_WORKER_SIGKILL/);assert.equal(durableAdmissions,0);
  const activeWorker=new OwnerStrategyRunWorker({query:async()=>({rows:[],rowCount:0}),transaction:async()=>{throw new Error('ACTIVE_WORKER_TRANSACTION_NOT_REACHED');}},{create(){throw new Error('ACTIVE_WORKER_PROVIDER_NOT_REACHED');}},
    {readOnlyOperation:async()=>true,operationScope:{closed:false,run:async()=>{throw new Error('ACTIVE_WORKER_SIGTERM');}}});
  await assert.rejects(()=>activeWorker.runOnce(),/ACTIVE_WORKER_SIGTERM/);
  await assert.rejects(()=>gate.run(async()=>{throw new Error('BUSINESS_WRITE_SIGKILL');}),/BUSINESS_WRITE_SIGKILL/);assert.equal(durableAdmissions,1);
  const directory=await fsp.mkdtemp(path.join(root,'tests','.tmp-v23-license-kill-')),control=path.join(directory,'upgrade-control'),business=path.join(directory,'business-data.json');const before=Buffer.from('{"syntheticBusinessRecord":"unchanged"}\n');await fsp.writeFile(business,before);
  let maintenanceCalls=0;const refreshLicense={assertReady(){},maintenanceDue(){return true;},async maintain(){maintenanceCalls++;throw new Error('SYNTHETIC_LICENSE_REFRESH_SIGKILL');}};
  try{
    const fence=await PersistentCloudMaintenanceFence.initializeNew(control,'a'.repeat(64),refreshLicense);
    await assert.rejects(()=>runScheduledCloudLicenseMaintenance(refreshLicense,async work=>{await fence.acquireLease();return work();}),/SYNTHETIC_LICENSE_REFRESH_SIGKILL/);
    const state=JSON.parse(await fsp.readFile(path.join(control,'state.json'),'utf8'));assert.equal(state.leases.length,1);assert.deepEqual(await fsp.readFile(business),before);
    let storageChecks=0;await assert.rejects(()=>prepareVerifiedInitialCloudRecovery({}, {ownerInstallationId:'synthetic-installation',businessReady:true,verifyStorage:async()=>{storageChecks++;}}),/CLOUD_INITIAL_RECOVERY_AFTER_BUSINESS_READY_FORBIDDEN/);
    assert.equal(storageChecks,0);assert.deepEqual(await fsp.readFile(business),before);assert.equal(maintenanceCalls,1);
  }finally{await fsp.rm(directory,{recursive:true,force:true});}
});
