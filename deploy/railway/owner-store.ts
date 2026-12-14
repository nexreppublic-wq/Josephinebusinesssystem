import {createHash, randomBytes, scrypt as derive, timingSafeEqual} from 'node:crypto';
import {open, readFile, lstat, realpath, rename, unlink} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {cloudOwnerScryptV1, loadPreviewOwnerAuthConfig, type PreviewOwnerAuthConfig} from '../../apps/dashboard/preview-owner-auth.js';

const scrypt = (password:string,salt:Buffer,keyLength:number,options:{N:number;r:number;p:number;maxmem:number}) => new Promise<Buffer>((resolve,reject) =>
  derive(password,salt,keyLength,options,(error,key)=>error?reject(error):resolve(key)));
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
function fail(code: string): never { throw new Error(code); }
export function setupEmail(value: unknown): string {
  if (typeof value !== 'string' || value.length > 254 || !/^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?\.[A-Za-z]{2,}$/.test(value.trim())) fail('OWNER_SETUP_EMAIL_REQUIRED');
  return value.trim().toLowerCase();
}
export interface OwnerBinding {projectId: string; environmentId: string; serviceId: string; installationId: string}
export function validateOwnerCredentials(username: unknown, password: unknown, confirmation: unknown) {
  if (typeof username !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(username)) fail('OWNER_USERNAME_INVALID');
  if (typeof password !== 'string' || password.length < 16 || password.length > 128 || password !== confirmation) fail('OWNER_PASSWORD_INVALID');
  return {username, password};
}
/** Settings password change: the claim's 16-128 length plus rules that need the current account. */
export function validateNewOwnerPassword(username: string, current: string, password: unknown, confirmation: unknown): string {
  if (typeof password !== 'string' || password.length < 16 || password.length > 128) fail('OWNER_NEW_PASSWORD_LENGTH_INVALID');
  if (password !== confirmation) fail('OWNER_NEW_PASSWORD_CONFIRMATION_MISMATCH');
  if (password === current) fail('OWNER_NEW_PASSWORD_SAME_AS_CURRENT');
  if (password.toLowerCase().includes(username.toLowerCase())) fail('OWNER_NEW_PASSWORD_CONTAINS_USERNAME');
  if (new Set(password).size < 5) fail('OWNER_NEW_PASSWORD_TOO_SIMPLE');
  return password;
}
async function matchesEncoded(username: string, encoded: string, candidate: string) {
  const config = loadPreviewOwnerAuthConfig({PREVIEW_OWNER_USERNAME: username, PREVIEW_OWNER_PASSWORD_SCRYPT: encoded, PREVIEW_PUBLIC_ORIGIN: 'https://validation.invalid'});
  const key = await scrypt(candidate, config.passwordSalt, config.scrypt.keyLength, {N: config.scrypt.N, r: config.scrypt.r, p: config.scrypt.p, maxmem: config.scrypt.maxmem});
  try { return key.length === config.passwordHash.length && timingSafeEqual(key, config.passwordHash); } finally { key.fill(0); }
}
type OwnerRecord = {format: 1; binding: OwnerBinding; emailSHA256: string; state: 'UNCLAIMED' | 'READY'; username?: string; encoded?: string};
const bindingText = (v: OwnerBinding) => JSON.stringify([v.projectId, v.environmentId, v.serviceId, v.installationId]);
async function safeFile(file: string, maximum = 4096) {
  const s = await lstat(file);
  if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1 || s.size > maximum || process.platform !== 'win32' && (s.mode & 0o077)) fail('OWNER_RECORD_INVALID');
}
async function exists(file: string) { try { await lstat(file); return true; } catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false; throw e; } }
async function syncDirectory(directory: string) { if (process.platform !== 'win32') { const d = await open(directory, 'r'); try { await d.sync(); } finally { await d.close(); } } }

/** Local Cloud authentication only. Never alters the License Authority, its token, or its identity. */
export class CloudOwnerStore {
  private constructor(readonly directory: string, readonly binding: OwnerBinding, readonly emailSHA256: string) {}
  static async open(i: {directory: string; binding: OwnerBinding; expectedEmail: string; create: boolean}) {
    const dir = await lstat(i.directory);
    if (!dir.isDirectory() || dir.isSymbolicLink() || await realpath(i.directory) !== resolve(i.directory) || process.platform !== 'win32' && (dir.mode & 0o077)) fail('OWNER_DIRECTORY_INVALID');
    if (!Object.values(i.binding).every(v => typeof v === 'string' && /^[A-Za-z0-9:_-]{1,254}$/.test(v))) fail('OWNER_BINDING_INVALID');
    const store = new CloudOwnerStore(i.directory, {...i.binding}, digest(setupEmail(i.expectedEmail)));
    if (!await exists(store.file)) {
      if (!i.create) fail('OWNER_RECORD_MISSING_RECOVERY_REQUIRED');
      const h = await open(store.file, 'wx', 0o600);
      try { await h.writeFile(JSON.stringify({format: 1, binding: store.binding, emailSHA256: store.emailSHA256, state: 'UNCLAIMED'})); await h.sync(); }
      finally { await h.close(); }
      await syncDirectory(store.directory);
    }
    await store.record(); return store;
  }
  get file() { return join(this.directory, 'cloud-owner.json'); }
  private get lock() { return join(this.directory, 'cloud-owner-claim.lock'); }
  private get next() { return join(this.directory, 'cloud-owner.next'); }
  private get audit() { return join(this.directory, 'owner-recovery-audit.jsonl'); }
  private async record(): Promise<OwnerRecord> {
    await safeFile(this.file);
    let r: OwnerRecord;
    try { r = JSON.parse(await readFile(this.file, 'utf8')); } catch { return fail('OWNER_RECORD_INVALID'); }
    const keys = Object.keys(r).sort().join();
    if (r.format !== 1 || bindingText(r.binding ?? {} as OwnerBinding) !== bindingText(this.binding) || r.emailSHA256 !== this.emailSHA256) fail('OWNER_RECORD_BINDING_MISMATCH');
    if (r.state === 'UNCLAIMED' ? keys !== 'binding,emailSHA256,format,state' : r.state !== 'READY' || keys !== 'binding,emailSHA256,encoded,format,state,username') fail('OWNER_RECORD_INVALID');
    if (r.state === 'READY') loadPreviewOwnerAuthConfig({PREVIEW_OWNER_USERNAME: r.username, PREVIEW_OWNER_PASSWORD_SCRYPT: r.encoded, PREVIEW_PUBLIC_ORIGIN: 'https://validation.invalid'});
    return r;
  }
  async authConfig(publicOrigin: string): Promise<PreviewOwnerAuthConfig | undefined> {
    if (await this.recoveryRequired()) return undefined;
    const r = await this.record();
    return r.state === 'READY' ? loadPreviewOwnerAuthConfig({PREVIEW_OWNER_USERNAME: r.username, PREVIEW_OWNER_PASSWORD_SCRYPT: r.encoded, PREVIEW_PUBLIC_ORIGIN: publicOrigin}) : undefined;
  }
  async recoveryRequired() { return await exists(this.lock) || await exists(this.next); }
  async stage(): Promise<'NEEDS_OTP' | 'RECOVERY_REQUIRED' | 'READY'> {
    if (await this.recoveryRequired()) return 'RECOVERY_REQUIRED';
    return (await this.record()).state === 'READY' ? 'READY' : 'NEEDS_OTP';
  }
  private async appendRecoveryAudit(state: OwnerRecord['state'], artifacts: string[]) {
    if (await exists(this.audit)) await safeFile(this.audit, 262_144);
    const event = {format: 1, eventId: randomBytes(16).toString('hex'), at: new Date().toISOString(), bindingSHA256: digest(bindingText(this.binding)), beforeState: state, artifacts, action: 'REMOVE_STALE_CLAIM_ARTIFACTS'};
    const h = await open(this.audit, 'a', 0o600); try { await h.writeFile(JSON.stringify(event) + '\n'); await h.sync(); } finally { await h.close(); }
    await syncDirectory(this.directory);
  }
  async recover(assertVerified: () => void) {
    assertVerified(); const artifacts: string[] = [];
    for (const [name, file] of [['lock', this.lock], ['next', this.next]] as const) {
      if (!await exists(file)) continue;
      const s = await lstat(file);
      if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1 || process.platform !== 'win32' && (s.mode & 0o077)) fail('OWNER_RECOVERY_ARTIFACT_INVALID');
      if (Date.now() - s.mtimeMs < 60_000) fail('OWNER_RECOVERY_NOT_STALE');
      artifacts.push(name);
    }
    if (!artifacts.length) fail('OWNER_RECOVERY_NOT_REQUIRED');
    const before = await this.record(); assertVerified(); await this.appendRecoveryAudit(before.state, artifacts);
    if (artifacts.includes('next')) await unlink(this.next);
    if (artifacts.includes('lock')) await unlink(this.lock);
    await syncDirectory(this.directory);
    return {recovered: true, state: before.state};
  }
  async assertUnclaimed() { if ((await this.record()).state !== 'UNCLAIMED') fail('OWNER_ALREADY_CONFIGURED'); }
  async claim(usernameInput: unknown, passwordInput: unknown, confirmation: unknown, assertVerified: () => void) {
    const {username, password} = validateOwnerCredentials(usernameInput, passwordInput, confirmation);
    if (await this.recoveryRequired()) fail('OWNER_CLAIM_INTERRUPTED_RECOVERY_REQUIRED');
    await this.assertUnclaimed(); assertVerified();
    const nonce = randomBytes(32).toString('hex');
    let lock;
    try { lock = await open(this.lock, 'wx', 0o600); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return fail('OWNER_CLAIM_IN_PROGRESS'); return fail('OWNER_CLAIM_STORAGE_FAILED'); }
    let committed = false;
    try {
      await lock.writeFile(JSON.stringify({format: 1, nonce, startedAt: new Date().toISOString(), bindingSHA256: digest(bindingText(this.binding))})); await lock.sync();
      const before = await this.record(); if (before.state !== 'UNCLAIMED') fail('OWNER_ALREADY_CONFIGURED');
      const salt = randomBytes(16).toString('hex');
      const hash = await scrypt(password, Buffer.from(salt, 'hex'), cloudOwnerScryptV1.keyLength, {N: cloudOwnerScryptV1.N, r: cloudOwnerScryptV1.r, p: cloudOwnerScryptV1.p, maxmem: cloudOwnerScryptV1.maxmem}) as Buffer;
      assertVerified();
      const encoded = ['scrypt-v1', cloudOwnerScryptV1.N, cloudOwnerScryptV1.r, cloudOwnerScryptV1.p, cloudOwnerScryptV1.maxmem, cloudOwnerScryptV1.keyLength, salt, hash.toString('hex')].join('$');
      const r: OwnerRecord = {...before, state: 'READY', username, encoded};
      hash.fill(0);
      const h = await open(this.next, 'wx', 0o600);
      try { await h.writeFile(JSON.stringify(r)); await h.sync(); } finally { await h.close(); }
      if (JSON.stringify(await this.record()) !== JSON.stringify(before)) fail('OWNER_RECORD_CHANGED_DURING_CLAIM');
      await rename(this.next, this.file); committed = true;
      await syncDirectory(this.directory);
    } finally {
      await lock.close();
      // A partial .next or crash marker is retained for explicit recovery, never auto-claimed.
      if (!await exists(this.next) && await exists(this.lock)) {
        try { const saved = JSON.parse(await readFile(this.lock, 'utf8')); if (saved.nonce === nonce) await unlink(this.lock); } catch {}
      }
    }
    if (!committed) fail('OWNER_CLAIM_NOT_COMMITTED');
  }
  /** Replaces only `encoded` of a READY record (same keys, binding and username), after checking the current
   * password against the stored record. Same lock, temp file and atomic rename as claim: a crash leaves the
   * lock or temp file for the existing OTP recovery and never a half-written record.
   * The new credential is prepared in memory and passed to `accept` before anything is written; it is returned
   * only after the rename, the directory sync and a re-read of the record all succeed.
   * Errors: once the rename has started, any failure is OWNER_PASSWORD_CHANGE_COMMIT_UNCERTAIN (the record may already
   * hold the new password, so the caller must fail closed). Any other error means the record was not replaced. */
  async changePassword(currentInput: unknown, passwordInput: unknown, confirmation: unknown, publicOrigin: string,
      accept: (next: PreviewOwnerAuthConfig) => void): Promise<PreviewOwnerAuthConfig> {
    if (await this.recoveryRequired()) fail('OWNER_PASSWORD_CHANGE_RECOVERY_REQUIRED');
    const before = await this.record();
    if (before.state !== 'READY' || !before.username || !before.encoded) fail('OWNER_SETUP_REQUIRED');
    if (typeof currentInput !== 'string' || !currentInput || currentInput.length > 256
        || !await matchesEncoded(before.username, before.encoded, currentInput)) fail('OWNER_CURRENT_PASSWORD_INVALID');
    const password = validateNewOwnerPassword(before.username, currentInput, passwordInput, confirmation);
    const nonce = randomBytes(32).toString('hex');
    let lock;
    try { lock = await open(this.lock, 'wx', 0o600); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'EEXIST') return fail('OWNER_PASSWORD_CHANGE_IN_PROGRESS'); return fail('OWNER_PASSWORD_CHANGE_STORAGE_FAILED'); }
    let prepared: PreviewOwnerAuthConfig | undefined, renameStarted = false, committed = false;
    try {
      try {
        await lock.writeFile(JSON.stringify({format: 1, nonce, startedAt: new Date().toISOString(), bindingSHA256: digest(bindingText(this.binding))})); await lock.sync();
        if (JSON.stringify(await this.record()) !== JSON.stringify(before)) fail('OWNER_RECORD_CHANGED_DURING_PASSWORD_CHANGE');
        const salt = randomBytes(16).toString('hex');
        const hash = await scrypt(password, Buffer.from(salt, 'hex'), cloudOwnerScryptV1.keyLength, {N: cloudOwnerScryptV1.N, r: cloudOwnerScryptV1.r, p: cloudOwnerScryptV1.p, maxmem: cloudOwnerScryptV1.maxmem});
        const encoded = ['scrypt-v1', cloudOwnerScryptV1.N, cloudOwnerScryptV1.r, cloudOwnerScryptV1.p, cloudOwnerScryptV1.maxmem, cloudOwnerScryptV1.keyLength, salt, hash.toString('hex')].join('$');
        hash.fill(0);
        prepared = loadPreviewOwnerAuthConfig({PREVIEW_OWNER_USERNAME: before.username, PREVIEW_OWNER_PASSWORD_SCRYPT: encoded, PREVIEW_PUBLIC_ORIGIN: publicOrigin});
        accept(prepared);
        const r: OwnerRecord = {...before, encoded};
        const h = await open(this.next, 'wx', 0o600);
        try { await h.writeFile(JSON.stringify(r)); await h.sync(); } finally { await h.close(); }
        if (JSON.stringify(await this.record()) !== JSON.stringify(before)) fail('OWNER_RECORD_CHANGED_DURING_PASSWORD_CHANGE');
        renameStarted = true;
        await rename(this.next, this.file);
        await this.syncCommittedDirectory();
        if (JSON.stringify(await this.record()) !== JSON.stringify(r)) fail('OWNER_RECORD_CHANGED_DURING_PASSWORD_CHANGE');
        committed = true;
      } finally {
        await lock.close();
        if (!await exists(this.next) && await exists(this.lock)) {
          try { const saved = JSON.parse(await readFile(this.lock, 'utf8')); if (saved.nonce === nonce) await unlink(this.lock); } catch {}
        }
      }
    } catch (error) {
      if (renameStarted) fail('OWNER_PASSWORD_CHANGE_COMMIT_UNCERTAIN');
      throw error;
    }
    if (!committed || !prepared) fail('OWNER_PASSWORD_CHANGE_NOT_COMMITTED');
    return prepared;
  }
  /** The directory sync that makes a password change's rename durable (its own method so a test can make it fail). */
  private async syncCommittedDirectory() { await syncDirectory(this.directory); }
}
