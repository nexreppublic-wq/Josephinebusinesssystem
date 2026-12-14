import { createHash, randomUUID } from "node:crypto";

import type { ApplicationDatabase, SqlExecutor } from "../../../database/database.js";
import { canonicalizeJson, verifyPortableCompanyBrainPackageDigest } from "../../../schemas/company-brain/portable/v1/canonical-json.js";
import {
  PortableCompanyBrainPackageV1Schema,
  type PortableCompanyBrainPackageV1,
  type PortableJsonValue,
} from "../../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { CompanyBrainContentV1Schema } from "../../../schemas/company-brain/v1/company-brain-version.schema.js";
import { detectPortableCompanyBrainSecurityFindings } from "../import/portable-company-brain-security.js";
import type {
  AuthorizedCompanyBrainReviewer,
  CompanyBrainReviewerAuthorizationPort,
} from "../review/portable-company-brain-reviewer-authorization.js";

export type PortableCompanyBrainRestoreDecision = "APPROVED" | "REJECTED";

export type PortableCompanyBrainRestoreTarget = {
  id: string;
  workspaceId: string;
  companyId: string;
  sourceBrainVersionId: string;
  currentActiveVersionId: string;
  sourcePackageId: string;
  sourcePackageDigest: string;
  sourceBrainDigest: string;
  findingsDigest: string;
  openedBy: string;
  openedAt: string;
};

export type PortableCompanyBrainRestoreDecisionRecord = {
  id: string;
  restoreTargetId: string;
  reviewer: string;
  decision: PortableCompanyBrainRestoreDecision;
  reviewedAt: string;
};

export type PortableCompanyBrainRestorationRecord = {
  id: string;
  restoreTargetId: string;
  restoreDecisionId: string;
  previousActiveVersionId: string;
  resultingActiveVersionId: string;
  restoredBy: string;
  restoredAt: string;
};

export type PortableCompanyBrainRestoreErrorCode =
  | "UNAUTHORIZED_REVIEWER"
  | "VERSION_NOT_FOUND"
  | "NOT_ARCHIVED"
  | "NO_ACTIVE_VERSION"
  | "RESTORE_TARGET_NOT_FOUND"
  | "RESTORE_ALREADY_DECIDED"
  | "RESTORE_NOT_APPROVED"
  | "RESTORE_BINDING_MISMATCH"
  | "STALE_RESTORE_TARGET"
  | "PACKAGE_PROVENANCE_MISMATCH"
  | "STORAGE_CONFLICT";

export class PortableCompanyBrainRestoreError extends Error {
  constructor(readonly code: PortableCompanyBrainRestoreErrorCode, message: string) {
    super(message);
    this.name = "PortableCompanyBrainRestoreError";
  }
}

type SourceRow = {
  versionId: string;
  companyId: string;
  status: "DRAFT" | "ACTIVE" | "ARCHIVED";
  content: unknown;
  packageId: string;
  packageDigest: string;
  sourceSnapshot: unknown;
  findings: unknown;
};

type RestoreStateRow = PortableCompanyBrainRestoreTarget & {
  decisionId: string | null;
  decision: PortableCompanyBrainRestoreDecision | null;
  reviewer: string | null;
  reviewedAt: string | Date | null;
  restorationId: string | null;
  restoredBy: string | null;
  restoredAt: string | Date | null;
};

function iso(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function digest(value: PortableJsonValue): string {
  return createHash("sha256").update(canonicalizeJson(value), "utf8").digest("hex");
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "23505";
}

export class PortableCompanyBrainRestoreService {
  readonly #generateId: () => string;
  readonly #now: () => string;
  readonly #sensitiveValues: readonly string[];

  constructor(
    readonly database: ApplicationDatabase,
    readonly authorization: CompanyBrainReviewerAuthorizationPort,
    options: { generateId?: () => string; now?: () => string; sensitiveValues?: readonly string[] } = {},
  ) {
    this.#generateId = options.generateId ?? randomUUID;
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#sensitiveValues = options.sensitiveValues ?? [];
  }

  async openReview(sourceBrainVersionId: string, credential: unknown): Promise<PortableCompanyBrainRestoreTarget> {
    const owner = await this.#authorizedOwner(this.database, credential);
    return this.database.transaction(async (transaction) => {
      const source = await this.#source(transaction, sourceBrainVersionId, true);
      if (!source) throw new PortableCompanyBrainRestoreError("VERSION_NOT_FOUND", "Company Brain version was not found.");
      if (source.status !== "ARCHIVED") throw new PortableCompanyBrainRestoreError("NOT_ARCHIVED", "Only an archived Company Brain version can enter restore review.");
      const active = await this.#active(transaction, source.companyId, true);
      if (!active) throw new PortableCompanyBrainRestoreError("NO_ACTIVE_VERSION", "Restore requires one current ACTIVE Company Brain.");
      const existing = await transaction.query<RestoreStateRow>(
        `${this.#stateSelect()} WHERE t.source_brain_version_id=$1 AND t.current_active_version_id=$2
         AND r.id IS NULL ORDER BY t.opened_at DESC LIMIT 1`,
        [source.versionId, active.id],
      );
      if (existing.rows[0]) return this.#target(existing.rows[0]);
      const binding = this.#assertSourceProvenance(source);
      const target: PortableCompanyBrainRestoreTarget = {
        id: this.#generateId(),
        workspaceId: owner.workspaceId,
        companyId: source.companyId,
        sourceBrainVersionId: source.versionId,
        currentActiveVersionId: active.id,
        sourcePackageId: source.packageId,
        sourcePackageDigest: source.packageDigest,
        sourceBrainDigest: binding.brainDigest,
        findingsDigest: binding.findingsDigest,
        openedBy: owner.reviewerId,
        openedAt: this.#now(),
      };
      await transaction.query(
        `INSERT INTO portable_company_brain_restore_targets (
          id,workspace_id,company_id,source_brain_version_id,current_active_version_id,
          source_package_id,source_package_digest,source_brain_digest,findings_digest,opened_by,opened_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [target.id, target.workspaceId, target.companyId, target.sourceBrainVersionId,
          target.currentActiveVersionId, target.sourcePackageId, target.sourcePackageDigest,
          target.sourceBrainDigest, target.findingsDigest, target.openedBy, target.openedAt],
      );
      return target;
    });
  }

  async recordDecision(input: {
    restoreTargetId: string;
    expectedSourceBrainDigest: string;
    decision: PortableCompanyBrainRestoreDecision;
  }, credential: unknown): Promise<PortableCompanyBrainRestoreDecisionRecord> {
    const owner = await this.#authorizedOwner(this.database, credential);
    try {
      return await this.database.transaction(async (transaction) => {
        const state = await this.#state(transaction, input.restoreTargetId, true);
        if (!state) throw new PortableCompanyBrainRestoreError("RESTORE_TARGET_NOT_FOUND", "Restore review target was not found.");
        this.#assertOwner(state, owner);
        if (state.decisionId) throw new PortableCompanyBrainRestoreError("RESTORE_ALREADY_DECIDED", "Restore review already has an immutable decision.");
        if (input.expectedSourceBrainDigest !== state.sourceBrainDigest) {
          throw new PortableCompanyBrainRestoreError("RESTORE_BINDING_MISMATCH", "Restore decision does not match the exact archived version digest.");
        }
        await this.#assertCurrentState(transaction, state);
        const decision: PortableCompanyBrainRestoreDecisionRecord = {
          id: this.#generateId(), restoreTargetId: state.id, reviewer: owner.reviewerId,
          decision: input.decision, reviewedAt: this.#now(),
        };
        await transaction.query(
          `INSERT INTO portable_company_brain_restore_decisions (
            id,restore_target_id,workspace_id,company_id,source_brain_version_id,current_active_version_id,
            source_package_id,source_package_digest,source_brain_digest,findings_digest,reviewer,decision,reviewed_at
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [decision.id, state.id, state.workspaceId, state.companyId, state.sourceBrainVersionId,
            state.currentActiveVersionId, state.sourcePackageId, state.sourcePackageDigest,
            state.sourceBrainDigest, state.findingsDigest, decision.reviewer, decision.decision, decision.reviewedAt],
        );
        return decision;
      });
    } catch (error) {
      if (error instanceof PortableCompanyBrainRestoreError) throw error;
      if (isUniqueViolation(error)) throw new PortableCompanyBrainRestoreError("RESTORE_ALREADY_DECIDED", "Restore review already has an immutable decision.");
      throw error;
    }
  }

  async activate(restoreTargetId: string, credential: unknown): Promise<{ outcome: "RESTORED" | "ALREADY_RESTORED"; restoration: PortableCompanyBrainRestorationRecord }> {
    const owner = await this.#authorizedOwner(this.database, credential);
    return this.database.transaction(async (transaction) => {
      const state = await this.#state(transaction, restoreTargetId, true);
      if (!state) throw new PortableCompanyBrainRestoreError("RESTORE_TARGET_NOT_FOUND", "Restore review target was not found.");
      this.#assertOwner(state, owner);
      if (state.restorationId) {
        const active = await this.#active(transaction, state.companyId, false);
        if (active?.id !== state.sourceBrainVersionId) throw new PortableCompanyBrainRestoreError("STORAGE_CONFLICT", "Restore evidence and current ACTIVE version disagree.");
        return { outcome: "ALREADY_RESTORED", restoration: this.#restoration(state) };
      }
      if (!state.decisionId || state.decision !== "APPROVED" || state.reviewer !== owner.reviewerId) {
        throw new PortableCompanyBrainRestoreError("RESTORE_NOT_APPROVED", "An exact Owner-approved restore review is required.");
      }
      await this.#assertCurrentState(transaction, state);
      const now = this.#now();
      await transaction.query(
        `UPDATE company_brain_versions SET status='ARCHIVED',archived_at=$2
         WHERE id=$1 AND status='ACTIVE'`,
        [state.currentActiveVersionId, now],
      );
      const restored = await transaction.query(
        `UPDATE company_brain_versions SET status='ACTIVE',activated_at=$2,archived_at=NULL
         WHERE id=$1 AND status='ARCHIVED' RETURNING id`,
        [state.sourceBrainVersionId, now],
      );
      if (restored.rowCount !== 1) throw new PortableCompanyBrainRestoreError("STALE_RESTORE_TARGET", "Archived restore target changed before activation.");
      const record: PortableCompanyBrainRestorationRecord = {
        id: this.#generateId(), restoreTargetId: state.id, restoreDecisionId: state.decisionId,
        previousActiveVersionId: state.currentActiveVersionId,
        resultingActiveVersionId: state.sourceBrainVersionId,
        restoredBy: owner.reviewerId, restoredAt: now,
      };
      await transaction.query(
        `INSERT INTO portable_company_brain_restorations (
          id,restore_target_id,restore_decision_id,workspace_id,company_id,
          previous_active_version_id,resulting_active_version_id,source_package_id,
          source_package_digest,source_brain_digest,restored_by,restored_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [record.id, record.restoreTargetId, record.restoreDecisionId, state.workspaceId,
          state.companyId, record.previousActiveVersionId, record.resultingActiveVersionId,
          state.sourcePackageId, state.sourcePackageDigest, state.sourceBrainDigest,
          record.restoredBy, record.restoredAt],
      );
      const final = await transaction.query<{ id: string }>(
        "SELECT id FROM company_brain_versions WHERE company_brain_id=$1 AND status='ACTIVE'",
        [state.companyId],
      );
      if (final.rowCount !== 1 || final.rows[0]?.id !== state.sourceBrainVersionId) {
        throw new PortableCompanyBrainRestoreError("STORAGE_CONFLICT", "Atomic restore did not produce exactly one expected ACTIVE version.");
      }
      return { outcome: "RESTORED", restoration: record };
    });
  }

  async history(companyId: string): Promise<Array<RestoreStateRow>> {
    const result = await this.database.query<RestoreStateRow>(
      `${this.#stateSelect()} WHERE t.company_id=$1 ORDER BY t.opened_at DESC`, [companyId],
    );
    return result.rows.map((row) => ({
      ...row, openedAt: iso(row.openedAt),
      reviewedAt: row.reviewedAt ? iso(row.reviewedAt) : null,
      restoredAt: row.restoredAt ? iso(row.restoredAt) : null,
    }));
  }

  #target(row: RestoreStateRow): PortableCompanyBrainRestoreTarget {
    return {
      id: row.id, workspaceId: row.workspaceId, companyId: row.companyId,
      sourceBrainVersionId: row.sourceBrainVersionId, currentActiveVersionId: row.currentActiveVersionId,
      sourcePackageId: row.sourcePackageId, sourcePackageDigest: row.sourcePackageDigest,
      sourceBrainDigest: row.sourceBrainDigest, findingsDigest: row.findingsDigest,
      openedBy: row.openedBy, openedAt: iso(row.openedAt),
    };
  }

  #restoration(row: RestoreStateRow): PortableCompanyBrainRestorationRecord {
    return {
      id: row.restorationId!, restoreTargetId: row.id, restoreDecisionId: row.decisionId!,
      previousActiveVersionId: row.currentActiveVersionId,
      resultingActiveVersionId: row.sourceBrainVersionId,
      restoredBy: row.restoredBy!, restoredAt: iso(row.restoredAt!),
    };
  }

  async #assertCurrentState(sql: SqlExecutor, state: RestoreStateRow): Promise<void> {
    const source = await this.#source(sql, state.sourceBrainVersionId, true);
    const active = await this.#active(sql, state.companyId, true);
    if (!source || source.status !== "ARCHIVED" || active?.id !== state.currentActiveVersionId) {
      throw new PortableCompanyBrainRestoreError("STALE_RESTORE_TARGET", "Company Brain versions changed; open a new restore review.");
    }
    const binding = this.#assertSourceProvenance(source);
    if (source.packageId !== state.sourcePackageId || source.packageDigest !== state.sourcePackageDigest
      || binding.brainDigest !== state.sourceBrainDigest || binding.findingsDigest !== state.findingsDigest) {
      throw new PortableCompanyBrainRestoreError("RESTORE_BINDING_MISMATCH", "Archived version no longer matches the reviewed restore evidence.");
    }
  }

  #assertSourceProvenance(source: SourceRow): { brainDigest: string; findingsDigest: string } {
    const packageValue = PortableCompanyBrainPackageV1Schema.safeParse(source.sourceSnapshot);
    const content = CompanyBrainContentV1Schema.safeParse(source.content);
    if (!packageValue.success || !content.success || !verifyPortableCompanyBrainPackageDigest(source.sourceSnapshot as PortableCompanyBrainPackageV1)
      || packageValue.data.companyId !== source.companyId || packageValue.data.packageId !== source.packageId
      || packageValue.data.integrity.digest !== source.packageDigest
      || detectPortableCompanyBrainSecurityFindings(packageValue.data, this.#sensitiveValues).length > 0
      || !Array.isArray(source.findings)) {
      throw new PortableCompanyBrainRestoreError("PACKAGE_PROVENANCE_MISMATCH", "Archived version does not satisfy frozen Portable Company Brain provenance.");
    }
    return {
      brainDigest: digest(content.data as PortableJsonValue),
      findingsDigest: digest(source.findings as PortableJsonValue),
    };
  }

  #assertOwner(state: RestoreStateRow, owner: AuthorizedCompanyBrainReviewer): void {
    if (state.workspaceId !== owner.workspaceId) throw new PortableCompanyBrainRestoreError("UNAUTHORIZED_REVIEWER", "Owner is not authorized for this workspace.");
  }

  async #authorizedOwner(sql: SqlExecutor, credential: unknown): Promise<AuthorizedCompanyBrainReviewer> {
    const owner = await this.authorization.authorize(credential);
    if (!owner || owner.authority !== "WORKSPACE_OWNER" || !owner.reviewerId.trim()) {
      throw new PortableCompanyBrainRestoreError("UNAUTHORIZED_REVIEWER", "An authenticated workspace Owner is required.");
    }
    const workspace = await sql.query("SELECT id FROM meta_workspaces WHERE id=$1 AND deployment_default=true", [owner.workspaceId]);
    if (workspace.rowCount !== 1) throw new PortableCompanyBrainRestoreError("UNAUTHORIZED_REVIEWER", "Owner is not authorized for the current workspace.");
    return owner;
  }

  async #source(sql: SqlExecutor, versionId: string, lock: boolean): Promise<SourceRow | null> {
    const result = await sql.query<SourceRow>(
      `SELECT v.id AS "versionId",v.company_brain_id AS "companyId",v.status,v.content,
        i.package_id AS "packageId",i.package_digest AS "packageDigest",
        i.source_snapshot AS "sourceSnapshot",i.findings
       FROM company_brain_versions v
       JOIN portable_company_brain_imports i ON i.company_brain_version_id=v.id
       WHERE v.id=$1${lock ? " FOR UPDATE OF v,i" : ""}`,
      [versionId],
    );
    return result.rows[0] ?? null;
  }

  async #active(sql: SqlExecutor, companyId: string, lock: boolean): Promise<{ id: string } | null> {
    const result = await sql.query<{ id: string }>(
      `SELECT id FROM company_brain_versions WHERE company_brain_id=$1 AND status='ACTIVE'${lock ? " FOR UPDATE" : ""}`,
      [companyId],
    );
    if (result.rowCount > 1) throw new PortableCompanyBrainRestoreError("STORAGE_CONFLICT", "More than one ACTIVE Company Brain exists.");
    return result.rows[0] ?? null;
  }

  async #state(sql: SqlExecutor, id: string, lock: boolean): Promise<RestoreStateRow | null> {
    const result = await sql.query<RestoreStateRow>(
      `${this.#stateSelect()} WHERE t.id=$1${lock ? " FOR UPDATE OF t" : ""}`,
      [id],
    );
    return result.rows[0] ?? null;
  }

  #stateSelect(): string {
    return `SELECT t.id,t.workspace_id AS "workspaceId",t.company_id AS "companyId",
      t.source_brain_version_id AS "sourceBrainVersionId",t.current_active_version_id AS "currentActiveVersionId",
      t.source_package_id AS "sourcePackageId",t.source_package_digest AS "sourcePackageDigest",
      t.source_brain_digest AS "sourceBrainDigest",t.findings_digest AS "findingsDigest",
      t.opened_by AS "openedBy",t.opened_at AS "openedAt",
      d.id AS "decisionId",d.decision,d.reviewer,d.reviewed_at AS "reviewedAt",
      r.id AS "restorationId",r.restored_by AS "restoredBy",r.restored_at AS "restoredAt"
      FROM portable_company_brain_restore_targets t
      LEFT JOIN portable_company_brain_restore_decisions d ON d.restore_target_id=t.id
      LEFT JOIN portable_company_brain_restorations r ON r.restore_target_id=t.id`;
  }
}
