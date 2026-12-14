// v2.3.3 P2 F1/F3: a lease release waits longer for the coordination lock than
// an admission does, and the normal shutdown drain waits 12 s. Nothing else
// changes: the lock stays exclusive, admission still fails after 1 s, a release
// is still bounded, and the time budget fits start.mjs and railway.json.
// Run via student-v233-interrupted-shutdown-resume.test.mjs (adds --import tsx).
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=process.env.NEXREP_CLOUD_CANDIDATE_ROOT??path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
const load=file=>import(pathToFileURL(path.join(root,file)));
const {PersistentCloudMaintenanceFence,CLOUD_COORDINATION_LOCK_WAIT_MS,CLOUD_LEASE_RELEASE_LOCK_WAIT_MS}=await load('core/student-update/persistent-cloud-fence.ts');
const {CloudUpgradeCoordinator,CLOUD_SHUTDOWN_DRAIN_TIMEOUT_MS}=await load('core/student-update/cloud-coordination.ts');
const license={assertReady(){}};
const pause=ms=>new Promise(done=>setTimeout(done,ms));

async function fenceDir(t){
  const run=await fs.mkdtemp(path.join(os.tmpdir(),'nexrep-p2-lock-'));t.after(()=>fs.rm(run,{recursive:true,force:true}).catch(()=>{}));
  const dir=path.join(run,'upgrade-control');return {dir,fence:await PersistentCloudMaintenanceFence.initializeNew(dir,'c'.repeat(64),license)};
}
/** Another live process holds `.coordination-lock` until released. */
async function holdLock(dir){
  const holder=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});
  const lock=path.join(dir,'.coordination-lock');await fs.mkdir(lock);await fs.writeFile(path.join(lock,'owner.json'),JSON.stringify({nonce:randomUUID(),pid:holder.pid}));
  return async()=>{await fs.rm(lock,{recursive:true});holder.kill('SIGKILL');};
}
const leases=async dir=>JSON.parse(await fs.readFile(path.join(dir,'state.json'),'utf8')).leases;

test('time budget: release < shutdown drain; drain leaves room inside start.mjs and railway.json',async()=>{
  assert.equal(CLOUD_COORDINATION_LOCK_WAIT_MS,1000);assert.equal(CLOUD_LEASE_RELEASE_LOCK_WAIT_MS,10_000);assert.equal(CLOUD_SHUTDOWN_DRAIN_TIMEOUT_MS,12_000);
  assert.ok(CLOUD_LEASE_RELEASE_LOCK_WAIT_MS<CLOUD_SHUTDOWN_DRAIN_TIMEOUT_MS);
  const start=await fs.readFile(path.join(root,'deploy/railway/start.mjs'),'utf8');
  const deadline=Number(/CLOUD_SHUTDOWN_DEADLINE'\}\)\);\s*process\.exit\(1\);\s*\},\s*([\d_]+)\)/.exec(start)?.[1].replaceAll('_',''));
  assert.equal(deadline,25_000);
  const railway=JSON.parse(await fs.readFile(path.join(root,'railway.json'),'utf8'));assert.equal(railway.deploy.drainingSeconds,30);
  // At least 10 s of start.mjs's own deadline remain for closing writers and the receipt.
  assert.ok(deadline-CLOUD_SHUTDOWN_DRAIN_TIMEOUT_MS>=10_000);assert.ok(deadline<railway.deploy.drainingSeconds*1000);
  const joint=await fs.readFile(path.join(root,'apps/dashboard/student-cloud-joint-entry.ts'),'utf8');
  assert.match(joint,/waitAllClosed\(ticket\);\s*\},CLOUD_SHUTDOWN_DRAIN_TIMEOUT_MS\)/,'normal shutdown drain uses the 12 s budget');
});

test('F1: a lease release outlasts a busy lock past the old 1 s and removes the lease',{timeout:60_000},async t=>{
  const {dir,fence}=await fenceDir(t);const lease=await fence.acquireLease();assert.equal((await leases(dir)).length,1);
  const release=await holdLock(dir);const started=Date.now();
  const releasing=fence.releaseLease(lease);
  // Admission is unchanged: it still gives up after about 1 s.
  await assert.rejects(()=>fence.acquireLease(),/CLOUD_COORDINATION_BUSY_OR_INTERRUPTED/);
  assert.ok(Date.now()-started<CLOUD_COORDINATION_LOCK_WAIT_MS+2000);
  await pause(2500-(Date.now()-started));await release();
  await releasing;assert.ok(Date.now()-started>=2500);
  assert.deepEqual(await leases(dir),[],'lease removed');
  assert.deepEqual(await fs.readdir(dir),['state.json'],'no lock or pending residue');
});

test('F1: a release is still bounded; past 10 s it fails and keeps the lock untouched',{timeout:60_000},async t=>{
  const {dir,fence}=await fenceDir(t);const lease=await fence.acquireLease();
  const release=await holdLock(dir);const started=Date.now();
  try{
    await assert.rejects(()=>fence.releaseLease(lease),/CLOUD_COORDINATION_BUSY_OR_INTERRUPTED/);
    const waited=Date.now()-started;assert.ok(waited>=CLOUD_LEASE_RELEASE_LOCK_WAIT_MS-50&&waited<CLOUD_LEASE_RELEASE_LOCK_WAIT_MS+3000,String(waited));
    assert.ok((await fs.readdir(path.join(dir,'.coordination-lock'))).includes('owner.json'),'another process lock is never taken');
    assert.equal((await leases(dir)).length,1);
  }finally{await release();}
});

test('F3: the shutdown drain lets a 7 s request finish; the 5 s default still times out',{timeout:60_000},async t=>{
  const {fence}=await fenceDir(t);
  const slowRequest=async coordinator=>coordinator.run(()=>pause(7000));
  const a=new CloudUpgradeCoordinator(license,fence);const inflight=slowRequest(a);await pause(50);
  await a.quiesce(async()=>{},async()=>{},CLOUD_SHUTDOWN_DRAIN_TIMEOUT_MS);await inflight;assert.equal(a.state,'QUIESCED');
  // The quiesced fence stays FENCED; the default-timeout case uses a fresh one.
  const {fence:other}=await fenceDir(t);const b=new CloudUpgradeCoordinator(license,other);const second=slowRequest(b);await pause(50);
  await assert.rejects(()=>b.quiesce(async()=>{},async()=>{}),/CLOUD_DRAIN_TIMEOUT_REQUIRES_RECOVERY/);await second;
});
