import { randomUUID } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, realpath, rename } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { z } from "zod";

export const OWNER_WABA_DAILY_AI_LIMIT_USD = 2;
/** The lowest daily budget a student may set (the highest is the USD 2 hard cap). Each AI reply
 * first reserves up to USD 0.25, so a lower budget could never admit a reply. */
export const OWNER_WABA_DAILY_AI_MINIMUM_LIMIT_USD = 0.5;
const MICROS_PER_USD = 1_000_000;
const HARD_LIMIT_MICROS = OWNER_WABA_DAILY_AI_LIMIT_USD * MICROS_PER_USD;
const MINIMUM_LIMIT_MICROS = OWNER_WABA_DAILY_AI_MINIMUM_LIMIT_USD * MICROS_PER_USD;
// The student's own daily budget lives in a separate file so the ledger format is unchanged.
// It can only lower the hard cap; a missing file means the USD 2 cap.
const LimitSchema = z.object({ version: z.literal(1),
  dailyLimitMicros: z.number().int().min(MINIMUM_LIMIT_MICROS).max(HARD_LIMIT_MICROS).multipleOf(10_000),
  updatedAt: z.string().datetime() }).strict();
const ReservationSchema = z.object({ id: z.string().uuid(), maximumMicros: z.number().int().positive().max(HARD_LIMIT_MICROS), createdAt: z.string().datetime() }).strict();
const LedgerSchema = z.object({
  version: z.literal(1), timeZone: z.literal("Asia/Singapore"), day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  hardLimitMicros: z.literal(HARD_LIMIT_MICROS), spentMicros: z.number().int().nonnegative().max(HARD_LIMIT_MICROS),
  reservations: z.array(ReservationSchema).max(64), halted: z.boolean(),
  noticeCode: z.enum(["OWNER_WABA_DAILY_AI_BUDGET_EXCEEDED", "OWNER_WABA_DAILY_AI_USAGE_UNKNOWN"]).nullable(),
  updatedAt: z.string().datetime(),
}).strict();
type Ledger = z.infer<typeof LedgerSchema>;
export type OwnerAiDailyBudgetStatus = { timeZone: "Asia/Singapore"; day: string; hardLimitUsd: 2; dailyLimitUsd: number; spentUsd: number;
  reservedUsd: number; halted: boolean; noticeCode: Ledger["noticeCode"]; pendingReservations: number };

function code(value: string): Error { return new Error(value); }
function micros(value: number): number {
  if (!Number.isFinite(value) || value < 0) throw code("OWNER_WABA_DAILY_AI_COST_INVALID");
  return Math.ceil(value * MICROS_PER_USD);
}
function singaporeDay(value: Date): string { return new Date(value.getTime() + 8 * 60 * 60 * 1_000).toISOString().slice(0, 10); }
async function requireParent(path: string): Promise<void> {
  const parent = dirname(path); await mkdir(parent, { recursive: true, mode: 0o700 });
  const status = await lstat(parent);
  const normalize = (value: string) => resolve(value.replace(/^\\\\\?\\/, ""));
  if (!status.isDirectory() || status.isSymbolicLink() || normalize(await realpath(parent)) !== normalize(parent)) {
    throw code("OWNER_WABA_DAILY_AI_LEDGER_DIRECTORY_INVALID");
  }
  await chmod(parent, 0o700);
}
async function requirePlainFile(path: string): Promise<void> {
  const status = await lstat(path).catch(() => { throw code("OWNER_WABA_DAILY_AI_LEDGER_INVALID"); });
  if (!status.isFile() || status.isSymbolicLink() || status.nlink !== 1) throw code("OWNER_WABA_DAILY_AI_LEDGER_INVALID");
}

/** Persistent, content-free budget evidence. No contact, message, Brain or credential is stored. */
export class OwnerAiDailyBudgetLedger {
  #tail: Promise<unknown> = Promise.resolve();
  #snapshot: Ledger | null = null;
  readonly limitPath: string;
  constructor(readonly path: string, readonly now: () => Date = () => new Date()) { this.limitPath = `${path}.limit.json`; }
  async #limit(): Promise<number> {
    try { await requirePlainFile(this.limitPath); }
    catch (error) {
      try { await lstat(this.limitPath); } catch (cause) { if ((cause as NodeJS.ErrnoException).code === "ENOENT") return HARD_LIMIT_MICROS; }
      throw code("OWNER_WABA_DAILY_AI_LIMIT_INVALID");
    }
    try { return LimitSchema.parse(JSON.parse(await readFile(this.limitPath, "utf8"))).dailyLimitMicros; }
    catch { throw code("OWNER_WABA_DAILY_AI_LIMIT_INVALID"); }
  }
  async #serialized<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#tail.then(work, work); this.#tail = run.then(() => undefined, () => undefined); return run;
  }
  #fresh(): Ledger { const at = this.now(); return { version: 1, timeZone: "Asia/Singapore", day: singaporeDay(at), hardLimitMicros: HARD_LIMIT_MICROS,
    spentMicros: 0, reservations: [], halted: false, noticeCode: null, updatedAt: at.toISOString() }; }
  #rollover(value: Ledger): Ledger { const day = singaporeDay(this.now()); return value.day === day ? value : { ...this.#fresh(), day }; }
  async #read(): Promise<Ledger> {
    try { await requirePlainFile(this.path); }
    catch (error) {
      try { await lstat(this.path); } catch (cause) { if ((cause as NodeJS.ErrnoException).code === "ENOENT") return this.#fresh(); }
      throw error;
    }
    try { return this.#rollover(LedgerSchema.parse(JSON.parse(await readFile(this.path, "utf8")))); }
    catch (error) { if (error instanceof Error && error.message.startsWith("OWNER_WABA_")) throw error; throw code("OWNER_WABA_DAILY_AI_LEDGER_INVALID"); }
  }
  async #write(value: Ledger): Promise<void> {
    await requireParent(this.path); const checked = LedgerSchema.parse({ ...value, updatedAt: this.now().toISOString() });
    const temporary = `${this.path}.${randomUUID()}.tmp`; const handle = await open(temporary, "wx", 0o600);
    try { await handle.writeFile(`${JSON.stringify(checked)}\n`, "utf8"); await handle.sync(); } finally { await handle.close(); }
    await rename(temporary, this.path); await chmod(this.path, 0o600); this.#snapshot = checked;
  }
  async recover(): Promise<OwnerAiDailyBudgetStatus> { return this.#serialized(async () => {
    let value = await this.#read();
    if (value.reservations.length) value = { ...value, reservations: [], halted: true, noticeCode: "OWNER_WABA_DAILY_AI_USAGE_UNKNOWN" };
    await this.#write(value); return this.#view(value);
  }); }
  admitted(): boolean { return Boolean(this.#snapshot) && (this.#snapshot!.day !== singaporeDay(this.now()) || !this.#snapshot!.halted); }
  async reserve(maximumCostUsd: number): Promise<string> { return this.#serialized(async () => {
    let value = this.#rollover(await this.#read()); const maximumMicros = micros(maximumCostUsd);
    if (maximumMicros <= 0 || maximumMicros > HARD_LIMIT_MICROS) throw code("OWNER_WABA_DAILY_AI_COST_INVALID");
    const limit = await this.#limit();
    const reserved = value.reservations.reduce((sum, item) => sum + item.maximumMicros, 0);
    if (value.halted || value.spentMicros + reserved + maximumMicros > limit) {
      value = { ...value, halted: true, noticeCode: "OWNER_WABA_DAILY_AI_BUDGET_EXCEEDED" }; await this.#write(value);
      throw code("OWNER_WABA_DAILY_AI_BUDGET_EXCEEDED");
    }
    const reservation = { id: randomUUID(), maximumMicros, createdAt: this.now().toISOString() };
    value = { ...value, reservations: [...value.reservations, reservation] }; await this.#write(value); return reservation.id;
  }); }
  async settle(reservationId: string, actualCostUsd: number | null): Promise<OwnerAiDailyBudgetStatus> { return this.#serialized(async () => {
    let value = this.#rollover(await this.#read()); const reservation = value.reservations.find(item => item.id === reservationId);
    if (!reservation) throw code("OWNER_WABA_DAILY_AI_RESERVATION_NOT_FOUND");
    const reservations = value.reservations.filter(item => item.id !== reservationId);
    if (actualCostUsd === null || !Number.isFinite(actualCostUsd) || actualCostUsd < 0) {
      value = { ...value, reservations, halted: true, noticeCode: "OWNER_WABA_DAILY_AI_USAGE_UNKNOWN" }; await this.#write(value); return this.#view(value);
    }
    const actualMicros = micros(actualCostUsd);
    if (actualMicros > reservation.maximumMicros) {
      value = { ...value, reservations, halted: true, noticeCode: "OWNER_WABA_DAILY_AI_USAGE_UNKNOWN" };
      await this.#write(value); return this.#view(value);
    }
    const spentMicros = value.spentMicros + actualMicros;
    const limit = await this.#limit().catch(() => 0);
    value = spentMicros > limit
      ? { ...value, reservations, spentMicros: Math.min(spentMicros, HARD_LIMIT_MICROS), halted: true, noticeCode: "OWNER_WABA_DAILY_AI_BUDGET_EXCEEDED" }
      : { ...value, reservations, spentMicros };
    await this.#write(value); return this.#status(value, limit);
  }); }
  /** Sets the student's daily AI budget (USD 0.50-2.00, whole cents). Lowering takes effect at the next
   * reservation. A change never clears a stop that already happened today. */
  async setDailyLimit(limitUsd: number): Promise<OwnerAiDailyBudgetStatus> { return this.#serialized(async () => {
    if (!Number.isFinite(limitUsd)) throw code("OWNER_WABA_DAILY_AI_LIMIT_INVALID");
    const dailyLimitMicros = Math.round(limitUsd * 100) * 10_000;
    if (Math.abs(limitUsd * MICROS_PER_USD - dailyLimitMicros) > 1 || dailyLimitMicros < MINIMUM_LIMIT_MICROS || dailyLimitMicros > HARD_LIMIT_MICROS) {
      throw code("OWNER_WABA_DAILY_AI_LIMIT_INVALID");
    }
    await requireParent(this.limitPath);
    const checked = LimitSchema.parse({ version: 1, dailyLimitMicros, updatedAt: this.now().toISOString() });
    const temporary = `${this.limitPath}.${randomUUID()}.tmp`; const handle = await open(temporary, "wx", 0o600);
    try { await handle.writeFile(`${JSON.stringify(checked)}\n`, "utf8"); await handle.sync(); } finally { await handle.close(); }
    await rename(temporary, this.limitPath); await chmod(this.limitPath, 0o600);
    const value = this.#rollover(await this.#read()); await this.#write(value); return this.#status(value, dailyLimitMicros);
  }); }
  async usageUnknown(reservationId: string): Promise<OwnerAiDailyBudgetStatus> { return this.settle(reservationId, null); }
  async releaseBeforeHttp(reservationId: string): Promise<OwnerAiDailyBudgetStatus> { return this.#serialized(async () => {
    let value = this.#rollover(await this.#read());
    if (!value.reservations.some(item => item.id === reservationId)) throw code("OWNER_WABA_DAILY_AI_RESERVATION_NOT_FOUND");
    value = { ...value, reservations: value.reservations.filter(item => item.id !== reservationId) };
    await this.#write(value); return this.#view(value);
  }); }
  async recoverVerifiedNoHttp(input:{day:string;spentUsd:number}): Promise<OwnerAiDailyBudgetStatus> { return this.#serialized(async () => {
    let value = this.#rollover(await this.#read());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.day) || !Number.isFinite(input.spentUsd) || input.spentUsd < 0) {
      throw code("OWNER_WABA_DAILY_AI_RECOVERY_INPUT_INVALID");
    }
    if (value.day !== input.day || value.spentMicros !== micros(input.spentUsd)) throw code("OWNER_WABA_DAILY_AI_RECOVERY_STALE");
    if (value.noticeCode !== "OWNER_WABA_DAILY_AI_USAGE_UNKNOWN" || !value.halted || value.reservations.length) {
      throw code("OWNER_WABA_DAILY_AI_RECOVERY_NOT_ALLOWED");
    }
    value = { ...value, halted: false, noticeCode: null };
    await this.#write(value); return this.#view(value);
  }); }
  async status(): Promise<OwnerAiDailyBudgetStatus> { return this.#serialized(async () => {
    const value = this.#rollover(await this.#read()); const limit = await this.#limit(); await this.#write(value); return this.#status(value, limit);
  }); }
  /** Status for display; a corrupt limit file shows USD 0 (every reservation is refused). */
  async #view(value: Ledger): Promise<OwnerAiDailyBudgetStatus> { return this.#status(value, await this.#limit().catch(() => 0)); }
  #status(value: Ledger, limitMicros = HARD_LIMIT_MICROS): OwnerAiDailyBudgetStatus { return { timeZone: "Asia/Singapore", day: value.day, hardLimitUsd: 2,
    dailyLimitUsd: limitMicros / MICROS_PER_USD,
    spentUsd: value.spentMicros / MICROS_PER_USD, reservedUsd: value.reservations.reduce((sum, item) => sum + item.maximumMicros, 0) / MICROS_PER_USD,
    halted: value.halted, noticeCode: value.noticeCode, pendingReservations: value.reservations.length }; }
}
