import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, realpath, rename } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { z } from "zod";

import type { WhatsAppChannelConfiguration } from "./config.js";

const AAD_PREFIX = "nexrep-owner-meta-waba-vault-v1";
const SecretSchema = z.string().min(16).max(4096).refine(value => !/[\u0000-\u001f\u007f]/.test(value));
const IdSchema = z.string().regex(/^[0-9]{1,64}$/);
const RecipientWaIdSchema = z.string().regex(/^[1-9][0-9]{4,31}$/);
const VaultInputSchema = z.object({
  connectionId: z.string().uuid(),
  metaAppId: IdSchema,
  businessAccountId: IdSchema,
  wabaId: IdSchema,
  phoneNumberId: IdSchema,
  graphApiVersion: z.string().regex(/^v[0-9]+\.[0-9]+$/),
  webhookPublicUrl: z.string().url().max(2048),
  metaAppSecret: SecretSchema,
  accessToken: SecretSchema,
  webhookVerifyToken: SecretSchema,
  allowedRecipientWaId: RecipientWaIdSchema.nullable().optional(),
}).strict();
const AccessTokenRotationSchema = z.object({ accessToken: SecretSchema }).strict();

export type OwnerChannelVaultInput = z.infer<typeof VaultInputSchema>;
export type OwnerChannelVaultState = "OFF" | "RECEIVE_ONLY" | "CONTROLLED_HUMAN" | "CONTROLLED_AI" | "ALL_AI";

type VaultEnvelope = {
  version: 1;
  credentialId: string;
  /** Public metadata used only to select the authenticated AAD during a
   * student-domain change. It is covered indirectly by GCM authentication:
   * changing it makes decryption fail. Older Owner records omit this field
   * and remain readable only at their original origin. */
  aadOrigin?: string | undefined;
  state: OwnerChannelVaultState;
  ciphertext: string;
  nonce: string;
  authTag: string;
  plaintextSha256: string;
  updatedAt: string;
};

export type OwnerChannelVaultStatus = {
  configured: boolean;
  state: OwnerChannelVaultState;
  connectionId: string | null;
  publicIdentifiers: null | Pick<OwnerChannelVaultInput,
    "metaAppId" | "businessAccountId" | "wabaId" | "phoneNumberId" | "graphApiVersion" | "webhookPublicUrl">;
  secretValuesReturned: false;
  controlledRecipientConfigured: boolean;
  audience: "NONE" | "EXACT" | "ALL";
};

function code(value: string): Error { return new Error(value); }

// Every Vault write (save, token rotation, state change, adopt) for one record file runs under this in-process
// lock, so a read-check-write such as adopt cannot interleave with another write to the same record.
const mutationLocks = new Map<string, Promise<unknown>>();
async function withVaultMutation<T>(recordPath: string, work: () => Promise<T>): Promise<T> {
  const key = resolve(recordPath);
  const previous = mutationLocks.get(key) ?? Promise.resolve();
  const run = previous.then(work, work);
  const settled = run.then(() => undefined, () => undefined);
  mutationLocks.set(key, settled);
  try { return await run; } finally { if (mutationLocks.get(key) === settled) mutationLocks.delete(key); }
}

/** Identifies one exact Vault record version: a write always creates a new credentialId. */
export type OwnerChannelVaultRevision = { credentialId: string; plaintextSha256: string };

async function requirePlainFile(path: string): Promise<void> {
  const status = await lstat(path).catch(() => { throw code("OWNER_CHANNEL_VAULT_FILE_INVALID"); });
  const parent = dirname(path);
  const parentStatus = await lstat(parent).catch(() => { throw code("OWNER_CHANNEL_VAULT_DIRECTORY_INVALID"); });
  if (!parentStatus.isDirectory() || parentStatus.isSymbolicLink() || await realpath(parent) !== parent) {
    throw code("OWNER_CHANNEL_VAULT_DIRECTORY_INVALID");
  }
  if (!status.isFile() || status.isSymbolicLink() || status.nlink !== 1) throw code("OWNER_CHANNEL_VAULT_FILE_INVALID");
}

async function requirePlainParent(path: string): Promise<void> {
  const parent = dirname(path);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  const status = await lstat(parent);
  if (!status.isDirectory() || status.isSymbolicLink() || await realpath(parent) !== parent) {
    throw code("OWNER_CHANNEL_VAULT_DIRECTORY_INVALID");
  }
  await chmod(parent, 0o700);
}

async function readOrCreateKey(path: string, allowCreate: boolean): Promise<Buffer> {
  await requirePlainParent(path);
  try {
    const handle = await open(path, allowCreate ? "wx" : "r", 0o600);
    try {
      if (allowCreate) await handle.writeFile(randomBytes(32));
    } finally { await handle.close(); }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw code("OWNER_CHANNEL_VAULT_KEY_INVALID");
  }
  await requirePlainFile(path);
  await chmod(path, 0o600);
  const key = await readFile(path);
  if (key.length !== 32) throw code("OWNER_CHANNEL_VAULT_KEY_INVALID");
  return key;
}

function validateForOrigin(raw: unknown, publicOrigin: string): OwnerChannelVaultInput {
  const value = VaultInputSchema.parse(raw);
  if (value.webhookPublicUrl !== `${publicOrigin}/webhooks/whatsapp`) {
    throw code("OWNER_CHANNEL_WEBHOOK_URL_MISMATCH");
  }
  return value;
}

function aad(publicOrigin: string, credentialId: string): Buffer {
  return Buffer.from(`${AAD_PREFIX}:${publicOrigin}:${credentialId}`, "utf8");
}

function exactHttpsOrigin(raw: string): string {
  const value = new URL(raw);
  if (value.protocol !== "https:" || value.origin !== raw || value.username || value.password
    || value.pathname !== "/" || value.search || value.hash) {
    throw code("OWNER_CHANNEL_ORIGIN_INVALID");
  }
  return value.origin;
}

export class OwnerChannelVault {
  constructor(readonly keyPath: string, readonly recordPath: string, readonly publicOrigin: string,
    readonly now: () => Date = () => new Date()) {}

  async #envelope(): Promise<VaultEnvelope | null> {
    try { await requirePlainFile(this.recordPath); }
    catch (error) {
      if ((error as Error).message === "OWNER_CHANNEL_VAULT_FILE_INVALID") {
        try { await lstat(this.recordPath); } catch (cause) {
          if ((cause as NodeJS.ErrnoException).code === "ENOENT") return null;
        }
      }
      throw error;
    }
    let value: unknown;
    try { value = JSON.parse(await readFile(this.recordPath, "utf8")); }
    catch { throw code("OWNER_CHANNEL_VAULT_RECORD_INVALID"); }
    const parsed = z.object({
      version: z.literal(1), credentialId: z.string().uuid(), state: z.enum(["OFF", "RECEIVE_ONLY", "CONTROLLED_HUMAN", "CONTROLLED_AI", "ALL_AI"]),
      aadOrigin: z.string().url().optional(),
      ciphertext: z.string().min(1), nonce: z.string().min(1), authTag: z.string().min(1),
      plaintextSha256: z.string().regex(/^[a-f0-9]{64}$/), updatedAt: z.string().datetime(),
    }).strict().safeParse(value);
    if (!parsed.success) throw code("OWNER_CHANNEL_VAULT_RECORD_INVALID");
    return parsed.data;
  }

  async #decrypt(envelope: VaultEnvelope): Promise<OwnerChannelVaultInput> {
    try {
      const origin = exactHttpsOrigin(envelope.aadOrigin ?? this.publicOrigin);
      const decipher = createDecipheriv("aes-256-gcm", await readOrCreateKey(this.keyPath, false), Buffer.from(envelope.nonce, "base64"));
      decipher.setAAD(aad(origin, envelope.credentialId));
      decipher.setAuthTag(Buffer.from(envelope.authTag, "base64"));
      const plaintext = Buffer.concat([
        decipher.update(Buffer.from(envelope.ciphertext, "base64")), decipher.final(),
      ]);
      if (createHash("sha256").update(plaintext).digest("hex") !== envelope.plaintextSha256) throw code("OWNER_CHANNEL_VAULT_INTEGRITY_FAILED");
      return validateForOrigin(JSON.parse(plaintext.toString("utf8")), origin);
    } catch (error) {
      if (error instanceof Error && error.message === "OWNER_CHANNEL_WEBHOOK_URL_MISMATCH") throw error;
      throw code("OWNER_CHANNEL_VAULT_INTEGRITY_FAILED");
    }
  }

  async status(): Promise<OwnerChannelVaultStatus> {
    const envelope = await this.#envelope();
    if (!envelope) return { configured: false, state: "OFF", connectionId: null, publicIdentifiers: null,
      secretValuesReturned: false, controlledRecipientConfigured: false, audience: "NONE" };
    const value = await this.#decrypt(envelope);
    if (["CONTROLLED_HUMAN", "CONTROLLED_AI"].includes(envelope.state) && !value.allowedRecipientWaId) {
      throw code("OWNER_CHANNEL_VAULT_RECORD_INVALID");
    }
    const { metaAppId, businessAccountId, wabaId, phoneNumberId, graphApiVersion, webhookPublicUrl } = value;
    return { configured: true, state: envelope.state, connectionId: value.connectionId,
      publicIdentifiers: { metaAppId, businessAccountId, wabaId, phoneNumberId, graphApiVersion, webhookPublicUrl },
      secretValuesReturned: false, controlledRecipientConfigured: Boolean(value.allowedRecipientWaId),
      audience: envelope.state === "ALL_AI" ? "ALL" : value.allowedRecipientWaId ? "EXACT" : "NONE" };
  }

  /** Validate the authenticated origin without rewriting the existing record.
   * A domain change is deliberately recoverable only through a fresh Owner
   * save in the setup page; the previous ciphertext remains untouched until
   * that explicit action succeeds. */
  async assertCurrentOrigin(): Promise<void> {
    const envelope = await this.#envelope();
    if (!envelope) return;
    await this.#decrypt(envelope);
    const recordedOrigin = exactHttpsOrigin(envelope.aadOrigin ?? this.publicOrigin);
    if (recordedOrigin !== this.publicOrigin) {
      throw code("OWNER_CHANNEL_DOMAIN_CHANGED_RECONFIGURE_REQUIRED");
    }
  }

  /** keepExistingConnectionId: a re-save keeps the Connection ID already in the Vault (read under the same lock),
   * so the database binding it belongs to is never orphaned. */
  async save(raw: unknown, options: { keepExistingConnectionId?: boolean } = {}): Promise<OwnerChannelVaultStatus> {
    return withVaultMutation(this.recordPath, () => this.#save(raw, options));
  }

  async #save(raw: unknown, options: { keepExistingConnectionId?: boolean }): Promise<OwnerChannelVaultStatus> {
    let input = raw;
    if (options.keepExistingConnectionId && raw && typeof raw === "object" && !Array.isArray(raw)) {
      const existing = await this.#envelope();
      if (existing) input = { ...(raw as Record<string, unknown>), connectionId: (await this.#decrypt(existing)).connectionId };
    }
    const value = validateForOrigin(input, this.publicOrigin);
    const key = await readOrCreateKey(this.keyPath, true);
    const credentialId = randomUUID();
    const plaintext = Buffer.from(JSON.stringify({ ...value, allowedRecipientWaId: null }), "utf8");
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(this.publicOrigin, credentialId));
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const envelope: VaultEnvelope = {
      version: 1, credentialId, aadOrigin: this.publicOrigin, state: "OFF", ciphertext: ciphertext.toString("base64"), nonce: nonce.toString("base64"),
      authTag: cipher.getAuthTag().toString("base64"), plaintextSha256: createHash("sha256").update(plaintext).digest("hex"),
      updatedAt: this.now().toISOString(),
    };
    await requirePlainParent(this.recordPath);
    const temporary = `${this.recordPath}.${randomUUID()}.tmp`;
    const handle = await open(temporary, "wx", 0o600);
    try { await handle.writeFile(`${JSON.stringify(envelope)}\n`, "utf8"); await handle.sync(); }
    finally { await handle.close(); }
    await rename(temporary, this.recordPath);
    await chmod(this.recordPath, 0o600);
    return this.status();
  }

  /** Automatic migration is deliberately disabled. A changed domain must be
   * re-entered through the setup page so the Vault and database binding are
   * rebuilt under one explicit Owner action. */
  async migrateOrigin(_nextOriginRaw: string): Promise<never> {
    throw code("OWNER_CHANNEL_AUTOMATIC_DOMAIN_MIGRATION_DISABLED");
  }

  async migrateToCurrentOrigin(): Promise<never> {
    throw code("OWNER_CHANNEL_AUTOMATIC_DOMAIN_MIGRATION_DISABLED");
  }

  async rotateAccessToken(raw: unknown): Promise<OwnerChannelVaultStatus> {
    return withVaultMutation(this.recordPath, () => this.#rotateAccessToken(raw));
  }

  async #rotateAccessToken(raw: unknown): Promise<OwnerChannelVaultStatus> {
    const { accessToken } = AccessTokenRotationSchema.parse(raw);
    const envelope = await this.#envelope();
    if (!envelope) throw code("OWNER_CHANNEL_VAULT_NOT_CONFIGURED");
    if (envelope.state !== "OFF") throw code("OWNER_CHANNEL_TOKEN_ROTATION_REQUIRES_OFF");
    const value = await this.#decrypt(envelope);
    if (value.accessToken === accessToken) throw code("OWNER_CHANNEL_ACCESS_TOKEN_UNCHANGED");
    const key = await readOrCreateKey(this.keyPath, false);
    const credentialId = randomUUID();
    const plaintext = Buffer.from(JSON.stringify({ ...value, accessToken }), "utf8");
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(this.publicOrigin, credentialId));
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const next: VaultEnvelope = { version: 1, credentialId, aadOrigin: this.publicOrigin, state: "OFF", ciphertext: ciphertext.toString("base64"),
      nonce: nonce.toString("base64"), authTag: cipher.getAuthTag().toString("base64"),
      plaintextSha256: createHash("sha256").update(plaintext).digest("hex"), updatedAt: this.now().toISOString() };
    const temporary = `${this.recordPath}.${randomUUID()}.tmp`;
    const handle = await open(temporary, "wx", 0o600);
    try { await handle.writeFile(`${JSON.stringify(next)}\n`, "utf8"); await handle.sync(); }
    finally { await handle.close(); }
    await rename(temporary, this.recordPath);
    await chmod(this.recordPath, 0o600);
    return this.status();
  }

  /** Re-key an OFF record to the Connection ID of an existing, exactly matching database binding (see
   * OwnerChannelBindingService ADOPTED). Only the ID changes; every other value and the OFF state stay.
   * Under the shared write lock the record must still be the exact version the caller verified
   * (credentialId + plaintextSha256 + Connection ID); any write in between refuses the adopt. */
  async adoptConnectionId(expected: OwnerChannelVaultRevision & { connectionId: string }, connectionId: string): Promise<OwnerChannelVaultStatus> {
    return withVaultMutation(this.recordPath, () => this.#adoptConnectionId(expected, connectionId));
  }

  async #adoptConnectionId(expected: OwnerChannelVaultRevision & { connectionId: string }, connectionId: string): Promise<OwnerChannelVaultStatus> {
    const nextId = z.string().uuid().parse(connectionId);
    const envelope = await this.#envelope();
    if (!envelope) throw code("OWNER_CHANNEL_VAULT_NOT_CONFIGURED");
    if (envelope.state !== "OFF") throw code("OWNER_CHANNEL_BINDING_REQUIRES_OFF");
    if (envelope.credentialId !== expected.credentialId || envelope.plaintextSha256 !== expected.plaintextSha256) {
      throw code("OWNER_CHANNEL_VAULT_CHANGED");
    }
    const value = await this.#decrypt(envelope);
    if (value.connectionId !== expected.connectionId) throw code("OWNER_CHANNEL_VAULT_CHANGED");
    const key = await readOrCreateKey(this.keyPath, false);
    const credentialId = randomUUID();
    const plaintext = Buffer.from(JSON.stringify({ ...value, connectionId: nextId }), "utf8");
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(this.publicOrigin, credentialId));
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const next: VaultEnvelope = { version: 1, credentialId, aadOrigin: this.publicOrigin, state: "OFF", ciphertext: ciphertext.toString("base64"),
      nonce: nonce.toString("base64"), authTag: cipher.getAuthTag().toString("base64"),
      plaintextSha256: createHash("sha256").update(plaintext).digest("hex"), updatedAt: this.now().toISOString() };
    const temporary = `${this.recordPath}.${randomUUID()}.tmp`;
    const handle = await open(temporary, "wx", 0o600);
    try { await handle.writeFile(`${JSON.stringify(next)}\n`, "utf8"); await handle.sync(); }
    finally { await handle.close(); }
    await rename(temporary, this.recordPath);
    await chmod(this.recordPath, 0o600);
    return this.status();
  }

  async setState(state: OwnerChannelVaultState, controlledRecipient?: string): Promise<OwnerChannelVaultStatus> {
    return withVaultMutation(this.recordPath, () => this.#setState(state, controlledRecipient));
  }

  async #setState(state: OwnerChannelVaultState, controlledRecipient?: string): Promise<OwnerChannelVaultStatus> {
    const envelope = await this.#envelope();
    if (!envelope) throw code("OWNER_CHANNEL_VAULT_NOT_CONFIGURED");
    const value = await this.#decrypt(envelope);
    const key = await readOrCreateKey(this.keyPath, false);
    const credentialId = randomUUID();
    const allowedRecipientWaId = ["CONTROLLED_HUMAN", "CONTROLLED_AI"].includes(state)
      ? RecipientWaIdSchema.parse(controlledRecipient)
      : null;
    const plaintext = Buffer.from(JSON.stringify({ ...value, allowedRecipientWaId }), "utf8");
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(aad(this.publicOrigin, credentialId));
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    const next: VaultEnvelope = { version: 1, credentialId, aadOrigin: this.publicOrigin, state, ciphertext: ciphertext.toString("base64"),
      nonce: nonce.toString("base64"), authTag: cipher.getAuthTag().toString("base64"),
      plaintextSha256: createHash("sha256").update(plaintext).digest("hex"), updatedAt: this.now().toISOString() };
    const temporary = `${this.recordPath}.${randomUUID()}.tmp`;
    const handle = await open(temporary, "wx", 0o600);
    try { await handle.writeFile(`${JSON.stringify(next)}\n`, "utf8"); await handle.sync(); }
    finally { await handle.close(); }
    await rename(temporary, this.recordPath);
    await chmod(this.recordPath, 0o600);
    return this.status();
  }

  async configuration(): Promise<{ connectionId: string; state: OwnerChannelVaultState;
    allowedRecipientWaId: string | null; config: WhatsAppChannelConfiguration; revision: OwnerChannelVaultRevision }> {
    const envelope = await this.#envelope();
    if (!envelope) throw code("OWNER_CHANNEL_VAULT_NOT_CONFIGURED");
    const value = await this.#decrypt(envelope);
    if (["CONTROLLED_HUMAN", "CONTROLLED_AI"].includes(envelope.state) && !value.allowedRecipientWaId) {
      throw code("OWNER_CHANNEL_VAULT_RECORD_INVALID");
    }
    return { connectionId: value.connectionId, state: envelope.state,
      revision: { credentialId: envelope.credentialId, plaintextSha256: envelope.plaintextSha256 },
      allowedRecipientWaId: value.allowedRecipientWaId ?? null, config: {
      metaAppId: value.metaAppId, businessAccountId: value.businessAccountId, wabaId: value.wabaId,
      phoneNumberId: value.phoneNumberId, webhookPublicUrl: value.webhookPublicUrl,
      graphApiVersion: value.graphApiVersion, metaAppSecret: value.metaAppSecret,
      accessToken: value.accessToken, webhookVerifyToken: value.webhookVerifyToken,
    } };
  }
}
