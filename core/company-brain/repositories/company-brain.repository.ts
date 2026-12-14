import type {
  CompanyBrainEntryV1,
  CompanyBrainV1,
} from "../../../schemas/company-brain/v1/company-brain.schema.js";

export interface CompanyBrainRepository {
  get(): Promise<CompanyBrainV1 | null>;
  save(companyBrain: CompanyBrainV1): Promise<void>;
  findEntryById(entryId: string): Promise<CompanyBrainEntryV1 | null>;
  listEntries(): Promise<readonly CompanyBrainEntryV1[]>;
  upsertEntry(entry: CompanyBrainEntryV1): Promise<void>;
  removeEntry(entryId: string): Promise<boolean>;
}

