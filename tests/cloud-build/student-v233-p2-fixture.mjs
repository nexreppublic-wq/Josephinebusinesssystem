// v2.3.3 P2 shared fixture: real License controller (synthetic Authority, no
// network), real Owner store, real PGlite, real Dashboard, and boot(), which
// mirrors the existing-Volume decision of deploy/railway/start.mjs.
// Loaded only under `--import tsx` (the *.e2e.mjs scenarios).
import assert from 'node:assert/strict';
import {generateKeyPairSync,createPrivateKey,createPublicKey,sign,randomUUID,createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {fileURLToPath,pathToFileURL} from 'node:url';

export const root=process.env.NEXREP_CLOUD_CANDIDATE_ROOT??path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const load=file=>import(pathToFileURL(path.join(root,file)));
const {CloudLicenseController,configureCloudLicenseRuntime,publicKeyFingerprint}=await load('student-license.mjs');
const {CloudOwnerStore}=await load('deploy/railway/owner-store.ts');
const {prepareStudentStorage,inspectStudentBusinessReady,markStudentBusinessReady}=await load('deploy/railway/storage.ts');
const {PGliteDatabase}=await load('database/dev/pglite-database.ts');
const {PersistentCloudMaintenanceFence}=await load('core/student-update/persistent-cloud-fence.ts');
const {CloudWriterRegistry}=await load('core/student-update/cloud-writer-registry.ts');
const {CloudUpgradeCoordinator}=await load('core/student-update/cloud-coordination.ts');
const {cloudVolumeBindingSha256}=await load('core/student-update/cloud-extension-layout.ts');
const {readCloudReleaseMigrations}=await load('core/student-update/cloud-startup-schema.ts');
const {FCloudJointSession,F_CLOUD_WRITERS,startFCloudJointBusiness}=await load('apps/dashboard/student-cloud-joint-entry.ts');
const {startProductionDashboard}=await load('apps/dashboard/production-server.ts');
const {PreviewOwnerAuth}=await load('apps/dashboard/preview-owner-auth.ts');
const cleanRestart=await load('core/student-update/cloud-clean-restart.ts');
const {prepareNormalCloudShutdown,sealNormalCloudShutdown,resumeVerifiedNormalCloudBoot,prepareVerifiedInitialCloudRecovery,
  inspectCloudCrashResidue,prepareVerifiedInterruptedBusinessResume,clearDeadCloudControlResidue}=cleanRestart;
export const {shutdownFailureDiagnostic}=await load('deploy/railway/startup-diagnostic.mjs');
export {configureCloudLicenseRuntime,inspectStudentBusinessReady,markStudentBusinessReady,prepareStudentStorage,prepareNormalCloudShutdown,
  prepareVerifiedInterruptedBusinessResume,prepareVerifiedInitialCloudRecovery,clearDeadCloudControlResidue};

export const origin='https://student.example.invalid',email='owner@example.invalid',password='Synthetic-Passphrase-2026!';
export const binding={projectId:'project',environmentId:'environment',serviceId:'service'};
export const coreSha256='a'.repeat(64),migrationsSha256='b'.repeat(64);
const authorityOrigin='https://authority.example.invalid',kid='test-key';
const now=()=>Math.floor(Date.now()/1000);
const response=(status,value)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
const readJson=async file=>JSON.parse(await fs.readFile(file,'utf8'));

/** One synthetic Volume. `privateKeyBase64` lets a child process share the parent's Authority key. */
export function p2Fixture({volumeRoot,privateKeyBase64,onRefreshHang=()=>{}}){
  const privateKey=privateKeyBase64?createPrivateKey({key:Buffer.from(privateKeyBase64,'base64'),format:'der',type:'pkcs8'}):generateKeyPairSync('ed25519').privateKey;
  const policy={authority:authorityOrigin,issuer:authorityOrigin,publicKeys:{[kid]:createPublicKey(privateKey).export({format:'pem',type:'spki'}).toString()}};
  const calls={otp:0,activation:0,refresh:0};let hangRefresh=false;
  function jwt(installation){const iat=now(),header={alg:'EdDSA',kid,typ:'student-license+jwt'},claims={v:1,license_id:'test-license',entitlement_id:'test-entitlement',product:'AI_BUSINESS_SYSTEM_V1',sub:email,iss:authorityOrigin,aud:'student-master',iat,exp:iat+37*86400,lease_until:iat+30*86400,refresh_after:iat+30*86400,entitlement_expiry:null,installation_id:installation.id,device_key:publicKeyFingerprint(installation.public_key),devices:2,max_devices:2},encoded=[header,claims].map(value=>Buffer.from(JSON.stringify(value)).toString('base64url')).join('.');return encoded+'.'+sign(null,Buffer.from(encoded),privateKey).toString('base64url');}
  async function transport(url,options){
    const pathname=new URL(url).pathname,body=JSON.parse(String(options.body));
    if(pathname==='/v1/otp'){calls.otp++;return response(200,{challenge_id:randomUUID(),expires_in:600});}
    if((pathname==='/v2/activate'||pathname==='/v2/refresh')&&Object.keys(body).length===0)return response(400,{code:'INVALID_REQUEST_FIELDS'});
    if(pathname==='/v2/activate'){calls.activation++;return response(200,{license:jwt({id:body.installation_id,public_key:body.public_key})});}
    if(pathname==='/v2/refresh'){calls.refresh++;
      // Kill point: the boot claim exists and the refresh has been dispatched.
      if(hangRefresh){onRefreshHang();return new Promise(()=>{});}
      return response(200,{license:jwt({id:body.installation_id,public_key:body.public_key})});}
    throw Error('UNEXPECTED_AUTHORITY_PATH');
  }
  function config(serviceId=binding.serviceId){return{root:volumeRoot,...binding,serviceId,paths:{database:path.join(volumeRoot,'database'),assets:path.join(volumeRoot,'assets'),usageOutbox:path.join(volumeRoot,'usage'),license:path.join(volumeRoot,'license'),privateConfig:path.join(volumeRoot,'private-config'),temporary:path.join(volumeRoot,'tmp')}};}
  function environment(c){Object.assign(process.env,{NODE_ENV:'production',STUDENT_RUNTIME_MODE:'RAILWAY_CLOUD_V1',PREVIEW_DB_PATH:c.paths.database,ASSET_STORAGE_ROOT:c.paths.assets,PROVIDER_USAGE_OUTBOX_ROOT:c.paths.usageOutbox,STUDENT_LICENSE_PROFILE:c.paths.license,OPENAI_CREDENTIAL_VAULT_KEY_PATH:path.join(c.paths.privateConfig,'openai-provider-vault.key'),TMPDIR:c.paths.temporary,DASHBOARD_HOST:'127.0.0.1',DASHBOARD_PORT:'18081'});}
  async function setup(create){const c=config();await fs.mkdir(volumeRoot,{recursive:true,mode:0o700});await fs.mkdir(c.paths.license,{recursive:true,mode:0o700});const license=new CloudLicenseController({directory:c.paths.license,policy,binding,transport,create});await fs.mkdir(path.join(c.paths.privateConfig,'owner-auth'),{recursive:true,mode:0o700});const store=await CloudOwnerStore.open({directory:path.join(c.paths.privateConfig,'owner-auth'),binding:{...binding,installationId:license.assertIdentity().id},expectedEmail:email,create});return{c,license,store};}
  /** Fresh install: OTP, activation, Owner claim, storage (34 migrations), business-ready marker. */
  async function install({configure=true}={}){
    const f=await setup(true);if(configure)configureCloudLicenseRuntime(f.license);environment(f.c);
    const otp=await f.license.requestOtp(email);await f.license.activate(otp.challengeId,'123456');
    await f.store.claim('owner',password,password,()=>f.license.assertReady());f.license.enableBusinessExecution();await prepareStudentStorage(f.c,f.license);
    return f;
  }
  async function open(){const f=await setup(false);configureCloudLicenseRuntime(f.license);environment(f.c);return f;}
  async function joint(c,license){const marker=await readJson(path.join(c.root,'student-volume.json')),volumeBinding={...binding,volumeId:marker.volumeId};const fence=await PersistentCloudMaintenanceFence.openExisting(path.join(c.root,'upgrade-control'),cloudVolumeBindingSha256(volumeBinding),license),writers=await CloudWriterRegistry.openExisting(fence,F_CLOUD_WRITERS),session=new FCloudJointSession(license,new CloudUpgradeCoordinator(license,fence),writers,c.root,volumeBinding,await readCloudReleaseMigrations(path.join(root,'database/migrations')));return{session,volumeBinding};}
  async function business(c,license,auth){await prepareStudentStorage(c,license);environment(c);const value=await joint(c,license),runtime=await startFCloudJointBusiness({auth,session:value.session,openBusiness:({auth,listen,session})=>startProductionDashboard({auth,listen,cloudSession:session})});await markStudentBusinessReady(c,license.assertIdentity().id);return{...value,runtime};}
  async function call(server,{url='/',method='GET',body='',headers={}}={}){return new Promise((resolve,reject)=>{const request=Readable.from(body?[Buffer.from(body)]:[]);Object.assign(request,{url,method,headers:{host:new URL(origin).host,...headers},socket:{remoteAddress:'fixture'}});const res=new EventEmitter();Object.assign(res,{headers:{},statusCode:200,headersSent:false,setHeader(k,v){this.headers[k.toLowerCase()]=v;},writeHead(code,h={}){this.statusCode=code;for(const[k,v]of Object.entries(h))this.setHeader(k,v);this.headersSent=true;return this;},end(bytes=''){this.emit('finish');resolve({status:this.statusCode,headers:this.headers,body:Buffer.isBuffer(bytes)?bytes.toString():String(bytes)});},destroy(){this.emit('close');reject(Error('RESPONSE_DESTROYED'));}});server.emit('request',request,res);});}
  async function login(runtime){const server=new EventEmitter();server.on('request',(request,res)=>runtime.handleRequest(request,res));const result=await call(server,{url:'/auth/login',method:'POST',body:new URLSearchParams({username:'owner',password}).toString(),headers:{origin,'content-type':'application/x-www-form-urlencoded'}});assert.equal(result.status,303,result.body);const cookie=result.headers['set-cookie'].split(';')[0],dashboard=await call(server,{url:'/',headers:{cookie}});assert.equal(dashboard.status,200,dashboard.body);assert.match(dashboard.body,/AI Business System|Dashboard/i);}
  /** Logical content of every public table (row count + ordered md5). */
  async function databaseDigest(){
    const db=await PGliteDatabase.persistent(path.join(volumeRoot,'database'));
    try{
      const tables=(await db.query("SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name")).rows.map(r=>r.table_name);
      const out={};for(const t of tables){const q='"'+t.replaceAll('"','""')+'"';const r=(await db.query(`SELECT count(*)::int AS n, md5(coalesce(string_agg(x::text,'|' ORDER BY x::text),'')) AS d FROM ${q} x`)).rows[0];out[t]=r.n+':'+r.d;}
      const migrations=(await db.query('SELECT COUNT(*)::int AS count FROM schema_migrations')).rows[0].count;
      return {tables:out,migrations};
    }finally{await db.close();}
  }
  const fenceDir=()=>path.join(volumeRoot,'upgrade-control');
  async function context(f){const j=await joint(f.c,f.license);return{j,ctx:{volumeRoot,binding:j.volumeBinding,registry:j.session.writers,license:f.license,coreSha256,migrationsSha256}};}
  async function volumeBindingSha256(){const marker=await readJson(path.join(volumeRoot,'student-volume.json'));return cloudVolumeBindingSha256({...binding,volumeId:marker.volumeId});}
  /** Mirrors deploy/railway/start.mjs (existing Volume): ready marker -> residue clearing ->
   * normal receipt boot, first-start recovery, or the business-ready interrupted-shutdown resume. */
  async function boot(f){
    let residue=[];
    if(await inspectStudentBusinessReady(f.c,f.license.assertIdentity().id))residue=await clearDeadCloudControlResidue({volumeRoot,bindingSha256:await volumeBindingSha256()});
    const {ctx}=await context(f);let resumed=false,initial=false,interrupted,claimedError;
    try{resumed=await resumeVerifiedNormalCloudBoot(ctx);}
    catch(error){if(error.message==='CLOUD_COLD_NORMAL_RECEIPT_MISSING')initial=true;else if(error.message==='CLOUD_COLD_BOOT_ALREADY_CLAIMED'){interrupted='CLAIMED';claimedError=error;}else throw error;}
    if(!resumed&&!initial&&!interrupted&&await inspectCloudCrashResidue(ctx))interrupted='RUNNING';
    const id=f.license.assertIdentity().id;
    if(initial||interrupted){
      if(await inspectStudentBusinessReady(f.c,id)){interrupted??='FENCED';initial=false;}
      else if(interrupted==='CLAIMED')throw claimedError;
      else interrupted=undefined; // RUNNING before business-ready: unchanged behavior.
    }
    assert.equal(f.store.binding.installationId,id);
    const before=calls.refresh;
    if(initial){
      // First business start interrupted before the Dashboard was admitted.
      const permit=await prepareVerifiedInitialCloudRecovery(ctx,{ownerInstallationId:f.store.binding.installationId,businessReady:await inspectStudentBusinessReady(f.c,id),verifyStorage:()=>prepareStudentStorage(f.c,f.license)});
      await ctx.registry.resumeVerifiedInitialCloudRecovery(permit);
      assert.equal(calls.refresh,before+1);
      return {path:'INITIAL_RECOVERY',residue};
    }
    if(!interrupted)return {path:resumed?'NORMAL_RECEIPT':'RUNNING_CLEAN',residue};
    const permit=await prepareVerifiedInterruptedBusinessResume(ctx,{ownerInstallationId:f.store.binding.installationId,businessReady:await inspectStudentBusinessReady(f.c,id),from:interrupted,verifyStorage:()=>prepareStudentStorage(f.c,f.license)});
    await ctx.registry.resumeVerifiedInterruptedBusiness(permit);
    assert.equal(calls.refresh,before+1);
    return {path:'INTERRUPTED_'+permit.from,residue};
  }
  /** After install(): the first business start fences and closes every writer, then
   * fails before the Dashboard is admitted (no business-ready marker, no receipt). */
  async function interruptedFirstStart(f){
    f.license.enableBusinessExecution();environment(f.c);const {session}=await joint(f.c,f.license),auth=new PreviewOwnerAuth(await f.store.authConfig(origin));
    await assert.rejects(()=>startFCloudJointBusiness({auth,session,openBusiness:async({auth,listen,session})=>{await startProductionDashboard({auth,listen,cloudSession:session});throw Error('SIMULATED_FIRST_DASHBOARD_ADMISSION_FAILURE');}}),/SIMULATED_FIRST_DASHBOARD_ADMISSION_FAILURE/);
  }
  async function liveBusiness(f){f.license.enableBusinessExecution();const live=await business(f.c,f.license,new PreviewOwnerAuth(await f.store.authConfig(origin)));await login(live.runtime);return live;}
  async function sealedStop(f,live){
    const intent=await prepareNormalCloudShutdown({volumeRoot,binding:live.volumeBinding,registry:live.session.writers,license:f.license,coreSha256,migrationsSha256});
    await live.runtime.stop();await sealNormalCloudShutdown(intent);
  }
  /** Every name, type and byte under a directory tree. */
  async function treeHash(dir){
    const h=createHash('sha256');
    async function walk(d,rel){for(const name of (await fs.readdir(d)).sort()){const p=path.join(d,name),r=rel+'/'+name,s=await fs.lstat(p);
      if(s.isDirectory()){h.update('D'+r+'\n');await walk(p,r);}else{h.update('F'+r+'\n');h.update(await fs.readFile(p));h.update('\n');}}}
    await walk(dir,'');return h.digest('hex');
  }
  const fenceState=()=>readJson(path.join(fenceDir(),'state.json'));
  async function controlBytes(){return [await fs.readFile(path.join(fenceDir(),'state.json'),'utf8'),await fs.readFile(path.join(fenceDir(),'writers-v1','state.json'),'utf8'),(await fs.readdir(fenceDir())).sort().join()];}
  return {calls,setHang:value=>{hangRefresh=value;},config,setup,install,open,joint,context,databaseDigest,fenceDir,volumeBindingSha256,boot,interruptedFirstStart,liveBusiness,sealedStop,treeHash,fenceState,controlBytes,
    exportPrivateKey:()=>privateKey.export({format:'der',type:'pkcs8'}).toString('base64')};
}
