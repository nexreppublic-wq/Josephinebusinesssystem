import type { SqlExecutor } from "../../../database/database.js";
import type { PortableCompanyBrainMappingFinding } from "../import/portable-company-brain-mapper.js";

export type PortableCompanyBrainReviewDecision = "APPROVED" | "REJECTED";

export type PortableCompanyBrainReviewTarget = {
  id: string;
  importId: string;
  workspaceId: string;
  companyId: string;
  packageId: string;
  packageDigest: string;
  companyBrainVersionId: string;
  draftDigest: string;
  findingsSnapshot: PortableCompanyBrainMappingFinding[];
  findingsDigest: string;
  openedBy: string;
  openedAt: string;
};

export type PortableCompanyBrainReviewDecisionRecord = {
  id: string;
  reviewTargetId: string;
  workspaceId: string;
  companyId: string;
  packageId: string;
  packageDigest: string;
  companyBrainVersionId: string;
  draftDigest: string;
  findingsDigest: string;
  reviewer: string;
  decision: PortableCompanyBrainReviewDecision;
  reviewedAt: string;
};

type TargetRow = Omit<PortableCompanyBrainReviewTarget, "openedAt"> & { openedAt: Date | string };
type DecisionRow = Omit<PortableCompanyBrainReviewDecisionRecord, "reviewedAt"> & { reviewedAt: Date | string };

function timestamp(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapTarget(row: TargetRow): PortableCompanyBrainReviewTarget {
  return { ...row, openedAt: timestamp(row.openedAt) };
}

function mapDecision(row: DecisionRow): PortableCompanyBrainReviewDecisionRecord {
  return { ...row, reviewedAt: timestamp(row.reviewedAt) };
}

export class PortableCompanyBrainReviewRepository {
  constructor(readonly sql: SqlExecutor) {}

  async insertTarget(target: PortableCompanyBrainReviewTarget): Promise<void> {
    await this.sql.query(
      `INSERT INTO portable_company_brain_review_targets (
        id, import_id, workspace_id, company_id, package_id, package_digest,
        company_brain_version_id, draft_digest, findings_snapshot, findings_digest,
        opened_by, opened_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12)`,
      [target.id, target.importId, target.workspaceId, target.companyId, target.packageId,
        target.packageDigest, target.companyBrainVersionId, target.draftDigest,
        JSON.stringify(target.findingsSnapshot), target.findingsDigest,
        target.openedBy, target.openedAt],
    );
  }

  async getTarget(id: string, lock = false): Promise<PortableCompanyBrainReviewTarget | null> {
    const result = await this.sql.query<TargetRow>(
      `${this.#targetSelect()} WHERE id=$1${lock ? " FOR UPDATE" : ""}`,
      [id],
    );
    return result.rows[0] ? mapTarget(result.rows[0]) : null;
  }

  async getDecisionByTarget(reviewTargetId: string, lock = false): Promise<PortableCompanyBrainReviewDecisionRecord | null> {
    const result = await this.sql.query<DecisionRow>(
      `${this.#decisionSelect()} WHERE review_target_id=$1${lock ? " FOR UPDATE" : ""}`,
      [reviewTargetId],
    );
    return result.rows[0] ? mapDecision(result.rows[0]) : null;
  }

  async insertDecision(decision: PortableCompanyBrainReviewDecisionRecord): Promise<void> {
    await this.sql.query(
      `INSERT INTO portable_company_brain_review_decisions (
        id, review_target_id, workspace_id, company_id, package_id, package_digest,
        company_brain_version_id, draft_digest, findings_digest, reviewer, decision, reviewed_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [decision.id, decision.reviewTargetId, decision.workspaceId, decision.companyId,
        decision.packageId, decision.packageDigest, decision.companyBrainVersionId,
        decision.draftDigest, decision.findingsDigest, decision.reviewer,
        decision.decision, decision.reviewedAt],
    );
  }

  async decisionsForVersion(companyBrainVersionId: string): Promise<PortableCompanyBrainReviewDecisionRecord[]> {
    const result = await this.sql.query<DecisionRow>(
      `${this.#decisionSelect()} WHERE company_brain_version_id=$1 ORDER BY reviewed_at,id`,
      [companyBrainVersionId],
    );
    return result.rows.map(mapDecision);
  }

  #targetSelect(): string {
    return `SELECT id, import_id AS "importId", workspace_id AS "workspaceId",
      company_id AS "companyId", package_id AS "packageId", package_digest AS "packageDigest",
      company_brain_version_id AS "companyBrainVersionId", draft_digest AS "draftDigest",
      findings_snapshot AS "findingsSnapshot", findings_digest AS "findingsDigest",
      opened_by AS "openedBy", opened_at AS "openedAt"
      FROM portable_company_brain_review_targets`;
  }

  #decisionSelect(): string {
    return `SELECT id, review_target_id AS "reviewTargetId", workspace_id AS "workspaceId",
      company_id AS "companyId", package_id AS "packageId", package_digest AS "packageDigest",
      company_brain_version_id AS "companyBrainVersionId", draft_digest AS "draftDigest",
      findings_digest AS "findingsDigest", reviewer, decision, reviewed_at AS "reviewedAt"
      FROM portable_company_brain_review_decisions`;
  }
}
