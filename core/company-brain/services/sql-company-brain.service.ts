import type { SqlExecutor } from "../../../database/database.js";
import { SqlWorkflowStore } from "../../../database/repositories/workflow-store.js";
import {
  CompanyBrainV1Schema,
  type CompanyBrainV1,
} from "../../../schemas/company-brain/v1/company-brain.schema.js";

export class SqlCompanyBrainService {
  readonly #store: SqlWorkflowStore;

  constructor(sql: SqlExecutor) {
    this.#store = new SqlWorkflowStore(sql);
  }

  async create(companyBrain: unknown): Promise<CompanyBrainV1> {
    const validated = CompanyBrainV1Schema.parse(companyBrain);
    await this.#store.insertCompanyBrain(validated);
    return validated;
  }

  async exists(companyBrainId: string): Promise<boolean> {
    return this.#store.companyBrainExists(companyBrainId);
  }
}

