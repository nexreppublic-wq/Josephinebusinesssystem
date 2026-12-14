export interface StudentExportResult {
  destination: string;
  manifest: {
    contentFingerprint: string;
    fileCount: number;
  };
  validation: {
    status: "PASS" | "FAIL";
    businessDataLeakageStatus: "PASS" | "FAIL";
    brandingReview: { status: "PASS" | "HUMAN_DECISION_REQUIRED" };
  };
}

export interface StudentExportValidation {
  status: "PASS" | "FAIL";
  businessDataLeakageStatus: "PASS" | "FAIL";
  businessDataFindings: unknown[];
  pathFindings: unknown[];
  firstRunFindings: unknown[];
  manifestStatus: "PASS" | "FAIL";
}

export function createStudentCleanExport(outputPath: string, inputPath?: string): Promise<StudentExportResult>;
export function validateExistingExport(exportPath: string): Promise<StudentExportValidation>;
export function treeDigest(root: string): Promise<string>;
