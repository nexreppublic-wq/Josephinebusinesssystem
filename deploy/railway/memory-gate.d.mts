export type ContainerMemorySource = 'CGROUP_V2_SELF' | 'CGROUP_V1_SELF' | 'NON_LINUX';
export type ContainerMemoryObservation = { limit: bigint | null; source: ContainerMemorySource };
export const nominalFirstInitializationMemoryBytes: bigint;
export const firstInitializationMemoryToleranceBytes: bigint;
export const minimumFirstInitializationMemoryBytes: bigint;
export function requireMinimumFirstInitializationMemory(limit: bigint | null): void;
export function containerMemoryCandidates(selfCgroup: string): Array<{ source: Exclude<ContainerMemorySource, 'NON_LINUX'>; path: string }>;
export function readContainerMemoryObservation(
  platform?: NodeJS.Platform,
  reader?: (path: string, encoding: 'utf8') => Promise<string>,
): Promise<ContainerMemoryObservation>;
export function requireFirstInitializationMemory(options?: {
  platform?: NodeJS.Platform;
  reader?: (path: string, encoding: 'utf8') => Promise<string>;
  write?: (line: string) => unknown;
}): Promise<ContainerMemoryObservation>;
