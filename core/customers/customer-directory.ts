import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";

import type { ApplicationDatabase, SqlExecutor } from "../../database/database.js";

// Owner customer list with CSV import. No schema change: every row lives in the
// existing activity_events table under its own aggregate types.
//   CUSTOMER_RECORD   one row per customer, payload updated in place with a revision
//   CUSTOMER_KEY      one row per phone and per email; its id is derived from the
//                     normalized value, so the primary key keeps them unique
//   CUSTOMER_SETTINGS one row: status names, visible columns, custom field names
//   CUSTOMER_AUDIT    import and delete records without personal data
// Nothing here is read by AI employees or written to logs.

export const CUSTOMER_AGGREGATE_TYPES = ["CUSTOMER_RECORD", "CUSTOMER_KEY", "CUSTOMER_SETTINGS", "CUSTOMER_AUDIT"] as const;
const RECORD = "CUSTOMER_RECORD", KEY = "CUSTOMER_KEY", SETTINGS = "CUSTOMER_SETTINGS", AUDIT = "CUSTOMER_AUDIT";

export const CUSTOMER_STATUSES = ["NEW", "CONTACTED", "BOOKED", "WON", "LOST"] as const;
export type CustomerStatus = typeof CUSTOMER_STATUSES[number];
export const STANDARD_COLUMNS = ["name", "phone", "email", "submittedAt", "status", "notes", "origin", "createdAt", "updatedAt"] as const;
const IMPORT_TARGETS = ["name", "phone", "email", "submittedAt", "notes", "custom", "ignore"] as const;
export type ImportTarget = typeof IMPORT_TARGETS[number];
export const CUSTOMER_LIMITS = Object.freeze({
  customers: 10_000, importRows: 5_000, importChars: 2_000_000, columns: 60, customFields: 40,
  name: 120, notes: 2_000, customLabel: 60, customValue: 1_000, dateText: 100, statusLabel: 30,
});

export class CustomerError extends Error {
  constructor(readonly code: string, readonly status = 400, readonly details: Record<string, unknown> = {}) { super(code); }
}

export interface CustomerRecord {
  schema: "customer-v1"; revision: number; name: string; phone: string | null; email: string | null;
  submittedAt: string | null; submittedAtText: string | null; notes: string; status: CustomerStatus;
  custom: Record<string, string>; origin: "CSV_IMPORT" | "MANUAL"; createdAt: string; updatedAt: string;
}
export interface Customer extends CustomerRecord { id: string }
export interface CustomerSettings {
  schema: "customer-settings-v1"; revision: number; statusLabels: Partial<Record<CustomerStatus, string>>;
  visibleColumns: string[]; customFields: string[];
}

const DEFAULT_VISIBLE = ["name", "phone", "email", "submittedAt", "status"];
const nowIso = () => new Date().toISOString();
const sha256 = (value: string) => createHash("sha256").update(value, "utf8").digest("hex");

/** A UUID derived from content, so a primary-key conflict means "already taken". */
export function stableId(purpose: string, value: string): string {
  const bytes = createHash("sha256").update(`nexrep-customer-v1|${purpose}|${value}`, "utf8").digest();
  bytes[6] = (bytes[6]! & 0x0f) | 0x50;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}
const SETTINGS_ID = stableId("settings", "singleton");
const phoneKey = (phone: string) => stableId("phone", phone);
const emailKey = (email: string) => stableId("email", email);

// ---- normalization ----

const controlChars = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const sheetErrorCell = /^#(?:ERROR!|REF!|N\/A|VALUE!|NAME\?|DIV\/0!|NUM!|NULL!|SPILL!|CALC!)$/i;

export type PhoneResult = { e164: string; restoredZero: boolean } | "INVALID" | null;
/** Malaysia-first E.164. Google Sheets often drops the leading 0 or + of a phone number. */
export function normalizePhone(raw: string): PhoneResult {
  const value = raw.trim();
  if (!value) return null;
  if (/[^0-9+\s().\-]/.test(value) || value.indexOf("+") > 0) return "INVALID";
  const digits = value.replace(/\D/g, "");
  const international = (rest: string): PhoneResult => /^[1-9]\d{7,14}$/.test(rest) ? { e164: `+${rest}`, restoredZero: false } : "INVALID";
  if (value.startsWith("+")) return international(digits);
  if (digits.startsWith("00")) return international(digits.slice(2));
  if (/^60\d{8,10}$/.test(digits)) return { e164: `+${digits}`, restoredZero: false };
  if (/^0\d{8,10}$/.test(digits)) return { e164: `+60${digits.slice(1)}`, restoredZero: false };
  if (/^1\d{7,9}$/.test(digits)) return { e164: `+60${digits}`, restoredZero: true };
  return "INVALID";
}

export function normalizeEmail(raw: string): string | "INVALID" | null {
  const value = raw.trim().toLowerCase();
  if (!value) return null;
  return value.length <= 254 && /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\].]{2,}$/.test(value) ? value : "INVALID";
}

export type DateOrder = "DMY" | "MDY" | "YMD";
/** Returns a local date-time 'YYYY-MM-DDTHH:mm:ss' (no time zone), or null when it cannot be read safely. */
export function parseSheetDate(raw: string, order: DateOrder): string | null {
  const value = raw.trim();
  const iso = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/);
  const generic = value.match(/^(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{1,4})(?:[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([ap]\.?m\.?)?)?$/i);
  let year: number, month: number, day: number, hour = 0, minute = 0, second = 0, meridiem: string | undefined;
  if (iso) {
    [year, month, day] = [Number(iso[1]), Number(iso[2]), Number(iso[3])];
    [hour, minute, second] = [Number(iso[4] ?? 0), Number(iso[5] ?? 0), Number(iso[6] ?? 0)];
  } else if (generic) {
    const [a, b, c] = [Number(generic[1]), Number(generic[2]), Number(generic[3])];
    if (order === "YMD") [year, month, day] = [a, b, c];
    else if (order === "MDY") [month, day, year] = [a, b, c];
    else [day, month, year] = [a, b, c];
    [hour, minute, second, meridiem] = [Number(generic[4] ?? 0), Number(generic[5] ?? 0), Number(generic[6] ?? 0), generic[7]];
  } else return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour = hour % 12 + (/^p/i.test(meridiem) ? 12 : 0);
  }
  if (year < 1900 || year > 2100 || hour > 23 || minute > 59 || second > 59) return null;
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 19);
}

function cleanText(raw: string, max: number, field: string, multiline = false): string {
  const value = raw.trim();
  if (sheetErrorCell.test(value)) throw new CustomerError("SHEET_ERROR_CELL", 400, { field });
  if (controlChars.test(value) || (!multiline && /[\r\n]/.test(value))) throw new CustomerError("CONTROL_CHARS", 400, { field });
  if (value.length > max) throw new CustomerError("TOO_LONG", 400, { field, max });
  return value;
}

function cleanLabel(raw: string): string {
  const value = raw.trim().replace(/\s+/g, " ");
  if (!value || value.length > CUSTOMER_LIMITS.customLabel || controlChars.test(value)) throw new CustomerError("CUSTOM_FIELD_NAME_INVALID");
  return value;
}

// ---- CSV ----

export interface CsvRow { line: number; cells: string[] }
/** RFC 4180 CSV as Google Sheets downloads it: comma, double quotes, LF or CRLF, optional BOM. */
export function parseCsv(input: string): CsvRow[] {
  if (input.length > CUSTOMER_LIMITS.importChars) throw new CustomerError("IMPORT_FILE_TOO_LARGE", 413);
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  if (text.includes("�")) throw new CustomerError("IMPORT_NOT_UTF8");
  const rows: CsvRow[] = [];
  let cells: string[] = [], field = "", quoted = false, fieldStarted = false, line = 1, rowLine = 1;
  const endField = () => { cells.push(field); field = ""; fieldStarted = false; };
  const endRow = () => {
    endField();
    if (cells.some(cell => cell.trim() !== "")) rows.push({ line: rowLine, cells });
    if (rows.length > CUSTOMER_LIMITS.importRows + 1) throw new CustomerError("IMPORT_TOO_MANY_ROWS", 413, { max: CUSTOMER_LIMITS.importRows });
    cells = [];
  };
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (quoted) {
      if (char === "\"") {
        if (text[index + 1] === "\"") { field += "\""; index += 1; }
        else quoted = false;
      } else {
        if (char === "\n") line += 1;
        field += char;
      }
      continue;
    }
    if (char === "\"" && !fieldStarted) { quoted = true; fieldStarted = true; continue; }
    if (char === ",") { endField(); continue; }
    if (char === "\r" || char === "\n") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      endRow(); line += 1; rowLine = line; continue;
    }
    field += char; fieldStarted = true;
  }
  if (quoted) throw new CustomerError("IMPORT_CSV_MALFORMED", 400, { line: rowLine });
  if (field !== "" || cells.length) endRow();
  return rows;
}

const headerAliases: Array<[ImportTarget, RegExp]> = [
  ["name", /^(?:姓名|名字|全名|客户姓名|name|full ?name|your name)$/i],
  ["phone", /^(?:电话|手机|手机号码?|联系电话|电话号码|whats ?app|phone|mobile|phone number|contact number|tel)$/i],
  ["email", /^(?:email|e-mail|邮箱|电邮|电子邮件|电子邮箱|mail)$/i],
  ["submittedAt", /^(?:时间|日期|日期时间|提交时间|报名时间|timestamp|date|date ?time|submitted ?at|created ?at)$/i],
  ["notes", /^(?:备注|留言|说明|notes?|message|remarks?|comments?)$/i],
];
export function suggestTargets(headers: readonly string[]): ImportTarget[] {
  const used = new Set<ImportTarget>();
  return headers.map(header => {
    const match = headerAliases.find(([target, pattern]) => !used.has(target) && pattern.test(header.trim()));
    if (match) { used.add(match[0]); return match[0]; }
    return header.trim() ? "custom" : "ignore";
  });
}

export const ImportMappingSchema = z.object({
  targets: z.array(z.enum(IMPORT_TARGETS)).min(1).max(CUSTOMER_LIMITS.columns),
  dateOrder: z.enum(["DMY", "MDY", "YMD"]).default("DMY"),
  duplicateMode: z.enum(["SKIP", "UPDATE"]),
}).strict();
export type ImportMapping = z.infer<typeof ImportMappingSchema>;

export type RowStatus = "CREATE" | "UPDATE" | "SKIP_DUPLICATE" | "DUPLICATE_IN_FILE" | "CONFLICT" | "INVALID";
export interface RowResult {
  line: number; status: RowStatus; reasons: string[]; warnings: string[]; name: string | null;
  matchedCustomerId?: string; matchedRevision?: number; matchedBy?: "phone" | "email"; firstLine?: number;
}

interface PreparedRow {
  line: number; name: string; phone: string | null; email: string | null; submittedAt: string | null;
  submittedAtText: string | null; notes: string | null; custom: Record<string, string>; warnings: string[];
}

/** The existing custom field with the same name ignoring case, so "budget" in a CSV lands in "Budget". */
function canonicalField(label: string, customFields: readonly string[]): string | undefined {
  const lower = label.toLowerCase();
  return customFields.find(field => field.toLowerCase() === lower);
}

function headerLabels(headers: readonly string[], targets: readonly ImportTarget[], customFields: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return headers.map((header, index) => {
    if (targets[index] !== "custom") return "";
    const base = cleanLabel(header || `Column ${index + 1}`);
    const count = (seen.get(base.toLowerCase()) ?? 0) + 1;
    seen.set(base.toLowerCase(), count);
    const label = count === 1 ? base : `${base} (${count})`;
    return canonicalField(label, customFields) ?? label;
  });
}

function prepareRow(row: CsvRow, targets: readonly ImportTarget[], labels: readonly string[], order: DateOrder): PreparedRow | { line: number; reasons: string[] } {
  const reasons: string[] = [], warnings: string[] = [];
  const value = (target: ImportTarget) => { const index = targets.indexOf(target); return index < 0 ? "" : row.cells[index] ?? ""; };
  const guard = <T>(work: () => T, fallback: T): T => {
    try { return work(); } catch (error) { reasons.push(error instanceof CustomerError ? error.code : "INVALID"); return fallback; }
  };
  const name = guard(() => cleanText(value("name"), CUSTOMER_LIMITS.name, "name"), "");
  if (!name && !reasons.length) reasons.push("NAME_MISSING");
  const phone = guard(() => normalizePhone(cleanText(value("phone"), 40, "phone")), null);
  if (phone === "INVALID") reasons.push("PHONE_INVALID");
  else if (phone?.restoredZero) warnings.push("PHONE_LEADING_ZERO_RESTORED");
  const email = guard(() => normalizeEmail(cleanText(value("email"), 254, "email")), null);
  if (email === "INVALID") reasons.push("EMAIL_INVALID");
  if (!phone && !email && !reasons.some(reason => /PHONE|EMAIL/.test(reason))) reasons.push("NO_CONTACT");
  const dateText = guard(() => cleanText(value("submittedAt"), CUSTOMER_LIMITS.dateText, "submittedAt"), "");
  const submittedAt = dateText ? parseSheetDate(dateText, order) : null;
  if (dateText && !submittedAt) warnings.push("DATE_NOT_READ");
  const notes = targets.includes("notes") ? guard(() => cleanText(value("notes"), CUSTOMER_LIMITS.notes, "notes", true), "") : null;
  const custom: Record<string, string> = {};
  targets.forEach((target, index) => {
    if (target !== "custom") return;
    const cell = guard(() => cleanText(row.cells[index] ?? "", CUSTOMER_LIMITS.customValue, labels[index]!, true), "");
    if (cell) custom[labels[index]!] = cell;
  });
  if (row.cells.length > targets.length && row.cells.slice(targets.length).some(cell => cell.trim())) reasons.push("TOO_MANY_CELLS");
  if (reasons.length) return { line: row.line, reasons: [...new Set(reasons)] };
  return { line: row.line, name, phone: phone && phone !== "INVALID" ? phone.e164 : null, email: email && email !== "INVALID" ? email : null,
    submittedAt, submittedAtText: dateText || null, notes, custom, warnings };
}

// ---- manual input ----

const textField = (max: number) => z.string().max(max * 2).optional();
export const CustomerInputSchema = z.object({
  name: z.string().max(CUSTOMER_LIMITS.name * 2),
  phone: textField(40), email: textField(254), submittedAt: textField(CUSTOMER_LIMITS.dateText),
  notes: textField(CUSTOMER_LIMITS.notes), status: z.enum(CUSTOMER_STATUSES).optional(),
  custom: z.record(z.string().max(CUSTOMER_LIMITS.customLabel * 2), z.string().max(CUSTOMER_LIMITS.customValue * 2)).optional(),
}).strict();
export const CustomerUpdateSchema = CustomerInputSchema.extend({ revision: z.number().int().positive() }).strict();
export const CustomerListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  q: z.string().max(100).default(""),
  status: z.union([z.enum(CUSTOMER_STATUSES), z.literal("")]).default(""),
}).strict();
export const SettingsUpdateSchema = z.object({
  revision: z.number().int().nonnegative(),
  statusLabels: z.partialRecord(z.enum(CUSTOMER_STATUSES), z.string().max(CUSTOMER_LIMITS.statusLabel * 2).nullable()).optional(),
  visibleColumns: z.array(z.string().max(80)).max(STANDARD_COLUMNS.length + CUSTOMER_LIMITS.customFields).optional(),
  addCustomFields: z.array(z.string().max(CUSTOMER_LIMITS.customLabel * 2)).max(CUSTOMER_LIMITS.customFields).optional(),
}).strict();

function manualFields(input: z.infer<typeof CustomerInputSchema>, customFields: readonly string[]) {
  const name = cleanText(input.name, CUSTOMER_LIMITS.name, "name");
  if (!name) throw new CustomerError("NAME_MISSING");
  const phone = normalizePhone(cleanText(input.phone ?? "", 40, "phone"));
  if (phone === "INVALID") throw new CustomerError("PHONE_INVALID");
  const email = normalizeEmail(cleanText(input.email ?? "", 254, "email"));
  if (email === "INVALID") throw new CustomerError("EMAIL_INVALID");
  if (!phone && !email) throw new CustomerError("NO_CONTACT");
  const dateText = cleanText(input.submittedAt ?? "", CUSTOMER_LIMITS.dateText, "submittedAt");
  const custom: Record<string, string> = {};
  for (const [label, raw] of Object.entries(input.custom ?? {})) {
    const key = canonicalField(cleanLabel(label), customFields);
    if (!key) throw new CustomerError("CUSTOM_FIELD_UNKNOWN");
    const value = cleanText(raw, CUSTOMER_LIMITS.customValue, key, true);
    if (value) custom[key] = value;
  }
  return { name, phone: phone?.e164 ?? null, email, submittedAt: dateText ? parseSheetDate(dateText, "YMD") : null,
    submittedAtText: dateText || null, notes: cleanText(input.notes ?? "", CUSTOMER_LIMITS.notes, "notes", true), custom };
}

// ---- storage ----

type KeyMap = Map<string, string>; // key row id -> customer id

async function loadKeys(sql: SqlExecutor): Promise<KeyMap> {
  const rows = (await sql.query<{ id: string; customer: string }>(
    "SELECT id::text AS id, aggregate_id::text AS customer FROM activity_events WHERE aggregate_type=$1", [KEY])).rows;
  return new Map(rows.map(row => [row.id, row.customer]));
}

async function loadRecord(sql: SqlExecutor, id: string): Promise<CustomerRecord | null> {
  const row = (await sql.query<{ payload: CustomerRecord }>(
    "SELECT payload FROM activity_events WHERE id=$1 AND aggregate_type=$2", [id, RECORD])).rows[0];
  return row?.payload ?? null;
}

async function loadRecords(sql: SqlExecutor, ids: readonly string[]): Promise<Map<string, CustomerRecord>> {
  if (!ids.length) return new Map();
  const rows = (await sql.query<{ id: string; payload: CustomerRecord }>(
    "SELECT id::text AS id, payload FROM activity_events WHERE aggregate_type=$1 AND id::text IN (SELECT jsonb_array_elements_text($2::jsonb))",
    [RECORD, JSON.stringify([...new Set(ids)])])).rows;
  return new Map(rows.map(row => [row.id, row.payload]));
}

async function countCustomers(sql: SqlExecutor): Promise<number> {
  return (await sql.query<{ count: number }>("SELECT count(*)::int AS count FROM activity_events WHERE aggregate_type=$1", [RECORD])).rows[0]?.count ?? 0;
}

async function takeKey(sql: SqlExecutor, keyId: string, customerId: string, kind: "phone" | "email"): Promise<boolean> {
  const inserted = await sql.query(
    `INSERT INTO activity_events (id,schema_version,aggregate_type,aggregate_id,event_type,actor,payload,occurred_at)
     VALUES ($1,'1.0.0',$2,$3,$4,$5::jsonb,$6::jsonb,$7) ON CONFLICT (id) DO NOTHING RETURNING id`,
    [keyId, KEY, customerId, kind === "phone" ? "PHONE_TAKEN" : "EMAIL_TAKEN", JSON.stringify({ type: "OWNER" }), JSON.stringify({ kind }), nowIso()]);
  return inserted.rowCount === 1;
}

async function releaseKey(sql: SqlExecutor, keyId: string, customerId: string) {
  await sql.query("DELETE FROM activity_events WHERE id=$1 AND aggregate_type=$2 AND aggregate_id=$3", [keyId, KEY, customerId]);
}

/** Only the fixed code and which key matched: no id or name of the other customer. */
const duplicate = (matchedBy: "phone" | "email") => new CustomerError("CUSTOMER_DUPLICATE", 409, { matchedBy });

async function audit(sql: SqlExecutor, eventType: string, payload: Record<string, unknown>) {
  const id = randomUUID();
  await sql.query(
    `INSERT INTO activity_events (id,schema_version,aggregate_type,aggregate_id,event_type,actor,payload,occurred_at)
     VALUES ($1,'1.0.0',$2,$1,$3,$4::jsonb,$5::jsonb,$6)`,
    [id, AUDIT, eventType, JSON.stringify({ type: "OWNER" }), JSON.stringify(payload), nowIso()]);
}

/** Move a customer's phone/email keys from the old values to the new ones. False when a new value belongs to someone else. */
async function swapKeys(sql: SqlExecutor, id: string, before: { phone: string | null; email: string | null }, after: { phone: string | null; email: string | null }) {
  for (const kind of ["phone", "email"] as const) {
    const old = before[kind], next = after[kind];
    if (old === next) continue;
    if (next && !await takeKey(sql, kind === "phone" ? phoneKey(next) : emailKey(next), id, kind)) return { taken: kind };
    if (old) await releaseKey(sql, kind === "phone" ? phoneKey(old) : emailKey(old), id);
  }
  return { taken: null };
}

export class CustomerDirectory {
  constructor(private readonly database: ApplicationDatabase) {}

  async settings(sql: SqlExecutor = this.database): Promise<CustomerSettings> {
    const row = (await sql.query<{ payload: CustomerSettings }>(
      "SELECT payload FROM activity_events WHERE id=$1 AND aggregate_type=$2", [SETTINGS_ID, SETTINGS])).rows[0];
    return row?.payload ?? { schema: "customer-settings-v1", revision: 0, statusLabels: {}, visibleColumns: [...DEFAULT_VISIBLE], customFields: [] };
  }

  /** One page of customers, newest first, filtered on the server; `total` counts the filtered list. */
  async list(raw: unknown = {}) {
    const query = CustomerListQuerySchema.parse(raw);
    const text = query.q.trim().toLowerCase();
    // Phone search by digits, so "012-345" finds +6012345…; the leading 0 of a local number is dropped.
    const digits = text.replace(/\D/g, "").replace(/^0+/, "");
    const filter = [RECORD, query.status, text, digits.length >= 3 ? digits : ""];
    const where = `aggregate_type=$1 AND ($2='' OR payload->>'status'=$2)
      AND ($3='' OR position($3 in lower(coalesce(payload->>'name','') || ' ' || coalesce(payload->>'email',''))) > 0
        OR ($4<>'' AND position($4 in regexp_replace(coalesce(payload->>'phone',''), '[^0-9]', '', 'g')) > 0))`;
    const total = (await this.database.query<{ count: number }>(`SELECT count(*)::int AS count FROM activity_events WHERE ${where}`, filter)).rows[0]?.count ?? 0;
    const rows = (await this.database.query<{ id: string; payload: CustomerRecord }>(
      `SELECT id::text AS id, payload FROM activity_events WHERE ${where} ORDER BY occurred_at DESC, id LIMIT $5 OFFSET $6`,
      [...filter, query.pageSize, (query.page - 1) * query.pageSize])).rows;
    return { customers: rows.map(row => ({ id: row.id, ...row.payload })), total, totalAll: await countCustomers(this.database),
      page: query.page, pageSize: query.pageSize, pageCount: Math.max(1, Math.ceil(total / query.pageSize)),
      settings: await this.settings(), statuses: CUSTOMER_STATUSES, standardColumns: STANDARD_COLUMNS, limits: CUSTOMER_LIMITS };
  }

  async create(raw: unknown): Promise<Customer> {
    const input = CustomerInputSchema.parse(raw);
    return this.database.transaction(async sql => {
      const settings = await this.settings(sql);
      const fields = manualFields(input, settings.customFields);
      if (await countCustomers(sql) >= CUSTOMER_LIMITS.customers) throw new CustomerError("CUSTOMER_LIMIT_REACHED", 409);
      const id = randomUUID(), at = nowIso();
      if (fields.phone && !await takeKey(sql, phoneKey(fields.phone), id, "phone")) throw duplicate("phone");
      if (fields.email && !await takeKey(sql, emailKey(fields.email), id, "email")) throw duplicate("email");
      const record: CustomerRecord = { schema: "customer-v1", revision: 1, ...fields, notes: fields.notes,
        status: input.status ?? "NEW", origin: "MANUAL", createdAt: at, updatedAt: at };
      await this.#insertRecord(sql, id, record, "CUSTOMER_ADDED", at);
      return { id, ...record };
    });
  }

  async update(id: string, raw: unknown): Promise<Customer> {
    const input = CustomerUpdateSchema.parse(raw);
    return this.database.transaction(async sql => {
      const current = await loadRecord(sql, id);
      if (!current) throw new CustomerError("CUSTOMER_NOT_FOUND", 404);
      if (current.revision !== input.revision) throw new CustomerError("CUSTOMER_REVISION_CONFLICT", 409, { revision: current.revision });
      const fields = manualFields(input, (await this.settings(sql)).customFields);
      const swap = await swapKeys(sql, id, current, fields);
      if (swap.taken) throw duplicate(swap.taken);
      const next: CustomerRecord = { ...current, ...fields, status: input.status ?? current.status, revision: current.revision + 1, updatedAt: nowIso() };
      await this.#writeRecord(sql, id, next, current.revision);
      return { id, ...next };
    });
  }

  async remove(id: string, raw: unknown) {
    const { revision } = z.object({ revision: z.number().int().positive() }).strict().parse(raw);
    return this.database.transaction(async sql => {
      const current = await loadRecord(sql, id);
      if (!current) throw new CustomerError("CUSTOMER_NOT_FOUND", 404);
      if (current.revision !== revision) throw new CustomerError("CUSTOMER_REVISION_CONFLICT", 409, { revision: current.revision });
      await sql.query("DELETE FROM activity_events WHERE aggregate_type=$1 AND aggregate_id=$2", [KEY, id]);
      await sql.query("DELETE FROM activity_events WHERE id=$1 AND aggregate_type=$2", [id, RECORD]);
      await audit(sql, "CUSTOMER_DELETED", { customerId: id });
      return { status: "DELETED" as const, id };
    });
  }

  async updateSettings(raw: unknown): Promise<CustomerSettings> {
    const input = SettingsUpdateSchema.parse(raw);
    return this.database.transaction(async sql => {
      const current = await this.settings(sql);
      if (current.revision !== input.revision) throw new CustomerError("SETTINGS_REVISION_CONFLICT", 409, { revision: current.revision });
      const customFields = [...current.customFields];
      for (const label of input.addCustomFields ?? []) {
        const clean = cleanLabel(label);
        if (!customFields.some(item => item.toLowerCase() === clean.toLowerCase())) customFields.push(clean);
      }
      if (customFields.length > CUSTOMER_LIMITS.customFields) throw new CustomerError("CUSTOM_FIELD_LIMIT_REACHED", 409);
      const statusLabels = { ...current.statusLabels };
      for (const [status, label] of Object.entries(input.statusLabels ?? {}) as Array<[CustomerStatus, string | null]>) {
        const clean = label === null ? "" : cleanText(label, CUSTOMER_LIMITS.statusLabel, "statusLabel");
        if (clean) statusLabels[status] = clean; else delete statusLabels[status];
      }
      const allowed = new Set<string>([...STANDARD_COLUMNS, ...customFields.map(label => `custom:${label}`)]);
      const visibleColumns = input.visibleColumns ? [...new Set(input.visibleColumns)] : current.visibleColumns.filter(column => allowed.has(column));
      if (visibleColumns.some(column => !allowed.has(column))) throw new CustomerError("COLUMN_UNKNOWN");
      if (!visibleColumns.includes("name")) visibleColumns.unshift("name");
      const next: CustomerSettings = { schema: "customer-settings-v1", revision: current.revision + 1, statusLabels, visibleColumns, customFields };
      await this.#writeSettings(sql, next, current.revision);
      return next;
    });
  }

  /** Step 1: read the header row so the Owner can map columns. Writes nothing. */
  async importHeaders(raw: unknown) {
    const { csv } = z.object({ csv: z.string() }).strict().parse(raw);
    const rows = parseCsv(csv);
    const header = rows[0];
    if (!header) throw new CustomerError("IMPORT_EMPTY");
    if (header.cells.length > CUSTOMER_LIMITS.columns) throw new CustomerError("IMPORT_TOO_MANY_COLUMNS", 400, { max: CUSTOMER_LIMITS.columns });
    if (rows.length - 1 > CUSTOMER_LIMITS.importRows) throw new CustomerError("IMPORT_TOO_MANY_ROWS", 413, { max: CUSTOMER_LIMITS.importRows });
    const fileSha256 = sha256(csv);
    return { fileSha256, headers: header.cells.map(cell => cell.trim()), suggestedTargets: suggestTargets(header.cells),
      sample: rows.slice(1, 6).map(row => row.cells), rowCount: rows.length - 1,
      previouslyImportedAt: await this.#importedAt(this.database, fileSha256) };
  }

  /** Step 2: per-row result for the chosen mapping and duplicate mode. Writes nothing. */
  async importPreview(raw: unknown) {
    const { csv, mapping } = z.object({ csv: z.string(), mapping: ImportMappingSchema }).strict().parse(raw);
    return this.#analyze(this.database, csv, mapping);
  }

  /**
   * Step 3: write in one transaction. The analysis is redone inside the transaction;
   * if it no longer matches the preview the Owner saw, or any write fails, nothing is kept.
   */
  async importCommit(raw: unknown) {
    const input = z.object({ csv: z.string(), mapping: ImportMappingSchema, previewDigest: z.string().regex(/^[a-f0-9]{64}$/),
      acceptSkippedRows: z.boolean() }).strict().parse(raw);
    return this.database.transaction(async sql => {
      const analysis = await this.#analyze(sql, input.csv, input.mapping);
      if (analysis.previewDigest !== input.previewDigest) throw new CustomerError("IMPORT_PREVIEW_STALE", 409);
      const skipped = analysis.summary.INVALID + analysis.summary.CONFLICT + analysis.summary.DUPLICATE_IN_FILE;
      if (skipped && !input.acceptSkippedRows) throw new CustomerError("IMPORT_HAS_SKIPPED_ROWS", 409, { skipped });
      if (await countCustomers(sql) + analysis.summary.CREATE > CUSTOMER_LIMITS.customers) throw new CustomerError("CUSTOMER_LIMIT_REACHED", 409);
      const settings = await this.settings(sql);
      const newFields = analysis.customLabels.filter(label => !settings.customFields.some(item => item.toLowerCase() === label.toLowerCase()));
      if (settings.customFields.length + newFields.length > CUSTOMER_LIMITS.customFields) throw new CustomerError("CUSTOM_FIELD_LIMIT_REACHED", 409);
      const at = nowIso();
      for (const item of analysis.prepared) {
        if (item.result.status === "CREATE") {
          const id = randomUUID(), row = item.row;
          if (row.phone && !await takeKey(sql, phoneKey(row.phone), id, "phone")) throw new CustomerError("IMPORT_PREVIEW_STALE", 409, { line: row.line });
          if (row.email && !await takeKey(sql, emailKey(row.email), id, "email")) throw new CustomerError("IMPORT_PREVIEW_STALE", 409, { line: row.line });
          const record: CustomerRecord = { schema: "customer-v1", revision: 1, name: row.name, phone: row.phone, email: row.email,
            submittedAt: row.submittedAt, submittedAtText: row.submittedAtText, notes: row.notes ?? "", status: "NEW",
            custom: row.custom, origin: "CSV_IMPORT", createdAt: at, updatedAt: at };
          await this.#insertRecord(sql, id, record, "CUSTOMER_IMPORTED", at);
        } else if (item.result.status === "UPDATE") {
          const id = item.result.matchedCustomerId!, current = await loadRecord(sql, id);
          // Exactly the revision the Owner previewed; any edit since then stops the whole batch.
          if (!current || current.revision !== item.result.matchedRevision) throw new CustomerError("IMPORT_PREVIEW_STALE", 409, { line: item.row.line });
          const next = mergeImported(current, item.row, at);
          if ((await swapKeys(sql, id, current, next)).taken) throw new CustomerError("IMPORT_PREVIEW_STALE", 409, { line: item.row.line });
          await this.#writeRecord(sql, id, next, current.revision, "IMPORT_PREVIEW_STALE");
        }
      }
      if (newFields.length) {
        const visible = settings.visibleColumns;
        await this.#writeSettings(sql, { ...settings, revision: settings.revision + 1, customFields: [...settings.customFields, ...newFields],
          visibleColumns: visible }, settings.revision, "IMPORT_PREVIEW_STALE");
      }
      await audit(sql, "CUSTOMER_IMPORT_COMMITTED", { fileSha256: analysis.fileSha256, summary: analysis.summary,
        duplicateMode: input.mapping.duplicateMode, rows: analysis.rows.length });
      return { status: "IMPORTED" as const, fileSha256: analysis.fileSha256, summary: analysis.summary, rows: analysis.rows };
    });
  }

  async #analyze(sql: SqlExecutor, csv: string, mapping: ImportMapping) {
    const rows = parseCsv(csv);
    const header = rows[0];
    if (!header) throw new CustomerError("IMPORT_EMPTY");
    if (header.cells.length > CUSTOMER_LIMITS.columns) throw new CustomerError("IMPORT_TOO_MANY_COLUMNS", 400, { max: CUSTOMER_LIMITS.columns });
    if (rows.length - 1 > CUSTOMER_LIMITS.importRows) throw new CustomerError("IMPORT_TOO_MANY_ROWS", 413, { max: CUSTOMER_LIMITS.importRows });
    const { targets } = mapping;
    if (targets.length !== header.cells.length) throw new CustomerError("IMPORT_MAPPING_INVALID", 400, { reason: "COLUMN_COUNT" });
    for (const target of ["name", "phone", "email", "submittedAt", "notes"] as const) {
      if (targets.filter(item => item === target).length > 1) throw new CustomerError("IMPORT_MAPPING_INVALID", 400, { reason: "DUPLICATE_TARGET", target });
    }
    if (!targets.includes("name")) throw new CustomerError("IMPORT_MAPPING_INVALID", 400, { reason: "NAME_REQUIRED" });
    if (!targets.includes("phone") && !targets.includes("email")) throw new CustomerError("IMPORT_MAPPING_INVALID", 400, { reason: "CONTACT_REQUIRED" });
    const settings = await this.settings(sql);
    const labels = headerLabels(header.cells, targets, settings.customFields);
    const keys = await loadKeys(sql);
    const seenInFile = new Map<string, number>();
    const results: RowResult[] = [];
    const prepared: Array<{ row: PreparedRow; result: RowResult }> = [];
    for (const row of rows.slice(1)) {
      const item = prepareRow(row, targets, labels, mapping.dateOrder);
      if ("reasons" in item) { results.push({ line: item.line, status: "INVALID", reasons: item.reasons, warnings: [], name: null }); continue; }
      const fileKeys = [item.phone && `phone:${item.phone}`, item.email && `email:${item.email}`].filter((key): key is string => Boolean(key));
      const firstLine = fileKeys.map(key => seenInFile.get(key)).find((value): value is number => value !== undefined);
      if (firstLine !== undefined) {
        results.push({ line: item.line, status: "DUPLICATE_IN_FILE", reasons: ["DUPLICATE_IN_FILE"], warnings: item.warnings, name: item.name, firstLine });
        continue;
      }
      for (const key of fileKeys) seenInFile.set(key, item.line);
      const byPhone = item.phone ? keys.get(phoneKey(item.phone)) : undefined;
      const byEmail = item.email ? keys.get(emailKey(item.email)) : undefined;
      let result: RowResult;
      if (byPhone && byEmail && byPhone !== byEmail) {
        result = { line: item.line, status: "CONFLICT", reasons: ["PHONE_AND_EMAIL_BELONG_TO_DIFFERENT_CUSTOMERS"], warnings: item.warnings, name: item.name };
      } else if (byPhone || byEmail) {
        const matched = (byPhone ?? byEmail)!, matchedBy = byPhone ? "phone" as const : "email" as const;
        // In update mode a new phone or email must not belong to a third customer.
        const otherPhone = item.phone ? keys.get(phoneKey(item.phone)) : undefined, otherEmail = item.email ? keys.get(emailKey(item.email)) : undefined;
        const clash = [otherPhone, otherEmail].some(owner => owner && owner !== matched);
        result = clash
          ? { line: item.line, status: "CONFLICT", reasons: ["PHONE_AND_EMAIL_BELONG_TO_DIFFERENT_CUSTOMERS"], warnings: item.warnings, name: item.name }
          : { line: item.line, status: mapping.duplicateMode === "UPDATE" ? "UPDATE" : "SKIP_DUPLICATE", reasons: [], warnings: item.warnings,
            name: item.name, matchedCustomerId: matched, matchedBy };
      } else {
        result = { line: item.line, status: "CREATE", reasons: [], warnings: item.warnings, name: item.name };
      }
      results.push(result);
      if (result.status === "CREATE" || result.status === "UPDATE") prepared.push({ row: item, result });
    }
    // The digest binds each matched customer's revision and content, and the settings revision
    // (custom field names), so any change after the preview makes the commit stale.
    const matched = await loadRecords(sql, results.flatMap(item => item.matchedCustomerId ? [item.matchedCustomerId] : []));
    const matchedState = results.map(item => {
      if (!item.matchedCustomerId) return null;
      const record = matched.get(item.matchedCustomerId);
      item.matchedRevision = record?.revision ?? 0;
      return [item.matchedRevision, record ? sha256(JSON.stringify(record)) : null];
    });
    const summary: Record<RowStatus, number> = { CREATE: 0, UPDATE: 0, SKIP_DUPLICATE: 0, DUPLICATE_IN_FILE: 0, CONFLICT: 0, INVALID: 0 };
    for (const result of results) summary[result.status] += 1;
    const fileSha256 = sha256(csv);
    const customLabels = labels.filter(Boolean);
    const previewDigest = sha256(JSON.stringify({ fileSha256, mapping, settingsRevision: settings.revision,
      results: results.map((item, index) => [item.line, item.status, item.matchedCustomerId ?? null, matchedState[index]]) }));
    return { fileSha256, previewDigest, summary, rows: results, customLabels, prepared,
      previouslyImportedAt: await this.#importedAt(sql, fileSha256) };
  }

  async #importedAt(sql: SqlExecutor, fileSha256: string): Promise<string | null> {
    const row = (await sql.query<{ at: string }>(
      "SELECT occurred_at::text AS at FROM activity_events WHERE aggregate_type=$1 AND event_type='CUSTOMER_IMPORT_COMMITTED' AND payload->>'fileSha256'=$2 ORDER BY occurred_at DESC LIMIT 1",
      [AUDIT, fileSha256])).rows[0];
    return row?.at ?? null;
  }

  async #insertRecord(sql: SqlExecutor, id: string, record: CustomerRecord, eventType: string, at: string) {
    await sql.query(
      `INSERT INTO activity_events (id,schema_version,aggregate_type,aggregate_id,event_type,actor,payload,occurred_at)
       VALUES ($1,'1.0.0',$2,$1,$3,$4::jsonb,$5::jsonb,$6)`,
      [id, RECORD, eventType, JSON.stringify({ type: "OWNER" }), JSON.stringify(record), at]);
  }

  async #writeRecord(sql: SqlExecutor, id: string, record: CustomerRecord, expectedRevision: number, conflictCode = "CUSTOMER_REVISION_CONFLICT") {
    const updated = await sql.query(
      "UPDATE activity_events SET payload=$3::jsonb WHERE id=$1 AND aggregate_type=$2 AND (payload->>'revision')::int=$4",
      [id, RECORD, JSON.stringify(record), expectedRevision]);
    if (updated.rowCount !== 1) throw new CustomerError(conflictCode, 409);
  }

  async #writeSettings(sql: SqlExecutor, settings: CustomerSettings, expectedRevision: number, conflictCode = "SETTINGS_REVISION_CONFLICT") {
    if (expectedRevision === 0) {
      const inserted = await sql.query(
        `INSERT INTO activity_events (id,schema_version,aggregate_type,aggregate_id,event_type,actor,payload,occurred_at)
         VALUES ($1,'1.0.0',$2,$1,'CUSTOMER_SETTINGS_SAVED',$3::jsonb,$4::jsonb,$5) ON CONFLICT (id) DO NOTHING RETURNING id`,
        [SETTINGS_ID, SETTINGS, JSON.stringify({ type: "OWNER" }), JSON.stringify(settings), nowIso()]);
      if (inserted.rowCount !== 1) throw new CustomerError(conflictCode, 409);
      return;
    }
    const updated = await sql.query(
      "UPDATE activity_events SET payload=$3::jsonb WHERE id=$1 AND aggregate_type=$2 AND (payload->>'revision')::int=$4",
      [SETTINGS_ID, SETTINGS, JSON.stringify(settings), expectedRevision]);
    if (updated.rowCount !== 1) throw new CustomerError(conflictCode, 409);
  }
}

/** Update mode: non-empty imported values replace the old ones; status and other custom fields stay. */
function mergeImported(current: CustomerRecord, row: PreparedRow, at: string): CustomerRecord {
  return { ...current, name: row.name, phone: row.phone ?? current.phone, email: row.email ?? current.email,
    submittedAt: row.submittedAtText ? row.submittedAt : current.submittedAt, submittedAtText: row.submittedAtText ?? current.submittedAtText,
    notes: row.notes ? row.notes : current.notes, custom: { ...current.custom, ...row.custom },
    revision: current.revision + 1, updatedAt: at };
}
