import { createHash, randomUUID } from "node:crypto";

import type { ApplicationDatabase, SqlExecutor } from "../../../database/database.js";
import { canonicalizeJson, verifyPortableCompanyBrainPackageDigest } from "../../../schemas/company-brain/portable/v1/canonical-json.js";
import {
  PortableCompanyBrainPackageV1Schema,
  type PortableCompanyBrainPackageV1,
  type PortableJsonValue,
} from "../../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { CompanyBrainContentV1Schema } from "../../../schemas/company-brain/v1/company-brain-version.schema.js";
import { SqlCompanyBrainVersionRepository } from "../repositories/sql-company-brain-version.repository.js";
import { detectPortableCompanyBrainSecurityFindings } from "../import/portable-company-brain-security.js";
import { PortableCompanyBrainReviewRepository } from "../review/portable-company-brain-review.repository.js";
import { dashboardDraftBaseIsCurrent } from "../editor/dashboard-draft-provenance.js";
import type {
  AuthorizedCompanyBrainReviewer,
  CompanyBrainReviewerAuthorizationPort,
} from "../review/portable-company-brain-reviewer-authorization.js";
import {
  PortableCompanyBrainActivationRepository,
  type PortableCompanyBrainActivationRecord,
} from "./portable-company-brain-activation.repository.js";

export type AuthorizedPortableCompanyBrainActivationInput = {
  reviewTargetId: string;
  companyId: string;
  packageId: string;
  packageDigest: string;
  companyBrainVersionId: string;
  draftDigest: string;
  findingsDigest: string;
};

export type PortableCompanyBrainActivationResult = {
  outcome: "ACTIVATED" | "ALREADY_ACTIVE";
  activation: PortableCompanyBrainActivationRecord;
};

export type PortableCompanyBrainActivationErrorCode =
  | "UNAUTHORIZED_ACTIVATOR"
  | "NO_REVIEW"
  | "NO_DECISION"
  | "REVIEW_NOT_APPROVED"
  | "ACTIVATION_BINDING_MISMATCH"
  | "PACKAGE_PROVENANCE_MISMATCH"
  | "STALE_DRAFT"
  | "NOT_DRAFT"
  | "DASHBOARD_DRAFT_BASE_STALE"
  | "STORAGE_CONFLICT";

export class PortableCompanyBrainActivationError extends Error {
  constructor(readonly code: PortableCompanyBrainActivationErrorCode, message: string) {
    super(message);
    this.name = "PortableCompanyBrainActivationError";
  }
}

export interface PortableCompanyBrainActivationOptions {
  generateId?: () => string;
  now?: () => string;
  sensitiveValues?: readonly string[];
}

type ProvenanceRow = {
  importId: string;
  companyId: string;
  packageId: string;
  packageDigest: string;
  companyBrainVersionId: string;
  sourceSnapshot: unknown;
  findings: unknown;
  versionStatus: "DRAFT" | "ACTIVE" | "ARCHIVED";
  content: unknown;
};

type VersionLockRow = {
  id: string;
  status: "DRAFT" | "ACTIVE" | "ARCHIVED";
};

function digestJson(value: PortableJsonValue): string {
  return createHash("sha256").update(canonicalizeJson(value), "utf8").digest("hex");
}

export class PortableCompanyBrainActivationService {
  readonly #generateId: () => string;
  readonly #now: () => string;
  readonly #sensitiveValues: readonly string[];

  constructor(
    readonly database: ApplicationDatabase,
    readonly authorization: CompanyBrainReviewerAuthorizationPort,
    options: PortableCompanyBrainActivationOptions = {},
  ) {
    this.#generateId = options.generateId ?? randomUUID;
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#sensitiveValues = options.sensitiveValues ?? [];
  }

  async activate(
    input: AuthorizedPortableCompanyBrainActivationInput,
    ownerCredential: unknown,
  ): Promise<PortableCompanyBrainActivationResult> {
    const owner = await this.#authorizedOwner(this.database, ownerCredential);
    return this.database.transaction(async (transaction) => {
      await this.#assertCurrentWorkspace(transaction, owner);
      const reviews = new PortableCompanyBrainReviewRepository(transaction);
      const target = await reviews.getTarget(input.reviewTargetId, true);
      if (!target) throw new PortableCompanyBrainActivationError("NO_REVIEW", "Exact Human Review target was not found.");
      if (target.workspaceId !== owner.workspaceId) {
        throw new PortableCompanyBrainActivationError("UNAUTHORIZED_ACTIVATOR", "Owner is not authorized for this Student workspace.");
      }
      const decision = await reviews.getDecisionByTarget(target.id, true);
      if (!decision) throw new PortableCompanyBrainActivationError("NO_DECISION", "Human Review has no recorded decision.");
      if (decision.decision !== "APPROVED") {
        throw new PortableCompanyBrainActivationError("REVIEW_NOT_APPROVED", "Only an immutable APPROVED decision may activate a Company Brain.");
      }
      if (decision.reviewer !== owner.reviewerId) {
        throw new PortableCompanyBrainActivationError("UNAUTHORIZED_ACTIVATOR", "The current Owner identity does not match the authorized reviewer.");
      }
      this.#assertInputBinding(input, target);
      this.#assertDecisionBinding(target, decision);

      const activationRepository = new PortableCompanyBrainActivationRepository(transaction);
      const replay = await activationRepository.getByReviewTarget(target.id);
      if (replay) {
        await this.#assertReplayState(transaction, replay, input, owner);
        return { outcome: "ALREADY_ACTIVE", activation: replay };
      }

      const provenance = await this.#provenance(transaction, target.companyBrainVersionId, true);
      if (!provenance) {
        throw new PortableCompanyBrainActivationError("PACKAGE_PROVENANCE_MISMATCH", "Portable package provenance is incomplete.");
      }
      this.#assertProvenanceBinding(provenance, target);
      const packageValue = PortableCompanyBrainPackageV1Schema.safeParse(provenance.sourceSnapshot);
      if (!packageValue.success || !verifyPortableCompanyBrainPackageDigest(provenance.sourceSnapshot as PortableCompanyBrainPackageV1)
        || packageValue.data.companyId !== target.companyId || packageValue.data.packageId !== target.packageId
        || packageValue.data.integrity.digest !== target.packageDigest
        || detectPortableCompanyBrainSecurityFindings(packageValue.data, this.#sensitiveValues).length > 0) {
        throw new PortableCompanyBrainActivationError("PACKAGE_PROVENANCE_MISMATCH", "Frozen package provenance no longer satisfies activation requirements.");
      }

      const currentContent = CompanyBrainContentV1Schema.parse(provenance.content);
      if (digestJson(currentContent as PortableJsonValue) !== target.draftDigest) {
        throw new PortableCompanyBrainActivationError("STALE_DRAFT", "DRAFT content changed after Human Review; activation requires re-review.");
      }
      if (digestJson(provenance.findings as PortableJsonValue) !== target.findingsDigest) {
        throw new PortableCompanyBrainActivationError("STALE_DRAFT", "Import findings changed after Human Review; activation requires re-review.");
      }

      const versions = await transaction.query<VersionLockRow>(
        `SELECT id,status FROM company_brain_versions
         WHERE company_brain_id=$1 ORDER BY version_number FOR UPDATE`,
        [target.companyId],
      );
      const reviewedVersion = versions.rows.find((version) => version.id === target.companyBrainVersionId);
      if (!reviewedVersion || reviewedVersion.status !== "DRAFT" || provenance.versionStatus !== "DRAFT") {
        throw new PortableCompanyBrainActivationError("NOT_DRAFT", "Reviewed version is no longer an activatable DRAFT.");
      }
      const activeVersions = versions.rows.filter((version) => version.status === "ACTIVE");
      if (activeVersions.length > 1) {
        throw new PortableCompanyBrainActivationError("STORAGE_CONFLICT", "More than one ACTIVE Company Brain exists.");
      }
      // Checked with the versions locked: a Dashboard draft may only replace the version it was edited from.
      if (!await dashboardDraftBaseIsCurrent(transaction, target.companyBrainVersionId)) {
        throw new PortableCompanyBrainActivationError("DASHBOARD_DRAFT_BASE_STALE", "This Dashboard draft was made from an older Company Brain; edit again from the current one.");
      }

      const now = this.#now();
      const previousActiveVersionId = activeVersions[0]?.id ?? null;
      const versionRepository = new SqlCompanyBrainVersionRepository(transaction);
      if (previousActiveVersionId) await versionRepository.archiveActive(target.companyId, now);
      await versionRepository.activate(target.companyBrainVersionId, now);

      const record: PortableCompanyBrainActivationRecord = {
        id: this.#generateId(),
        workspaceId: target.workspaceId,
        companyId: target.companyId,
        packageId: target.packageId,
        packageDigest: target.packageDigest,
        brainVersionId: target.companyBrainVersionId,
        brainDigest: target.draftDigest,
        findingsDigest: target.findingsDigest,
        reviewTargetId: target.id,
        reviewDecisionId: decision.id,
        reviewer: decision.reviewer,
        reviewedAt: decision.reviewedAt,
        activatedBy: owner.reviewerId,
        activatedAt: now,
        previousActiveVersionId,
        resultingActiveVersionId: target.companyBrainVersionId,
      };
      await activationRepository.insert(record);

      const final = await transaction.query<{ activeId: string }>(
        `SELECT id AS "activeId" FROM company_brain_versions
         WHERE company_brain_id=$1 AND status='ACTIVE'`,
        [target.companyId],
      );
      if (final.rowCount !== 1 || final.rows[0]?.activeId !== target.companyBrainVersionId) {
        throw new PortableCompanyBrainActivationError("STORAGE_CONFLICT", "Atomic activation did not produce exactly the approved ACTIVE version.");
      }
      return { outcome: "ACTIVATED", activation: record };
    });
  }

  #assertInputBinding(
    input: AuthorizedPortableCompanyBrainActivationInput,
    target: Awaited<ReturnType<PortableCompanyBrainReviewRepository["getTarget"]>> & {},
  ): void {
    if (input.companyId !== target.companyId || input.packageId !== target.packageId
      || input.packageDigest !== target.packageDigest
      || input.companyBrainVersionId !== target.companyBrainVersionId
      || input.draftDigest !== target.draftDigest || input.findingsDigest !== target.findingsDigest) {
      throw new PortableCompanyBrainActivationError("ACTIVATION_BINDING_MISMATCH", "Activation input does not match the exact reviewed package and DRAFT.");
    }
  }

  #assertDecisionBinding(
    target: NonNullable<Awaited<ReturnType<PortableCompanyBrainReviewRepository["getTarget"]>>>,
    decision: NonNullable<Awaited<ReturnType<PortableCompanyBrainReviewRepository["getDecisionByTarget"]>>>,
  ): void {
    if (decision.reviewTargetId !== target.id || decision.workspaceId !== target.workspaceId
      || decision.companyId !== target.companyId || decision.packageId !== target.packageId
      || decision.packageDigest !== target.packageDigest
      || decision.companyBrainVersionId !== target.companyBrainVersionId
      || decision.draftDigest !== target.draftDigest || decision.findingsDigest !== target.findingsDigest) {
      throw new PortableCompanyBrainActivationError("ACTIVATION_BINDING_MISMATCH", "APPROVED decision does not match the exact Human Review target.");
    }
  }

  #assertProvenanceBinding(
    provenance: ProvenanceRow,
    target: NonNullable<Awaited<ReturnType<PortableCompanyBrainReviewRepository["getTarget"]>>>,
  ): void {
    if (provenance.companyId !== target.companyId || provenance.packageId !== target.packageId
      || provenance.packageDigest !== target.packageDigest
      || provenance.companyBrainVersionId !== target.companyBrainVersionId) {
      throw new PortableCompanyBrainActivationError("PACKAGE_PROVENANCE_MISMATCH", "Import provenance does not match the approved Human Review target.");
    }
  }

  async #assertReplayState(
    sql: SqlExecutor,
    replay: PortableCompanyBrainActivationRecord,
    input: AuthorizedPortableCompanyBrainActivationInput,
    owner: AuthorizedCompanyBrainReviewer,
  ): Promise<void> {
    if (replay.workspaceId !== owner.workspaceId || replay.activatedBy !== owner.reviewerId
      || replay.companyId !== input.companyId || replay.packageId !== input.packageId
      || replay.packageDigest !== input.packageDigest || replay.brainVersionId !== input.companyBrainVersionId
      || replay.brainDigest !== input.draftDigest || replay.findingsDigest !== input.findingsDigest) {
      throw new PortableCompanyBrainActivationError("ACTIVATION_BINDING_MISMATCH", "Activation replay does not match the immutable activation evidence.");
    }
    const active = await sql.query<{ id: string }>(
      "SELECT id FROM company_brain_versions WHERE company_brain_id=$1 AND status='ACTIVE'",
      [input.companyId],
    );
    if (active.rowCount !== 1 || active.rows[0]?.id !== replay.resultingActiveVersionId) {
      throw new PortableCompanyBrainActivationError("STORAGE_CONFLICT", "Activation audit and current ACTIVE version disagree.");
    }
  }

  async #provenance(sql: SqlExecutor, versionId: string, lock: boolean): Promise<ProvenanceRow | null> {
    const result = await sql.query<ProvenanceRow>(
      `SELECT i.id AS "importId",i.company_id AS "companyId",i.package_id AS "packageId",
        i.package_digest AS "packageDigest",i.company_brain_version_id AS "companyBrainVersionId",
        i.source_snapshot AS "sourceSnapshot",i.findings,v.status AS "versionStatus",v.content
       FROM portable_company_brain_imports i
       JOIN company_brain_versions v ON v.id=i.company_brain_version_id
       WHERE i.company_brain_version_id=$1${lock ? " FOR UPDATE OF i,v" : ""}`,
      [versionId],
    );
    return result.rows[0] ?? null;
  }

  async #authorizedOwner(sql: SqlExecutor, credential: unknown): Promise<AuthorizedCompanyBrainReviewer> {
    const owner = await this.authorization.authorize(credential);
    if (!owner || owner.authority !== "WORKSPACE_OWNER" || !owner.reviewerId.trim()) {
      throw new PortableCompanyBrainActivationError("UNAUTHORIZED_ACTIVATOR", "An authenticated Student workspace owner is required.");
    }
    await this.#assertCurrentWorkspace(sql, owner);
    return owner;
  }

  async #assertCurrentWorkspace(sql: SqlExecutor, owner: AuthorizedCompanyBrainReviewer): Promise<void> {
    const workspace = await sql.query<{ id: string }>(
      "SELECT id FROM meta_workspaces WHERE id=$1 AND deployment_default=true",
      [owner.workspaceId],
    );
    if (workspace.rowCount !== 1) {
      throw new PortableCompanyBrainActivationError("UNAUTHORIZED_ACTIVATOR", "Owner is not authorized for the current Student workspace.");
    }
  }
}
