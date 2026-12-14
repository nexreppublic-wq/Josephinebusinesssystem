import { readFile } from 'node:fs/promises';
import { posix } from 'node:path';

export const nominalFirstInitializationMemoryBytes = 2_000_000_000n;
// Railway's 2 GB service setting was observed as 1,999,998,976 bytes in the
// process cgroup. Accept only a tightly bounded 1 MiB platform-rounding gap;
// this is 0.0525% of the nominal setting and does not admit a 1 GB service.
export const firstInitializationMemoryToleranceBytes = 1_048_576n;
export const minimumFirstInitializationMemoryBytes =
  nominalFirstInitializationMemoryBytes - firstInitializationMemoryToleranceBytes;

function codedError(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

export function requireMinimumFirstInitializationMemory(limit) {
  if (limit !== null && limit < minimumFirstInitializationMemoryBytes) {
    throw codedError('INSUFFICIENT_MEMORY_FOR_FIRST_INIT');
  }
}

function membership(value) {
  if (!value.startsWith('/') || value.includes('\0')) throw codedError('CONTAINER_MEMORY_CGROUP_INVALID');
  const parts = value.split('/').filter(Boolean);
  if (parts.some((part) => part === '.' || part === '..')) throw codedError('CONTAINER_MEMORY_CGROUP_INVALID');
  return parts;
}

/**
 * Resolve only the current process' cgroup. A fixed cgroup-root file can
 * describe a parent or host group on hybrid runtimes, so it is not sufficient
 * evidence of the process' effective memory limit.
 */
export function containerMemoryCandidates(selfCgroup) {
  const candidates = [];
  for (const line of selfCgroup.split(/\r?\n/).filter(Boolean)) {
    const v2 = line.match(/^\d+::(\/.*)$/);
    if (v2) {
      candidates.push({ source: 'CGROUP_V2_SELF', path: posix.join('/sys/fs/cgroup', ...membership(v2[1]), 'memory.max') });
      continue;
    }
    const v1 = line.match(/^\d+:([^:]+):(\/.*)$/);
    if (v1 && v1[1].split(',').includes('memory')) {
      candidates.push({ source: 'CGROUP_V1_SELF', path: posix.join('/sys/fs/cgroup/memory', ...membership(v1[2]), 'memory.limit_in_bytes') });
    }
  }
  return candidates;
}

export async function readContainerMemoryObservation(platform = process.platform, reader = readFile) {
  if (platform !== 'linux') return { limit: null, source: 'NON_LINUX' };
  let selfCgroup;
  try {
    selfCgroup = await reader('/proc/self/cgroup', 'utf8');
  } catch {
    throw codedError('CONTAINER_MEMORY_CGROUP_UNREADABLE');
  }
  const candidates = containerMemoryCandidates(selfCgroup);
  if (!candidates.length) throw codedError('CONTAINER_MEMORY_CGROUP_UNSUPPORTED');
  for (const candidate of candidates) {
    let raw;
    try {
      raw = (await reader(candidate.path, 'utf8')).trim();
    } catch (error) {
      if (error?.code === 'ENOENT') continue;
      throw codedError('CONTAINER_MEMORY_LIMIT_UNREADABLE');
    }
    if (raw === 'max') return { limit: null, source: candidate.source };
    if (!/^\d+$/.test(raw)) throw codedError('CONTAINER_MEMORY_LIMIT_INVALID');
    const value = BigInt(raw);
    return { limit: value > 0n ? value : null, source: candidate.source };
  }
  throw codedError('CONTAINER_MEMORY_LIMIT_UNREADABLE');
}

export async function requireFirstInitializationMemory(options = {}) {
  const observed = await readContainerMemoryObservation(options.platform, options.reader);
  const write = options.write ?? ((line) => process.stderr.write(line));
  write(`STUDENT_CLOUD_MEMORY_GATE SOURCE=${observed.source} LIMIT_BYTES=${observed.limit ?? 'UNBOUNDED'} NOMINAL_BYTES=${nominalFirstInitializationMemoryBytes} TOLERANCE_BYTES=${firstInitializationMemoryToleranceBytes} MINIMUM_ACCEPTED_BYTES=${minimumFirstInitializationMemoryBytes}\n`);
  requireMinimumFirstInitializationMemory(observed.limit);
  return observed;
}
