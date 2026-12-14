import { z } from "zod";

import { SchemaVersionV1Schema } from "../../common/v1/common.schema.js";
import {
  MetaAdvisoryEvidenceKeyV1Schema,
  MetaAdvisoryMetricNameV1Schema,
} from "./meta-advisory-evidence-projection.schema.js";
import { AdvisoryWorkingLanguageSchema } from "./owner-strategy-answer.schema.js";

export const AdsEvidenceProviderObservationV1Schema = z
  .object({
    evidenceKey: MetaAdvisoryEvidenceKeyV1Schema,
    metric: MetaAdvisoryMetricNameV1Schema,
    observation: z.string().trim().min(1).max(2_000),
    implication: z.string().trim().min(1).max(2_000),
  })
  .strict();

/**
 * Provider-owned reasoning only. Snapshot IDs, entity IDs, metric values,
 * provenance, and source references are deliberately absent and are bound by
 * deterministic application code after provider validation.
 */
export const AdsEvidenceProviderOutputV1Schema = z
  .object({
    schemaVersion: SchemaVersionV1Schema,
    contributionType: z.literal("ADS_EVIDENCE"),
    agentId: z.literal("ads-specialist"),
    workingLanguage: AdvisoryWorkingLanguageSchema,
    evidenceObservations: z.array(AdsEvidenceProviderObservationV1Schema).max(50),
    findings: z.array(z.string().trim().min(1).max(2_000)).max(50),
    recommendations: z.array(z.string().trim().min(1).max(2_000)).max(50),
    limitations: z.array(z.string().trim().min(1).max(2_000)).max(50),
    leadCplSafetyStatement: z.string().trim().min(1).max(2_000),
    writeCapabilityUsed: z.literal(false),
    metaActionsExecuted: z.literal(false),
  })
  .strict();

export type AdsEvidenceProviderOutputV1 = z.infer<typeof AdsEvidenceProviderOutputV1Schema>;
