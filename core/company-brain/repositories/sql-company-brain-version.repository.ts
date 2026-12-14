import type { SqlExecutor } from "../../../database/database.js";
import {
  CompanyBrainVersionV1Schema,
  type CompanyBrainVersionV1,
} from "../../../schemas/company-brain/v1/company-brain-version.schema.js";

import type { CompanyBrainVersionRepository } from "./company-brain-version.repository.js";

interface BrainVersionRow {
  schemaVersion: "1.0.0";
  id: string;
  companyBrainId: string;
  versionNumber: number;
  status: "DRAFT" | "ACTIVE" | "ARCHIVED";
  content: unknown;
  checksumSha256: string;
  createdAt: Date | string;
  activatedAt: Date | string | null;
  archivedAt: Date | string | null;
}

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapRow(row: BrainVersionRow): CompanyBrainVersionV1 {
  return CompanyBrainVersionV1Schema.parse({
    ...row,
    createdAt: iso(row.createdAt),
    activatedAt: iso(row.activatedAt),
    archivedAt: iso(row.archivedAt),
  });
}

export class SqlCompanyBrainVersionRepository implements CompanyBrainVersionRepository {
  constructor(readonly sql: SqlExecutor) {}

  async nextVersionNumber(companyBrainId: string): Promise<number> {
    const result = await this.sql.query<{ nextVersion: number }>(
      `SELECT COALESCE(max(version_number), 0)::int + 1 AS "nextVersion"
       FROM company_brain_versions WHERE company_brain_id = $1`,
      [companyBrainId],
    );
    return result.rows[0]?.nextVersion ?? 1;
  }

  async insert(version: CompanyBrainVersionV1): Promise<void> {
    await this.sql.query(
      `INSERT INTO company_brain_versions (
        id, schema_version, company_brain_id, version_number, status, content,
        checksum_sha256, created_at, activated_at, archived_at
      ) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10)`,
      [version.id, version.schemaVersion, version.companyBrainId, version.versionNumber,
        version.status, JSON.stringify(version.content), version.checksumSha256,
        version.createdAt, version.activatedAt, version.archivedAt],
    );
  }

  async getActive(companyBrainId: string): Promise<CompanyBrainVersionV1 | null> {
    const result = await this.sql.query<BrainVersionRow>(
      `${this.#select()} WHERE company_brain_id = $1 AND status = 'ACTIVE'`,
      [companyBrainId],
    );
    return result.rows[0] ? mapRow(result.rows[0]) : null;
  }

  async getByVersion(companyBrainId: string, versionNumber: number): Promise<CompanyBrainVersionV1 | null> {
    const result = await this.sql.query<BrainVersionRow>(
      `${this.#select()} WHERE company_brain_id = $1 AND version_number = $2`,
      [companyBrainId, versionNumber],
    );
    return result.rows[0] ? mapRow(result.rows[0]) : null;
  }

  async archiveActive(companyBrainId: string, archivedAt: string): Promise<void> {
    await this.sql.query(
      `UPDATE company_brain_versions SET status = 'ARCHIVED', archived_at = $2
       WHERE company_brain_id = $1 AND status = 'ACTIVE'`,
      [companyBrainId, archivedAt],
    );
  }

  async activate(versionId: string, activatedAt: string): Promise<void> {
    await this.sql.query(
      `UPDATE company_brain_versions
       SET status = 'ACTIVE', activated_at = $2, archived_at = NULL
       WHERE id = $1 AND status = 'DRAFT'`,
      [versionId, activatedAt],
    );
  }

  async archive(versionId: string, archivedAt: string): Promise<void> {
    await this.sql.query(
      `UPDATE company_brain_versions SET status = 'ARCHIVED', archived_at = $2
       WHERE id = $1 AND status <> 'ARCHIVED'`,
      [versionId, archivedAt],
    );
  }

  #select(): string {
    return `SELECT schema_version AS "schemaVersion", id,
      company_brain_id AS "companyBrainId", version_number AS "versionNumber",
      status, content, checksum_sha256 AS "checksumSha256", created_at AS "createdAt",
      activated_at AS "activatedAt", archived_at AS "archivedAt"
      FROM company_brain_versions`;
  }
}
