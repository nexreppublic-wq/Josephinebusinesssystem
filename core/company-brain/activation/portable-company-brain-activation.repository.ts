import type { SqlExecutor } from "../../../database/database.js";

export type PortableCompanyBrainActivationRecord = {
  id: string;
  workspaceId: string;
  companyId: string;
  packageId: string;
  packageDigest: string;
  brainVersionId: string;
  brainDigest: string;
  findingsDigest: string;
  reviewTargetId: string;
  reviewDecisionId: string;
  reviewer: string;
  reviewedAt: string;
  activatedBy: string;
  activatedAt: string;
  previousActiveVersionId: string | null;
  resultingActiveVersionId: string;
};

type ActivationRow = Omit<PortableCompanyBrainActivationRecord, "reviewedAt" | "activatedAt"> & {
  reviewedAt: Date | string;
  activatedAt: Date | string;
};

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapRow(row: ActivationRow): PortableCompanyBrainActivationRecord {
  return { ...row, reviewedAt: iso(row.reviewedAt), activatedAt: iso(row.activatedAt) };
}

export class PortableCompanyBrainActivationRepository {
  constructor(readonly sql: SqlExecutor) {}

  async getByReviewTarget(reviewTargetId: string): Promise<PortableCompanyBrainActivationRecord | null> {
    const result = await this.sql.query<ActivationRow>(
      `${this.#select()} WHERE review_target_id=$1`,
      [reviewTargetId],
    );
    return result.rows[0] ? mapRow(result.rows[0]) : null;
  }

  async insert(record: PortableCompanyBrainActivationRecord): Promise<void> {
    await this.sql.query(
      `INSERT INTO portable_company_brain_activations (
        id, workspace_id, company_id, package_id, package_digest, brain_version_id,
        brain_digest, findings_digest, review_target_id, review_decision_id,
        reviewer, reviewed_at, activated_by, activated_at,
        previous_active_version_id, resulting_active_version_id
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [record.id, record.workspaceId, record.companyId, record.packageId,
        record.packageDigest, record.brainVersionId, record.brainDigest,
        record.findingsDigest, record.reviewTargetId, record.reviewDecisionId,
        record.reviewer, record.reviewedAt, record.activatedBy, record.activatedAt,
        record.previousActiveVersionId, record.resultingActiveVersionId],
    );
  }

  #select(): string {
    return `SELECT id, workspace_id AS "workspaceId", company_id AS "companyId",
      package_id AS "packageId", package_digest AS "packageDigest",
      brain_version_id AS "brainVersionId", brain_digest AS "brainDigest",
      findings_digest AS "findingsDigest", review_target_id AS "reviewTargetId",
      review_decision_id AS "reviewDecisionId", reviewer, reviewed_at AS "reviewedAt",
      activated_by AS "activatedBy", activated_at AS "activatedAt",
      previous_active_version_id AS "previousActiveVersionId",
      resulting_active_version_id AS "resultingActiveVersionId"
      FROM portable_company_brain_activations`;
  }
}
