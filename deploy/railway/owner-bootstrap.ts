import {CloudLicenseController, LicenseError} from '../../student-license.mjs';
import {createHash} from 'node:crypto';
import {CloudOwnerStore, setupEmail, validateOwnerCredentials} from './owner-store.js';

/** Only this installation's prebound mailbox can obtain a short-lived claim grant.
 * Activation still uses the existing signed License client. No business is enabled here. */
export class CloudOwnerBootstrap {
  readonly #challenges = new Map<string, {id: string; until: number; attempts: number}>();
  readonly #grants = new Map<string, number>();
  #nextSend = 0; #window = 0; #sent = 0;
  constructor(readonly store: CloudOwnerStore, readonly license: CloudLicenseController,
    readonly expectedEmail: string, readonly now: () => number = Date.now) {
    if (createHash('sha256').update(setupEmail(expectedEmail)).digest('hex') !== store.emailSHA256) throw new LicenseError('OWNER_SETUP_MAILBOX_MISMATCH');
  }
  private session(value: string) {
    if (!/^[a-f0-9]{64}$/.test(value)) throw new LicenseError('OWNER_SETUP_SESSION_REQUIRED');
    if (this.license.assertIdentity().id !== this.store.binding.installationId) throw new LicenseError('OWNER_SETUP_IDENTITY_CHANGED');
    const at = this.now();
    for (const [id, v] of this.#challenges) if (v.until <= at) this.#challenges.delete(id);
    for (const [id, until] of this.#grants) if (until <= at) this.#grants.delete(id);
    return value;
  }
  async request(value: string) {
    const session = this.session(value); if(await this.store.stage()==='READY')throw new LicenseError('OWNER_ALREADY_CONFIGURED');
    const at = this.now();
    if (at < this.#nextSend) throw new LicenseError('OWNER_SETUP_COOLDOWN');
    if (at >= this.#window) { this.#window = at + 3_600_000; this.#sent = 0; }
    if (++this.#sent > 5 || this.#challenges.size >= 256) throw new LicenseError('OWNER_SETUP_COOLDOWN');
    this.#nextSend = at + 60_000;
    this.#challenges.delete(session); this.#grants.delete(session);
    // Set the cooldown before the request. An ambiguous delivery is never resent automatically.
    const c = await this.license.requestOtp(setupEmail(this.expectedEmail));
    this.#challenges.set(session, {id: c.challengeId, until: at + c.expiresIn * 1000, attempts: 0});
    return {expiresIn: c.expiresIn};
  }
  async verify(value: string, code: unknown) {
    const session = this.session(value); if(await this.store.stage()==='READY')throw new LicenseError('OWNER_ALREADY_CONFIGURED');
    const c = this.#challenges.get(session);
    if (!c || c.until <= this.now() || typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new LicenseError('OWNER_SETUP_SESSION_REQUIRED');
    try { await this.license.activate(c.id, code); }
    catch (error) {
      if (error instanceof LicenseError && error.code === 'OTP_INVALID_EXPIRED_OR_USED' && c.attempts < 2) {
        c.attempts += 1; this.#challenges.set(session, c);
      } else this.#challenges.delete(session);
      throw error;
    }
    this.#challenges.delete(session);
    this.license.assertReady();
    this.#grants.set(session, this.now() + 300_000);
    return {verified: true, setupExpiresIn: 300};
  }
  async complete(value: string, username: unknown, password: unknown, confirmation: unknown) {
    const session = this.session(value);
    const until = this.#grants.get(session);
    if (!until || until <= this.now()) throw new LicenseError('OWNER_SETUP_GRANT_REQUIRED');
    validateOwnerCredentials(username, password, confirmation);
    await this.store.claim(username, password, confirmation, () => {
      if (until <= this.now()) throw new LicenseError('OWNER_SETUP_GRANT_REQUIRED');
      this.license.assertReady(); this.session(session);
    });
    this.#grants.delete(session);
    this.#challenges.clear(); this.#grants.clear();
    return {configured: true};
  }
  async status(value: string) {
    const session = this.session(value); const storeStage = await this.store.stage();
    if (storeStage === 'READY') return {stage: 'READY'} as const;
    if (storeStage === 'RECOVERY_REQUIRED') return {stage: this.#grants.has(session) ? 'RECOVERY_VERIFIED' : 'RECOVERY_REQUIRED'} as const;
    if (this.#grants.has(session)) return {stage: 'VERIFIED'} as const;
    if (this.#challenges.has(session)) return {stage: 'OTP_PENDING'} as const;
    return {stage: 'NEEDS_OTP'} as const;
  }
  async recover(value: string, confirmation: unknown) {
    const session = this.session(value); const until = this.#grants.get(session);
    if (!until || until <= this.now() || confirmation !== 'RECOVER_INTERRUPTED_OWNER_SETUP') throw new LicenseError('OWNER_RECOVERY_GRANT_REQUIRED');
    const result = await this.store.recover(() => { if (until <= this.now()) throw new LicenseError('OWNER_SETUP_GRANT_REQUIRED'); this.license.assertReady(); this.session(session); });
    if (result.state === 'READY') this.#grants.delete(session);
    return {recovered: true, stage: result.state === 'READY' ? 'READY' : 'VERIFIED'};
  }
  close() { this.#challenges.clear(); this.#grants.clear(); }
}
