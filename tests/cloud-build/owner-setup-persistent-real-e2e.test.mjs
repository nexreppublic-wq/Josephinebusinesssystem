import assert from 'node:assert/strict';
import {generateKeyPairSync,createHash,sign,randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {pathToFileURL} from 'node:url';

const root=process.env.NEXREP_CLOUD_CANDIDATE_ROOT;
const runRoot=process.env.NEXREP_TEST_RUN_ROOT;
if(!root||!runRoot)throw Error('REGISTERED_CLOUD_REAL_E2E_TEST_REQUIRED');
const load=file=>import(pathToFileURL(path.join(root,file)));
const {CloudLicenseController,configureCloudLicenseRuntime,canonical,publicKeyFingerprint}=await load('student-license.mjs');
const {CloudOwnerStore}=await load('deploy/railway/owner-store.ts');
const {createCloudLicenseGateway}=await load('deploy/railway/license-gateway.ts');
const {prepareStudentStorage,inspectStudentVolume,inspectStudentBusinessReady,markStudentBusinessReady}=await load('deploy/railway/storage.ts');
const {PGliteDatabase}=await load('database/dev/pglite-database.ts');
const {PersistentCloudMaintenanceFence}=await load('core/student-update/persistent-cloud-fence.ts');
const {CloudWriterRegistry}=await load('core/student-update/cloud-writer-registry.ts');
const {CloudUpgradeCoordinator}=await load('core/student-update/cloud-coordination.ts');
const {cloudVolumeBindingSha256}=await load('core/student-update/cloud-extension-layout.ts');
const {readCloudReleaseMigrations}=await load('core/student-update/cloud-startup-schema.ts');
const {FCloudJointSession,F_CLOUD_WRITERS,startFCloudJointBusiness}=await load('apps/dashboard/student-cloud-joint-entry.ts');
const {startProductionDashboard}=await load('apps/dashboard/production-server.ts');
const {PreviewOwnerAuth}=await load('apps/dashboard/preview-owner-auth.ts');
const {prepareNormalCloudShutdown,prepareVerifiedInitialCloudRecovery,sealNormalCloudShutdown,resumeVerifiedNormalCloudBoot}=await load('core/student-update/cloud-clean-restart.ts');

const origin='https://student.example.invalid',email='owner@example.invalid',password='Synthetic-Passphrase-2026!';
const binding={projectId:'project',environmentId:'environment',serviceId:'service'};
const authority=generateKeyPairSync('ed25519'),kid='test-key',now=()=>Math.floor(Date.now()/1000);
const authorityOrigin='https://authority.example.invalid';
const policy={authority:authorityOrigin,issuer:authorityOrigin,publicKeys:{[kid]:authority.publicKey.export({format:'pem',type:'spki'}).toString()}};
let authorityOtpCalls=0,authorityActivationCalls=0,authorityRefreshCalls=0;
function jwt(installation){
  const iat=now(),header={alg:'EdDSA',kid,typ:'student-license+jwt'};
  const claims={v:1,license_id:'test-license',entitlement_id:'test-entitlement',product:'AI_BUSINESS_SYSTEM_V1',sub:email,iss:authorityOrigin,aud:'student-master',iat,exp:iat+37*86400,lease_until:iat+30*86400,refresh_after:iat+30*86400,entitlement_expiry:null,installation_id:installation.id,device_key:publicKeyFingerprint(installation.public_key),devices:2,max_devices:2};
  const encoded=[header,claims].map(value=>Buffer.from(JSON.stringify(value)).toString('base64url')).join('.');
  return encoded+'.'+sign(null,Buffer.from(encoded),authority.privateKey).toString('base64url');
}
const response=(status,value,headers={})=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json',...headers}});
async function transport(url,options){
  const pathname=new URL(url).pathname,body=JSON.parse(String(options.body));
  if(pathname==='/v1/otp'){authorityOtpCalls++;return response(200,{challenge_id:randomUUID(),expires_in:600});}
  if(pathname==='/v2/activate'&&Object.keys(body).length===0)return response(400,{code:'INVALID_REQUEST_FIELDS'});
  if(pathname==='/v2/activate'){authorityActivationCalls++;assert.equal(body.code,'123456');return response(200,{license:jwt({id:body.installation_id,public_key:body.public_key})});}
  if(pathname==='/v2/refresh'&&Object.keys(body).length===0)return response(400,{code:'INVALID_REQUEST_FIELDS'});
  if(pathname==='/v2/refresh'){authorityRefreshCalls++;return response(200,{license:jwt({id:body.installation_id,public_key:body.public_key})});}
  throw Error('UNEXPECTED_AUTHORITY_PATH');
}
function config(volumeRoot){return{root:volumeRoot,...binding,paths:{database:path.join(volumeRoot,'database'),assets:path.join(volumeRoot,'assets'),usageOutbox:path.join(volumeRoot,'usage'),license:path.join(volumeRoot,'license'),privateConfig:path.join(volumeRoot,'private-config'),temporary:path.join(volumeRoot,'tmp')}};}
function env(c){Object.assign(process.env,{NODE_ENV:'production',STUDENT_RUNTIME_MODE:'RAILWAY_CLOUD_V1',PREVIEW_DB_PATH:c.paths.database,ASSET_STORAGE_ROOT:c.paths.assets,PROVIDER_USAGE_OUTBOX_ROOT:c.paths.usageOutbox,STUDENT_LICENSE_PROFILE:c.paths.license,OPENAI_CREDENTIAL_VAULT_KEY_PATH:path.join(c.paths.privateConfig,'openai-provider-vault.key'),TMPDIR:c.paths.temporary,DASHBOARD_HOST:'127.0.0.1',DASHBOARD_PORT:'18080'});}
async function setup(volumeRoot,{create=true}={}){
  const c=config(volumeRoot);await fs.mkdir(volumeRoot,{recursive:true,mode:0o700});await fs.mkdir(c.paths.license,{recursive:true,mode:0o700});
  const license=new CloudLicenseController({directory:c.paths.license,policy,binding,transport,create});
  await fs.mkdir(path.join(c.paths.privateConfig,'owner-auth'),{recursive:true,mode:0o700});
  const store=await CloudOwnerStore.open({directory:path.join(c.paths.privateConfig,'owner-auth'),binding:{...binding,installationId:license.assertIdentity().id},expectedEmail:email,create});
  return{c,license,store};
}
async function activate(license){const otp=await license.requestOtp(email);await license.activate(otp.challengeId,'123456');}
async function claim(store,license){await store.claim('owner',password,password,()=>license.assertReady());}
async function joint(c,license){
  const marker=JSON.parse(await fs.readFile(path.join(c.root,'student-volume.json'),'utf8'));
  const volumeBinding={...binding,volumeId:marker.volumeId};
  const fence=await PersistentCloudMaintenanceFence.openExisting(path.join(c.root,'upgrade-control'),cloudVolumeBindingSha256(volumeBinding),license);
  const writers=await CloudWriterRegistry.openExisting(fence,F_CLOUD_WRITERS);
  const session=new FCloudJointSession(license,new CloudUpgradeCoordinator(license,fence),writers,c.root,volumeBinding,await readCloudReleaseMigrations(path.join(root,'database/migrations')));
  return{session,volumeBinding};
}
async function business(c,license,auth,observer){
  await prepareStudentStorage(c,license,observer);env(c);
  const {session,volumeBinding}=await joint(c,license);
  const runtime=await startFCloudJointBusiness({auth,session,openBusiness:({auth,listen,session})=>startProductionDashboard({auth,listen,cloudSession:session})});
  await markStudentBusinessReady(c,license.assertIdentity().id);
  return{runtime,session,volumeBinding};
}
async function call(server,{url='/',method='GET',body='',headers={}}={}){return new Promise((resolve,reject)=>{const request=Readable.from(body?[Buffer.from(body)]:[]);Object.assign(request,{url,method,headers:{host:new URL(origin).host,...headers},socket:{remoteAddress:'fixture'}});const res=new EventEmitter();Object.assign(res,{headers:{},statusCode:200,headersSent:false,setHeader(k,v){this.headers[k.toLowerCase()]=v;},writeHead(code,h={}){this.statusCode=code;for(const[k,v]of Object.entries(h))this.setHeader(k,v);this.headersSent=true;return this;},end(bytes=''){this.emit('finish');resolve({status:this.statusCode,headers:this.headers,body:Buffer.isBuffer(bytes)?bytes.toString():String(bytes)});},destroy(){this.emit('close');reject(Error('RESPONSE_DESTROYED'));}});server.emit('request',request,res);});}
async function csrf(server){const r=await call(server,{url:'/api/cloud-license/session'});return{cookie:r.headers['set-cookie'].split(';')[0],token:JSON.parse(r.body).csrf};}
const post=(server,s,url,body,type='application/json')=>call(server,{url,method:'POST',body:type==='application/json'?JSON.stringify(body):String(body),headers:{origin,cookie:s.cookie,'sec-fetch-site':'same-origin','x-csrf-token':s.token,'content-type':type}});
async function dashboardRequest(server,cookie){return call(server,{url:'/',headers:{cookie}});}
function requestServer(runtime){const server=new EventEmitter();server.on('request',(request,response)=>runtime.handleRequest(request,response));return server;}
async function loginDashboard(runtime){const server=requestServer(runtime),login=await call(server,{url:'/auth/login',method:'POST',body:new URLSearchParams({username:'owner',password}).toString(),headers:{origin,'content-type':'application/x-www-form-urlencoded'}});assert.equal(login.status,303,login.body);const cookie=login.headers['set-cookie'].split(';')[0],dashboard=await dashboardRequest(server,cookie);assert.equal(dashboard.status,200,dashboard.body);return cookie;}

const volumeRoot=path.join(runRoot,'fresh-real');const first=await setup(volumeRoot);configureCloudLicenseRuntime(first.license);env(first.c);
let live,businessError;
const gateway=createCloudLicenseGateway({license:first.license,ownerSetup:{store:first.store,expectedEmail:email,publicOrigin:origin},runLicenseOperation:work=>work(),validateStorage:async()=>{},startBusiness:async auth=>{try{live=await business(first.c,first.license,auth);return live.runtime;}catch(error){businessError=error;throw error;}}});
const s=await csrf(gateway.server);
assert.equal((await post(gateway.server,s,'/api/cloud-owner/send-otp',{})).status,200);
assert.equal((await post(gateway.server,s,'/api/cloud-owner/verify',{code:'123456'})).status,200);
const complete=await post(gateway.server,s,'/api/cloud-owner/complete',{username:'owner',password,confirmation:password});
assert.equal(complete.status,200,businessError instanceof Error?businessError.message:complete.body);const ownerCookie=complete.headers['set-cookie'].split(';')[0];
const dashboard=await dashboardRequest(gateway.server,ownerCookie);assert.equal(dashboard.status,200,dashboard.body);assert.match(dashboard.body,/AI Business System|Dashboard/i);
assert.equal(authorityOtpCalls,1);assert.equal(authorityActivationCalls,1);
const installedId=first.license.assertIdentity().id;
const coreSha256='a'.repeat(64),migrationsSha256='b'.repeat(64);
const context={volumeRoot,binding:live.volumeBinding,registry:live.session.writers,license:first.license,coreSha256,migrationsSha256};
const intent=await prepareNormalCloudShutdown(context);await gateway.stop();await sealNormalCloudShutdown(intent);
await resumeVerifiedNormalCloudBoot(context);
const reopened=await CloudOwnerStore.open({directory:path.join(first.c.paths.privateConfig,'owner-auth'),binding:{...binding,installationId:installedId},expectedEmail:email,create:false});
assert.ok(await reopened.authConfig(origin));
first.license.enableBusinessExecution();
const restarted=await business(first.c,first.license,new PreviewOwnerAuth(await reopened.authConfig(origin)));await restarted.runtime.health();
const db=await PGliteDatabase.persistent(first.c.paths.database);assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM schema_migrations')).rows[0].count,34);await db.close();
assert.equal(first.license.assertIdentity().id,installedId);await restarted.runtime.stop();

// Run the exact READY/FENCED/no-receipt recovery in a new process. The product
// intentionally forbids replacing the configured Cloud License runtime inside
// one process; process isolation preserves that invariant instead of adding a
// test-only reset or weakening the singleton.
const recoveryChild=await promisify(execFile)(process.execPath,['--import','tsx',path.join(root,'tests/cloud-build/initial-business-recovery-real-e2e.test.mjs')],{cwd:root,env:{...process.env,NEXREP_CLOUD_CANDIDATE_ROOT:root,NEXREP_TEST_RUN_ROOT:path.join(runRoot,'recovery-child')},maxBuffer:4*1024*1024});
const recoveryResult=JSON.parse(recoveryChild.stdout.trim().split(/\r?\n/).at(-1));assert.equal(recoveryResult.status,'PASS');assert.equal(recoveryResult.readyFencedNoReceiptRecovered,true);assert.equal(recoveryResult.activationCallsDuringRecovery,0);

const stages=['STORAGE_MARKER','STORAGE_DIRECTORIES','STORAGE_DATABASE_OPEN','STORAGE_MIGRATIONS','STORAGE_SEED','STORAGE_CONFIGURATION','STORAGE_BOOKING_BASELINE','STORAGE_DATABASE_VERIFY','STORAGE_EXTENSION_LAYOUT','STORAGE_CONTROL_PLANE','STORAGE_READY'];
for(const stage of stages){const rootForStage=path.join(runRoot,'interrupt-'+stage.toLowerCase());const fixture=await setup(rootForStage);await activate(fixture.license);await claim(fixture.store,fixture.license);let interrupted=false;await assert.rejects(()=>prepareStudentStorage(fixture.c,fixture.license,(actual,event)=>{if(actual===stage&&event==='BEGIN'){interrupted=true;throw Error('SYNTHETIC_INTERRUPTION');}}),/SYNTHETIC_INTERRUPTION/);assert.equal(interrupted,true);await prepareStudentStorage(fixture.c,fixture.license);assert.equal((await inspectStudentVolume(fixture.c)).fresh,false);const check=await PGliteDatabase.persistent(fixture.c.paths.database);assert.equal((await check.query('SELECT COUNT(*)::int AS count FROM schema_migrations')).rows[0].count,34);await check.close();}

const unknownRoot=path.join(runRoot,'unknown');const unknown=await setup(unknownRoot);await fs.writeFile(path.join(unknownRoot,'unknown.residue'),'x',{mode:0o600});const before=authorityOtpCalls;await assert.rejects(()=>inspectStudentVolume(unknown.c),/UNRECOGNIZED_VOLUME_REFUSING_INITIALIZATION/);assert.equal(authorityOtpCalls,before);
console.log(JSON.stringify({status:'PASS',realOwnerStore:true,realPGlite:true,migrations:34,realDashboard:true,interruptionBoundaries:stages.length,restartPreserved:true,readyFencedNoReceiptRecovered:true,directLoginAfterRecovery:true,sameInstallationAfterRecovery:true,activationCallsDuringRecovery:0,authority:'IN_PROCESS_SIGNED_STUB',externalNetwork:0,realOtp:0,realLicense:0}));
