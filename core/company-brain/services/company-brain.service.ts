import type {
  CompanyBrainEntryV1,
  CompanyBrainV1,
} from "../../../schemas/company-brain/v1/company-brain.schema.js";

export interface CompanyBrainService {
  getCompanyBrain(): Promise<CompanyBrainV1>;
  replaceCompanyBrain(companyBrain: CompanyBrainV1): Promise<void>;
  upsertEntry(entry: CompanyBrainEntryV1): Promise<void>;
  removeEntry(entryId: string): Promise<boolean>;
}

