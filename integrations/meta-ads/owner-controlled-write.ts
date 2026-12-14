import { createHash, randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, readdir, realpath, rename } from "node:fs/promises";
import { dirname, join } from "node:path";

import type { ApplicationDatabase } from "../../database/database.js";
import type { MetaCredentialScope, MetaSecretStore } from "./credentials.js";
import { createLiveAdExecutor } from "./write-execution/ad-execution.js";
import { createLiveAdSetExecutor } from "./write-execution/adset-execution.js";
import { createLiveCampaignExecutor } from "./write-execution/campaign-execution.js";
import {
  assertCredentialFree,
  assertMetaExecutionRequest,
  canonicalJson,
  type MetaExecutionRequest,
  type MetaWriteConnectionBinding,
} from "./write-execution/contracts.js";
import { MetaWriteTransportError, type MetaExecutionReceipt } from "./write-execution/executor.js";
import { FileMetaExecutionJournal } from "./write-execution/journal.js";

const DEFAULT_DAILY_BUDGET_MINOR_UNITS = 1_000; // MYR 10.00
const DEFAULT_DAILY_WRITE_LIMIT = 3; // campaign + ad set + ad
const CONTROL_FILE = "control.json";
const PERMISSION_MAX_AGE_MS = 24 * 60 * 60_000;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;

type ControlMode = "OFF" | "CONTROLLED_WRITE";
type ControlState = {
  version: 1;
  mode: ControlMode;
  emergencyOff: boolean;
  currency: "MYR";
  maximumDailyMinorUnits: number;
  maximumWritesPerDay: number;
  permissionVerifiedAt: string | null;
  permissionEvidenceSha256: string | null;
  permissionCredentialRevision: string | null;
  updatedAt: string;
};

type ProposalRecord = {
  version: 1;
  proposalId: string;
  requestSha256: string;
  request: MetaExecutionRequest;
  immutableSummary?: Record<string, unknown>;
  stagedAt: string;
};

type ApprovalClaim = {
  version: 1;
  proposalId: string;
  requestSha256: string;
  approvedBy: string;
  approvedAt: string;
  day: string;
  dailySequence: number;
  controlSha256: string;
};

type PermissionResponse = { data?: Array<{ permission?: unknown; status?: unknown }> };

/** Minimal Student/Owner secret boundary. Credentials remain in the
 * installation-owned Vault adapter and are never copied into this engine. */
export interface MetaAdsControlledWriteVault {
  readonly binding: { workspaceId: string; companyId: string; activeVersionId: string };
  status(): Promise<{ configured: boolean; state: "OFF" | "READ_ONLY"; activeBrainVerified: boolean }>;
  readConfiguration(): Promise<{ state: "OFF" | "READ_ONLY"; connectionId: string; referenceId: string;
    credentialRevision: string;
    adAccountId: string; businessId: string; graphApiVersion: string; expectedCurrency?: string }>;
  withToken<T>(scope: MetaCredentialScope, use: (token: string) => Promise<T>): Promise<T>;
}

export type ControlledWriteStatus = {
  mode: ControlMode;
  emergencyOff: boolean;
  writeCapability: boolean;
  currency: "MYR";
  maximumDailyMinorUnits: number;
  maximumDailyMyr: string;
  maximumWritesPerDay: number;
  writesClaimedToday: number;
  permissionVerifiedAt: string | null;
  pendingProposalCount: number;
  secretValuesReturned: false;
};

export type ControlledWriteProposalView = {
  proposalId: string;
  action: "CAMPAIGN_CREATE" | "ADSET_CREATE" | "AD_CREATE";
  taskId: string;
  stagedAt: string;
  budgetMinorUnits: number | null;
  state: "PENDING" | "CLAIMED" | "COMPLETED";
  approvalAvailable: boolean;
  approvalBlockCode: string | null;
  immutableSummary: Record<string, unknown>;
  // FIX7: what actually happened once result.json exists (COMPLETED alone never means success).
  outcome: ControlledWriteOutcomeView | null;
};

export type ControlledWriteOutcomeView = {
  state: string;
  requestOutcome: string | null;
  readBackResult: string | null;
  errorCategory: string | null;
  failureCode: string | null;
  metaObjectId: string | null;
  platformError: MetaExecutionReceipt["platformError"] | null;
};

/** FIX7: the receipt state that the approval result and the queue must show. */
/** Meta answered the POST with a non-2xx status; every other FAILED receipt was stopped locally before any request left. */
export function controlledWriteRejectedByMeta(receipt: { executionState?: unknown; errorCategory?: unknown }): boolean {
  return receipt.executionState === "FAILED" && receipt.errorCategory === "PLATFORM_WRITE_REJECTED";
}

export function controlledWriteResultCode(receipt: Pick<MetaExecutionReceipt, "executionState"> & { errorCategory?: string | null }): string {
  switch (receipt.executionState) {
    case "VERIFIED": return "OWNER_META_WRITE_EXECUTED_ONCE_VERIFIED";
    case "FAILED": return controlledWriteRejectedByMeta(receipt)
      ? "OWNER_META_WRITE_FAILED_REJECTED_BY_META" : "OWNER_META_WRITE_FAILED_LOCAL_CHECK_NOT_SENT";
    case "UNCERTAIN": return "OWNER_META_WRITE_UNCERTAIN_CHECK_ADS_MANAGER";
    case "UNVERIFIED": return "OWNER_META_WRITE_UNVERIFIED_CHECK_ADS_MANAGER";
    default: return "OWNER_META_WRITE_RESULT_UNKNOWN_CHECK_ADS_MANAGER";
  }
}

function outcomeView(result: { state?: unknown; failureCode?: unknown; receipt?: MetaExecutionReceipt }): ControlledWriteOutcomeView {
  const text = (value: unknown) => typeof value === "string" && /^[A-Za-z0-9_:-]{1,120}$/.test(value) ? value : null;
  const receipt = result.receipt;
  return { state: text(result.state) ?? "UNKNOWN", requestOutcome: text(receipt?.requestOutcome),
    readBackResult: text(receipt?.readBackResult), errorCategory: text(receipt?.errorCategory),
    failureCode: text(result.failureCode), metaObjectId: text(receipt?.metaObjectId),
    platformError: receipt?.platformError ? structuredClone(receipt.platformError) : null };
}

export type ControlledWriteVerifiedLineage = {
  campaignId: string | null;
  adSetId: string | null;
  adId: string | null;
};

/** Database execution anchor of one verified U4b write (the only trust root of the U4b parent chain). */
export type ControlledWriteExecutionAnchor = { proposalId: string; requestSha256: string; idempotencyKey: string; metaObjectId: string };
export type ControlledWriteExecutionAnchors = Partial<Record<"CAMPAIGN_CREATE" | "ADSET_CREATE" | "AD_CREATE", ControlledWriteExecutionAnchor>>;

export class OwnerMetaAdsControlledWriteError extends Error {
  constructor(readonly code: string) {
    super("Owner Meta Ads controlled write rejected the operation.");
    this.name = "OwnerMetaAdsControlledWriteError";
  }
}

function fail(code: string): never { throw new OwnerMetaAdsControlledWriteError(code); }
export function isU4bExecutionRequest(request: MetaExecutionRequest): boolean {
  return /^[a-f0-9]{64}:(?:CAMPAIGN_CREATE|ADSET_CREATE|AD_CREATE)$/.test(
    request.executionAuthorization.idempotencyKey,
  );
}
function sha(value: unknown): string { return createHash("sha256").update(canonicalJson(value)).digest("hex"); }
function isVerifiedReceipt(receipt: MetaExecutionReceipt | undefined, request: MetaExecutionRequest): receipt is MetaExecutionReceipt {
  return Boolean(receipt) && receipt!.executionState === "VERIFIED" && receipt!.requestOutcome === "ACCEPTED"
    && receipt!.readBackResult === "VERIFIED" && receipt!.taskId === request.taskId && receipt!.action === request.action
    && receipt!.configurationDigestSha256 === request.configurationDigestSha256
    && receipt!.metaObjectId !== null && /^\d{1,40}$/.test(receipt!.metaObjectId);
}

/**
 * Immutable per-instance write policy. Every construction site must choose explicitly; there is no
 * permissive default. Student Meta Write always uses U4B_ONLY; LEGACY_ALLOWED exists only for the
 * Owner-compatibility tests of the shared engine.
 */
export const OWNER_META_ADS_WRITE_POLICIES = ["U4B_ONLY", "LEGACY_ALLOWED"] as const;
export type OwnerMetaAdsWritePolicy = typeof OWNER_META_ADS_WRITE_POLICIES[number];
function deterministicProposalId(request: MetaExecutionRequest): string {
  const value = sha({ idempotencyKey: request.executionAuthorization.idempotencyKey, action: request.action,
    taskId: request.taskId, configurationDigestSha256: request.configurationDigestSha256 });
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-4${value.slice(13, 16)}-8${value.slice(17, 20)}-${value.slice(20, 32)}`;
}
function day(now: Date): string { return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur" }).format(now); }

async function requireDirectory(path: string) {
  await mkdir(path, { recursive: true, mode: 0o700 });
  const value = await lstat(path);
  if (!value.isDirectory() || value.isSymbolicLink() || await realpath(path) !== path) fail("OWNER_META_WRITE_DIRECTORY_INVALID");
  await chmod(path, 0o700);
}

async function atomicJson(path: string, value: unknown) {
  assertCredentialFree(value);
  await requireDirectory(dirname(path));
  const temporary = `${path}.${randomUUID()}.tmp`;
  const handle = await open(temporary, "wx", 0o600);
  try { await handle.writeFile(`${canonicalJson(value)}\n`, "utf8"); await handle.sync(); }
  finally { await handle.close(); }
  await rename(temporary, path); await chmod(path, 0o600);
}

async function immutableJson(path: string, value: unknown) {
  assertCredentialFree(value);
  await requireDirectory(dirname(path));
  let handle;
  try { handle = await open(path, "wx", 0o600); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") fail("OWNER_META_WRITE_ALREADY_CLAIMED");
    throw error;
  }
  try { await handle.writeFile(`${canonicalJson(value)}\n`, "utf8"); await handle.sync(); }
  finally { await handle.close(); }
}

async function json<T>(path: string): Promise<T> {
  const state = await lstat(path).catch(() => { fail("OWNER_META_WRITE_RECORD_MISSING"); });
  if (!state.isFile() || state.isSymbolicLink() || state.nlink !== 1) fail("OWNER_META_WRITE_RECORD_INVALID");
  try { return JSON.parse(await readFile(path, "utf8")) as T; }
  catch { fail("OWNER_META_WRITE_RECORD_INVALID"); }
}

function defaultControl(now: Date): ControlState {
  return { version: 1, mode: "OFF", emergencyOff: true, currency: "MYR",
    maximumDailyMinorUnits: DEFAULT_DAILY_BUDGET_MINOR_UNITS, maximumWritesPerDay: DEFAULT_DAILY_WRITE_LIMIT,
    permissionVerifiedAt: null, permissionEvidenceSha256: null, permissionCredentialRevision: null,
    updatedAt: now.toISOString() };
}

function validateControl(value: ControlState): ControlState {
  const normalized = { ...value, permissionCredentialRevision: value.permissionCredentialRevision ?? null };
  if (normalized.version !== 1 || !["OFF", "CONTROLLED_WRITE"].includes(normalized.mode)
    || normalized.currency !== "MYR" || typeof normalized.emergencyOff !== "boolean"
    || !Number.isSafeInteger(normalized.maximumDailyMinorUnits) || normalized.maximumDailyMinorUnits < 100 || normalized.maximumDailyMinorUnits > 1_000_000
    || !Number.isSafeInteger(normalized.maximumWritesPerDay) || normalized.maximumWritesPerDay < 1 || normalized.maximumWritesPerDay > 100
    || (normalized.permissionVerifiedAt !== null && !Number.isFinite(Date.parse(normalized.permissionVerifiedAt)))
    || (normalized.permissionEvidenceSha256 !== null && !/^[a-f0-9]{64}$/.test(normalized.permissionEvidenceSha256))
    || (normalized.permissionCredentialRevision !== null && !/^[a-f0-9]{64}$/.test(normalized.permissionCredentialRevision))
    || !Number.isFinite(Date.parse(normalized.updatedAt))) fail("OWNER_META_WRITE_CONTROL_INVALID");
  return normalized;
}

function budgetMinorUnits(request: MetaExecutionRequest): number | null {
  if (request.action !== "ADSET_CREATE" && request.action !== "CAMPAIGN_CREATE") return null;
  const raw = request.payload.daily_budget;
  const value = typeof raw === "number" ? raw : typeof raw === "string" && /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  return Number.isSafeInteger(value) ? value : null;
}

function assertControlledRequest(request: MetaExecutionRequest, control: ControlState, now: Date) {
  if (request.action === "PUBLISH_ACTIVATE") fail("OWNER_META_WRITE_PUBLISH_ACTIVATE_PROHIBITED");
  if (!["CAMPAIGN_CREATE", "ADSET_CREATE", "AD_CREATE"].includes(request.action)) fail("OWNER_META_WRITE_ACTION_NOT_ALLOWED");
  if (request.payload.status !== "PAUSED") fail("OWNER_META_WRITE_PAUSED_REQUIRED");
  if (request.connection.writeCapability !== true || !request.connection.scopes.includes("ads_management")) {
    fail("OWNER_META_WRITE_PERMISSION_REQUIRED");
  }
  const budget = budgetMinorUnits(request);
  const cboCampaign = request.action === "CAMPAIGN_CREATE" && request.campaignBinding?.campaignBudgetUsed === true;
  const adSetBudget = request.action === "ADSET_CREATE" && request.adSetBinding?.budgetType !== "CAMPAIGN_CBO";
  if ((cboCampaign || adSetBudget) && (budget === null || budget > control.maximumDailyMinorUnits)) {
    fail("OWNER_META_WRITE_DAILY_BUDGET_EXCEEDED");
  }
  assertMetaExecutionRequest(request, now);
}

export class OwnerMetaAdsControlledWriteManager {
  private preExecuteValidator: ((request: MetaExecutionRequest, currentControlMaximumDailyMinorUnits: number) => Promise<void>) | null = null;
  private finalPostAdmissionFence: ((request: MetaExecutionRequest,
    currentControlMaximumDailyMinorUnits: number) => Promise<() => void>) | null = null;
  private exactRequestValidator: ((request: MetaExecutionRequest) => Promise<void>) | null = null;
  private verifiedExecutionRecorder: ((request: MetaExecutionRequest,
    evidence: { proposalId: string; requestSha256: string; metaObjectId: string | null }) => Promise<void>) | null = null;
  private executionAnchorReader: ((idempotencyPrefix: string) => Promise<ControlledWriteExecutionAnchors>) | null = null;
  private u4bControlAvailable = false;
  private controlExecutionQueue: Promise<void> = Promise.resolve();
  private emergencyOffRequested = false;
  private emergencyOffGeneration = 0;
  private controlSafetyGeneration = 0;
  constructor(
    readonly database: ApplicationDatabase,
    readonly vault: MetaAdsControlledWriteVault,
    readonly root: string,
    readonly writePolicy: OwnerMetaAdsWritePolicy,
    readonly now: () => Date = () => new Date(),
    readonly fetchImpl: typeof fetch = globalThis.fetch,
    readonly executeOverride?: (request: MetaExecutionRequest) => Promise<MetaExecutionReceipt>,
  ) {
    if (!(OWNER_META_ADS_WRITE_POLICIES as readonly string[]).includes(writePolicy)) fail("OWNER_META_WRITE_POLICY_REQUIRED");
  }

  setPreExecuteValidator(value: (request: MetaExecutionRequest, currentControlMaximumDailyMinorUnits: number) => Promise<void>) {
    this.preExecuteValidator = value;
  }

  setFinalPostAdmissionFence(value: (request: MetaExecutionRequest,
    currentControlMaximumDailyMinorUnits: number) => Promise<() => void>) {
    this.finalPostAdmissionFence = value;
  }

  /** Exact U4b admission (frozen per-language, per-action request template). No Meta call; reused at every gate. */
  setExactRequestValidator(value: (request: MetaExecutionRequest) => Promise<void>) {
    this.exactRequestValidator = value;
  }

  /** U4b: records each verified write's actual Meta object in the database (insert-only). Required before any U4b POST. */
  setVerifiedExecutionRecorder(value: (request: MetaExecutionRequest,
    evidence: { proposalId: string; requestSha256: string; metaObjectId: string | null }) => Promise<void>) {
    this.verifiedExecutionRecorder = value;
  }

  /** U4b: reads the database execution anchors of one language chain. Required to resolve any U4b parent. */
  setExecutionAnchorReader(value: (idempotencyPrefix: string) => Promise<ControlledWriteExecutionAnchors>) {
    this.executionAnchorReader = value;
  }

  setU4bControlAvailable(value: boolean) { this.u4bControlAvailable = value; }

  // Called by stage(), by approveAndExecute() before any approval/claim file, and at every transport
  // admission before POST, so U4B_ONLY rejects a non-U4b request at all three layers.
  private assertU4bControlAvailable(request: MetaExecutionRequest) {
    if (this.writePolicy === "U4B_ONLY" && !isU4bExecutionRequest(request)) fail("OWNER_META_U4B_LEGACY_PROPOSAL_PROHIBITED");
    if (isU4bExecutionRequest(request) && !this.u4bControlAvailable) fail("OWNER_META_U4B_CONTROL_UNAVAILABLE");
  }

  private async assertU4bExactRequest(request: MetaExecutionRequest) {
    if (!isU4bExecutionRequest(request)) return;
    if (!this.exactRequestValidator) fail("OWNER_META_U4B_CONTROL_UNAVAILABLE");
    await this.exactRequestValidator(request);
  }

  private async withControlExecutionLock<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.controlExecutionQueue;
    let release!: () => void;
    this.controlExecutionQueue = new Promise<void>(resolve => { release = resolve; });
    await previous;
    try { return await operation(); }
    finally { release(); }
  }

  async initialize() {
    await requireDirectory(this.root);
    for (const name of ["proposals", "daily-claims", "daily-slots", "audit", "provider-journal"]) await requireDirectory(join(this.root, name));
    const path = join(this.root, CONTROL_FILE);
    try { validateControl(await json<ControlState>(path)); }
    catch (error) {
      if (error instanceof OwnerMetaAdsControlledWriteError && error.code === "OWNER_META_WRITE_RECORD_MISSING") {
        await atomicJson(path, defaultControl(this.now()));
      } else throw error;
    }
    return this.status();
  }

  private async control() { return validateControl(await json<ControlState>(join(this.root, CONTROL_FILE))); }
  private async assertPermissionCredentialCurrent(control: ControlState) {
    if (!control.permissionCredentialRevision) fail("OWNER_META_WRITE_CREDENTIAL_REVISION_UNVERIFIED");
    const configuration = await this.vault.readConfiguration();
    if (configuration.state !== "READ_ONLY"
      || configuration.credentialRevision !== control.permissionCredentialRevision) {
      fail("OWNER_META_WRITE_CREDENTIAL_REVISION_CHANGED");
    }
    return configuration;
  }
  private async permissionCredentialCurrent(control: ControlState): Promise<boolean> {
    try { await this.assertPermissionCredentialCurrent(control); return true; }
    catch { return false; }
  }
  private proposalDirectory(id: string) {
    if (!/^[a-f0-9-]{36}$/.test(id)) fail("OWNER_META_WRITE_PROPOSAL_ID_INVALID");
    return join(this.root, "proposals", id);
  }

  private async dailyUsage(value: Date) {
    const claimDay = day(value), proposalIds = new Set<string>(), occupiedSlots = new Set<number>();
    const legacyDirectory = join(this.root, "daily-claims", claimDay); await requireDirectory(legacyDirectory);
    for (const name of await readdir(legacyDirectory)) {
      if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
      const claim = await json<ApprovalClaim>(join(legacyDirectory, name));
      if (claim.day !== claimDay || `${claim.proposalId}.json` !== name) fail("OWNER_META_WRITE_DAILY_CLAIM_INVALID");
      proposalIds.add(claim.proposalId);
    }
    const slotDirectory = join(this.root, "daily-slots", claimDay); await requireDirectory(slotDirectory);
    for (const name of await readdir(slotDirectory)) {
      if (!/^\d{3}\.json$/.test(name)) continue;
      const claim = await json<ApprovalClaim>(join(slotDirectory, name)), sequence = Number(name.slice(0, 3));
      if (claim.day !== claimDay || claim.dailySequence !== sequence || !Number.isSafeInteger(sequence) || sequence < 1) {
        fail("OWNER_META_WRITE_DAILY_SLOT_INVALID");
      }
      occupiedSlots.add(sequence); proposalIds.add(claim.proposalId);
    }
    return { proposalIds, occupiedSlots };
  }

  private async claimedToday(value: Date) {
    return (await this.dailyUsage(value)).proposalIds.size;
  }

  private async claimDailySlot(control: ControlState, proposalId: string, requestSha256: string, approvedBy: string) {
    const claimDay = day(this.now()), slotRoot = join(this.root, "daily-slots", claimDay); await requireDirectory(slotRoot);
    const usage = await this.dailyUsage(this.now());
    if (usage.proposalIds.has(proposalId)) fail("OWNER_META_WRITE_ALREADY_CLAIMED");
    if (usage.proposalIds.size >= control.maximumWritesPerDay) fail("OWNER_META_WRITE_DAILY_COUNT_EXCEEDED");
    const preferred = usage.proposalIds.size + 1;
    const sequences = [...Array.from({ length: control.maximumWritesPerDay - preferred + 1 }, (_, index) => preferred + index),
      ...Array.from({ length: preferred - 1 }, (_, index) => index + 1)];
    for (const sequence of sequences) {
      if (usage.occupiedSlots.has(sequence)) continue;
      const path = join(slotRoot, `${String(sequence).padStart(3, "0")}.json`);
      const body = { version: 1, proposalId, requestSha256, approvedBy, approvedAt: this.now().toISOString(),
        day: claimDay, dailySequence: sequence, controlSha256: sha(control) } satisfies ApprovalClaim;
      // Canonicalization also performs credential scanning. Complete it before
      // creating the exclusive slot file so a rejection cannot leave an empty
      // slot that poisons later reads.
      const serialized = `${canonicalJson(body)}\n`;
      let handle;
      try { handle = await open(path, "wx", 0o600); }
      catch (error) { if ((error as NodeJS.ErrnoException).code === "EEXIST") continue; throw error; }
      try { await handle.writeFile(serialized, "utf8"); await handle.sync(); } finally { await handle.close(); }
      return body;
    }
    fail("OWNER_META_WRITE_DAILY_COUNT_EXCEEDED");
  }

  async status(): Promise<ControlledWriteStatus> {
    const control = await this.control(); const pending = await this.proposals();
    const permissionFresh = control.permissionVerifiedAt !== null
      && this.now().getTime() - Date.parse(control.permissionVerifiedAt) <= PERMISSION_MAX_AGE_MS;
    const credentialCurrent = permissionFresh && await this.permissionCredentialCurrent(control);
    return { mode: credentialCurrent ? control.mode : "OFF", emergencyOff: control.emergencyOff || !credentialCurrent,
      writeCapability: control.mode === "CONTROLLED_WRITE" && !control.emergencyOff && permissionFresh && credentialCurrent,
      currency: "MYR", maximumDailyMinorUnits: control.maximumDailyMinorUnits,
      maximumDailyMyr: (control.maximumDailyMinorUnits / 100).toFixed(2), maximumWritesPerDay: control.maximumWritesPerDay,
      writesClaimedToday: await this.claimedToday(this.now()), permissionVerifiedAt: credentialCurrent ? control.permissionVerifiedAt : null,
      pendingProposalCount: pending.filter(value => value.state === "PENDING").length, secretValuesReturned: false };
  }

  async configure(input: { maximumDailyMyr: string; maximumWritesPerDay: number }, confirmation: string) {
    if (confirmation !== "CONFIGURE META ADS CONTROLLED WRITE") fail("OWNER_META_WRITE_CONFIGURATION_CONFIRMATION_REQUIRED");
    if (!/^\d+(?:\.\d{1,2})?$/.test(input.maximumDailyMyr)) fail("OWNER_META_WRITE_BUDGET_INVALID");
    const minor = Math.round(Number(input.maximumDailyMyr) * 100);
    if (!Number.isSafeInteger(minor) || minor < 100 || minor > 1_000_000
      || !Number.isSafeInteger(input.maximumWritesPerDay) || input.maximumWritesPerDay < 1 || input.maximumWritesPerDay > 100) {
      fail("OWNER_META_WRITE_CONFIGURATION_INVALID");
    }
    this.controlSafetyGeneration += 1;
    return this.withControlExecutionLock(async () => {
      // Re-read only after acquiring the shared control lock. A concurrent
      // Enable must never overwrite a completed "save settings and keep OFF".
      const current = await this.control();
      const next: ControlState = { ...current, mode: "OFF", emergencyOff: true,
        maximumDailyMinorUnits: minor, maximumWritesPerDay: input.maximumWritesPerDay, updatedAt: this.now().toISOString() };
      await atomicJson(join(this.root, CONTROL_FILE), next);
      await this.audit("CONTROL_CONFIGURED", { maximumDailyMinorUnits: minor, maximumWritesPerDay: input.maximumWritesPerDay });
      return this.status();
    });
  }

  async verifyAdsManagementPermission() {
    const configuration = await this.vault.readConfiguration();
    if (configuration.state !== "READ_ONLY") fail("OWNER_META_WRITE_READ_CONNECTION_REQUIRED");
    const result = await this.vault.withToken({ workspaceId: this.vault.binding.workspaceId,
      connectionId: configuration.connectionId, referenceId: configuration.referenceId }, async token => {
      const response = await this.fetchImpl(`https://graph.facebook.com/${configuration.graphApiVersion}/me/permissions`, {
        method: "GET", redirect: "error", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      });
      const body = await response.json().catch(() => null) as PermissionResponse | null;
      return { status: response.status, body };
    });
    const granted = result.status === 200 && Array.isArray(result.body?.data)
      && result.body!.data!.some(value => value.permission === "ads_management" && value.status === "granted");
    if (!granted) fail("OWNER_META_WRITE_PERMISSION_NOT_VERIFIED");
    this.controlSafetyGeneration += 1;
    return this.withControlExecutionLock(async () => {
      // The provider GET is intentionally outside the lock. Before committing
      // its evidence, bind it again to the exact current vault configuration
      // and merge only into the latest control state under the shared lock.
      const lockedConfiguration = await this.vault.readConfiguration();
      if (canonicalJson(lockedConfiguration) !== canonicalJson(configuration)) {
        fail("OWNER_META_WRITE_CONNECTION_CHANGED_BEFORE_PERMISSION_COMMIT");
      }
      const current = await this.control(), verifiedAt = this.now().toISOString();
      const evidence = { provider: "META", operation: "GET_ME_PERMISSIONS", httpStatus: result.status,
        adsManagement: "GRANTED", connectionId: configuration.connectionId,
        credentialRevision: configuration.credentialRevision, verifiedAt };
      const next: ControlState = { ...current, mode: "OFF", emergencyOff: true,
        permissionVerifiedAt: verifiedAt, permissionEvidenceSha256: sha(evidence),
        permissionCredentialRevision: configuration.credentialRevision, updatedAt: verifiedAt };
      await atomicJson(join(this.root, CONTROL_FILE), next); await this.audit("PERMISSION_VERIFIED", evidence);
      return this.status();
    });
  }

  async enable(confirmation: string) {
    if (confirmation !== "ENABLE PAUSED META ADS WRITE") fail("OWNER_META_WRITE_ENABLE_CONFIRMATION_REQUIRED");
    const emergencyGeneration = this.emergencyOffGeneration;
    const safetyGeneration = this.controlSafetyGeneration;
    const vault = await this.vault.status(), current = await this.control();
    if (!vault.configured || vault.state !== "READ_ONLY" || !vault.activeBrainVerified) fail("OWNER_META_WRITE_VAULT_NOT_READY");
    if (!current.permissionVerifiedAt || !current.permissionEvidenceSha256
      || this.now().getTime() - Date.parse(current.permissionVerifiedAt) > PERMISSION_MAX_AGE_MS) {
      fail("OWNER_META_WRITE_PERMISSION_STALE");
    }
    const configuration = await this.assertPermissionCredentialCurrent(current);
    return this.withControlExecutionLock(async () => {
      if (this.emergencyOffGeneration !== emergencyGeneration) fail("OWNER_META_WRITE_EMERGENCY_OFF_WON_RACE");
      if (this.controlSafetyGeneration !== safetyGeneration) fail("OWNER_META_WRITE_CONTROL_CHANGED_BEFORE_ENABLE");
      const lockedCurrent = await this.control();
      if (canonicalJson(lockedCurrent) !== canonicalJson(current)) fail("OWNER_META_WRITE_CONTROL_CHANGED_BEFORE_ENABLE");
      const lockedConfiguration = await this.assertPermissionCredentialCurrent(lockedCurrent);
      if (canonicalJson(lockedConfiguration) !== canonicalJson(configuration)) {
        fail("OWNER_META_WRITE_CREDENTIAL_REVISION_CHANGED");
      }
      const next: ControlState = { ...current, mode: "CONTROLLED_WRITE", emergencyOff: false, updatedAt: this.now().toISOString() };
      await atomicJson(join(this.root, CONTROL_FILE), next); await this.audit("CONTROLLED_WRITE_ENABLED", {});
      this.emergencyOffRequested = false;
      return this.status();
    });
  }

  async emergencyOff() {
    this.emergencyOffRequested = true;
    this.emergencyOffGeneration += 1;
    return this.withControlExecutionLock(async () => {
      const current = await this.control();
      await atomicJson(join(this.root, CONTROL_FILE), { ...current, mode: "OFF", emergencyOff: true, updatedAt: this.now().toISOString() });
      await this.audit("EMERGENCY_OFF", {}); return this.status();
    });
  }

  async writeConnection(): Promise<MetaWriteConnectionBinding> {
    const control = await this.control(), status = await this.status();
    if (!status.writeCapability || !control.permissionVerifiedAt) fail("OWNER_META_WRITE_OFF");
    await this.assertPermissionCredentialCurrent(control);
    const connection = await this.database.query<Record<string, unknown>>(
      `SELECT c.connection_id, c.ad_account_id, c.graph_version, c.status, c.read_capability,
              r.reference_id AS credential_reference
         FROM workspace_meta_connections c
         LEFT JOIN meta_credential_references r USING (workspace_id, connection_id)
        WHERE c.workspace_id=$1`, [this.vault.binding.workspaceId]);
    const row = connection.rows[0];
    if (!row || row.status !== "CONNECTED" || row.read_capability !== true || typeof row.credential_reference !== "string") {
      fail("OWNER_META_WRITE_DATABASE_BINDING_REJECTED");
    }
    return { connectionId: String(row.connection_id), adAccountId: String(row.ad_account_id),
      graphVersion: String(row.graph_version), status: "CONNECTED", scopes: ["ads_read", "ads_management"],
      readCapability: true, writeCapability: true, credentialReference: row.credential_reference,
      writePermissionVerifiedAt: control.permissionVerifiedAt };
  }

  /**
   * STAGE-DONE (Owner 2026-11-10): staging the same object again only returns the existing request while it still
   * waits for approval. Once it was approved or has a result, say so instead of reporting a new staged request.
   * Nothing is retried: a finished object needs a new settings Revision and new drafts.
   */
  private async assertProposalStillOpen(proposalId: string): Promise<void> {
    const directory = this.proposalDirectory(proposalId), names = await readdir(directory);
    if (names.includes("result.json")) {
      const result = await json<{ state?: unknown }>(join(directory, "result.json"));
      if (result.state === "FAILED") fail("OWNER_META_WRITE_OBJECT_ALREADY_FAILED");
      if (result.state === "VERIFIED") fail("OWNER_META_WRITE_OBJECT_ALREADY_VERIFIED");
      fail("OWNER_META_WRITE_OBJECT_ALREADY_SENT_UNVERIFIED");
    }
    if (names.includes("approval.json") || names.includes("approval.lock.json")) fail("OWNER_META_WRITE_OBJECT_IN_PROGRESS");
  }

  async stage(request: MetaExecutionRequest, approvalSummary?: Record<string, unknown>) {
    this.assertU4bControlAvailable(request);
    await this.assertU4bExactRequest(request);
    const control = await this.control(); assertControlledRequest(request, control, this.now());
    const immutableSummary = structuredClone(approvalSummary ?? this.immutableSummary(request));
    assertCredentialFree(immutableSummary); canonicalJson(immutableSummary);
    const live = await this.writeConnection();
    if (canonicalJson(live) !== canonicalJson(request.connection)) fail("OWNER_META_WRITE_CONNECTION_DRIFT");
    for (const id of await readdir(join(this.root, "proposals"))) {
      if (!/^[a-f0-9-]{36}$/.test(id)) continue;
      const existing = await json<ProposalRecord>(join(this.proposalDirectory(id), "proposal.json")).catch(error => {
        if (error instanceof OwnerMetaAdsControlledWriteError && error.code === "OWNER_META_WRITE_RECORD_MISSING") return null;
        throw error;
      });
      if (!existing) continue;
      if (existing.request.executionAuthorization.idempotencyKey !== request.executionAuthorization.idempotencyKey) continue;
      const existingSummary = existing.immutableSummary ?? this.immutableSummary(existing.request);
      const same = existing.request.taskId === request.taskId && existing.request.action === request.action
        && existing.request.configurationDigestSha256 === request.configurationDigestSha256
        && canonicalJson(existing.request.parentObjectIds) === canonicalJson(request.parentObjectIds)
        && canonicalJson(existingSummary) === canonicalJson(immutableSummary);
      if (!same) fail("OWNER_META_WRITE_IDEMPOTENCY_DRIFT");
      await this.assertProposalStillOpen(existing.proposalId);
      return { proposalId: existing.proposalId, confirmation: `APPROVE PAUSED META WRITE ${existing.proposalId}` };
    }
    const proposalId = deterministicProposalId(request), record: ProposalRecord = { version: 1, proposalId,
      requestSha256: sha(request), request: structuredClone(request), immutableSummary,
      stagedAt: this.now().toISOString() };
    try { await immutableJson(join(this.proposalDirectory(proposalId), "proposal.json"), record); }
    catch (error) {
      if (!(error instanceof OwnerMetaAdsControlledWriteError && error.code === "OWNER_META_WRITE_ALREADY_CLAIMED")) throw error;
      let existing: ProposalRecord | null = null;
      for (let attempt = 0; attempt < 32 && !existing; attempt += 1) {
        try { existing = await json<ProposalRecord>(join(this.proposalDirectory(proposalId), "proposal.json")); }
        catch (readError) {
          if (!(readError instanceof OwnerMetaAdsControlledWriteError
            && ["OWNER_META_WRITE_RECORD_INVALID", "OWNER_META_WRITE_RECORD_MISSING"].includes(readError.code))) throw readError;
          await new Promise<void>(resolve => setImmediate(resolve));
        }
      }
      if (!existing) fail("OWNER_META_WRITE_PROPOSAL_CONCURRENT_WRITE_INCOMPLETE");
      if (existing.requestSha256 !== record.requestSha256 || canonicalJson(existing.request) !== canonicalJson(record.request)) {
        fail("OWNER_META_WRITE_IDEMPOTENCY_DRIFT");
      }
      const existingSummary = existing.immutableSummary ?? this.immutableSummary(existing.request);
      if (canonicalJson(existingSummary) !== canonicalJson(record.immutableSummary)) fail("OWNER_META_WRITE_APPROVAL_SUMMARY_DRIFT");
      await this.assertProposalStillOpen(proposalId);
      return { proposalId, confirmation: `APPROVE PAUSED META WRITE ${proposalId}` };
    }
    await this.audit("PROPOSAL_STAGED", { proposalId, requestSha256: record.requestSha256,
      taskId: request.taskId, action: request.action, budgetMinorUnits: budgetMinorUnits(request) });
    return { proposalId, confirmation: `APPROVE PAUSED META WRITE ${proposalId}` };
  }

  async proposals(options: { u4bOnly?: boolean } = {}): Promise<ControlledWriteProposalView[]> {
    await requireDirectory(join(this.root, "proposals")); const views: ControlledWriteProposalView[] = [];
    for (const id of await readdir(join(this.root, "proposals"))) {
      if (!/^[a-f0-9-]{36}$/.test(id)) continue;
      const directory = this.proposalDirectory(id);
      const record = await json<ProposalRecord>(join(directory, "proposal.json"));
      if ((options.u4bOnly || this.writePolicy === "U4B_ONLY") && !isU4bExecutionRequest(record.request)) continue;
      const names = await readdir(directory);
      views.push({ proposalId: id, action: record.request.action as ControlledWriteProposalView["action"],
        taskId: record.request.taskId, stagedAt: record.stagedAt, budgetMinorUnits: budgetMinorUnits(record.request),
        state: names.includes("result.json") ? "COMPLETED" : names.includes("approval.json") || names.includes("approval.lock.json") ? "CLAIMED" : "PENDING",
        approvalAvailable: !isU4bExecutionRequest(record.request) || this.u4bControlAvailable,
        approvalBlockCode: isU4bExecutionRequest(record.request) && !this.u4bControlAvailable ? "OWNER_META_U4B_CONTROL_UNAVAILABLE" : null,
        immutableSummary: structuredClone(record.immutableSummary ?? this.immutableSummary(record.request)),
        outcome: names.includes("result.json")
          ? outcomeView(await json<{ state?: unknown; failureCode?: unknown; receipt?: MetaExecutionReceipt }>(join(directory, "result.json")))
          : null });
    }
    return views.sort((a, b) => a.stagedAt.localeCompare(b.stagedAt));
  }

  async assertU4bProposal(proposalId: string): Promise<void> {
    const record = await json<ProposalRecord>(join(this.proposalDirectory(proposalId), "proposal.json"));
    if (record.proposalId !== proposalId || record.requestSha256 !== sha(record.request)) {
      fail("OWNER_META_WRITE_PROPOSAL_INTEGRITY_FAILED");
    }
    if (!isU4bExecutionRequest(record.request)) fail("OWNER_META_U4B_LEGACY_PROPOSAL_PROHIBITED");
    this.assertU4bControlAvailable(record.request);
  }

  async verifiedLineage(taskId: string, adsOutputId: string): Promise<ControlledWriteVerifiedLineage> {
    return this.verifiedLineageFor(taskId, adsOutputId, null);
  }

  async verifiedLineageFor(taskId: string, adsOutputId: string, idempotencyPrefix: string | null): Promise<ControlledWriteVerifiedLineage> {
    if (!SAFE_ID.test(taskId) || !SAFE_ID.test(adsOutputId)) fail("OWNER_META_WRITE_LINEAGE_INPUT_INVALID");
    if (idempotencyPrefix !== null && !/^[a-f0-9]{64}$/.test(idempotencyPrefix)) fail("OWNER_META_WRITE_LINEAGE_INPUT_INVALID");
    const lineage: ControlledWriteVerifiedLineage = { campaignId: null, adSetId: null, adId: null };
    const verified: Array<{ proposalId: string; requestSha256: string; request: MetaExecutionRequest; receipt: MetaExecutionReceipt }> = [];
    await requireDirectory(join(this.root, "proposals"));
    for (const id of (await readdir(join(this.root, "proposals"))).sort()) {
      if (!/^[a-f0-9-]{36}$/.test(id)) continue;
      const directory = this.proposalDirectory(id);
      const proposal = await json<ProposalRecord>(join(directory, "proposal.json"));
      if (proposal.request.taskId !== taskId || proposal.request.adsOutput.id !== adsOutputId
        || (idempotencyPrefix !== null && !proposal.request.executionAuthorization.idempotencyKey.startsWith(idempotencyPrefix))) continue;
      if (idempotencyPrefix === null && /^[a-f0-9]{64}:(?:CAMPAIGN_CREATE|ADSET_CREATE|AD_CREATE)$/.test(
        proposal.request.executionAuthorization.idempotencyKey)) continue;
      const result = await json<{ state: string; receipt?: MetaExecutionReceipt }>(join(directory, "result.json")).catch(error => {
        if (error instanceof OwnerMetaAdsControlledWriteError && error.code === "OWNER_META_WRITE_RECORD_MISSING") return null;
        throw error;
      });
      const receipt = result?.receipt;
      if (result?.state !== "VERIFIED" || receipt?.taskId !== taskId || !isVerifiedReceipt(receipt, proposal.request)) continue;
      // A verified U4b object only counts for its own action: the key must be exactly `<prefix>:<action>`.
      if (idempotencyPrefix !== null
        && proposal.request.executionAuthorization.idempotencyKey !== `${idempotencyPrefix}:${proposal.request.action}`) {
        fail("OWNER_META_WRITE_LINEAGE_DRIFT");
      }
      if (proposal.requestSha256 !== sha(proposal.request)) fail("OWNER_META_WRITE_PROPOSAL_INTEGRITY_FAILED");
      verified.push({ proposalId: id, requestSha256: proposal.requestSha256, request: proposal.request, receipt });
    }
    // U4b: the parent chain comes only from the database execution anchors. The private result.json is a
    // reference that must exist and match the anchor exactly; any other combination is rejected.
    let anchors: ControlledWriteExecutionAnchors | null = null;
    if (idempotencyPrefix !== null) {
      if (!this.executionAnchorReader) fail("OWNER_META_U4B_CONTROL_UNAVAILABLE");
      anchors = await this.executionAnchorReader(idempotencyPrefix);
    }
    for (const action of ["CAMPAIGN_CREATE", "ADSET_CREATE", "AD_CREATE"] as const) {
      const matches = verified.filter(value => value.receipt.action === action);
      if (matches.length > 1) fail("OWNER_META_WRITE_LINEAGE_AMBIGUOUS");
      const match = matches[0];
      let objectId = match?.receipt.metaObjectId ?? null;
      if (anchors) {
        const anchor = anchors[action];
        if (anchor && !match) fail("OWNER_META_U4B_EXECUTION_RECEIPT_MISSING");
        if (match && !anchor) fail("OWNER_META_U4B_EXECUTION_ANCHOR_MISSING");
        if (anchor && match && (anchor.metaObjectId !== match.receipt.metaObjectId || anchor.proposalId !== match.proposalId
          || anchor.requestSha256 !== match.requestSha256
          || anchor.idempotencyKey !== match.request.executionAuthorization.idempotencyKey)) {
          fail("OWNER_META_U4B_EXECUTION_RECEIPT_MISMATCH");
        }
        objectId = anchor?.metaObjectId ?? null;
      }
      if (!match) continue;
      if (action === "CAMPAIGN_CREATE") lineage.campaignId = objectId;
      else if (action === "ADSET_CREATE") {
        if (lineage.campaignId === null || match.request.parentObjectIds.campaignId !== lineage.campaignId) fail("OWNER_META_WRITE_LINEAGE_DRIFT");
        lineage.adSetId = objectId;
      } else {
        if (lineage.campaignId === null || lineage.adSetId === null
          || match.request.parentObjectIds.campaignId !== lineage.campaignId
          || match.request.parentObjectIds.adSetId !== lineage.adSetId) fail("OWNER_META_WRITE_LINEAGE_DRIFT");
        lineage.adId = objectId;
      }
    }
    return lineage;
  }

  async approveAndExecute(proposalId: string, confirmation: string, approvedBy: string) {
    if (confirmation !== `APPROVE PAUSED META WRITE ${proposalId}` || !SAFE_ID.test(approvedBy)) {
      fail("OWNER_META_WRITE_APPROVAL_CONFIRMATION_REQUIRED");
    }
    const control = await this.control(), status = await this.status();
    if (!status.writeCapability || control.emergencyOff) fail("OWNER_META_WRITE_OFF");
    if (status.writesClaimedToday >= control.maximumWritesPerDay) fail("OWNER_META_WRITE_DAILY_COUNT_EXCEEDED");
    const directory = this.proposalDirectory(proposalId), proposal = await json<ProposalRecord>(join(directory, "proposal.json"));
    if (proposal.proposalId !== proposalId || proposal.requestSha256 !== sha(proposal.request)) fail("OWNER_META_WRITE_PROPOSAL_INTEGRITY_FAILED");
    this.assertU4bControlAvailable(proposal.request);
    await this.assertU4bExactRequest(proposal.request);
    assertControlledRequest(proposal.request, control, this.now());
    const live = await this.writeConnection();
    if (canonicalJson(live) !== canonicalJson(proposal.request.connection)) fail("OWNER_META_WRITE_CONNECTION_DRIFT");
    if (isU4bExecutionRequest(proposal.request) && (!this.preExecuteValidator || !this.verifiedExecutionRecorder
      || !this.executionAnchorReader)) fail("OWNER_META_U4B_CONTROL_UNAVAILABLE");
    if (this.preExecuteValidator) await this.preExecuteValidator(proposal.request, control.maximumDailyMinorUnits);
    return this.withControlExecutionLock(async () => {
      const finalControl = await this.control();
      if (canonicalJson(finalControl) !== canonicalJson(control) || finalControl.mode !== "CONTROLLED_WRITE" || finalControl.emergencyOff) {
        fail("OWNER_META_WRITE_CONTROL_CHANGED_BEFORE_POST");
      }
      // Re-check policy and exact U4b admission under the control lock, before any approval or claim file exists.
      this.assertU4bControlAvailable(proposal.request);
      await this.assertU4bExactRequest(proposal.request);
      await immutableJson(join(directory, "approval.lock.json"), { version: 1, proposalId,
        requestSha256: proposal.requestSha256, approvedBy, claimedAt: this.now().toISOString() });
      const claim = await this.claimDailySlot(finalControl, proposalId, proposal.requestSha256, approvedBy);
      await immutableJson(join(directory, "approval.json"), claim);
      await immutableJson(join(this.root, "daily-claims", claim.day, `${proposalId}.json`), claim);
      await this.audit("WRITE_CLAIMED", { proposalId, requestSha256: proposal.requestSha256, approvedBy,
        day: claim.day, dailySequence: claim.dailySequence });
      const transportControl = await this.control();
      if (canonicalJson(transportControl) !== canonicalJson(finalControl)
        || transportControl.mode !== "CONTROLLED_WRITE" || transportControl.emergencyOff || this.emergencyOffRequested) {
        fail("OWNER_META_WRITE_CONTROL_CHANGED_BEFORE_POST");
      }
      this.assertU4bControlAvailable(proposal.request);
      let receipt: MetaExecutionReceipt;
      try {
        receipt = await this.execute(proposal.request, transportControl);
        if (receipt.executionState === "FAILED" && receipt.requestOutcome === "REJECTED"
          && /^(?:OWNER_META_(?:WRITE|U4B)_[A-Z0-9_]+|U4B_[A-Z0-9_]+)$/.test(receipt.errorCategory ?? "")) {
          throw new OwnerMetaAdsControlledWriteError(receipt.errorCategory!);
        }
        await immutableJson(join(directory, "result.json"), { version: 1, proposalId, state: receipt.executionState,
          receipt, completedAt: this.now().toISOString() });
        await this.audit("WRITE_COMPLETED", { proposalId, requestSha256: proposal.requestSha256,
          executionState: receipt.executionState, requestOutcome: receipt.requestOutcome,
          readBackResult: receipt.readBackResult, metaObjectId: receipt.metaObjectId });
      } catch (error) {
        const code = error instanceof OwnerMetaAdsControlledWriteError ? error.code
          : error instanceof Error && /^[A-Z0-9_]{3,100}$/.test(error.message) ? error.message : "OWNER_META_WRITE_EXECUTION_FAILED";
        await immutableJson(join(directory, "result.json"), { version: 1, proposalId, state: "FAILED",
          failureCode: code, completedAt: this.now().toISOString() });
        await this.audit("WRITE_FAILED", { proposalId, requestSha256: proposal.requestSha256, failureCode: code });
        throw new OwnerMetaAdsControlledWriteError(code);
      }
      // U4b: the verified object becomes a parent only through its database execution anchor. If the anchor
      // cannot be written, result.json stays as evidence and every child of this object fails closed.
      if (isU4bExecutionRequest(proposal.request) && isVerifiedReceipt(receipt, proposal.request)) {
        try {
          if (!this.verifiedExecutionRecorder) fail("OWNER_META_U4B_CONTROL_UNAVAILABLE");
          await this.verifiedExecutionRecorder(proposal.request,
            { proposalId, requestSha256: proposal.requestSha256, metaObjectId: receipt.metaObjectId });
        } catch (error) {
          const code = error && typeof error === "object" && "code" in error && /^[A-Z0-9_]{3,100}$/.test(String(error.code))
            ? String(error.code) : "OWNER_META_U4B_EXECUTION_ANCHOR_WRITE_FAILED";
          await this.audit("WRITE_EXECUTION_ANCHOR_FAILED", { proposalId, requestSha256: proposal.requestSha256,
            failureCode: code, metaObjectId: receipt.metaObjectId });
          throw new OwnerMetaAdsControlledWriteError("OWNER_META_U4B_EXECUTION_ANCHOR_WRITE_FAILED");
        }
      }
      return receipt;
    });
  }

  private async assertTransportAdmission(request: MetaExecutionRequest, expectedControl: ControlState,
    validateExternalState = true) {
    const before = await this.control();
    if (this.emergencyOffRequested || canonicalJson(before) !== canonicalJson(expectedControl)
      || before.mode !== "CONTROLLED_WRITE" || before.emergencyOff) {
      fail("OWNER_META_WRITE_CONTROL_CHANGED_BEFORE_POST");
    }
    await this.assertPermissionCredentialCurrent(before);
    this.assertU4bControlAvailable(request);
    if (validateExternalState && this.preExecuteValidator) await this.preExecuteValidator(request, before.maximumDailyMinorUnits);
    const after = await this.control();
    if (this.emergencyOffRequested || canonicalJson(after) !== canonicalJson(expectedControl)
      || after.mode !== "CONTROLLED_WRITE" || after.emergencyOff) {
      fail("OWNER_META_WRITE_CONTROL_CHANGED_BEFORE_POST");
    }
    await this.assertPermissionCredentialCurrent(after);
    this.assertU4bControlAvailable(request);
  }

  private async execute(request: MetaExecutionRequest, expectedControl: ControlState): Promise<MetaExecutionReceipt> {
    this.assertU4bControlAvailable(request);
    if (this.executeOverride) {
      await this.assertTransportAdmission(request, expectedControl);
      const release = isU4bExecutionRequest(request)
        ? await (this.finalPostAdmissionFence?.(request, expectedControl.maximumDailyMinorUnits)
          ?? Promise.reject(new OwnerMetaAdsControlledWriteError("OWNER_META_U4B_CONTROL_UNAVAILABLE")))
        : () => undefined;
      try {
        await this.assertTransportAdmission(request, expectedControl, false);
        return await this.executeOverride(request);
      } finally { release(); }
    }
    const configuration = await this.vault.readConfiguration();
    let postCount = 0;
    const guardedFetch: typeof fetch = async (input, init) => {
      const method = String(init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
      if (method === "POST") {
        if (postCount !== 0) fail("OWNER_META_WRITE_MULTIPLE_POSTS_PROHIBITED");
        let release: () => void = () => undefined;
        try {
          await this.assertTransportAdmission(request, expectedControl);
          if (isU4bExecutionRequest(request)) {
            if (!this.finalPostAdmissionFence) fail("OWNER_META_U4B_CONTROL_UNAVAILABLE");
            release = await this.finalPostAdmissionFence(request, expectedControl.maximumDailyMinorUnits);
          }
          await this.assertTransportAdmission(request, expectedControl, false);
        }
        catch (error) {
          release();
          const code = error instanceof OwnerMetaAdsControlledWriteError ? error.code
            : error instanceof Error && /^[A-Z0-9_]{3,80}$/.test(error.message)
              ? error.message : "OWNER_META_WRITE_PREPOST_VALIDATION_FAILED";
          throw new MetaWriteTransportError({ code, outcome: "REJECTED" });
        }
        postCount += 1;
        try { return await this.fetchImpl(input, init); }
        finally { release(); }
      }
      return this.fetchImpl(input, init);
    };
    const expectedCredentialRevision = expectedControl.permissionCredentialRevision;
    if (!expectedCredentialRevision) fail("OWNER_META_WRITE_CREDENTIAL_REVISION_UNVERIFIED");
    const revisionBoundSecrets: MetaSecretStore = { withToken: (scope, use) => this.vault.withToken(
      { ...scope, credentialRevision: expectedCredentialRevision }, use) };
    const common = { workspaceId: this.vault.binding.workspaceId, connectionId: request.connection.connectionId,
      credentialReference: request.connection.credentialReference!, graphVersion: request.connection.graphVersion,
      adAccountId: request.connection.adAccountId };
    const journal = new FileMetaExecutionJournal(join(this.root, "provider-journal"));
    if (request.action === "CAMPAIGN_CREATE") return createLiveCampaignExecutor({ transport: common,
      secrets: revisionBoundSecrets, journal, fetchImpl: guardedFetch, now: this.now }).execute(request);
    if (request.action === "ADSET_CREATE") return createLiveAdSetExecutor({ transport: { ...common,
      executionPrincipalId: configuration.businessId }, secrets: revisionBoundSecrets, journal,
      fetchImpl: guardedFetch, now: this.now }).execute(request);
    if (request.action === "AD_CREATE") return createLiveAdExecutor({ transport: common,
      secrets: revisionBoundSecrets, journal, fetchImpl: guardedFetch, now: this.now }).execute(request);
    fail("OWNER_META_WRITE_ACTION_NOT_ALLOWED");
  }

  private immutableSummary(request: MetaExecutionRequest): Record<string, unknown> {
    const targeting = request.action === "ADSET_CREATE" ? request.payload.targeting : null;
    const name = String(request.payload.name ?? "");
    const language = /(?:^|_)ZH(?:_|$)/i.test(name) ? "zh" : /(?:^|_)EN(?:_|$)/i.test(name) ? "en" : "UNKNOWN";
    return { language,
      name: request.payload.name ?? null, accountId: request.connection.adAccountId,
      parents: request.parentObjectIds, objective: request.payload.objective ?? null,
      conversionLocation: request.destination, pixel: request.action === "ADSET_CREATE" ? request.payload.promoted_object ?? null : null,
      targeting, creativeId: request.parentObjectIds.creativeId,
      creativeActualUrl: request.destination, creativeActualCta: request.cta,
      budgetMinorUnits: budgetMinorUnits(request), currency: request.budgetBoundary?.currency ?? "MYR",
      startAt: request.schedule.startAt, status: request.payload.status };
  }

  private async audit(event: string, evidence: Record<string, unknown>) {
    assertCredentialFree(evidence); const at = this.now().toISOString(), directory = join(this.root, "audit");
    await requireDirectory(directory); const files = (await readdir(directory)).filter(name => name.endsWith(".json")).sort();
    let previousAuditSha256: string | null = null;
    if (files.length) {
      const previous = await json<Record<string, unknown>>(join(directory, files.at(-1)!));
      if (typeof previous.recordSha256 !== "string" || !/^[a-f0-9]{64}$/.test(previous.recordSha256)) {
        fail("OWNER_META_WRITE_AUDIT_CORRUPT");
      }
      const { recordSha256, ...body } = previous;
      if (sha(body) !== recordSha256) fail("OWNER_META_WRITE_AUDIT_CORRUPT");
      previousAuditSha256 = recordSha256;
    }
    const body = {
      version: 1, event, at, workspaceId: this.vault.binding.workspaceId,
      companyId: this.vault.binding.companyId, activeVersionId: this.vault.binding.activeVersionId,
      previousAuditSha256, evidence,
    };
    await immutableJson(join(directory, `${String(files.length).padStart(8, "0")}-${randomUUID()}.json`), {
      ...body, recordSha256: sha(body),
    });
  }
}
