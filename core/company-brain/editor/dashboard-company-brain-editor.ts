import { randomUUID } from "node:crypto";
import { z } from "zod";

import type { ApplicationDatabase, SqlExecutor } from "../../../database/database.js";
import { digestPortableCompanyBrainPackage, verifyPortableCompanyBrainPackageDigest } from "../../../schemas/company-brain/portable/v1/canonical-json.js";
import { PortableCompanyBrainPackageV1Schema, type PortableCompanyBrainPackageV1 } from "../../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { resolveAuthoritativeActiveCompanyBrain } from "../active-company-brain-resolver.js";
import { mapPortableCompanyBrainPackageToDraft, PortableCompanyBrainMappingError } from "../import/portable-company-brain-mapper.js";
import { PortableCompanyBrainImportError, PortableCompanyBrainImportService } from "../import/portable-company-brain-import.service.js";
import { detectPortableCompanyBrainSecurityFindings } from "../import/portable-company-brain-security.js";
import { dashboardDraftProvenance, recordDashboardDraft } from "./dashboard-draft-provenance.js";

// Dashboard edit of the ACTIVE Company Brain. No schema change: a new Portable package is derived
// from the ACTIVE source_snapshot (new packageId and brainRevision, integrity recomputed) and staged
// through the normal import, so review, activation and restore stay exactly as they are.
// The Dashboard is the source of truth after the first Portal import; a later Portal import that
// would replace Dashboard edits needs explicit confirmation.

export type EditorGroup = "products" | "pricing" | "schedule" | "faq" | "intro" | "selling";
interface EditableField { ref: string; group: EditorGroup; price: boolean }

/** Only the fields an Owner changes often. Price fields need the Owner's own confirmation. */
export const EDITABLE_FIELDS: readonly EditableField[] = Object.freeze([
  ...["main_offer", "offer_summary", "offer_includes", "offer_excludes", "product_variants", "other_offers"]
    .map(id => ({ ref: `products.${id}`, group: "products" as const, price: false })),
  ...["currency", "price", "price_packages", "taxes_fees", "promotion", "promotion_validity"]
    .map(id => ({ ref: `pricing.${id}`, group: "pricing" as const, price: true })),
  { ref: "products.availability", group: "schedule", price: false },
  ...["top_faq", "price_faq", "result_faq", "process_faq", "objections"]
    .map(id => ({ ref: `faq.${id}`, group: "faq" as const, price: id === "price_faq" })),
  { ref: "foundation.business_intro", group: "intro", price: false },
  ...["difference", "key_strengths", "why_customers_choose"]
    .map(id => ({ ref: `positioning.${id}`, group: "selling" as const, price: false })),
]);
const fieldByRef = new Map(EDITABLE_FIELDS.map(field => [field.ref, field]));

export const EDITOR_LIMITS = Object.freeze({ text: 10_000, items: 100, item: 2_000, changes: 40 });
/** Dashboard-made packages carry this brainRevision suffix; nothing else marks them. */
const dashboardRevision = /\+dashboard\.(\d+)$/;
export const isDashboardRevision = (revision: string | null | undefined) => typeof revision === "string" && dashboardRevision.test(revision);
const CONFIRMED_BY = "Owner (NexRep Dashboard)";

export class CompanyBrainEditorError extends Error {
  constructor(readonly code: string, readonly status = 409, readonly ref: string | null = null) { super(code); this.name = "CompanyBrainEditorError"; }
}

const controlChars = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
export const EditRequestSchema = z.object({
  baseVersionId: z.string().uuid(),
  basePackageDigest: z.string().regex(/^[a-f0-9]{64}$/),
  changes: z.array(z.object({
    ref: z.string().max(100),
    value: z.union([z.string().max(EDITOR_LIMITS.text * 2), z.array(z.string().max(EDITOR_LIMITS.item * 2)).max(EDITOR_LIMITS.items * 2)]),
    priceConfirmed: z.boolean().optional(),
  }).strict()).min(1).max(EDITOR_LIMITS.changes),
}).strict();
export type EditRequest = z.infer<typeof EditRequestSchema>;

type Answer = PortableCompanyBrainPackageV1["modules"][number]["answers"][number];
type Kind = "text" | "list";
const kindOf = (value: unknown): Kind | null => typeof value === "string" ? "text"
  : Array.isArray(value) && value.every(item => typeof item === "string") ? "list" : null;

function findAnswer(value: PortableCompanyBrainPackageV1, ref: string): Answer | null {
  const [moduleId, questionId] = ref.split(".");
  return value.modules.find(module => module.moduleId === moduleId)?.answers.find(answer => answer.questionId === questionId) ?? null;
}

function cleanValue(ref: string, kind: Kind, raw: string | string[]): string | string[] {
  if (kind === "text") {
    if (typeof raw !== "string") throw new CompanyBrainEditorError("COMPANY_BRAIN_EDIT_VALUE_INVALID", 400, ref);
    const text = raw.replace(/\r\n/g, "\n").trim();
    if (!text) throw new CompanyBrainEditorError("COMPANY_BRAIN_EDIT_VALUE_EMPTY", 400, ref);
    if (text.length > EDITOR_LIMITS.text) throw new CompanyBrainEditorError("COMPANY_BRAIN_EDIT_VALUE_TOO_LONG", 400, ref);
    if (controlChars.test(text)) throw new CompanyBrainEditorError("COMPANY_BRAIN_EDIT_VALUE_INVALID", 400, ref);
    return text;
  }
  if (!Array.isArray(raw)) throw new CompanyBrainEditorError("COMPANY_BRAIN_EDIT_VALUE_INVALID", 400, ref);
  const items = raw.map(item => item.replace(/\r\n/g, "\n").trim()).filter(Boolean);
  if (!items.length) throw new CompanyBrainEditorError("COMPANY_BRAIN_EDIT_VALUE_EMPTY", 400, ref);
  if (items.length > EDITOR_LIMITS.items || items.some(item => item.length > EDITOR_LIMITS.item)) throw new CompanyBrainEditorError("COMPANY_BRAIN_EDIT_VALUE_TOO_LONG", 400, ref);
  if (items.some(item => controlChars.test(item) || /\n/.test(item))) throw new CompanyBrainEditorError("COMPANY_BRAIN_EDIT_VALUE_INVALID", 400, ref);
  return items;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export interface EditorChange { ref: string; group: EditorGroup; question: string; price: boolean; kind: Kind; before: string | string[]; after: string | string[] }

export class DashboardCompanyBrainEditor {
  constructor(readonly database: ApplicationDatabase, readonly options: { now?: () => string; generateId?: () => string } = {}) {}
  #now() { return this.options.now?.() ?? new Date().toISOString(); }

  async #active(sql: SqlExecutor = this.database) {
    const active = await resolveAuthoritativeActiveCompanyBrain(sql);
    if (!active || active.source !== "PORTABLE_WORKSPACE_ACTIVATION" || !active.sourceSnapshot || !active.packageId || !active.packageDigest) {
      throw new CompanyBrainEditorError("COMPANY_BRAIN_EDIT_NO_ACTIVE_PORTABLE_BRAIN");
    }
    const parsed = PortableCompanyBrainPackageV1Schema.safeParse(active.sourceSnapshot);
    if (!parsed.success || !verifyPortableCompanyBrainPackageDigest(active.sourceSnapshot as PortableCompanyBrainPackageV1)) {
      throw new CompanyBrainEditorError("COMPANY_BRAIN_EDIT_SOURCE_INVALID");
    }
    const revision = (await sql.query<{ brainRevision: string }>(
      `SELECT brain_revision AS "brainRevision" FROM portable_company_brain_imports WHERE company_brain_version_id=$1`, [active.versionId])).rows[0]?.brainRevision ?? parsed.data.brainRevision;
    return { versionId: active.versionId, packageId: active.packageId, packageDigest: active.packageDigest, brainRevision: revision,
      snapshot: structuredClone(active.sourceSnapshot) as PortableCompanyBrainPackageV1 };
  }

  /** What the editor shows: the ACTIVE values of the editable fields and the version to edit against. */
  async editable() {
    const base = await this.#active();
    const fields = EDITABLE_FIELDS.flatMap(field => {
      const answer = findAnswer(base.snapshot, field.ref);
      const kind = answer ? kindOf(answer.structuredAnswer) : null;
      return answer && kind ? [{ ...field, kind, question: answer.question, value: answer.structuredAnswer as string | string[] }] : [];
    });
    return { base: { versionId: base.versionId, packageId: base.packageId, packageDigest: base.packageDigest, brainRevision: base.brainRevision },
      // Only a recorded Dashboard draft (packageId and digest matching) counts, never the revision text.
      origin: await dashboardDraftProvenance(this.database, base.versionId) ? "DASHBOARD" as const : "PORTAL" as const, fields, limits: EDITOR_LIMITS };
  }

  /** Builds the new package from the ACTIVE snapshot; nothing is written. */
  async #build(raw: unknown, sql: SqlExecutor = this.database) {
    const input = EditRequestSchema.parse(raw);
    const base = await this.#active(sql);
    // Version conflict: the Owner edited what they saw; if another version became ACTIVE since, stop.
    if (base.versionId !== input.baseVersionId || base.packageDigest !== input.basePackageDigest) throw new CompanyBrainEditorError("COMPANY_BRAIN_EDIT_STALE");
    const next = structuredClone(base.snapshot);
    const changes: EditorChange[] = [], seen = new Set<string>();
    for (const change of input.changes) {
      const field = fieldByRef.get(change.ref);
      if (!field) throw new CompanyBrainEditorError("COMPANY_BRAIN_EDIT_FIELD_NOT_EDITABLE", 400, change.ref);
      if (seen.has(change.ref)) throw new CompanyBrainEditorError("COMPANY_BRAIN_EDIT_DUPLICATE_FIELD", 400, change.ref);
      seen.add(change.ref);
      const answer = findAnswer(next, change.ref), kind = answer ? kindOf(answer.structuredAnswer) : null;
      if (!answer || !kind) throw new CompanyBrainEditorError("COMPANY_BRAIN_EDIT_FIELD_NOT_EDITABLE", 400, change.ref);
      const after = cleanValue(change.ref, kind, change.value);
      if (same(after, answer.structuredAnswer)) continue;
      // A price is only given to the AI as the Owner's own answer (HUMAN_ANSWER) after explicit confirmation.
      if (field.price && change.priceConfirmed !== true) throw new CompanyBrainEditorError("COMPANY_BRAIN_PRICE_CONFIRMATION_REQUIRED", 400, change.ref);
      changes.push({ ref: change.ref, group: field.group, question: answer.question, price: field.price, kind, before: answer.structuredAnswer as string | string[], after });
      answer.structuredAnswer = after;
      answer.originalAnswer = Array.isArray(after) ? after.join("\n") : after;
      answer.verification = "HUMAN_ANSWER";
    }
    if (!changes.length) throw new CompanyBrainEditorError("COMPANY_BRAIN_EDIT_NO_CHANGES", 400);
    const imports = (await sql.query<{ count: number }>("SELECT count(*)::int AS count FROM portable_company_brain_imports WHERE company_id=$1", [next.companyId])).rows[0]?.count ?? 0;
    const root = base.brainRevision.replace(dashboardRevision, "").slice(0, 60);
    next.packageId = this.options.generateId?.() ?? randomUUID();
    next.brainRevision = `${root}+dashboard.${imports + 1}`;
    next.confirmedAt = this.#now();
    next.verification = { ...next.verification, confirmedBy: CONFIRMED_BY };
    next.integrity = { ...next.integrity, digest: digestPortableCompanyBrainPackage(next) };
    // Run the same checks as the import, so the preview already shows what staging would refuse.
    const parsed = PortableCompanyBrainPackageV1Schema.safeParse(next);
    if (!parsed.success) throw new CompanyBrainEditorError("COMPANY_BRAIN_EDIT_VALUE_INVALID", 400);
    const security = detectPortableCompanyBrainSecurityFindings(parsed.data, []);
    if (security.length) throw new CompanyBrainEditorError("SECURITY_VIOLATION", 400, security[0]?.path ?? null);
    try { mapPortableCompanyBrainPackageToDraft(parsed.data); }
    catch (error) { if (error instanceof PortableCompanyBrainMappingError) throw new CompanyBrainEditorError(error.code, 400); throw error; }
    return { base, next, changes };
  }

  /** Before/after of every changed field and the new revision; writes nothing. */
  async preview(raw: unknown) {
    const { base, next, changes } = await this.#build(raw);
    return { base: { versionId: base.versionId, packageDigest: base.packageDigest, brainRevision: base.brainRevision },
      newBrainRevision: next.brainRevision, changes, priceChanges: changes.filter(change => change.price).map(change => change.ref) };
  }

  /** Stages the derived package as a new DRAFT; the Owner then reviews and activates it as usual. */
  async stage(raw: unknown) {
    const { base, next, changes } = await this.#build(raw);
    const at = this.#now();
    try {
      // In the transaction that creates the DRAFT: the base must still be ACTIVE, and the DRAFT is
      // created together with its immutable source record (base version and digest).
      const result = await new PortableCompanyBrainImportService(this.database, { now: () => at }).stage(next, {
        beforeInsert: async sql => {
          const active = await resolveAuthoritativeActiveCompanyBrain(sql, { includeContent: false });
          if (!active || active.versionId !== base.versionId || active.packageDigest !== base.packageDigest) throw new CompanyBrainEditorError("COMPANY_BRAIN_EDIT_STALE");
        },
        afterInsert: (sql, created) => recordDashboardDraft(sql, { ...created, baseVersionId: base.versionId,
          basePackageDigest: base.packageDigest, changedRefs: changes.map(change => change.ref) }, at),
      });
      if (result.outcome !== "DRAFT_CREATED") throw new CompanyBrainEditorError("COMPANY_BRAIN_EDIT_STALE");
      return { result, changes };
    } catch (error) {
      if (error instanceof PortableCompanyBrainImportError && (error.code === "BRAIN_REVISION_CONFLICT" || error.code === "PACKAGE_ID_CONFLICT" || error.code === "STORAGE_CONFLICT")) {
        throw new CompanyBrainEditorError("COMPANY_BRAIN_EDIT_STALE");
      }
      throw error;
    }
  }
}

/**
 * False when a Portal import would replace Dashboard edits (the ACTIVE brain, or a newer unactivated
 * draft, was made in the Dashboard) and the Owner has not confirmed. Re-sending the same package is fine.
 */
export async function portalImportAllowed(database: ApplicationDatabase, rawPackage: unknown, replaceConfirmed: boolean): Promise<boolean> {
  if (replaceConfirmed) return true;
  // Nothing in the file is trusted (a file can claim any "+dashboard.N" revision). An unreadable file is
  // left to the import, which refuses it anyway.
  const parsed = PortableCompanyBrainPackageV1Schema.safeParse(rawPackage);
  if (!parsed.success) return true;
  const digest = digestPortableCompanyBrainPackage(rawPackage as PortableCompanyBrainPackageV1);
  const rows = (await database.query<{ versionId: string; packageId: string; packageDigest: string; status: string }>(
    `SELECT v.id::text AS "versionId",i.package_id::text AS "packageId",i.package_digest AS "packageDigest",v.status
     FROM portable_company_brain_imports i JOIN company_brain_versions v ON v.id=i.company_brain_version_id
     ORDER BY i.imported_at DESC,i.id DESC`)).rows;
  // Re-sending a package that is already stored (same packageId and digest) changes nothing.
  if (rows.some(row => row.packageId === parsed.data.packageId && row.packageDigest === digest)) return true;
  const madeInDashboard = async (row: { versionId: string } | undefined) => Boolean(row && await dashboardDraftProvenance(database, row.versionId));
  const active = rows.find(row => row.status === "ACTIVE"), newest = rows[0];
  return !(await madeInDashboard(active) || (newest && newest.status !== "ACTIVE" && await madeInDashboard(newest)));
}
