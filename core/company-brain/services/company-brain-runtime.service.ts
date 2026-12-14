import { createHash, randomUUID } from "node:crypto";

import type { ApplicationDatabase } from "../../../database/database.js";
import {
  CompanyBrainContentV1Schema,
  type CompanyBrainContentV1,
  type CompanyBrainVersionV1,
} from "../../../schemas/company-brain/v1/company-brain-version.schema.js";
import { assertNoSecrets } from "../../agent-runtime/secret-guard.js";
import { WorkflowNotFoundError } from "../../workflow-engine/errors.js";
import { SqlCompanyBrainVersionRepository } from "../repositories/sql-company-brain-version.repository.js";

export interface CompanyBrainRuntimeOptions {
  generateId?: () => string;
  now?: () => string;
  sensitiveValues?: readonly string[];
}

export class CompanyBrainRuntimeService {
  readonly #generateId: () => string;
  readonly #now: () => string;
  readonly #sensitiveValues: readonly string[];

  constructor(
    readonly database: ApplicationDatabase,
    options: CompanyBrainRuntimeOptions = {},
  ) {
    this.#generateId = options.generateId ?? randomUUID;
    this.#now = options.now ?? (() => new Date().toISOString());
    this.#sensitiveValues = options.sensitiveValues ?? [];
  }

  validate(content: unknown): CompanyBrainContentV1 {
    const validated = CompanyBrainContentV1Schema.parse(content);
    assertNoSecrets(validated, "Company Brain", this.#sensitiveValues);
    return validated;
  }

  async createDraft(companyBrainId: string, content: unknown): Promise<CompanyBrainVersionV1> {
    const validated = this.validate(content);
    return this.database.transaction(async (transaction) => {
      const root = await transaction.query("SELECT id FROM company_brains WHERE id = $1", [companyBrainId]);
      if (root.rowCount !== 1) throw new WorkflowNotFoundError("Company Brain", companyBrainId);
      const repository = new SqlCompanyBrainVersionRepository(transaction);
      const version: CompanyBrainVersionV1 = {
        schemaVersion: "1.0.0",
        id: this.#generateId(),
        companyBrainId,
        versionNumber: await repository.nextVersionNumber(companyBrainId),
        status: "DRAFT",
        content: validated,
        checksumSha256: createHash("sha256").update(JSON.stringify(validated)).digest("hex"),
        createdAt: this.#now(),
        activatedAt: null,
        archivedAt: null,
      };
      await repository.insert(version);
      return version;
    });
  }

  async activate(companyBrainId: string, versionNumber: number): Promise<CompanyBrainVersionV1> {
    return this.database.transaction(async (transaction) => {
      const repository = new SqlCompanyBrainVersionRepository(transaction);
      const target = await repository.getByVersion(companyBrainId, versionNumber);
      if (!target) throw new WorkflowNotFoundError("Company Brain Version", String(versionNumber));
      const portableImport = await transaction.query<{ id: string }>(
        "SELECT id FROM portable_company_brain_imports WHERE company_brain_version_id=$1",
        [target.id],
      );
      if (portableImport.rowCount > 0) {
        throw new Error("Portable Company Brain DRAFT requires an exact approved Human Review and authorized activation transaction.");
      }
      if (target.status !== "DRAFT") throw new Error("Only a DRAFT Company Brain version can be activated.");
      const now = this.#now();
      await repository.archiveActive(companyBrainId, now);
      await repository.activate(target.id, now);
      const active = await repository.getActive(companyBrainId);
      if (!active) throw new Error("Company Brain activation failed.");
      return active;
    });
  }

  async getActive(companyBrainId: string): Promise<CompanyBrainVersionV1> {
    const active = await new SqlCompanyBrainVersionRepository(this.database).getActive(companyBrainId);
    if (!active) throw new WorkflowNotFoundError("Active Company Brain Version", companyBrainId);
    return active;
  }

  async getHistorical(companyBrainId: string, versionNumber: number): Promise<CompanyBrainVersionV1> {
    const version = await new SqlCompanyBrainVersionRepository(this.database)
      .getByVersion(companyBrainId, versionNumber);
    if (!version) throw new WorkflowNotFoundError("Company Brain Version", String(versionNumber));
    return version;
  }

  async archive(companyBrainId: string, versionNumber: number): Promise<CompanyBrainVersionV1> {
    return this.database.transaction(async (transaction) => {
      const repository = new SqlCompanyBrainVersionRepository(transaction);
      const version = await repository.getByVersion(companyBrainId, versionNumber);
      if (!version) throw new WorkflowNotFoundError("Company Brain Version", String(versionNumber));
      if (version.status !== "ARCHIVED") await repository.archive(version.id, this.#now());
      const archived = await repository.getByVersion(companyBrainId, versionNumber);
      if (!archived) throw new Error("Company Brain archive failed.");
      return archived;
    });
  }
}
