import type { SqlExecutor } from "../../../database/database.js";

import type {
  PortableCompanyBrainMappingFinding,
  PortableCompanyBrainMappingResult,
} from "./portable-company-brain-mapper.js";
import type { PortableCompanyBrainPackageV1 } from "../../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";

export type PortableCompanyBrainImportRecord = {
  id: string;
  companyBrainId: string;
  companyBrainVersionId: string;
  companyId: string;
  packageId: string;
  packageDigest: string;
  brainRevision: string;
  contractVersion: string;
  producerSchemaVersion: string;
  stageStatus: "DRAFT_STAGED";
  sourceSnapshot: PortableCompanyBrainPackageV1;
  mappingResult: PortableCompanyBrainMappingResult;
  findings: PortableCompanyBrainMappingFinding[];
  importedAt: string;
};

type ImportRow = Omit<PortableCompanyBrainImportRecord, "importedAt"> & { importedAt: Date | string };

function mapRow(row: ImportRow): PortableCompanyBrainImportRecord {
  return {
    ...row,
    importedAt: row.importedAt instanceof Date ? row.importedAt.toISOString() : new Date(row.importedAt).toISOString(),
  };
}

export class PortableCompanyBrainImportRepository {
  constructor(readonly sql: SqlExecutor) {}

  async getByPackageId(packageId: string): Promise<PortableCompanyBrainImportRecord | null> {
    const result = await this.sql.query<ImportRow>(`${this.#select()} WHERE package_id = $1`, [packageId]);
    return result.rows[0] ? mapRow(result.rows[0]) : null;
  }

  async getByCompanyRevision(companyId: string, brainRevision: string): Promise<PortableCompanyBrainImportRecord | null> {
    const result = await this.sql.query<ImportRow>(
      `${this.#select()} WHERE company_id = $1 AND brain_revision = $2`,
      [companyId, brainRevision],
    );
    return result.rows[0] ? mapRow(result.rows[0]) : null;
  }

  async insert(record: PortableCompanyBrainImportRecord): Promise<void> {
    await this.sql.query(
      `INSERT INTO portable_company_brain_imports (
        id, company_brain_id, company_brain_version_id, company_id, package_id,
        package_digest, brain_revision, contract_version, producer_schema_version,
        stage_status, source_snapshot, mapping_result, findings, imported_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13::jsonb, $14)`,
      [
        record.id,
        record.companyBrainId,
        record.companyBrainVersionId,
        record.companyId,
        record.packageId,
        record.packageDigest,
        record.brainRevision,
        record.contractVersion,
        record.producerSchemaVersion,
        record.stageStatus,
        JSON.stringify(record.sourceSnapshot),
        JSON.stringify(record.mappingResult),
        JSON.stringify(record.findings),
        record.importedAt,
      ],
    );
  }

  #select(): string {
    return `SELECT id,
      company_brain_id AS "companyBrainId",
      company_brain_version_id AS "companyBrainVersionId",
      company_id AS "companyId",
      package_id AS "packageId",
      package_digest AS "packageDigest",
      brain_revision AS "brainRevision",
      contract_version AS "contractVersion",
      producer_schema_version AS "producerSchemaVersion",
      stage_status AS "stageStatus",
      source_snapshot AS "sourceSnapshot",
      mapping_result AS "mappingResult",
      findings,
      imported_at AS "importedAt"
      FROM portable_company_brain_imports`;
  }
}
