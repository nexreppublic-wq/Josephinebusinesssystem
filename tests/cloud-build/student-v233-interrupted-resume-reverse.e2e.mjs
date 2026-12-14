// v2.3.3 P2 reverse cases, runnable on their own and deterministic: no Dashboard
// login, no drain, no SIGKILL chain. One in-process install (real License
// controller, real Owner store, real PGlite with all migrations, business-ready
// marker), then the exact control state a shutdown cut off after its fence
// leaves behind (FENCED, no receipt). Every injected state goes through the same
// boot() order as deploy/railway/start.mjs and must fail closed without changing
// one byte of the control tree. Run via student-v233-interrupted-shutdown-resume.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {p2Fixture,markStudentBusinessReady,inspectStudentBusinessReady,prepareVerifiedInterruptedBusinessResume,prepareVerifiedInitialCloudRecovery,clearDeadCloudControlResidue} from './student-v233-p2-fixture.mjs';

const liveProcess=()=>spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
async function deadPid(){const dead=spawn(process.execPath,['-e','0'],{stdio:'ignore'});await new Promise(done=>dead.on('exit',done));return dead.pid;}

test('interrupted-shutdown resume fails closed on every unsafe control state, then resumes the clean one',{timeout:10*60*1000},async t=>{
  const run=await fs.mkdtemp(path.join(os.tmpdir(),'nexrep-p2-reverse-'));const volumeRoot=path.join(run,'data');
  t.after(async()=>{await fs.rm(run,{recursive:true,force:true}).catch(()=>{});});
  const fx=p2Fixture({volumeRoot});
  // Business-ready Volume, then a shutdown that fenced and died before its receipt.
  const installed=await fx.install({configure:false});const installationId=installed.license.assertIdentity().id;
  await markStudentBusinessReady(installed.c,installationId);
  const {j}=await fx.context(installed);await j.session.writers.fence.beginMaintenance();
  // The next start opens the persisted profile and configures the runtime, as a new process would.
  const f=await fx.open();assert.equal(f.license.assertIdentity().id,installationId);
  assert.equal((await fx.fenceState()).state,'FENCED');
  assert.equal((await fs.readdir(fx.fenceDir())).some(name=>name.startsWith('normal-cold-start')),false,'no receipt');
  const digest=await fx.databaseDigest();assert.equal(digest.migrations,34);
  assert.equal(fx.calls.otp,1);assert.equal(fx.calls.activation,1);const refreshAtStart=fx.calls.refresh;

  const {ctx}=await fx.context(f);let storageChecks=0;const verifyStorage=async()=>{storageChecks++;};
  const prepare=(input={},c=ctx)=>prepareVerifiedInterruptedBusinessResume(c,{ownerInstallationId:installationId,businessReady:true,from:'FENCED',verifyStorage,...input});
  const baseline=await fx.controlBytes();
  const unchanged=async label=>{assert.deepEqual(await fx.controlBytes(),baseline,label);assert.equal(storageChecks,0,label);assert.equal(fx.calls.refresh,refreshAtStart,label);};
  const lock=path.join(fx.fenceDir(),'.coordination-lock'),writerLock=path.join(fx.fenceDir(),'writers-v1','.writer-lock');
  const foreign=path.join(fx.fenceDir(),'foreign-maintenance.json');
  const ownedLock=async(dir,pid)=>{await fs.mkdir(dir);await fs.writeFile(path.join(dir,'owner.json'),JSON.stringify({nonce:randomUUID(),pid}));};
  const dead=await deadPid();

  await t.test('identity and binding checks',async()=>{
    await assert.rejects(()=>prepare({businessReady:false}),/CLOUD_INTERRUPTED_RESUME_REQUIRES_BUSINESS_READY/);await unchanged('not-ready');
    await assert.rejects(()=>prepare({ownerInstallationId:randomUUID()}),/CLOUD_INTERRUPTED_RESUME_OWNER_LICENSE_BINDING_MISMATCH/);await unchanged('owner');
    const otherLicense={assertIdentity:()=>({...f.license.assertIdentity(),id:randomUUID()}),assertReady:()=>f.license.assertReady(),refresh:input=>f.license.refresh(input)};
    await assert.rejects(()=>prepare({},{...ctx,license:otherLicense}),/CLOUD_INTERRUPTED_RESUME_OWNER_LICENSE_BINDING_MISMATCH/);
    await assert.rejects(()=>inspectStudentBusinessReady(f.c,randomUUID()),/BUSINESS_READY_MARKER_BINDING_MISMATCH/);await unchanged('license');
    await assert.rejects(()=>prepare({},{...ctx,binding:{...ctx.binding,serviceId:'other-service'}}),/CLOUD_COLD_BINDING_CONFLICT/);
    await assert.rejects(()=>inspectStudentBusinessReady(fx.config('other-service'),installationId),/BUSINESS_READY_MARKER_BINDING_MISMATCH/);await unchanged('binding');
  });
  await t.test('locks, unknown entries and foreign claims on the resume itself',async()=>{
    const holder=liveProcess();
    try{
      await ownedLock(lock,holder.pid);
      await assert.rejects(()=>prepare(),/CLOUD_INTERRUPTED_RESUME_LOCK_PRESENT/);
      assert.ok((await fs.readdir(lock)).includes('owner.json'),'live lock kept');
    }finally{holder.kill('SIGKILL');}
    await fs.rm(lock,{recursive:true});await unchanged('live-lock');
    await ownedLock(lock,dead);
    await assert.rejects(()=>prepare(),/CLOUD_FENCE_LOCK_UNOWNED|CLOUD_INTERRUPTED_RESUME_LOCK_PRESENT/);
    assert.ok((await fs.readdir(lock)).includes('owner.json'),'dead lock kept');await fs.rm(lock,{recursive:true});await unchanged('dead-lock');
    await fs.mkdir(writerLock);
    await assert.rejects(()=>prepare(),/CLOUD_INTERRUPTED_RESUME_LOCK_PRESENT/);await fs.rm(writerLock,{recursive:true});await unchanged('writer-lock');
    await fs.writeFile(foreign,'{}');
    await assert.rejects(()=>prepare(),/CLOUD_INTERRUPTED_RESUME_UNKNOWN_CONTROL_STATE/);await fs.rm(foreign);await unchanged('unknown-file');
    const claim=path.join(fx.fenceDir(),'.normal-cold-owner-v1');await fs.mkdir(claim);
    await fs.writeFile(path.join(claim,'owner.json'),JSON.stringify({nonce:randomUUID(),pid:1,binding:'f'.repeat(64),epoch:1,receiptSha256:'e'.repeat(64)}));
    await assert.rejects(()=>prepare({from:'CLAIMED'}),/CLOUD_INTERRUPTED_RESUME_CLAIM_CONFLICT/);await fs.rm(claim,{recursive:true});await unchanged('foreign-claim');
    await assert.rejects(()=>prepare({from:'RUNNING'}),/CLOUD_INTERRUPTED_RESUME_STATE_INVALID/);await unchanged('from-running');
  });
  await t.test('boot residue clearing never takes a live lock, an unknown entry or another Volume',async()=>{
    const bindingSha256=await fx.volumeBindingSha256();
    const holder=liveProcess();
    try{
      await ownedLock(lock,holder.pid);
      await assert.rejects(()=>clearDeadCloudControlResidue({volumeRoot,bindingSha256}),/CLOUD_INTERRUPTED_RESUME_LOCK_PRESENT/);
      assert.ok((await fs.readdir(lock)).includes('owner.json'),'live lock kept by clearing');
    }finally{holder.kill('SIGKILL');}
    await fs.rm(lock,{recursive:true});
    await fs.mkdir(lock);await fs.writeFile(path.join(lock,'unexpected.txt'),'x');
    await assert.rejects(()=>clearDeadCloudControlResidue({volumeRoot,bindingSha256}),/CLOUD_INTERRUPTED_RESUME_UNKNOWN_CONTROL_STATE/);
    assert.ok((await fs.readdir(lock)).includes('unexpected.txt'));await fs.rm(lock,{recursive:true});
    await assert.rejects(()=>clearDeadCloudControlResidue({volumeRoot,bindingSha256:'f'.repeat(64)}),/CLOUD_COLD_BINDING_CONFLICT/);
    await unchanged('clearing-refusals');
  });
  // Combinations through the start.mjs boot order (ready marker -> residue clearing -> resume):
  // nothing may be partly removed; the whole control tree stays byte-for-byte identical.
  const pendingFile=()=>path.join(fx.fenceDir(),'pending-'+randomUUID()+'.json');
  const combos=[
    ['unknown top-level file + dead lock',async()=>{await fs.writeFile(foreign,'{}');await ownedLock(lock,dead);},/CLOUD_INTERRUPTED_RESUME_UNKNOWN_CONTROL_STATE/],
    ['unknown top-level file + valid pending',async()=>{await fs.writeFile(foreign,'{}');await fs.writeFile(pendingFile(),'{"partial":');},/CLOUD_INTERRUPTED_RESUME_UNKNOWN_CONTROL_STATE/],
    ['dead lock + invalid pending name',async()=>{await ownedLock(lock,dead);await fs.writeFile(path.join(fx.fenceDir(),'pending-not-a-uuid.json'),'{}');},/CLOUD_INTERRUPTED_RESUME_UNKNOWN_CONTROL_STATE/],
    ['dead writer lock + live coordination lock',async holder=>{await fs.mkdir(writerLock);await ownedLock(lock,holder.pid);},/CLOUD_INTERRUPTED_RESUME_LOCK_PRESENT/],
  ];
  for(const [label,inject,code] of combos)await t.test(`combination: ${label}`,async()=>{
    const holder=liveProcess();
    try{
      await inject(holder);const before=await fx.treeHash(fx.fenceDir());
      await assert.rejects(()=>fx.boot(f),code,label);
      assert.equal(await fx.treeHash(fx.fenceDir()),before,`${label}: control tree unchanged`);
    }finally{holder.kill('SIGKILL');}
    // Test cleanup of the injected entries only.
    for(const entry of await fs.readdir(fx.fenceDir()))if(entry==='foreign-maintenance.json'||entry.startsWith('pending-')||entry==='.coordination-lock')await fs.rm(path.join(fx.fenceDir(),entry),{recursive:true});
    await fs.rm(writerLock,{recursive:true,force:true});
    await unchanged(label);
  });
  await t.test('dead residue is cleared; state files untouched',async()=>{
    await ownedLock(lock,dead);await fs.mkdir(writerLock);await fs.writeFile(pendingFile(),'{"partial":');
    assert.equal((await clearDeadCloudControlResidue({volumeRoot,bindingSha256:await fx.volumeBindingSha256()})).length,3);
    await unchanged('dead-residue-cleared');
  });
  await t.test('first-start recovery still refuses a business-ready Volume',async()=>{
    await assert.rejects(()=>prepareVerifiedInitialCloudRecovery(ctx,{ownerInstallationId:installationId,businessReady:true,verifyStorage}),/CLOUD_INITIAL_RECOVERY_AFTER_BUSINESS_READY_FORBIDDEN/);
    await unchanged('initial-path');
  });
  await t.test('with every injected item removed, the same Volume resumes through boot()',async()=>{
    assert.equal((await fx.boot(f)).path,'INTERRUPTED_FENCED');
    const state=await fx.fenceState();assert.equal(state.state,'RUNNING');assert.deepEqual(state.leases,[]);
    assert.deepEqual(await fx.databaseDigest(),digest,'data unchanged by the resume');
    assert.equal(fx.calls.refresh,refreshAtStart+1);assert.equal(fx.calls.otp,1);assert.equal(fx.calls.activation,1);
  });
});
