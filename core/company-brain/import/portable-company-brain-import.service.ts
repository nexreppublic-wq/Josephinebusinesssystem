import { createHash, randomUUID } from "node:crypto";

import type { ApplicationDatabase, SqlExecutor } from "../../../database/database.js";
import {
  digestPortableCompanyBrainPackage,
  verifyPortableCompanyBrainPackageDigest,
} from "../../../schemas/company-brain/portable/v1/canonical-json.js";
import {
  PortableCompanyBrainPackageV1Schema,
  type PortableCompanyBrainPackageV1,
} from "../../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { CompanyBrainV1Schema } from "../../../schemas/company-brain/v1/company-brain.schema.js";
import type { CompanyBrainVersionV1 } from "../../../schemas/company-brain/v1/company-brain-version.schema.js";
import { SqlCompanyBrainVersionRepository } from "../repositories/sql-company-brain-version.repository.js";
import { SqlCompanyBrainService } from "../services/sql-company-brain.service.js";
import {
  mapPortableCompanyBrainPackageToDraft,
  PortableCompanyBrainMappingError,
  type PortableCompanyBrainDraftMapping,
} from "./portable-company-brain-mapper.js";
import {
  PortableCompanyBrainImportRepository,
  type PortableCompanyBrainImportRecord,
} from "./portable-company-brain-import.repository.js";
import { detectPortableCompanyBrainSecurityFindings } from "./portable-company-brain-security.js";

export type PortableCompanyBrainImportErrorCode =
  | "INVALID_PACKAGE"
  | "UNSUPPORTED_PRODUCER_SCHEMA"
  | "INTEGRITY_MISMATCH"
  | "SECURITY_VIOLATION"
  | "UNKNOWN_QUESTION_ID"
  | "MAPPING_REQUIRED_FIELD_MISSING"
  | "MAPPING_FIELD_CONSTRAINT_FAILED"
  | "PACKAGE_ID_CONFLICT"
  | "BRAIN_REVISION_CONFLICT"
  | "COMPANY_ID_CONFLICT"
  | "STORAGE_CONFLICT";

export class PortableCompanyBrainImportError extends Error {
  constructor(
    readonly code: PortableCompanyBrainImportErrorCode,
    message: string,
    readonly field: string | null = null,
    readonly maximumLength: number | null = null,
    readonly fields: readonly string[] | null = null,
  ) {
    super(message);
    this.name = "PortableCompanyBrainImportError";
  }
}

export interface PortableCompanyBrainStageHooks {
  beforeInsert?: (sql: SqlExecutor) => Promise<void>;
  afterInsert?: (sql: SqlExecutor, created: { companyBrainVersionId: string; packageId: string; packageDigest: string }) => Promise<void>;
}

export interface PortableCompanyBrainImportOptions {
  generateId?: () => string;
  now?: () => string;
  supportedProducerSchemaVersions?: readonly string[];
  sensitiveValues?: readonly string[];
}

export type PortableCompanyBrainImportResult = {
  outcome: "DRAFT_CREATED" | "IDEMPOTENT";
  companyBrainId: string;
  companyBrainVersionId: string;
  versionNumber: number;
  versionStatus: "DRAFT" | "ACTIVE" | "ARCHIVED";
  packageId: string;
  packageDigest: string;
  brainRevision: string;
  mapping: PortableCompanyBrainDraftMapping["result"];
  findings: PortableCompanyBrainDraftMapping["findings"];
};

type VersionStateRow = {
  versionNumber: number;
  status: "DRAFT" | "ACTIVE" | "ARCHIVED";
};

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "23505";
}

export class PortableCompanyBrainImportService {
  readonly #generateId: () => string;
  readonly #now: () => string;
  readonly #supportedProducerSchemaVersions: ReadonlySet<string>;
  readonly #sensitiveValues: readonly string[];

  constructor(
    readonly database: ApplicationDatabase,
    options: PortableCompanyBrainImportOptions = {},
  ) {
    this.#generateId = options.generateId ?? randomUUID;
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#supportedProducerSchemaVersions = new Set(options.supportedProducerSchemaVersions ?? ["1.1"]);
    this.#sensitiveValues = options.sensitiveValues ?? [];
  }

  /**
   * `hooks` run inside the transaction that creates a new DRAFT (not for an idempotent re-send):
   * `beforeInsert` may refuse it, `afterInsert` may record more evidence with it, all or nothing.
   */
  async stage(rawPackage: unknown, hooks: PortableCompanyBrainStageHooks = {}): Promise<PortableCompanyBrainImportResult> {
    const parsed = PortableCompanyBrainPackageV1Schema.safeParse(rawPackage);
    if (!parsed.success) {
      throw new PortableCompanyBrainImportError("INVALID_PACKAGE", "Portable Company Brain package failed the frozen V1 schema.");
    }
    const packageValue = parsed.data;
    const sourcePackage = structuredClone(rawPackage) as PortableCompanyBrainPackageV1;
    this.#validateProducerSchema(packageValue);
    if (!verifyPortableCompanyBrainPackageDigest(sourcePackage)) {
      throw new PortableCompanyBrainImportError("INTEGRITY_MISMATCH", "Portable Company Brain package digest does not match RFC8785-JCS SHA-256 recomputation.");
    }
    const securityFindings = detectPortableCompanyBrainSecurityFindings(packageValue, this.#sensitiveValues);
    if (securityFindings.length > 0) {
      throw new PortableCompanyBrainImportError(
        "SECURITY_VIOLATION",
        `Portable Company Brain package contains prohibited sensitive data at ${securityFindings.map((finding) => finding.path).join(", ")}.`,
      );
    }

    let mapping: PortableCompanyBrainDraftMapping;
    try {
      mapping = mapPortableCompanyBrainPackageToDraft(packageValue);
    } catch (error) {
      if (error instanceof PortableCompanyBrainMappingError) {
        throw new PortableCompanyBrainImportError(error.code, error.message, null, null, error.fields);
      }
      throw error;
    }

    const packageDigest = digestPortableCompanyBrainPackage(sourcePackage);
    const existing = await this.#resolveExisting(this.database, packageValue, packageDigest);
    if (existing) return this.#resultFromRecord(this.database, existing, "IDEMPOTENT");

    try {
      return await this.database.transaction(async (transaction) => {
        const concurrent = await this.#resolveExisting(transaction, packageValue, packageDigest);
        if (concurrent) return this.#resultFromRecord(transaction, concurrent, "IDEMPOTENT");
        await hooks.beforeInsert?.(transaction);
        await this.#ensureCompanyRoot(transaction, packageValue);

        const versionRepository = new SqlCompanyBrainVersionRepository(transaction);
        const now = this.#now();
        const version: CompanyBrainVersionV1 = {
          schemaVersion: "1.0.0",
          id: this.#generateId(),
          companyBrainId: packageValue.companyId,
          versionNumber: await versionRepository.nextVersionNumber(packageValue.companyId),
          status: "DRAFT",
          content: mapping.content,
          checksumSha256: createHash("sha256").update(JSON.stringify(mapping.content), "utf8").digest("hex"),
          createdAt: now,
          activatedAt: null,
          archivedAt: null,
        };
        await versionRepository.insert(version);

        const record: PortableCompanyBrainImportRecord = {
          id: this.#generateId(),
          companyBrainId: packageValue.companyId,
          companyBrainVersionId: version.id,
          companyId: packageValue.companyId,
          packageId: packageValue.packageId,
          packageDigest,
          brainRevision: packageValue.brainRevision,
          contractVersion: packageValue.contractVersion,
          producerSchemaVersion: packageValue.producerSchemaVersion,
          stageStatus: "DRAFT_STAGED",
          sourceSnapshot: sourcePackage,
          mappingResult: mapping.result,
          findings: mapping.findings,
          importedAt: now,
        };
        await new PortableCompanyBrainImportRepository(transaction).insert(record);
        await hooks.afterInsert?.(transaction, { companyBrainVersionId: version.id, packageId: packageValue.packageId, packageDigest });
        return {
          outcome: "DRAFT_CREATED" as const,
          companyBrainId: packageValue.companyId,
          companyBrainVersionId: version.id,
          versionNumber: version.versionNumber,
          versionStatus: version.status,
          packageId: packageValue.packageId,
          packageDigest: record.packageDigest,
          brainRevision: packageValue.brainRevision,
          mapping: mapping.result,
          findings: mapping.findings,
        };
      });
    } catch (error) {
      if (error instanceof PortableCompanyBrainImportError) throw error;
      if (isUniqueViolation(error)) {
        const existingAfterRace = await this.#resolveExisting(this.database, packageValue, packageDigest);
        if (existingAfterRace) return this.#resultFromRecord(this.database, existingAfterRace, "IDEMPOTENT");
        throw new PortableCompanyBrainImportError("STORAGE_CONFLICT", "Concurrent Portable Company Brain staging conflict.");
      }
      throw error;
    }
  }

  #validateProducerSchema(value: PortableCompanyBrainPackageV1): void {
    if (!this.#supportedProducerSchemaVersions.has(value.producerSchemaVersion)) {
      throw new PortableCompanyBrainImportError(
        "UNSUPPORTED_PRODUCER_SCHEMA",
        `Unsupported producer schema version: ${value.producerSchemaVersion}`,
      );
    }
  }

  async #resolveExisting(
    sql: SqlExecutor,
    value: PortableCompanyBrainPackageV1,
    packageDigest: string,
  ): Promise<PortableCompanyBrainImportRecord | null> {
    const repository = new PortableCompanyBrainImportRepository(sql);
    const byPackage = await repository.getByPackageId(value.packageId);
    if (byPackage) {
      if (byPackage.packageDigest === packageDigest) return byPackage;
      throw new PortableCompanyBrainImportError("PACKAGE_ID_CONFLICT", "The packageId already exists with a different digest.");
    }
    const byRevision = await repository.getByCompanyRevision(value.companyId, value.brainRevision);
    if (byRevision) {
      throw new PortableCompanyBrainImportError(
        "BRAIN_REVISION_CONFLICT",
        byRevision.packageDigest === packageDigest
          ? "The same companyId and brainRevision were supplied with a different packageId."
          : "The same companyId and brainRevision already exist with a different digest.",
      );
    }
    return null;
  }

  async #ensureCompanyRoot(sql: SqlExecutor, value: PortableCompanyBrainPackageV1): Promise<void> {
    const roots = await sql.query<{ id: string }>("SELECT id FROM company_brains ORDER BY created_at LIMIT 1");
    const existingId = roots.rows[0]?.id;
    if (existingId && existingId !== value.companyId) {
      throw new PortableCompanyBrainImportError(
        "COMPANY_ID_CONFLICT",
        "The Student Master already belongs to a different stable companyId.",
      );
    }
    if (existingId) return;
    const businessName = value.modules
      .find((module) => module.moduleId === "foundation")
      ?.answers.find((answer) => answer.questionId === "business_name")?.structuredAnswer;
    if (typeof businessName !== "string" || businessName.trim().length === 0) {
      throw new PortableCompanyBrainImportError("MAPPING_REQUIRED_FIELD_MISSING", "foundation.business_name must be a confirmed string.", null, null, ["foundation.business_name"]);
    }
    if (businessName.trim().length > 200) {
      throw new PortableCompanyBrainImportError(
        "MAPPING_FIELD_CONSTRAINT_FAILED",
        "foundation.business_name exceeds the Company Brain display name limit.",
        "foundation.business_name",
        200,
      );
    }
    const now = this.#now();
    await new SqlCompanyBrainService(sql).create(CompanyBrainV1Schema.parse({
      schemaVersion: "1.0.0",
      id: value.companyId,
      displayName: businessName.trim(),
      defaultLocale: value.language,
      defaultTimezone: "UTC",
      entries: [],
      metadata: { createdBy: "portable-company-brain-import-v1" },
      createdAt: now,
      updatedAt: now,
    }));
  }

  async #resultFromRecord(
    sql: SqlExecutor,
    record: PortableCompanyBrainImportRecord,
    outcome: "IDEMPOTENT",
  ): Promise<PortableCompanyBrainImportResult> {
    const version = await sql.query<VersionStateRow>(
      `SELECT version_number AS "versionNumber", status
       FROM company_brain_versions WHERE id = $1`,
      [record.companyBrainVersionId],
    );
    const state = version.rows[0];
    if (!state) throw new PortableCompanyBrainImportError("STORAGE_CONFLICT", "Staged import references a missing Company Brain version.");
    return {
      outcome,
      companyBrainId: record.companyBrainId,
      companyBrainVersionId: record.companyBrainVersionId,
      versionNumber: state.versionNumber,
      versionStatus: state.status,
      packageId: record.packageId,
      packageDigest: record.packageDigest,
      brainRevision: record.brainRevision,
      mapping: record.mappingResult,
      findings: record.findings,
    };
  }
}
