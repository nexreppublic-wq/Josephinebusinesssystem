// v2.3.3 P2 entry for `npm run test:cloud-build` (plain `node --test`, no tsx).
// The scenarios load the real Dashboard/License TypeScript modules, so each runs
// in full under `--import tsx`; this wrapper fails when that run fails.
//   *-lock-wait.e2e.mjs: lease release / shutdown drain wait budgets, about 30 s.
//   *-resume-reverse.e2e.mjs: fail-closed reverse cases, deterministic, about 1 minute.
//   *-shutdown-resume.e2e.mjs: the SIGKILL chain with real Dashboard logins, several minutes.
//   *-initial-recovery-restart.e2e.mjs: first start interrupted before the Dashboard, new-process recovery.
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here=path.dirname(fileURLToPath(import.meta.url)),root=path.resolve(here,'../..');

function runScenario(file){
  return new Promise((resolve,reject)=>{
    // A nested runner must report as a standalone run, not to this runner.
    const env={...process.env};delete env.NODE_TEST_CONTEXT;
    const child=spawn(process.execPath,['--import','tsx','--test','--test-reporter=spec','--test-concurrency=1',path.join(here,file)],{cwd:root,env,stdio:['ignore','pipe','pipe']});
    let output='';child.stdout.on('data',c=>{output+=c;});child.stderr.on('data',c=>{output+=c;});
    child.on('error',reject);child.on('exit',code=>resolve({code,output}));
  });
}
for(const [name,file,minutes] of [
  ['lease release and shutdown drain wait budgets (F1/F3 under tsx)','student-v233-lock-wait.e2e.mjs',5],
  ['interrupted-shutdown resume fails closed on unsafe control states (reverse cases under tsx)','student-v233-interrupted-resume-reverse.e2e.mjs',10],
  ['business-ready Volume restarts after an interrupted shutdown (SIGKILL chain under tsx)','student-v233-interrupted-shutdown-resume.e2e.mjs',30],
  ['first business start interrupted before the Dashboard recovers in a new process (under tsx)','student-v233-initial-recovery-restart.e2e.mjs',20],
])test(name,{timeout:minutes*60*1000},async()=>{
  const {code,output}=await runScenario(file);
  assert.equal(code,0,output.slice(-6000));
  assert.match(output,/ℹ fail 0\b/);assert.doesNotMatch(output,/ℹ pass 0\b/);
});
