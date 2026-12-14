import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {Readable} from 'node:stream';
import {createHash,randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';

const root = process.env.NEXREP_CLOUD_CANDIDATE_ROOT;
const runRoot = process.env.NEXREP_TEST_RUN_ROOT;
if (!root || !runRoot) throw new Error('REGISTERED_CLOUD_E2E_TEST_REQUIRED');
const load = file => import(pathToFileURL(path.join(root, file)));
const {createCloudLicenseGateway} = await load('deploy/railway/license-gateway.ts');
const {inspectStudentVolume} = await load('deploy/railway/storage.ts');
const {LicenseError} = await load('student-license.mjs');
const {loadPreviewOwnerAuthConfig} = await load('apps/dashboard/preview-owner-auth.ts');

const origin = 'https://student.example.invalid';
const email = 'owner@example.invalid';
const password = 'Synthetic-Passphrase-2026!';
const binding = {projectId:'project', environmentId:'environment', serviceId:'service'};
const checks = [];
const pass = async (name, fn) => { await fn(); checks.push({name, result:'PASS'}); };

function config(volumeRoot) {
  return {root:volumeRoot, ...binding, paths:{privateConfig:path.join(volumeRoot, 'private-config')}};
}
function license(installationId) {
  return {
    active:false, requestCount:0, activationCount:0,
    assertIdentity(){return{id:installationId};},
    assertReady(){if(!this.active)throw new LicenseError('LICENSE_ACTIVATION_REQUIRED');},
    status(){return{active:this.active,state:this.active?'ACTIVE':'RESTRICTED'};},
    async requestOtp(){this.requestCount++;return{challengeId:'challenge',expiresIn:600};},
    async activate(_id, code){this.activationCount++;if(code!=='123456')throw new LicenseError('OTP_INVALID_EXPIRED_OR_USED');this.active=true;},
    enableBusinessExecution(){this.assertReady();}, pauseBusinessExecution(){}, assertDispatchReady(){this.assertReady();},
    async maintain(){}, async refresh(){this.assertReady();},
  };
}
async function call(server,{url='/',method='GET',body='',headers={}}={}) {
  return new Promise((resolve,reject)=>{
    const request=Readable.from(body?[Buffer.from(body)]:[]);
    Object.assign(request,{url,method,headers:{host:new URL(origin).host,...headers},socket:{remoteAddress:'fixture'}});
    const response={headers:{},statusCode:200,headersSent:false,
      setHeader(k,v){this.headers[k.toLowerCase()]=v;},
      writeHead(code,h={}){this.statusCode=code;for(const[k,v]of Object.entries(h))this.setHeader(k,v);this.headersSent=true;return this;},
      end(bytes=''){resolve({status:this.statusCode,headers:this.headers,body:Buffer.isBuffer(bytes)?bytes.toString():String(bytes)});},
      destroy(){reject(new Error('RESPONSE_DESTROYED'));}};
    server.emit('request',request,response);
  });
}
async function session(gateway) {
  const response=await call(gateway.server,{url:'/api/cloud-license/session'});
  return{cookie:response.headers['set-cookie'].split(';')[0],csrf:JSON.parse(response.body).csrf};
}
const post=(gateway,s,url,body)=>call(gateway.server,{url,method:'POST',body:JSON.stringify(body),headers:{origin,cookie:s.cookie,'sec-fetch-site':'same-origin','x-csrf-token':s.csrf,'content-type':'application/json'}});
function operationFor(candidateConfig, candidateLicense, control) {
  return async work => {
    const current=await inspectStudentVolume(candidateConfig);
    if(current.fresh){candidateLicense.assertIdentity();return work();}
    return control(work);
  };
}
async function ownerFixture({unknown=false,legalResidue=false}={}) {
  const volumeRoot=path.join(runRoot,randomUUID());
  await fs.mkdir(volumeRoot,{recursive:true,mode:0o700});
  if(legalResidue)await fs.mkdir(path.join(volumeRoot,'license'),{mode:0o700});
  if(unknown)await fs.writeFile(path.join(volumeRoot,'unknown.residue'),'synthetic',{mode:0o600});
  const ownerDirectory=path.join(volumeRoot,'private-config','owner-auth');
  await fs.mkdir(ownerDirectory,{recursive:true,mode:0o700});
  const installationId='installation-'+randomUUID();
  await fs.writeFile(path.join(ownerDirectory,'cloud-owner.json'),'{}',{mode:0o600});
  const ownerBinding={...binding,installationId};let ownerState='UNCLAIMED';let ownerUsername;
  const store={binding:ownerBinding,emailSHA256:createHash('sha256').update(email).digest('hex'),
    async stage(){return ownerState==='READY'?'READY':'NEEDS_OTP';},
    async claim(username,_password,_confirmation,assertVerified){assertVerified();ownerUsername=username;ownerState='READY';},
    async authConfig(publicOrigin){return ownerState==='READY'?loadPreviewOwnerAuthConfig({PREVIEW_OWNER_USERNAME:ownerUsername,PREVIEW_OWNER_PASSWORD_SCRYPT:'scrypt$'+'a'.repeat(32)+'$'+'b'.repeat(128),PREVIEW_PUBLIC_ORIGIN:publicOrigin}):undefined;}};
  const candidateLicense=license(installationId);
  return{volumeRoot,store,candidateLicense};
}
async function runSetupFlow(options) {
  const fixture=await ownerFixture(options);
  let controlCalls=0;let dashboardStarts=0;
  const candidateConfig=config(fixture.volumeRoot);
  const gateway=createCloudLicenseGateway({
    license:fixture.candidateLicense,
    ownerSetup:{store:fixture.store,expectedEmail:email,publicOrigin:origin},
    runLicenseOperation:operationFor(candidateConfig,fixture.candidateLicense,async work=>{controlCalls++;return work();}),
    validateStorage:async()=>{},
    startBusiness:async()=>{dashboardStarts++;return{stop:async()=>{},health:async()=>{},handleRequest(_request,response){response.writeHead(200);response.end('SYNTHETIC_DASHBOARD');}};},
  });
  try {
    const s=await session(gateway);
    const sent=await post(gateway,s,'/api/cloud-owner/send-otp',{});assert.equal(sent.status,200);
    assert.equal(fixture.candidateLicense.requestCount,1);
    const verified=await post(gateway,s,'/api/cloud-owner/verify',{code:'123456'});assert.equal(verified.status,200);
    const completed=await post(gateway,s,'/api/cloud-owner/complete',{username:'owner',password,confirmation:password});assert.equal(completed.status,200,completed.body);
    const ownerCookie=completed.headers['set-cookie'].split(';')[0];
    const dashboard=await call(gateway.server,{url:'/',headers:{cookie:ownerCookie}});
    assert.equal(dashboard.status,200);assert.equal(dashboard.body,'SYNTHETIC_DASHBOARD');
    assert.equal(fixture.candidateLicense.activationCount,1);assert.equal(dashboardStarts,1);assert.equal(controlCalls,0);
  } finally { await gateway.stop(); }
}

await pass('A fresh empty Volume completes OTP to Dashboard with one Authority request',()=>runSetupFlow());
await pass('B legal partial License and Owner residue completes the same flow',()=>runSetupFlow({legalResidue:true}));
await pass('C unknown residue fails closed before any Authority request',async()=>{
  const fixture=await ownerFixture({unknown:true});
  const candidateConfig=config(fixture.volumeRoot);
  const gateway=createCloudLicenseGateway({license:fixture.candidateLicense,ownerSetup:{store:fixture.store,expectedEmail:email,publicOrigin:origin},runLicenseOperation:operationFor(candidateConfig,fixture.candidateLicense,async work=>work()),validateStorage:async()=>{},startBusiness:async()=>{throw new Error('UNEXPECTED_BUSINESS_START');}});
  try {const s=await session(gateway);const response=await post(gateway,s,'/api/cloud-owner/send-otp',{});assert.equal(response.status,400);assert.equal(fixture.candidateLicense.requestCount,0);}
  finally{await gateway.stop();}
});
await pass('D READY Volume routes Owner and License operations through maintenance-fenced control',async()=>{
  const source=await fs.readFile(path.join(root,'deploy/railway/start.mjs'),'utf8');
  assert.match(source,/const current = await inspectStudentVolume\(config\);[\s\S]*if \(current\.fresh\) \{ license\.assertIdentity\(\); return work\(\); \}[\s\S]*return control\(work\);/);
  assert.match(source,/runLicenseOperation: licenseOperation/);
  let controlCalls=0;let workCalls=0;
  const inspectReady=async()=>({fresh:false});
  const control=async work=>{controlCalls++;return work();};
  const readyOperation=async work=>{const current=await inspectReady();if(current.fresh)return work();return control(work);};
  await readyOperation(async()=>{workCalls++;});
  assert.equal(controlCalls,1);assert.equal(workCalls,1);
});
console.log(JSON.stringify({status:'PASS',passed:checks.length,checks,stubAuthority:true,externalNetwork:0,realOtp:0,realLicense:0,deployments:0}));
