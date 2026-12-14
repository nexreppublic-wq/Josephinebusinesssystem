// v2.3.3: the first business start is interrupted before the Dashboard is admitted
// (no business-ready marker, no receipt). A NEW process must recover the same
// Volume: its License is not yet verified online, so the one startup refresh runs
// after every local check and before storage verification. The existing refusals
// stay unchanged and run before any refresh. Real License controller (synthetic
// Authority, no network), real Owner store, real PGlite, real Dashboard; every
// step is its own child process.
// Run via student-v233-interrupted-shutdown-resume.test.mjs (adds --import tsx).
// Not covered here: the whole deploy/railway/start.mjs process with /healthz
// (it requires a Linux mount); boot() mirrors its existing-Volume decision.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {root,p2Fixture,inspectStudentBusinessReady,prepareStudentStorage,prepareVerifiedInitialCloudRecovery} from './student-v233-p2-fixture.mjs';

const thisFile=fileURLToPath(import.meta.url);
const childStep=process.env.NEXREP_INITIAL_CHILD;
const liveProcess=()=>spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});

if(childStep){
  const volumeRoot=process.env.NEXREP_INITIAL_RUN_ROOT;
  const fx=p2Fixture({volumeRoot,privateKeyBase64:process.env.NEXREP_SYNTHETIC_AUTHORITY_PRIVATE_KEY});
  const result={step:childStep};
  if(childStep==='first-start'){
    const f=await fx.install();result.installationId=f.license.assertIdentity().id;
    await fx.interruptedFirstStart(f);
  }else{
    const f=await fx.open(),id=f.license.assertIdentity().id;result.installationId=id;
    // A new process: nothing is verified online yet.
    assert.throws(()=>f.license.assertReady(),/CLOUD_ONLINE_VERIFICATION_REQUIRED/);
    if(childStep==='reverse'){
      const {ctx}=await fx.context(f),fenceDir=fx.fenceDir(),verifyStorage=()=>prepareStudentStorage(f.c,f.license);
      const recover=(input={})=>prepareVerifiedInitialCloudRecovery(ctx,{ownerInstallationId:f.store.binding.installationId,businessReady:false,verifyStorage,...input});
      const refused=[];
      const refuse=async(label,code,attempt,inject=async()=>{},cleanup=async()=>{})=>{
        const before=await fx.treeHash(fenceDir),refreshBefore=fx.calls.refresh;await inject();
        try{await assert.rejects(attempt,code,label);}finally{await cleanup();}
        assert.equal(await fx.treeHash(fenceDir),before,`${label}: control tree unchanged`);
        refused.push({label,refreshCalls:fx.calls.refresh-refreshBefore});
      };
      // Local refusals: all run before the startup refresh.
      await refuse('business-ready',/CLOUD_INITIAL_RECOVERY_AFTER_BUSINESS_READY_FORBIDDEN/,()=>recover({businessReady:true}));
      await refuse('owner/license binding',/CLOUD_INITIAL_RECOVERY_OWNER_LICENSE_BINDING_MISMATCH/,()=>recover({ownerInstallationId:randomUUID()}));
      const receipt=path.join(fenceDir,'normal-cold-start-v1.json');
      await refuse('normal receipt present',/CLOUD_INITIAL_RECOVERY_NORMAL_RECEIPT_CONFLICT/,()=>recover(),()=>fs.writeFile(receipt,'{}'),()=>fs.rm(receipt));
      const lock=path.join(fenceDir,'.coordination-lock');let holder;
      await refuse('live coordination lock',/CLOUD_COLD_COORDINATION_NOT_STABLE/,()=>recover(),
        async()=>{holder=liveProcess();await fs.mkdir(lock);await fs.writeFile(path.join(lock,'owner.json'),JSON.stringify({nonce:randomUUID(),pid:holder.pid}));},
        async()=>{await fs.rm(lock,{recursive:true});holder.kill('SIGKILL');});
      assert.ok(refused.every(r=>r.refreshCalls===0),JSON.stringify(refused));
      // Storage verification failing after the refresh still grants nothing.
      await refuse('storage verification fails',/SIMULATED_STORAGE_VERIFICATION_FAILURE/,()=>recover({verifyStorage:async()=>{await verifyStorage();throw Error('SIMULATED_STORAGE_VERIFICATION_FAILURE');}}));
      assert.equal(refused.at(-1).refreshCalls,1);
      assert.equal(await inspectStudentBusinessReady(f.c,id),false);
      const state=await fx.fenceState();assert.equal(state.state,'FENCED');assert.equal(state.epoch,1);assert.deepEqual(state.leases,[]);
      result.refused=refused;
    }else{
      const booted=await fx.boot(f);result.path=booted.path;result.digestAfterBoot=await fx.databaseDigest();
      const live=await fx.liveBusiness(f); // Real Dashboard login.
      result.businessReady=await inspectStudentBusinessReady(f.c,id);
      await fx.sealedStop(f,live);
    }
  }
  Object.assign(result,{status:'PASS',otpCalls:fx.calls.otp,activationCalls:fx.calls.activation,refreshCalls:fx.calls.refresh});
  process.stdout.write('INITIAL_RESULT '+JSON.stringify(result)+'\n');process.exit(0);
}

let volumeRoot,fx;
function runChild(step){
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,['--import','tsx',thisFile],{cwd:root,env:{...process.env,NEXREP_INITIAL_CHILD:step,NEXREP_INITIAL_RUN_ROOT:volumeRoot,NEXREP_CLOUD_CANDIDATE_ROOT:root,NEXREP_SYNTHETIC_AUTHORITY_PRIVATE_KEY:fx.exportPrivateKey()},stdio:['ignore','pipe','pipe']});
    let out='',err='';child.stdout.on('data',chunk=>{out+=chunk;});child.stderr.on('data',chunk=>{err+=chunk;});
    child.on('error',reject);
    child.on('exit',code=>{
      const line=out.split(/\r?\n/).find(l=>l.startsWith('INITIAL_RESULT '));
      if(code!==0||!line)return reject(Error(`CHILD_${step}_FAILED code=${code}\n${out}\n${err}`));resolve(JSON.parse(line.slice(15)));
    });
  });
}

test('first business start interrupted before the Dashboard: a new process recovers the same Volume',{timeout:20*60*1000},async t=>{
  const run=await fs.mkdtemp(path.join(os.tmpdir(),'nexrep-initial-'));volumeRoot=path.join(run,'data');fx=p2Fixture({volumeRoot});
  t.after(async()=>{await fs.rm(run,{recursive:true,force:true}).catch(()=>{});});
  const first=await runChild('first-start');
  assert.equal(first.activationCalls,1);assert.equal(first.otpCalls,1);
  const installationId=first.installationId;
  const state=await fx.fenceState();assert.equal(state.state,'FENCED');assert.equal(state.epoch,1);assert.deepEqual(state.leases,[]);
  assert.ok(!(await fs.readdir(fx.fenceDir())).includes('normal-cold-start-v1.json'),'no normal receipt');
  const digest=await fx.databaseDigest();assert.equal(digest.migrations,34);
  const newProcess=(value,label)=>{assert.equal(value.installationId,installationId,label);assert.equal(value.otpCalls,0,label);assert.equal(value.activationCalls,0,label);};

  await t.test('reverse: existing refusals unchanged, before any refresh; control tree and data kept',async()=>{
    const reverse=await runChild('reverse');newProcess(reverse,'reverse');
    assert.deepEqual(reverse.refused.map(r=>r.label),['business-ready','owner/license binding','normal receipt present','live coordination lock','storage verification fails']);
    assert.deepEqual(await fx.databaseDigest(),digest,'data unchanged by the refusals');
  });
  await t.test('new process recovers through boot(): one refresh, Dashboard login, business-ready',async()=>{
    const recovered=await runChild('recover');newProcess(recovered,'recover');
    assert.equal(recovered.path,'INITIAL_RECOVERY');assert.equal(recovered.refreshCalls,1);
    assert.deepEqual(recovered.digestAfterBoot,digest,'data unchanged by the recovery');
    assert.equal(recovered.businessReady,true);
  });
  await t.test('the next new process starts normally from the sealed receipt',async()=>{
    const restarted=await runChild('restart');newProcess(restarted,'restart');
    assert.equal(restarted.path,'NORMAL_RECEIPT');assert.equal(restarted.refreshCalls,1);assert.equal(restarted.businessReady,true);
  });
});
