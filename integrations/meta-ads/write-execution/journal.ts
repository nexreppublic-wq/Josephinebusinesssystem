import { mkdir, open, readFile, readdir, stat, unlink } from "node:fs/promises";
import path from "node:path";

import { assertCredentialFree, canonicalJson, sha256, type JsonObject } from "./contracts.js";

export type MetaExecutionJournalState = "PENDING" | "VERIFIED" | "UNVERIFIED" | "UNCERTAIN" | "FAILED";

export interface MetaExecutionJournalIdentity {
  taskId: string;
  action: string;
  objectType: string;
  accountId: string;
  configurationDigestSha256: string;
  authorizationId: string;
  authorizationDigestSha256: string;
  idempotencyKeyHashSha256: string;
}

export type MetaExecutionJournalEvidence = JsonObject;

export interface MetaExecutionJournalRecord {
  sequence: number;
  identityHashSha256: string;
  previousHashSha256: string | null;
  state: MetaExecutionJournalState;
  timestamp: string;
  evidence: MetaExecutionJournalEvidence;
  recordHashSha256: string;
}

export interface MetaExecutionJournalSnapshot {
  identity: MetaExecutionJournalIdentity;
  state: MetaExecutionJournalState;
  records: MetaExecutionJournalRecord[];
}

export class MetaExecutionJournalError extends Error {
  constructor(readonly code: string) {
    super("Meta execution journal rejected the operation.");
    this.name = "MetaExecutionJournalError";
  }
}

function fail(code: string): never {
  throw new MetaExecutionJournalError(code);
}

function identityKey(identity: MetaExecutionJournalIdentity): string {
  return identity.idempotencyKeyHashSha256;
}

function validateIdentity(identity: MetaExecutionJournalIdentity): void {
  assertCredentialFree(identity);
  if (!/^[a-f0-9]{64}$/.test(identity.idempotencyKeyHashSha256)
    || !/^[a-f0-9]{64}$/.test(identity.configurationDigestSha256)
    || !/^[a-f0-9]{64}$/.test(identity.authorizationDigestSha256)) fail("JOURNAL_IDENTITY_INVALID");
}

async function immutableWrite(file: string, value: unknown): Promise<void> {
  const handle = await open(file, "wx");
  try {
    await handle.writeFile(canonicalJson(value));
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export class FileMetaExecutionJournal {
  constructor(readonly root: string) {
    if (!path.isAbsolute(root)) fail("ABSOLUTE_JOURNAL_ROOT_REQUIRED");
  }

  private directory(identity: MetaExecutionJournalIdentity): string {
    validateIdentity(identity);
    return path.join(this.root, identityKey(identity));
  }

  async claim(identity: MetaExecutionJournalIdentity, timestamp: string): Promise<MetaExecutionJournalSnapshot> {
    validateIdentity(identity);
    assertCredentialFree(identity);
    await mkdir(this.root, { recursive: true });
    const directory = this.directory(identity);
    try {
      await stat(directory);
      fail("IDEMPOTENCY_ALREADY_CLAIMED");
    } catch (error) {
      if (error instanceof MetaExecutionJournalError) throw error;
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const authorizationDirectory = path.join(this.root, ".authorization-claims");
    await mkdir(authorizationDirectory, { recursive: true });
    try {
      await immutableWrite(path.join(authorizationDirectory, `${sha256(identity.authorizationId)}.json`), {
        authorizationId: identity.authorizationId,
        authorizationDigestSha256: identity.authorizationDigestSha256,
        identityHashSha256: sha256(identity),
        claimedAt: timestamp,
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") fail("AUTHORIZATION_ALREADY_CLAIMED");
      throw error;
    }
    try {
      await mkdir(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") fail("IDEMPOTENCY_ALREADY_CLAIMED");
      throw error;
    }
    await immutableWrite(path.join(directory, "identity.json"), identity);
    const body = {
      sequence: 0,
      identityHashSha256: sha256(identity),
      previousHashSha256: null,
      state: "PENDING" as const,
      timestamp,
      evidence: {} as MetaExecutionJournalEvidence,
    };
    await immutableWrite(path.join(directory, "00000000.json"), { ...body, recordHashSha256: sha256(body) });
    return this.inspect(identity);
  }

  async inspect(identity: MetaExecutionJournalIdentity): Promise<MetaExecutionJournalSnapshot> {
    const directory = this.directory(identity);
    let files: string[];
    try {
      files = await readdir(directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") fail("JOURNAL_NOT_CLAIMED");
      throw error;
    }
    if (files.includes("append.lock")) fail("JOURNAL_RECOVERY_REQUIRED");
    const saved = JSON.parse(await readFile(path.join(directory, "identity.json"), "utf8")) as MetaExecutionJournalIdentity;
    validateIdentity(saved);
    if (canonicalJson(saved) !== canonicalJson(identity)) fail("JOURNAL_BINDING_MISMATCH");
    const entries = files.filter((file) => /^\d{8}\.json$/.test(file)).sort();
    if (!entries.length || files.some((file) => file !== "identity.json" && !entries.includes(file))) fail("JOURNAL_CORRUPT");
    const records: MetaExecutionJournalRecord[] = [];
    let previousHash: string | null = null;
    let state: MetaExecutionJournalState | null = null;
    for (const [sequence, file] of entries.entries()) {
      if (file !== `${String(sequence).padStart(8, "0")}.json`) fail("JOURNAL_CORRUPT");
      const record = JSON.parse(await readFile(path.join(directory, file), "utf8")) as MetaExecutionJournalRecord;
      assertCredentialFree(record);
      const { recordHashSha256, ...body } = record;
      if (record.sequence !== sequence || record.identityHashSha256 !== sha256(saved) || record.previousHashSha256 !== previousHash || record.recordHashSha256 !== sha256(body)) fail("JOURNAL_CORRUPT");
      if (sequence === 0) {
        if (record.state !== "PENDING") fail("JOURNAL_TRANSITION_INVALID");
      } else if (state !== "PENDING" || record.state === "PENDING") fail("JOURNAL_TRANSITION_INVALID");
      if (!Number.isFinite(Date.parse(record.timestamp))) fail("JOURNAL_CORRUPT");
      previousHash = record.recordHashSha256;
      state = record.state;
      records.push(record);
    }
    return { identity: saved, state: state ?? "PENDING", records };
  }

  async complete(identity: MetaExecutionJournalIdentity, state: Exclude<MetaExecutionJournalState, "PENDING">, evidence: MetaExecutionJournalEvidence, timestamp: string): Promise<MetaExecutionJournalSnapshot> {
    assertCredentialFree(evidence);
    const current = await this.inspect(identity);
    if (current.state !== "PENDING") fail("JOURNAL_TERMINAL");
    const directory = this.directory(identity);
    const lockPath = path.join(directory, "append.lock");
    let lock;
    try {
      lock = await open(lockPath, "wx");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") fail("JOURNAL_RECOVERY_REQUIRED");
      throw error;
    }
    try {
      const body = {
        sequence: current.records.length,
        identityHashSha256: sha256(identity),
        previousHashSha256: current.records.at(-1)?.recordHashSha256 ?? null,
        state,
        timestamp,
        evidence,
      };
      await immutableWrite(path.join(directory, `${String(body.sequence).padStart(8, "0")}.json`), { ...body, recordHashSha256: sha256(body) });
    } finally {
      await lock.close();
      await unlink(lockPath);
    }
    return this.inspect(identity);
  }
}
