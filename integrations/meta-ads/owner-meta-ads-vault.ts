import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, realpath, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";

import type { MetaCredentialScope, MetaSecretStore } from "./credentials.js";
import { MetaBoundaryError } from "./errors.js";

const AAD_PREFIX = "nexrep-owner-meta-ads-vault-v1";
const IdSchema = z.string().regex(/^[0-9]{1,64}$/);
const SecretSchema = z.string().min(16).max(20_000).refine(value => !/[\u0000-\u001f\u007f]/.test(value));
export const OwnerMetaAdsBindingSchema = z.object({
  workspaceId: z.string().uuid(), companyId: z.string().uuid(), activeVersionId: z.string().uuid(),
}).strict();
export const OwnerMetaAdsInputSchema = z.object({
  metaAdsAppId: IdSchema,
  businessId: IdSchema,
  adAccountId: z.string().regex(/^(?:act_)?[0-9]{1,40}$/).transform(value => value.replace(/^act_/, "")),
  graphApiVersion: z.string().regex(/^v[0-9]+\.[0-9]+$/),
  expectedCurrency: z.string().regex(/^[A-Z]{3}$/),
  expectedTimezone: z.string().min(1).max(100).refine(value => {
    try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
  }),
  metaAdsAppSecret: SecretSchema,
  systemUserAccessToken: SecretSchema,
}).strict();

export type OwnerMetaAdsBinding = z.infer<typeof OwnerMetaAdsBindingSchema>;
export type OwnerMetaAdsInput = z.infer<typeof OwnerMetaAdsInputSchema>;
export type OwnerMetaAdsState = "OFF" | "READ_ONLY";
type VaultPlaintext = OwnerMetaAdsInput & OwnerMetaAdsBinding & { connectionId: string; referenceId: string };
type VaultEnvelope = { version: 1; credentialId: string; credentialRevision?: string | undefined;
  aadOrigin?: string | undefined; state: OwnerMetaAdsState; ciphertext: string; nonce: string;
  authTag: string; plaintextSha256: string; updatedAt: string };

export type OwnerMetaAdsStatus = {
  configured: boolean; state: OwnerMetaAdsState; connectionId: string | null; referenceId: string | null;
  publicIdentifiers: null | Pick<OwnerMetaAdsInput, "metaAdsAppId" | "businessId" | "adAccountId" |
    "graphApiVersion" | "expectedCurrency" | "expectedTimezone">;
  boundWorkspaceId: string | null; boundCompanyId: string | null; activeBrainVerified: boolean;
  secretValuesReturned: false; writeCapability: false;
};

const code = (value: string) => new Error(value);

async function requireParent(path: string) {
  const parent = dirname(path); await mkdir(parent, { recursive: true, mode: 0o700 });
  const status = await lstat(parent);
  if (!status.isDirectory() || status.isSymbolicLink() || await realpath(parent) !== parent) {
    throw code("OWNER_META_ADS_VAULT_DIRECTORY_INVALID");
  }
  await chmod(parent, 0o700);
}

async function requireFile(path: string) {
  const status = await lstat(path).catch(() => { throw code("OWNER_META_ADS_VAULT_FILE_INVALID"); });
  const parent = dirname(path);
  const parentStatus = await lstat(parent).catch(() => { throw code("OWNER_META_ADS_VAULT_DIRECTORY_INVALID"); });
  if (!parentStatus.isDirectory() || parentStatus.isSymbolicLink() || await realpath(parent) !== parent) {
    throw code("OWNER_META_ADS_VAULT_DIRECTORY_INVALID");
  }
  if (!status.isFile() || status.isSymbolicLink() || status.nlink !== 1) {
    throw code("OWNER_META_ADS_VAULT_FILE_INVALID");
  }
}

async function keyAt(path: string, allowCreate: boolean) {
  await requireParent(path);
  try {
    const handle = await open(path, allowCreate ? "wx" : "r", 0o600);
    try { if (allowCreate) await handle.writeFile(randomBytes(32)); } finally { await handle.close(); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw code("OWNER_META_ADS_VAULT_KEY_INVALID");
  }
  await requireFile(path); await chmod(path, 0o600);
  const key = await readFile(path);
  if (key.length !== 32) throw code("OWNER_META_ADS_VAULT_KEY_INVALID");
  return key;
}

function aad(publicOrigin: string, credentialId: string, binding: OwnerMetaAdsBinding) {
  return Buffer.from(`${AAD_PREFIX}:${publicOrigin}:${credentialId}:${binding.workspaceId}:${binding.companyId}`, "utf8");
}

function effectiveCredentialRevision(envelope: VaultEnvelope): string {
  return envelope.credentialRevision ?? createHash("sha256")
    .update(`owner-meta-ads-legacy-credential-v1:${envelope.credentialId}:${envelope.plaintextSha256}`)
    .digest("hex");
}

function newCredentialRevision(): string {
  return createHash("sha256").update(randomBytes(32)).digest("hex");
}

function exactHttpsOrigin(raw: string): string {
  const value = new URL(raw);
  if (value.protocol !== "https:" || value.origin !== raw || value.username || value.password
    || value.pathname !== "/" || value.search || value.hash) throw code("OWNER_META_ADS_ORIGIN_INVALID");
  return value.origin;
}

export class OwnerMetaAdsVault implements MetaSecretStore {
  constructor(readonly keyPath: string, readonly recordPath: string, readonly publicOrigin: string,
    readonly binding: OwnerMetaAdsBinding, readonly now: () => Date = () => new Date()) {
    OwnerMetaAdsBindingSchema.parse(binding);
  }

  async #envelope(): Promise<VaultEnvelope | null> {
    try { await requireFile(this.recordPath); }
    catch (error) {
      if ((error as Error).message === "OWNER_META_ADS_VAULT_FILE_INVALID") {
        try { await lstat(this.recordPath); } catch (cause) {
          if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
        }
      }
      throw error;
    }
    let value: unknown;
    try { value = JSON.parse(await readFile(this.recordPath, "utf8")); }
    catch { throw code("OWNER_META_ADS_VAULT_RECORD_INVALID"); }
    const parsed = z.object({ version: z.literal(1), credentialId: z.string().uuid(),
      credentialRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(), state: z.enum(["OFF", "READ_ONLY"]),
      aadOrigin: z.string().url().optional(),
      ciphertext: z.string().min(1), nonce: z.string().min(1), authTag: z.string().min(1),
      plaintextSha256: z.string().regex(/^[a-f0-9]{64}$/), updatedAt: z.string().datetime() }).strict().safeParse(value);
    if (!parsed.success) throw code("OWNER_META_ADS_VAULT_RECORD_INVALID");
    return parsed.data;
  }

  async #decrypt(envelope: VaultEnvelope): Promise<VaultPlaintext> {
    try {
      const origin = exactHttpsOrigin(envelope.aadOrigin ?? this.publicOrigin);
      const decipher = createDecipheriv("aes-256-gcm", await keyAt(this.keyPath, false), Buffer.from(envelope.nonce, "base64"));
      decipher.setAAD(aad(origin, envelope.credentialId, this.binding));
      decipher.setAuthTag(Buffer.from(envelope.authTag, "base64"));
      const plaintext = Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, "base64")), decipher.final()]);
      if (createHash("sha256").update(plaintext).digest("hex") !== envelope.plaintextSha256) {
        throw code("OWNER_META_ADS_VAULT_INTEGRITY_FAILED");
      }
      const parsed = OwnerMetaAdsInputSchema.extend({
        workspaceId: z.string().uuid(), companyId: z.string().uuid(), activeVersionId: z.string().uuid(),
        connectionId: z.string().uuid(), referenceId: z.string().uuid(),
      }).strict().parse(JSON.parse(plaintext.toString("utf8")));
      if (parsed.workspaceId !== this.binding.workspaceId || parsed.companyId !== this.binding.companyId) {
        throw code("OWNER_META_ADS_BINDING_MISMATCH");
      }
      return parsed;
    } catch (error) {
      if (error instanceof Error && error.message === "OWNER_META_ADS_BINDING_MISMATCH") throw error;
      throw code("OWNER_META_ADS_VAULT_INTEGRITY_FAILED");
    }
  }

  async status(): Promise<OwnerMetaAdsStatus> {
    const envelope = await this.#envelope();
    if (!envelope) return { configured: false, state: "OFF", connectionId: null, referenceId: null,
      publicIdentifiers: null, boundWorkspaceId: null, boundCompanyId: null, activeBrainVerified: false,
      secretValuesReturned: false, writeCapability: false };
    const value = await this.#decrypt(envelope);
    const { metaAdsAppId, businessId, adAccountId, graphApiVersion, expectedCurrency, expectedTimezone } = value;
    return { configured: true, state: envelope.state, connectionId: value.connectionId, referenceId: value.referenceId,
      publicIdentifiers: { metaAdsAppId, businessId, adAccountId, graphApiVersion, expectedCurrency, expectedTimezone },
      boundWorkspaceId: value.workspaceId, boundCompanyId: value.companyId,
      // v2.3.3 (Owner decision 2026-11-07): the READ setup belongs to the Workspace and Company, not to one Brain
      // version, so a new Brain of the same Company keeps it. Another Company cannot decrypt it (the AAD and the
      // check above bind Workspace and Company) and must set it up again.
      activeBrainVerified: value.workspaceId === this.binding.workspaceId && value.companyId === this.binding.companyId,
      secretValuesReturned: false, writeCapability: false };
  }

  /** Authenticate the existing record and reject a changed public origin.
   * No ciphertext is rewritten: the student must explicitly save the setup
   * again after changing the custom domain. */
  async assertCurrentOrigin(): Promise<void> {
    const envelope = await this.#envelope();
    if (!envelope) return;
    await this.#decrypt(envelope);
    const recordedOrigin = exactHttpsOrigin(envelope.aadOrigin ?? this.publicOrigin);
    if (recordedOrigin !== this.publicOrigin) {
      throw code("OWNER_META_ADS_DOMAIN_CHANGED_RECONFIGURE_REQUIRED");
    }
  }

  async save(raw: unknown, scope: { connectionId: string; referenceId: string }) {
    const value = OwnerMetaAdsInputSchema.parse(raw); const connectionId = z.string().uuid().parse(scope.connectionId);
    const referenceId = z.string().uuid().parse(scope.referenceId); const key = await keyAt(this.keyPath, true);
    const credentialId = referenceId;
    const plaintext = Buffer.from(JSON.stringify({ ...value, ...this.binding, connectionId, referenceId }), "utf8");
    const nonce = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(this.publicOrigin, credentialId, this.binding));
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const envelope: VaultEnvelope = { version: 1, credentialId, credentialRevision: newCredentialRevision(),
      aadOrigin: this.publicOrigin, state: "OFF", ciphertext: ciphertext.toString("base64"),
      nonce: nonce.toString("base64"), authTag: cipher.getAuthTag().toString("base64"),
      plaintextSha256: createHash("sha256").update(plaintext).digest("hex"), updatedAt: this.now().toISOString() };
    await requireParent(this.recordPath); const temporary = `${this.recordPath}.${process.pid}.tmp`;
    const handle = await open(temporary, "wx", 0o600);
    try { await handle.writeFile(`${JSON.stringify(envelope)}\n`, "utf8"); await handle.sync(); } finally { await handle.close(); }
    await rename(temporary, this.recordPath); await chmod(this.recordPath, 0o600); return this.status();
  }

  async setState(state: OwnerMetaAdsState) {
    const envelope = await this.#envelope(); if (!envelope) throw code("OWNER_META_ADS_VAULT_NOT_CONFIGURED");
    const value = await this.#decrypt(envelope), key = await keyAt(this.keyPath, false);
    const plaintext = Buffer.from(JSON.stringify(value), "utf8"), nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce); cipher.setAAD(aad(this.publicOrigin, envelope.credentialId, this.binding));
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const next: VaultEnvelope = { ...envelope, credentialRevision: effectiveCredentialRevision(envelope),
      aadOrigin: this.publicOrigin, state, ciphertext: ciphertext.toString("base64"), nonce: nonce.toString("base64"),
      authTag: cipher.getAuthTag().toString("base64"), plaintextSha256: createHash("sha256").update(plaintext).digest("hex"),
      updatedAt: this.now().toISOString() };
    const temporary = `${this.recordPath}.${process.pid}.tmp`; const handle = await open(temporary, "wx", 0o600);
    try { await handle.writeFile(`${JSON.stringify(next)}\n`, "utf8"); await handle.sync(); } finally { await handle.close(); }
    await rename(temporary, this.recordPath); await chmod(this.recordPath, 0o600); return this.status();
  }

  /** Automatic migration is deliberately disabled. A changed domain must be
   * re-entered through the setup page; startup never rewrites ciphertext. */
  async migrateOrigin(_nextOriginRaw: string): Promise<never> {
    throw code("OWNER_META_ADS_AUTOMATIC_DOMAIN_MIGRATION_DISABLED");
  }

  async migrateToCurrentOrigin(): Promise<never> {
    throw code("OWNER_META_ADS_AUTOMATIC_DOMAIN_MIGRATION_DISABLED");
  }

  async readConfiguration() {
    const envelope = await this.#envelope(); if (!envelope) throw code("OWNER_META_ADS_VAULT_NOT_CONFIGURED");
    const value = await this.#decrypt(envelope);
    return { state: envelope.state, connectionId: value.connectionId, referenceId: value.referenceId,
      credentialRevision: effectiveCredentialRevision(envelope),
      adAccountId: value.adAccountId, businessId: value.businessId, graphApiVersion: value.graphApiVersion,
      expectedCurrency: value.expectedCurrency, expectedTimezone: value.expectedTimezone };
  }

  async withToken<T>(scope: MetaCredentialScope, use: (token: string) => Promise<T>): Promise<T> {
    const envelope = await this.#envelope(); if (!envelope || envelope.state !== "READ_ONLY") throw new MetaBoundaryError("NOT_CONNECTED");
    const value = await this.#decrypt(envelope);
    if (scope.workspaceId !== value.workspaceId || scope.connectionId !== value.connectionId || scope.referenceId !== value.referenceId
      || (scope.credentialRevision !== undefined && scope.credentialRevision !== effectiveCredentialRevision(envelope))) {
      throw new MetaBoundaryError("ACCOUNT_INACCESSIBLE");
    }
    return use(value.systemUserAccessToken);
  }
}
