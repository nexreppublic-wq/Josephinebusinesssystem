// v2.3.3 P2: a business-ready Volume whose shutdown was cut off must start again
// on the same /data with all data kept. Real License controller (synthetic
// Authority, no network), real Owner store, real PGlite, real Dashboard. Each
// "kill" is a SIGKILL of a real child process. The fail-closed reverse cases run
// on their own in student-v233-interrupted-resume-reverse.e2e.mjs.
// Run via student-v233-interrupted-shutdown-resume.test.mjs (adds --import tsx).
// Not covered here: the whole deploy/railway/start.mjs process with /healthz
// (it requires a Linux mount); boot() mirrors its existing-Volume decision.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {root,p2Fixture,prepareNormalCloudShutdown,inspectStudentBusinessReady,coreSha256,migrationsSha256,shutdownFailureDiagnostic} from './student-v233-p2-fixture.mjs';

const thisFile=fileURLToPath(import.meta.url);
const childStep=process.env.NEXREP_P2_CHILD;
function stage(value){process.stdout.write('P2_STAGE '+JSON.stringify({step:childStep,...value})+'\n');}
const keepAlive=()=>setInterval(()=>{},1000);

if(childStep){
  const volumeRoot=process.env.NEXREP_P2_RUN_ROOT;
  const fx=p2Fixture({volumeRoot,privateKeyBase64:process.env.NEXREP_SYNTHETIC_AUTHORITY_PRIVATE_KEY,onRefreshHang:()=>stage({refreshDispatched:true})});
  const counts=()=>({otpCalls:fx.calls.otp,activationCalls:fx.calls.activation,refreshCalls:fx.calls.refresh});
  let result;
  if(childStep==='install'){
    const f=await fx.install();result={step:childStep,installationId:f.license.assertIdentity().id};
    const live=await fx.liveBusiness(f);assert.equal(await inspectStudentBusinessReady(f.c,result.installationId),true);
    // A live business with workers: the shutdown check must wait out lease transactions.
    await fx.sealedStop(f,live);result.path='INSTALL';
  }else{
    const f=await fx.open();result={step:childStep,installationId:f.license.assertIdentity().id};
    if(childStep==='claim-kill')fx.setHang(true);
    const booted=await fx.boot(f);result.path=booted.path;result.residue=booted.residue;result.digestAfterResume=await fx.databaseDigest();
    const live=await fx.liveBusiness(f);
    const staged=()=>({...result,...counts()});
    if(childStep==='kill-after-fence'){
      // Shutdown fenced and closed every writer, then died before the receipt.
      await prepareNormalCloudShutdown({volumeRoot,binding:live.volumeBinding,registry:live.session.writers,license:f.license,coreSha256,migrationsSha256});
      await live.runtime.stop();stage(staged());keepAlive();await new Promise(()=>{});
    }
    if(childStep==='kill-mid-drain'){
      // Fenced while writers are still OPEN (killed during the drain).
      await live.session.writers.fence.beginMaintenance();stage(staged());keepAlive();await new Promise(()=>{});
    }
    if(childStep==='kill-running'){stage(staged());keepAlive();await new Promise(()=>{});} // Hard crash while serving.
    await fx.sealedStop(f,live);
  }
  Object.assign(result,{status:'PASS',...counts()});
  process.stdout.write('P2_RESULT '+JSON.stringify(result)+'\n');process.exit(0);
}

let volumeRoot,fx;
function runChild(step,{kill=false}={}){
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,['--import','tsx',thisFile],{cwd:root,env:{...process.env,NEXREP_P2_CHILD:step,NEXREP_P2_RUN_ROOT:volumeRoot,NEXREP_CLOUD_CANDIDATE_ROOT:root,NEXREP_SYNTHETIC_AUTHORITY_PRIVATE_KEY:fx.exportPrivateKey()},stdio:['ignore','pipe','pipe']});
    let out='',err='',staged;
    child.stdout.on('data',chunk=>{out+=chunk;const line=out.split(/\r?\n/).find(l=>l.startsWith('P2_STAGE '));if(kill&&line&&!staged){staged=JSON.parse(line.slice(9));child.kill('SIGKILL');}});
    child.stderr.on('data',chunk=>{err+=chunk;});
    child.on('error',reject);
    child.on('exit',code=>{
      if(kill){if(!staged)return reject(Error(`CHILD_${step}_DID_NOT_STAGE code=${code}\n${out}\n${err}`));return resolve(staged);}
      const line=out.split(/\r?\n/).find(l=>l.startsWith('P2_RESULT '));
      if(code!==0||!line)return reject(Error(`CHILD_${step}_FAILED code=${code}\n${out}\n${err}`));resolve(JSON.parse(line.slice(10)));
    });
  });
}

test('business-ready Volume resumes after every interrupted shutdown and keeps its data',{timeout:30*60*1000},async t=>{
  const run=await fs.mkdtemp(path.join(os.tmpdir(),'nexrep-p2-'));volumeRoot=path.join(run,'data');fx=p2Fixture({volumeRoot});
  t.after(async()=>{await fs.rm(run,{recursive:true,force:true}).catch(()=>{});});
  const install=await runChild('install');
  assert.equal(install.path,'INSTALL');assert.equal(install.activationCalls,1);assert.equal(install.otpCalls,1);
  const installationId=install.installationId;
  let digest;
  const snapshot=async()=>{digest=await fx.databaseDigest();assert.equal(digest.migrations,34);};
  // Each step: the resume ran before any business started, so the data must be identical.
  const resumed=(value,expectedPath,label)=>{
    assert.equal(value.path,expectedPath,label);assert.equal(value.installationId,installationId,label);
    assert.deepEqual(value.digestAfterResume,digest,`${label}: data unchanged by the resume`);
    assert.equal(value.activationCalls,0,label);assert.equal(value.otpCalls,0,label);assert.equal(value.refreshCalls,1,label);
  };
  // 1. Normal receipt restart still works; this run's shutdown is cut off after the fence.
  assert.equal((await runChild('kill-after-fence',{kill:true})).path,'NORMAL_RECEIPT');await snapshot();
  assert.equal((await fx.fenceState()).state,'FENCED');
  // 2. FENCED without receipt resumes; this run is killed during the drain (writers OPEN).
  resumed(await runChild('kill-mid-drain',{kill:true}),'INTERRUPTED_FENCED','after-fence');await snapshot();
  // 3. Mid-drain residue resumes; this run is a hard crash while RUNNING.
  resumed(await runChild('kill-running',{kill:true}),'INTERRUPTED_FENCED','mid-drain');await snapshot();
  assert.equal((await fx.fenceState()).state,'RUNNING');
  // 4. Crash residue on a RUNNING Volume resumes; this run shuts down normally.
  resumed(await runChild('sealed'),'INTERRUPTED_RUNNING','running-crash');
  // 5. Killed during a normal receipt restart after the License refresh was dispatched.
  await runChild('claim-kill',{kill:true});await snapshot();
  assert.ok((await fs.readdir(fx.fenceDir())).includes('.normal-cold-owner-v1'));
  resumed(await runChild('sealed'),'INTERRUPTED_CLAIMED','claimed');
  // 6. Retired receipt/claim leave a clean control plane: the next restart uses its own receipt.
  assert.equal((await runChild('sealed')).path,'NORMAL_RECEIPT');
  // 7. FENCED without receipt again; it resumes and then restarts normally.
  await runChild('kill-after-fence',{kill:true});await snapshot();
  resumed(await runChild('sealed'),'INTERRUPTED_FENCED','after-fence-again');
  assert.equal((await runChild('sealed')).path,'NORMAL_RECEIPT');
  assert.equal(shutdownFailureDiagnostic(Error('CLOUD_COLD_COORDINATION_NOT_STABLE')),'STUDENT_CLOUD_SHUTDOWN_FAILED CODE=CLOUD_COLD_COORDINATION_NOT_STABLE');
  assert.equal(shutdownFailureDiagnostic(Error('secret /data/path')),'STUDENT_CLOUD_SHUTDOWN_FAILED CODE=UNKNOWN_ERROR');
});
