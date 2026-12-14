import test from 'node:test';
import assert from 'node:assert/strict';
import {
  containerMemoryCandidates,
  firstInitializationMemoryToleranceBytes,
  minimumFirstInitializationMemoryBytes,
  nominalFirstInitializationMemoryBytes,
  readContainerMemoryObservation,
  requireFirstInitializationMemory,
  requireMinimumFirstInitializationMemory,
} from '../../deploy/railway/memory-gate.mjs';

test('fresh Cloud initialization keeps a tightly bounded tolerance around the nominal 2 GB setting',()=>{
  assert.equal(nominalFirstInitializationMemoryBytes,2_000_000_000n);
  assert.equal(firstInitializationMemoryToleranceBytes,1_048_576n);
  assert.equal(minimumFirstInitializationMemoryBytes,1_998_951_424n);
  assert.throws(()=>requireMinimumFirstInitializationMemory(500_000_000n),/INSUFFICIENT_MEMORY_FOR_FIRST_INIT/);
  assert.throws(()=>requireMinimumFirstInitializationMemory(1_000_000_000n),/INSUFFICIENT_MEMORY_FOR_FIRST_INIT/);
  assert.throws(()=>requireMinimumFirstInitializationMemory(1_998_951_423n),/INSUFFICIENT_MEMORY_FOR_FIRST_INIT/);
});

test('fresh Cloud initialization accepts Railway 2 GB rounding, exact 2 GB or an unbounded container',()=>{
  assert.doesNotThrow(()=>requireMinimumFirstInitializationMemory(1_999_998_976n));
  assert.doesNotThrow(()=>requireMinimumFirstInitializationMemory(2_000_000_000n));
  assert.doesNotThrow(()=>requireMinimumFirstInitializationMemory(null));
});

test('memory gate resolves the current process cgroup instead of an unrelated root',()=>{
  assert.deepEqual(containerMemoryCandidates('0::/tenant/student-service\n'),[
    {source:'CGROUP_V2_SELF',path:'/sys/fs/cgroup/tenant/student-service/memory.max'},
  ]);
  assert.deepEqual(containerMemoryCandidates('5:cpu:/docker/example\n6:memory:/docker/example\n'),[
    {source:'CGROUP_V1_SELF',path:'/sys/fs/cgroup/memory/docker/example/memory.limit_in_bytes'},
  ]);
  assert.throws(()=>containerMemoryCandidates('0::/tenant/../other\n'),/CONTAINER_MEMORY_CGROUP_INVALID/);
});

test('memory observation reads and reports the current process cgroup limit',async()=>{
  const files=new Map([
    ['/proc/self/cgroup','0::/tenant/student-service\n'],
    ['/sys/fs/cgroup/tenant/student-service/memory.max','2147483648\n'],
  ]);
  const reader=async(path)=>{
    if(!files.has(path)){const error=new Error('missing');error.code='ENOENT';throw error;}
    return files.get(path);
  };
  assert.deepEqual(await readContainerMemoryObservation('linux',reader),{limit:2147483648n,source:'CGROUP_V2_SELF'});
  const lines=[];
  await requireFirstInitializationMemory({platform:'linux',reader,write:(line)=>lines.push(line)});
  assert.deepEqual(lines,[
    'STUDENT_CLOUD_MEMORY_GATE SOURCE=CGROUP_V2_SELF LIMIT_BYTES=2147483648 NOMINAL_BYTES=2000000000 TOLERANCE_BYTES=1048576 MINIMUM_ACCEPTED_BYTES=1998951424\n',
  ]);
});
