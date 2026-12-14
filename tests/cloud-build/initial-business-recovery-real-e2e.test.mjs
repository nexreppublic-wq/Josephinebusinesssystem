import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {generateKeyPairSync,createPrivateKey,sign,randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {promisify} from 'node:util';
import {pathToFileURL} from 'node:url';

const root=process.env.NEXREP_CLOUD_CANDIDATE_ROOT,volumeRoot=process.env.NEXREP_TEST_RUN_ROOT;
if(!root||!volumeRoot)throw Error('REGISTERED_INITIAL_RECOVERY_REAL_TEST_REQUIRED');
const load=file=>import(pathToFileURL(path.join(root,file)));
const {CloudLicenseController,configureCloudLicenseRuntime,publicKeyFingerprint}=await load('student-license.mjs');
const {CloudOwnerStore}=await load('deploy/railway/owner-store.ts');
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
const binding={projectId:'project',environmentId:'environment',serviceId:'service'},authorityOrigin='https://authority.example.invalid',kid='test-key';
const keyInput=process.env.NEXREP_SYNTHETIC_AUTHORITY_PRIVATE_KEY;
const privateKey=keyInput?createPrivateKey({key:Buffer.from(keyInput,'base64'),format:'der',type:'pkcs8'}):generateKeyPairSync('ed25519').privateKey;
const publicKey=await import('node:crypto').then(({createPublicKey})=>createPublicKey(privateKey));
const policy={authority:authorityOrigin,issuer:authorityOrigin,publicKeys:{[kid]:publicKey.export({format:'pem',type:'spki'}).toString()}};
let otpCalls=0,activationCalls=0,refreshCalls=0;
const now=()=>Math.floor(Date.now()/1000);
function jwt(installation){const iat=now(),header={alg:'EdDSA',kid,typ:'student-license+jwt'},claims={v:1,license_id:'test-license',entitlement_id:'test-entitlement',product:'AI_BUSINESS_SYSTEM_V1',sub:email,iss:authorityOrigin,aud:'student-master',iat,exp:iat+37*86400,lease_until:iat+30*86400,refresh_after:iat+30*86400,entitlement_expiry:null,installation_id:installation.id,device_key:publicKeyFingerprint(installation.public_key),devices:2,max_devices:2},encoded=[header,claims].map(value=>Buffer.from(JSON.stringify(value)).toString('base64url')).join('.');return encoded+'.'+sign(null,Buffer.from(encoded),privateKey).toString('base64url');}
const response=(status,value)=>new Response(JSON.stringify(value),{status,headers:{'content-type':'application/json'}});
async function transport(url,options){const pathname=new URL(url).pathname,body=JSON.parse(String(options.body));if(pathname==='/v1/otp'){otpCalls++;return response(200,{challenge_id:randomUUID(),expires_in:600});}if(pathname==='/v2/activate'&&Object.keys(body).length===0)return response(400,{code:'INVALID_REQUEST_FIELDS'});if(pathname==='/v2/activate'){activationCalls++;return response(200,{license:jwt({id:body.installation_id,public_key:body.public_key})});}if(pathname==='/v2/refresh'&&Object.keys(body).length===0)return response(400,{code:'INVALID_REQUEST_FIELDS'});if(pathname==='/v2/refresh'){refreshCalls++;return response(200,{license:jwt({id:body.installation_id,public_key:body.public_key})});}throw Error('UNEXPECTED_AUTHORITY_PATH');}
function config(){return{root:volumeRoot,...binding,paths:{database:path.join(volumeRoot,'database'),assets:path.join(volumeRoot,'assets'),usageOutbox:path.join(volumeRoot,'usage'),license:path.join(volumeRoot,'license'),privateConfig:path.join(volumeRoot,'private-config'),temporary:path.join(volumeRoot,'tmp')}};}
function environment(c){Object.assign(process.env,{NODE_ENV:'production',STUDENT_RUNTIME_MODE:'RAILWAY_CLOUD_V1',PREVIEW_DB_PATH:c.paths.database,ASSET_STORAGE_ROOT:c.paths.assets,PROVIDER_USAGE_OUTBOX_ROOT:c.paths.usageOutbox,STUDENT_LICENSE_PROFILE:c.paths.license,OPENAI_CREDENTIAL_VAULT_KEY_PATH:path.join(c.paths.privateConfig,'openai-provider-vault.key'),TMPDIR:c.paths.temporary,DASHBOARD_HOST:'127.0.0.1',DASHBOARD_PORT:'18081'});}
async function setup(create){const c=config();await fs.mkdir(volumeRoot,{recursive:true,mode:0o700});await fs.mkdir(c.paths.license,{recursive:true,mode:0o700});const license=new CloudLicenseController({directory:c.paths.license,policy,binding,transport,create});await fs.mkdir(path.join(c.paths.privateConfig,'owner-auth'),{recursive:true,mode:0o700});const store=await CloudOwnerStore.open({directory:path.join(c.paths.privateConfig,'owner-auth'),binding:{...binding,installationId:license.assertIdentity().id},expectedEmail:email,create});return{c,license,store};}
async function activate(license){const otp=await license.requestOtp(email);await license.activate(otp.challengeId,'123456');}
async function joint(c,license){const marker=JSON.parse(await fs.readFile(path.join(c.root,'student-volume.json'),'utf8')),volumeBinding={...binding,volumeId:marker.volumeId};const fence=await PersistentCloudMaintenanceFence.openExisting(path.join(c.root,'upgrade-control'),cloudVolumeBindingSha256(volumeBinding),license),writers=await CloudWriterRegistry.openExisting(fence,F_CLOUD_WRITERS),session=new FCloudJointSession(license,new CloudUpgradeCoordinator(license,fence),writers,c.root,volumeBinding,await readCloudReleaseMigrations(path.join(root,'database/migrations')));return{session,volumeBinding};}
async function business(c,license,auth){await prepareStudentStorage(c,license);environment(c);const value=await joint(c,license),runtime=await startFCloudJointBusiness({auth,session:value.session,openBusiness:({auth,listen,session})=>startProductionDashboard({auth,listen,cloudSession:session})});await markStudentBusinessReady(c,license.assertIdentity().id);return{...value,runtime};}
async function call(server,{url='/',method='GET',body='',headers={}}={}){return new Promise((resolve,reject)=>{const request=Readable.from(body?[Buffer.from(body)]:[]);Object.assign(request,{url,method,headers:{host:new URL(origin).host,...headers},socket:{remoteAddress:'fixture'}});const res=new EventEmitter();Object.assign(res,{headers:{},statusCode:200,headersSent:false,setHeader(k,v){this.headers[k.toLowerCase()]=v;},writeHead(code,h={}){this.statusCode=code;for(const[k,v]of Object.entries(h))this.setHeader(k,v);this.headersSent=true;return this;},end(bytes=''){this.emit('finish');resolve({status:this.statusCode,headers:this.headers,body:Buffer.isBuffer(bytes)?bytes.toString():String(bytes)});},destroy(){this.emit('close');reject(Error('RESPONSE_DESTROYED'));}});server.emit('request',request,res);});}
function requestServer(runtime){const server=new EventEmitter();server.on('request',(request,response)=>runtime.handleRequest(request,response));return server;}
async function login(runtime){const server=requestServer(runtime),result=await call(server,{url:'/auth/login',method:'POST',body:new URLSearchParams({username:'owner',password}).toString(),headers:{origin,'content-type':'application/x-www-form-urlencoded'}});assert.equal(result.status,303,result.body);const cookie=result.headers['set-cookie'].split(';')[0],dashboard=await call(server,{url:'/',headers:{cookie}});assert.equal(dashboard.status,200,dashboard.body);assert.match(dashboard.body,/AI Business System|Dashboard/i);}
const coreSha256='a'.repeat(64),migrationsSha256='b'.repeat(64);

const restartMode=process.env.NEXREP_INITIAL_RECOVERY_RESTART==='1';
if(restartMode){
  const fixture=await setup(false);configureCloudLicenseRuntime(fixture.license);environment(fixture.c);const installationId=fixture.license.assertIdentity().id,j=await joint(fixture.c,fixture.license),context={volumeRoot,binding:j.volumeBinding,registry:j.session.writers,license:fixture.license,coreSha256,migrationsSha256};
  assert.equal(await resumeVerifiedNormalCloudBoot(context),true);const db=await PGliteDatabase.persistent(fixture.c.paths.database);assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM schema_migrations')).rows[0].count,34);await db.close();fixture.license.enableBusinessExecution();const live=await business(fixture.c,fixture.license,new PreviewOwnerAuth(await fixture.store.authConfig(origin)));await login(live.runtime);
  // The parent process already proved the required normal close and sealed the
  // receipt. This child proves the independent new-process restart and login;
  // it exits the disposable fixture without claiming a second shutdown test.
  console.log(JSON.stringify({status:'PASS',restart:true,installationId,activationCalls,otpCalls,refreshCalls}));process.exit(0);
}else{
  const fixture=await setup(true);configureCloudLicenseRuntime(fixture.license);environment(fixture.c);await activate(fixture.license);await fixture.store.claim('owner',password,password,()=>fixture.license.assertReady());fixture.license.enableBusinessExecution();await prepareStudentStorage(fixture.c,fixture.license);const installationId=fixture.license.assertIdentity().id,auth=new PreviewOwnerAuth(await fixture.store.authConfig(origin)),j=await joint(fixture.c,fixture.license);
  await assert.rejects(()=>startFCloudJointBusiness({auth,session:j.session,openBusiness:async({auth,listen,session})=>{await startProductionDashboard({auth,listen,cloudSession:session});throw Error('SIMULATED_FIRST_DASHBOARD_ADMISSION_FAILURE');}}),/SIMULATED_FIRST_DASHBOARD_ADMISSION_FAILURE/);
  assert.equal((await inspectStudentVolume(fixture.c)).fresh,false);assert.equal(await inspectStudentBusinessReady(fixture.c,installationId),false);const db=await PGliteDatabase.persistent(fixture.c.paths.database);assert.equal((await db.query('SELECT COUNT(*)::int AS count FROM schema_migrations')).rows[0].count,34);await db.close();
  const context={volumeRoot,binding:j.volumeBinding,registry:j.session.writers,license:fixture.license,coreSha256,migrationsSha256};await assert.rejects(()=>resumeVerifiedNormalCloudBoot(context),/CLOUD_COLD_NORMAL_RECEIPT_MISSING/);const before={activationCalls,otpCalls,refreshCalls};
  await assert.rejects(()=>prepareVerifiedInitialCloudRecovery(context,{ownerInstallationId:randomUUID(),businessReady:false,verifyStorage:()=>prepareStudentStorage(fixture.c,fixture.license)}),/CLOUD_INITIAL_RECOVERY_OWNER_LICENSE_BINDING_MISMATCH/);
  const permit=await prepareVerifiedInitialCloudRecovery(context,{ownerInstallationId:fixture.store.binding.installationId,businessReady:await inspectStudentBusinessReady(fixture.c,installationId),verifyStorage:()=>prepareStudentStorage(fixture.c,fixture.license)});await j.session.writers.resumeVerifiedInitialCloudRecovery(permit);
  const recovered=await business(fixture.c,fixture.license,auth);await login(recovered.runtime);assert.equal(fixture.license.assertIdentity().id,installationId);assert.equal(activationCalls,before.activationCalls);assert.equal(otpCalls,before.otpCalls);assert.equal(refreshCalls,before.refreshCalls+1);assert.equal(await inspectStudentBusinessReady(fixture.c,installationId),true);
  await assert.rejects(()=>prepareVerifiedInitialCloudRecovery(recoveredContextForGuard(recovered,fixture.license),{ownerInstallationId:installationId,businessReady:true,verifyStorage:()=>prepareStudentStorage(fixture.c,fixture.license)}),/CLOUD_INITIAL_RECOVERY_AFTER_BUSINESS_READY_FORBIDDEN/);
  const recoveredContext={volumeRoot,binding:recovered.volumeBinding,registry:recovered.session.writers,license:fixture.license,coreSha256,migrationsSha256},intent=await prepareNormalCloudShutdown(recoveredContext);await recovered.runtime.stop();await sealNormalCloudShutdown(intent);
  const privateKeyValue=privateKey.export({format:'der',type:'pkcs8'}).toString('base64'),child=await promisify(execFile)(process.execPath,['--import','tsx',path.join(root,'tests/cloud-build/initial-business-recovery-real-e2e.test.mjs')],{cwd:root,env:{...process.env,NEXREP_INITIAL_RECOVERY_RESTART:'1',NEXREP_SYNTHETIC_AUTHORITY_PRIVATE_KEY:privateKeyValue},maxBuffer:4*1024*1024}),result=JSON.parse(child.stdout.trim().split(/\r?\n/).at(-1));
  assert.equal(result.status,'PASS');assert.equal(result.installationId,installationId);assert.equal(result.activationCalls,0);assert.equal(result.otpCalls,0);assert.equal(result.refreshCalls,1);
  console.log(JSON.stringify({status:'PASS',readyFencedNoReceiptRecovered:true,realOwnerStore:true,realPGlite:true,migrations:34,realDashboard:true,directLoginAfterRecovery:true,sameInstallationAfterRecovery:true,activationCallsDuringRecovery:0,normalShutdownRestart:true,unknownOwnerBindingRejected:true,externalNetwork:0,realOtp:0,realLicense:0}));
}

function recoveredContextForGuard(recovered,license){return{volumeRoot,binding:recovered.volumeBinding,registry:recovered.session.writers,license,coreSha256,migrationsSha256};}
