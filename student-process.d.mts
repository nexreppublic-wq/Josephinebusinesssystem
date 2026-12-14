import type { ChildProcess, SpawnOptions, SpawnSyncOptions, SpawnSyncReturns } from "node:child_process";

export interface NpmInvocationOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
}

export interface NpmInvocation {
  command: string;
  args: string[];
  shell: false;
}

export interface RunNpmSyncOptions extends NpmInvocationOptions {
  cwd?: string;
  stdio?: SpawnSyncOptions["stdio"];
  spawnSyncImpl?: typeof import("node:child_process").spawnSync;
}

export interface StartNpmOptions extends NpmInvocationOptions {
  cwd?: string;
  stdio?: SpawnOptions["stdio"];
  spawnImpl?: typeof import("node:child_process").spawn;
}

export interface BrowserInvocationOptions extends NpmInvocationOptions {
  spawnImpl?: typeof import("node:child_process").spawn;
}

export function resolveNpmInvocation(args: string[], options?: NpmInvocationOptions): NpmInvocation;
export function runNpmSync(args: string[], options?: RunNpmSyncOptions): SpawnSyncReturns<Buffer>;
export function startNpm(args: string[], options?: StartNpmOptions): ChildProcess;
export function resolveBrowserInvocation(value: string, options?: NpmInvocationOptions): NpmInvocation;
export function openDefaultBrowser(value: string, options?: BrowserInvocationOptions): Promise<void>;
export function stopChildProcess(child: ChildProcess, options?: BrowserInvocationOptions): void;
