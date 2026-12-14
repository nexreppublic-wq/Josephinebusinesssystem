import type { CompanyBrainVersionV1 } from "../../../schemas/company-brain/v1/company-brain-version.schema.js";

export interface CompanyBrainVersionRepository {
  nextVersionNumber(companyBrainId: string): Promise<number>;
  insert(version: CompanyBrainVersionV1): Promise<void>;
  getActive(companyBrainId: string): Promise<CompanyBrainVersionV1 | null>;
  getByVersion(companyBrainId: string, versionNumber: number): Promise<CompanyBrainVersionV1 | null>;
  archiveActive(companyBrainId: string, archivedAt: string): Promise<void>;
  activate(versionId: string, activatedAt: string): Promise<void>;
  archive(versionId: string, archivedAt: string): Promise<void>;
}
