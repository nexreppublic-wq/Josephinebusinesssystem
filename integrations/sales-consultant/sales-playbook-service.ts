import { createHash, randomUUID } from "node:crypto";

import type { ApplicationDatabase, SqlExecutor } from "../../database/database.js";
import { resolveAuthoritativeActiveCompanyBrain } from "../../core/company-brain/active-company-brain-resolver.js";
import { canonicalizeJson } from "../../schemas/company-brain/portable/v1/canonical-json.js";
import type { PortableJsonValue } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import {
  PLAYBOOK_CODE_FORMAT, PLAYBOOK_MONETARY, SALES_PLAYBOOK_TEMPLATES, SALES_WORKFLOW_PLAYBOOK_VERSION, SalesPlaybookDefinitionSchema,
  resolveSalesPlaybookFields, salesPlaybookDefinition, type SalesPlaybookDefinition, type SalesPlaybookIssue,
} from "./sales-playbook.js";

/**
 * Sales playbook lifecycle (sales_workflow_versions, definition schema 1.1.0): the same table, statuses, approval
 * and activation event tables as the legacy workflow editor, bound to the ACTIVE Company Brain version, but without
 * the legacy Frozen Student runtime readiness gate (FOLLOW_UP_POLICY and other frozen Sales facts). The legacy
 * service never reads these rows. Owner WhatsApp AI reads only the ACTIVE playbook. Zero schema change.
 */
export class SalesPlaybookError extends Error {
  // v2.3.3: `issue` names the field, line and reason (fixed values) so the form can say what to fix.
  constructor(readonly code: string, readonly issue: SalesPlaybookIssue | null = null) {
    super("Sales playbook operation rejected by a safety contract."); this.name = "SalesPlaybookError";
  }
}
function fail(code: string, issue: SalesPlaybookIssue | null = null): never { throw new SalesPlaybookError(code, issue); }

export type SalesPlaybookStatus = "DRAFT" | "PREVIEWED" | "HUMAN_APPROVED" | "ACTIVE" | "SUPERSEDED";
export interface SalesPlaybookRecord {
  workflowId: string; companyId: string; version: number; name: string; status: SalesPlaybookStatus;
  naturalLanguageIntent: string; definition: SalesPlaybookDefinition;
  sourceCompanyBrainVersionId: string; sourceCompanyBrainDigest: string; configurationDigest: string;
  createdBy: string; createdAt: string; previewedAt: string | null; approvedAt: string | null;
  activatedAt: string | null; supersededAt: string | null;
}
type Row = Omit<SalesPlaybookRecord, "definition" | "createdAt" | "previewedAt" | "approvedAt" | "activatedAt" | "supersededAt"> & {
  definition: unknown; createdAt: Date | string; previewedAt: Date | string | null; approvedAt: Date | string | null;
  activatedAt: Date | string | null; supersededAt: Date | string | null;
};

export function salesPlaybookConfigurationDigest(definition: unknown): string {
  return createHash("sha256").update(canonicalizeJson(definition as PortableJsonValue), "utf8").digest("hex");
}
const iso = (value: Date | string | null) => value === null ? null : value instanceof Date ? value.toISOString() : new Date(value).toISOString();
const PLAYBOOK_ONLY = `definition->>'schemaVersion' = '${SALES_WORKFLOW_PLAYBOOK_VERSION}'`;
const select = `SELECT workflow_id::text AS "workflowId",company_id::text AS "companyId",version,name,status,
  natural_language_intent AS "naturalLanguageIntent",definition,
  source_company_brain_version_id::text AS "sourceCompanyBrainVersionId",source_company_brain_digest AS "sourceCompanyBrainDigest",
  configuration_digest AS "configurationDigest",created_by AS "createdBy",created_at AS "createdAt",previewed_at AS "previewedAt",
  approved_at AS "approvedAt",activated_at AS "activatedAt",superseded_at AS "supersededAt" FROM sales_workflow_versions`;

function mapRow(row: Row): SalesPlaybookRecord {
  let definition: SalesPlaybookDefinition;
  try { definition = SalesPlaybookDefinitionSchema.parse(row.definition); } catch { fail("PLAYBOOK_DEFINITION_INVALID"); }
  return { ...row, definition, createdAt: iso(row.createdAt)!, previewedAt: iso(row.previewedAt), approvedAt: iso(row.approvedAt),
    activatedAt: iso(row.activatedAt), supersededAt: iso(row.supersededAt) };
}

/** v2.3.3 (Owner decision 2026-11-09): the description is optional (the name stands in, because the column must not be
 * blank) and only a money amount or code-like text is refused. The description is shown in the version history only;
 * the WhatsApp AI never reads it, and prices still come only from Company Brain. */
function assertIntent(intent: string, name: string): string {
  const normalized = intent.trim() || name.trim();
  if (!normalized) fail("WORKFLOW_DESCRIPTION_REQUIRED");
  if (PLAYBOOK_CODE_FORMAT.test(normalized) || /"steps"\s*:/iu.test(normalized)) {
    fail("INTERNAL_JSON_NOT_ACCEPTED", { field: "description", line: null, reason: "CODE_FORMAT", limit: null });
  }
  if (PLAYBOOK_MONETARY.test(normalized)) fail("BUSINESS_FACT_OVERRIDE_FORBIDDEN", { field: "description", line: null, reason: "MONEY", limit: null });
  return normalized;
}

export class SalesPlaybookService {
  readonly #clock: () => string;
  readonly #idFactory: () => string;
  constructor(readonly database: ApplicationDatabase, options: { clock?: () => string; idFactory?: () => string } = {}) {
    this.#clock = options.clock ?? (() => new Date().toISOString());
    this.#idFactory = options.idFactory ?? randomUUID;
  }

  /** The current ACTIVE Company Brain of this company: the only binding a playbook may carry. */
  async #brain(companyId: string, sql: SqlExecutor = this.database): Promise<{ versionId: string; digest: string }> {
    const brain = await resolveAuthoritativeActiveCompanyBrain(sql);
    if (!brain || brain.companyId !== companyId) fail("PLAYBOOK_ACTIVE_BRAIN_REQUIRED");
    const digest = brain.brainDigest ?? brain.checksumSha256;
    if (!/^[0-9a-f]{64}$/.test(digest ?? "")) fail("PLAYBOOK_ACTIVE_BRAIN_REQUIRED");
    return { versionId: brain.versionId, digest };
  }

  #validate(record: SalesPlaybookRecord, brain: { versionId: string; digest: string }) {
    if (record.sourceCompanyBrainVersionId !== brain.versionId || record.sourceCompanyBrainDigest !== brain.digest) {
      fail("PLAYBOOK_ACTIVE_BRAIN_BINDING_STALE");
    }
    SalesPlaybookDefinitionSchema.parse(record.definition);
    if (record.configurationDigest !== salesPlaybookConfigurationDigest(record.definition)) fail("PLAYBOOK_DIGEST_MISMATCH");
  }

  async #insert(sql: SqlExecutor, input: { companyId: string; name: string; intent: string; status: "DRAFT" | "PREVIEWED";
    definition: SalesPlaybookDefinition; brain: { versionId: string; digest: string }; actorId: string }): Promise<SalesPlaybookRecord> {
    const workflowId = this.#idFactory(), at = this.#clock();
    const version = (await sql.query<{ next: number }>(
      "SELECT COALESCE(max(version),0)::int + 1 AS next FROM sales_workflow_versions WHERE company_id=$1", [input.companyId])).rows[0]?.next ?? 1;
    await sql.query(`INSERT INTO sales_workflow_versions (workflow_id,company_id,version,name,source,status,natural_language_intent,definition,
        source_company_brain_version_id,source_company_brain_digest,configuration_digest,created_by,created_at,previewed_at,
        approved_at,activated_at,superseded_at)
      VALUES ($1,$2,$3,$4,'CUSTOM',$5,$6,$7::jsonb,$8,$9,$10,$11,$12,$13,NULL,NULL,NULL)`,
      [workflowId, input.companyId, version, input.name, input.status, input.intent, JSON.stringify(input.definition),
        input.brain.versionId, input.brain.digest, salesPlaybookConfigurationDigest(input.definition), input.actorId, at,
        input.status === "PREVIEWED" ? at : null]);
    const created = await this.get(input.companyId, workflowId, sql);
    if (!created) fail("PLAYBOOK_NOT_PERSISTED");
    return created;
  }

  #definitionFrom(raw: unknown): SalesPlaybookDefinition {
    const resolved = resolveSalesPlaybookFields(raw);
    if (!resolved.ok) fail(resolved.code, resolved.issue);
    return salesPlaybookDefinition(resolved.value);
  }

  async createDraft(input: { companyId: string; name: string; naturalLanguageIntent: string; actorId: string; playbook: unknown }) {
    const intent = assertIntent(input.naturalLanguageIntent, input.name), definition = this.#definitionFrom(input.playbook);
    const brain = await this.#brain(input.companyId);
    return this.database.transaction(sql => this.#insert(sql, { companyId: input.companyId, name: input.name.trim(), intent,
      status: "DRAFT", definition, brain, actorId: input.actorId }));
  }

  async reviseDraft(input: { companyId: string; workflowId: string; name: string; naturalLanguageIntent: string; actorId: string; playbook: unknown }) {
    const existing = await this.get(input.companyId, input.workflowId);
    if (!existing || !["DRAFT", "PREVIEWED"].includes(existing.status)) fail("WORKFLOW_NOT_EDITABLE");
    const intent = assertIntent(input.naturalLanguageIntent, input.name), definition = this.#definitionFrom(input.playbook);
    const brain = await this.#brain(input.companyId);
    return this.database.transaction(async sql => {
      await sql.query(`UPDATE sales_workflow_versions SET status='SUPERSEDED',superseded_at=$3
        WHERE company_id=$1 AND workflow_id=$2 AND status IN ('DRAFT','PREVIEWED') AND ${PLAYBOOK_ONLY}`,
        [input.companyId, input.workflowId, this.#clock()]);
      return this.#insert(sql, { companyId: input.companyId, name: input.name.trim(), intent, status: "DRAFT", definition, brain,
        actorId: input.actorId });
    });
  }

  async preview(companyId: string, workflowId: string) {
    const current = await this.get(companyId, workflowId);
    if (!current || current.status !== "DRAFT") fail("WORKFLOW_PREVIEW_TRANSITION_INVALID");
    this.#validate(current, await this.#brain(companyId));
    await this.database.query(`UPDATE sales_workflow_versions SET status='PREVIEWED',previewed_at=$3
      WHERE company_id=$1 AND workflow_id=$2 AND status='DRAFT' AND ${PLAYBOOK_ONLY}`, [companyId, workflowId, this.#clock()]);
    return (await this.get(companyId, workflowId))!;
  }

  async approve(input: { companyId: string; workflowId: string; reviewerId: string; note?: string }) {
    const current = await this.get(input.companyId, input.workflowId);
    if (!current || current.status !== "PREVIEWED") fail("WORKFLOW_APPROVAL_TRANSITION_INVALID");
    this.#validate(current, await this.#brain(input.companyId));
    const at = this.#clock();
    await this.database.transaction(async sql => {
      const updated = await sql.query(`UPDATE sales_workflow_versions SET status='HUMAN_APPROVED',approved_at=$3
        WHERE company_id=$1 AND workflow_id=$2 AND status='PREVIEWED' AND ${PLAYBOOK_ONLY}`, [input.companyId, input.workflowId, at]);
      if (updated.rowCount !== 1) fail("WORKFLOW_APPROVAL_TRANSITION_INVALID");
      await sql.query(`INSERT INTO sales_workflow_approval_events (approval_event_id,workflow_id,company_id,workflow_version,
          configuration_digest,reviewer_id,reviewer_authority,decision,note,approved_at)
        VALUES ($1,$2,$3,$4,$5,$6,'WORKSPACE_OWNER','APPROVED',$7,$8)`,
        [this.#idFactory(), current.workflowId, input.companyId, current.version, current.configurationDigest, input.reviewerId,
          input.note?.trim() ?? "", at]);
    });
    return (await this.get(input.companyId, input.workflowId))!;
  }

  async activate(input: { companyId: string; workflowId: string; actorId: string }) {
    const current = await this.get(input.companyId, input.workflowId);
    if (!current || current.status !== "HUMAN_APPROVED") fail("WORKFLOW_ACTIVATION_TRANSITION_INVALID");
    const brain = await this.#brain(input.companyId);
    this.#validate(current, brain);
    const approvals = await this.database.query<{ count: number }>(`SELECT count(*)::int AS count FROM sales_workflow_approval_events
      WHERE workflow_id=$1 AND configuration_digest=$2`, [current.workflowId, current.configurationDigest]);
    if (approvals.rows[0]?.count !== 1) fail("WORKFLOW_HUMAN_APPROVAL_EVIDENCE_MISSING");
    const at = this.#clock();
    await this.database.transaction(async sql => {
      // One ACTIVE sales configuration per company (database index): activating supersedes whatever is ACTIVE.
      await sql.query("UPDATE sales_workflow_versions SET status='SUPERSEDED',superseded_at=$2 WHERE company_id=$1 AND status='ACTIVE'",
        [input.companyId, at]);
      const activated = await sql.query(`UPDATE sales_workflow_versions SET status='ACTIVE',activated_at=$3
        WHERE company_id=$1 AND workflow_id=$2 AND status='HUMAN_APPROVED' AND ${PLAYBOOK_ONLY}`, [input.companyId, input.workflowId, at]);
      if (activated.rowCount !== 1) fail("WORKFLOW_ACTIVATION_RACE");
      await sql.query(`INSERT INTO sales_workflow_activation_events (activation_event_id,company_id,action,workflow_id,workflow_version,
          configuration_digest,source_company_brain_version_id,actor_id,actor_authority,activated_at)
        VALUES ($1,$2,'ACTIVATE_CUSTOM',$3,$4,$5,$6,$7,'WORKSPACE_OWNER',$8)`,
        [this.#idFactory(), input.companyId, current.workflowId, current.version, current.configurationDigest, brain.versionId, input.actorId, at]);
    });
    return (await this.get(input.companyId, input.workflowId))!;
  }

  /** Stops the ACTIVE playbook (WhatsApp AI returns to its behavior without a playbook). Audited, never deletes. */
  async deactivate(input: { companyId: string; actorId: string }) {
    const active = await this.active(input.companyId);
    if (!active) fail("PLAYBOOK_NOT_ACTIVE");
    const brain = await this.#brain(input.companyId), at = this.#clock();
    await this.database.transaction(async sql => {
      const updated = await sql.query(`UPDATE sales_workflow_versions SET status='SUPERSEDED',superseded_at=$3
        WHERE company_id=$1 AND workflow_id=$2 AND status='ACTIVE' AND ${PLAYBOOK_ONLY}`, [input.companyId, active.workflowId, at]);
      if (updated.rowCount !== 1) fail("WORKFLOW_ACTIVATION_RACE");
      await sql.query(`INSERT INTO sales_workflow_activation_events (activation_event_id,company_id,action,workflow_id,workflow_version,
          configuration_digest,source_company_brain_version_id,actor_id,actor_authority,activated_at)
        VALUES ($1,$2,'RESET_TO_COMPANY_BRAIN_DEFAULT',NULL,NULL,$3,$4,$5,'WORKSPACE_OWNER',$6)`,
        [this.#idFactory(), input.companyId, active.configurationDigest, brain.versionId, input.actorId, at]);
    });
    return this.workspace(input.companyId);
  }

  /** Copies an approved earlier playbook as a new PREVIEWED version; it must be approved again before activation. */
  async prepareRestore(input: { companyId: string; workflowId: string; actorId: string }) {
    const previous = await this.get(input.companyId, input.workflowId);
    if (!previous || !["HUMAN_APPROVED", "ACTIVE", "SUPERSEDED"].includes(previous.status) || previous.approvedAt === null) {
      fail("WORKFLOW_RESTORE_SOURCE_NOT_APPROVED");
    }
    const brain = await this.#brain(input.companyId);
    if (previous.sourceCompanyBrainVersionId !== brain.versionId || previous.sourceCompanyBrainDigest !== brain.digest) {
      fail("WORKFLOW_RESTORE_BRAIN_BINDING_STALE");
    }
    SalesPlaybookDefinitionSchema.parse(previous.definition);
    return this.database.transaction(sql => this.#insert(sql, { companyId: input.companyId, name: `Restore · ${previous.name}`,
      intent: `Restore approved playbook version ${previous.version}: ${previous.naturalLanguageIntent}`, status: "PREVIEWED",
      definition: previous.definition, brain, actorId: input.actorId }));
  }

  async active(companyId: string): Promise<SalesPlaybookRecord | null> {
    const row = (await this.database.query<Row>(`${select} WHERE company_id=$1 AND status='ACTIVE' AND ${PLAYBOOK_ONLY}`, [companyId])).rows[0];
    return row ? mapRow(row) : null;
  }

  async list(companyId: string): Promise<SalesPlaybookRecord[]> {
    return (await this.database.query<Row>(`${select} WHERE company_id=$1 AND ${PLAYBOOK_ONLY} ORDER BY version DESC`, [companyId])).rows.map(mapRow);
  }

  async get(companyId: string, workflowId: string, sql: SqlExecutor = this.database): Promise<SalesPlaybookRecord | null> {
    const row = (await sql.query<Row>(`${select} WHERE company_id=$1 AND workflow_id=$2 AND ${PLAYBOOK_ONLY}`, [companyId, workflowId])).rows[0];
    return row ? mapRow(row) : null;
  }

  /** Read-only health of the ACTIVE playbook, using the same checks as Owner WhatsApp: INVALID (malformed or digest
   * mismatch: WhatsApp AI stops and hands off) or STALE (bound to an older Company Brain: WhatsApp AI uses the
   * Company Brain default flow until the Owner reconfirms a playbook). null when healthy or none is ACTIVE. */
  async activeHealth(companyId: string): Promise<"INVALID" | "STALE" | null> {
    const rows = (await this.database.query<{ definition: unknown; digest: string; brainVersionId: string }>(
      `SELECT definition,configuration_digest AS digest,source_company_brain_version_id::text AS "brainVersionId"
       FROM sales_workflow_versions WHERE company_id=$1 AND status='ACTIVE' AND ${PLAYBOOK_ONLY}`, [companyId])).rows;
    if (rows.length === 0) return null;
    const row = rows[0]!;
    if (rows.length !== 1 || !SalesPlaybookDefinitionSchema.safeParse(row.definition).success
      || salesPlaybookConfigurationDigest(row.definition) !== row.digest) return "INVALID";
    const brain = await this.#brain(companyId).catch(() => null);
    return brain && brain.versionId !== row.brainVersionId ? "STALE" : null;
  }

  async workspace(companyId: string) {
    const activeHealth = await this.activeHealth(companyId);
    // A broken ACTIVE row must not hide the page: show the reason instead of failing the whole read.
    const readable = <T>(work: Promise<T>, empty: T) => activeHealth === "INVALID" ? work.catch(() => empty) : work;
    return { active: await readable(this.active(companyId), null), activeHealth,
      history: await readable(this.list(companyId), [] as SalesPlaybookRecord[]), templates: SALES_PLAYBOOK_TEMPLATES };
  }
}
