import { createHash, randomUUID } from "node:crypto";

import lifecycleContract from "../../../schemas/company-brain/portable/v1/lifecycle-contract.v1.json" with { type: "json" };
import { canonicalizeJson } from "../../../schemas/company-brain/portable/v1/canonical-json.js";
import type { PortableJsonValue } from "../../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { CompanyBrainContentV1Schema } from "../../../schemas/company-brain/v1/company-brain-version.schema.js";
import type { ApplicationDatabase, SqlExecutor } from "../../../database/database.js";
import type { PortableCompanyBrainMappingFinding } from "../import/portable-company-brain-mapper.js";
import { dashboardDraftBaseIsCurrent } from "../editor/dashboard-draft-provenance.js";
import {
  PortableCompanyBrainReviewRepository,
  type PortableCompanyBrainReviewDecision,
  type PortableCompanyBrainReviewDecisionRecord,
  type PortableCompanyBrainReviewTarget,
} from "./portable-company-brain-review.repository.js";
import type {
  AuthorizedCompanyBrainReviewer,
  CompanyBrainReviewerAuthorizationPort,
} from "./portable-company-brain-reviewer-authorization.js";

const frozenDecisions = new Set(
  lifecycleContract.humanReviewBinding.allowedDecisions as PortableCompanyBrainReviewDecision[],
);

type DraftReviewRow = {
  importId: string;
  companyId: string;
  packageId: string;
  packageDigest: string;
  companyBrainVersionId: string;
  versionStatus: "DRAFT" | "ACTIVE" | "ARCHIVED";
  content: unknown;
  findings: unknown;
};

export type PortableCompanyBrainReviewErrorCode =
  | "UNAUTHORIZED_REVIEWER"
  | "DRAFT_NOT_FOUND"
  | "NOT_DRAFT"
  | "REVIEW_TARGET_NOT_FOUND"
  | "INVALID_DECISION"
  | "REVIEW_BINDING_MISMATCH"
  | "STALE_DRAFT"
  | "REVIEW_ALREADY_DECIDED"
  | "DASHBOARD_DRAFT_BASE_STALE"
  | "STORAGE_CONFLICT";

export class PortableCompanyBrainReviewError extends Error {
  constructor(readonly code: PortableCompanyBrainReviewErrorCode, message: string) {
    super(message);
    this.name = "PortableCompanyBrainReviewError";
  }
}

export interface PortableCompanyBrainReviewOptions {
  generateId?: () => string;
  now?: () => string;
}

export type RecordPortableCompanyBrainDecisionInput = {
  reviewTargetId: string;
  expectedDraftDigest: string;
  decision: PortableCompanyBrainReviewDecision;
};

function digestJson(value: PortableJsonValue): string {
  return createHash("sha256").update(canonicalizeJson(value), "utf8").digest("hex");
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "23505";
}

export class PortableCompanyBrainReviewService {
  readonly #generateId: () => string;
  readonly #now: () => string;

  constructor(
    readonly database: ApplicationDatabase,
    readonly authorization: CompanyBrainReviewerAuthorizationPort,
    options: PortableCompanyBrainReviewOptions = {},
  ) {
    this.#generateId = options.generateId ?? randomUUID;
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  async openReview(
    companyBrainVersionId: string,
    reviewerCredential: unknown,
  ): Promise<PortableCompanyBrainReviewTarget> {
    const reviewer = await this.#authorizedReviewer(this.database, reviewerCredential);
    return this.database.transaction(async (transaction) => {
      await this.#assertCurrentWorkspace(transaction, reviewer);
      const draft = await this.#draftReviewRow(transaction, companyBrainVersionId, true);
      if (!draft) throw new PortableCompanyBrainReviewError("DRAFT_NOT_FOUND", "Portable Company Brain DRAFT was not found.");
      if (draft.versionStatus !== "DRAFT") {
        throw new PortableCompanyBrainReviewError("NOT_DRAFT", "Human Review may target only a DRAFT Company Brain version.");
      }
      if (!await dashboardDraftBaseIsCurrent(transaction, companyBrainVersionId)) {
        throw new PortableCompanyBrainReviewError("DASHBOARD_DRAFT_BASE_STALE", "This Dashboard draft was made from an older Company Brain; edit again from the current one.");
      }
      const content = CompanyBrainContentV1Schema.parse(draft.content);
      const findings = this.#findings(draft.findings);
      const target: PortableCompanyBrainReviewTarget = {
        id: this.#generateId(),
        importId: draft.importId,
        workspaceId: reviewer.workspaceId,
        companyId: draft.companyId,
        packageId: draft.packageId,
        packageDigest: draft.packageDigest,
        companyBrainVersionId: draft.companyBrainVersionId,
        draftDigest: digestJson(content as PortableJsonValue),
        findingsSnapshot: findings,
        findingsDigest: digestJson(findings as PortableJsonValue),
        openedBy: reviewer.reviewerId,
        openedAt: this.#now(),
      };
      await new PortableCompanyBrainReviewRepository(transaction).insertTarget(target);
      return target;
    });
  }

  async recordDecision(
    input: RecordPortableCompanyBrainDecisionInput,
    reviewerCredential: unknown,
  ): Promise<PortableCompanyBrainReviewDecisionRecord> {
    if (!frozenDecisions.has(input.decision)) {
      throw new PortableCompanyBrainReviewError("INVALID_DECISION", "Decision is not allowed by the frozen lifecycle contract.");
    }
    if (!/^[0-9a-f]{64}$/.test(input.expectedDraftDigest)) {
      throw new PortableCompanyBrainReviewError("REVIEW_BINDING_MISMATCH", "Expected DRAFT digest is invalid.");
    }
    const reviewer = await this.#authorizedReviewer(this.database, reviewerCredential);
    try {
      return await this.database.transaction(async (transaction) => {
        await this.#assertCurrentWorkspace(transaction, reviewer);
        const repository = new PortableCompanyBrainReviewRepository(transaction);
        const target = await repository.getTarget(input.reviewTargetId, true);
        if (!target) {
          throw new PortableCompanyBrainReviewError("REVIEW_TARGET_NOT_FOUND", "Human Review target was not found.");
        }
        if (target.workspaceId !== reviewer.workspaceId) {
          throw new PortableCompanyBrainReviewError("UNAUTHORIZED_REVIEWER", "Reviewer is not authorized for this Student workspace.");
        }
        if (await repository.getDecisionByTarget(target.id)) {
          throw new PortableCompanyBrainReviewError("REVIEW_ALREADY_DECIDED", "This exact Human Review target already has an immutable decision.");
        }
        if (input.expectedDraftDigest !== target.draftDigest) {
          throw new PortableCompanyBrainReviewError("REVIEW_BINDING_MISMATCH", "Decision does not match the exact DRAFT digest shown for review.");
        }

        const current = await this.#draftReviewRow(transaction, target.companyBrainVersionId, true);
        if (!current || current.importId !== target.importId || current.companyId !== target.companyId
          || current.packageId !== target.packageId || current.packageDigest !== target.packageDigest) {
          throw new PortableCompanyBrainReviewError("REVIEW_BINDING_MISMATCH", "Package or DRAFT identity no longer matches the review target.");
        }
        if (current.versionStatus !== "DRAFT") {
          throw new PortableCompanyBrainReviewError("STALE_DRAFT", "The reviewed Company Brain version is no longer a DRAFT.");
        }
        const currentContent = CompanyBrainContentV1Schema.parse(current.content);
        if (digestJson(currentContent as PortableJsonValue) !== target.draftDigest) {
          throw new PortableCompanyBrainReviewError("STALE_DRAFT", "DRAFT content changed after Human Review opened; re-review is required.");
        }
        const currentFindings = this.#findings(current.findings);
        if (digestJson(currentFindings as PortableJsonValue) !== target.findingsDigest) {
          throw new PortableCompanyBrainReviewError("STALE_DRAFT", "Review findings changed; re-review is required.");
        }
        if (!await dashboardDraftBaseIsCurrent(transaction, target.companyBrainVersionId)) {
          throw new PortableCompanyBrainReviewError("DASHBOARD_DRAFT_BASE_STALE", "This Dashboard draft was made from an older Company Brain; edit again from the current one.");
        }

        const decision: PortableCompanyBrainReviewDecisionRecord = {
          id: this.#generateId(),
          reviewTargetId: target.id,
          workspaceId: target.workspaceId,
          companyId: target.companyId,
          packageId: target.packageId,
          packageDigest: target.packageDigest,
          companyBrainVersionId: target.companyBrainVersionId,
          draftDigest: target.draftDigest,
          findingsDigest: target.findingsDigest,
          reviewer: reviewer.reviewerId,
          decision: input.decision,
          reviewedAt: this.#now(),
        };
        await repository.insertDecision(decision);
        return decision;
      });
    } catch (error) {
      if (error instanceof PortableCompanyBrainReviewError) throw error;
      if (isUniqueViolation(error)) {
        throw new PortableCompanyBrainReviewError("REVIEW_ALREADY_DECIDED", "This exact Human Review target already has an immutable decision.");
      }
      throw error;
    }
  }

  async history(companyBrainVersionId: string, reviewerCredential: unknown) {
    const reviewer = await this.#authorizedReviewer(this.database, reviewerCredential);
    await this.#assertCurrentWorkspace(this.database, reviewer);
    return new PortableCompanyBrainReviewRepository(this.database).decisionsForVersion(companyBrainVersionId);
  }

  async #authorizedReviewer(
    sql: SqlExecutor,
    credential: unknown,
  ): Promise<AuthorizedCompanyBrainReviewer> {
    const reviewer = await this.authorization.authorize(credential);
    if (!reviewer || reviewer.authority !== "WORKSPACE_OWNER" || !reviewer.reviewerId.trim()) {
      throw new PortableCompanyBrainReviewError("UNAUTHORIZED_REVIEWER", "An authenticated Student workspace owner is required.");
    }
    await this.#assertCurrentWorkspace(sql, reviewer);
    return reviewer;
  }

  async #assertCurrentWorkspace(
    sql: SqlExecutor,
    reviewer: AuthorizedCompanyBrainReviewer,
  ): Promise<void> {
    const workspace = await sql.query<{ id: string }>(
      "SELECT id FROM meta_workspaces WHERE id=$1 AND deployment_default=true",
      [reviewer.workspaceId],
    );
    if (workspace.rowCount !== 1) {
      throw new PortableCompanyBrainReviewError("UNAUTHORIZED_REVIEWER", "Reviewer is not authorized for the current Student workspace.");
    }
  }

  async #draftReviewRow(
    sql: SqlExecutor,
    companyBrainVersionId: string,
    lock: boolean,
  ): Promise<DraftReviewRow | null> {
    const result = await sql.query<DraftReviewRow>(
      `SELECT i.id AS "importId", i.company_id AS "companyId", i.package_id AS "packageId",
        i.package_digest AS "packageDigest", i.company_brain_version_id AS "companyBrainVersionId",
        v.status AS "versionStatus", v.content, i.findings
       FROM portable_company_brain_imports i
       JOIN company_brain_versions v ON v.id=i.company_brain_version_id
       WHERE i.company_brain_version_id=$1${lock ? " FOR UPDATE OF i,v" : ""}`,
      [companyBrainVersionId],
    );
    return result.rows[0] ?? null;
  }

  #findings(value: unknown): PortableCompanyBrainMappingFinding[] {
    if (!Array.isArray(value)) {
      throw new PortableCompanyBrainReviewError("STORAGE_CONFLICT", "Import findings are not a valid review snapshot.");
    }
    return value as PortableCompanyBrainMappingFinding[];
  }
}
