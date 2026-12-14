import { z } from "zod";

import { SchemaVersionV1Schema, UuidSchema } from "../../common/v1/common.schema.js";
import { AdvisoryCompanyBrainProjectionV1Schema } from "./advisory-company-brain-projection.schema.js";
import { OwnerStrategyContextShapeV1Schema } from "./owner-strategy-context.schema.js";
import { MetaAnalysisRequestContractV1Schema } from "./meta-analysis-request.schema.js";
import { MetaAdvisoryEvidenceProjectionV1Schema } from "./meta-advisory-evidence-projection.schema.js";
import {
  AdsEvidenceContributionV1Schema,
  BrandDirectionContributionV1Schema,
} from "./strategy-contribution.schema.js";
import {
  TemporaryCompanyBrainCertificationProjectionV1Schema,
} from "./temporary-company-brain-certification.schema.js";

const AdvisoryProviderContextV1Schema = OwnerStrategyContextShapeV1Schema.omit({
  companyBrain: true,
  metaPayload: true,
  metaEvidenceProjection: true,
}).extend({
  companyBrain: AdvisoryCompanyBrainProjectionV1Schema,
}).strict();

const AdsAdvisoryProviderContextV1Schema = AdvisoryProviderContextV1Schema.extend({
  metaEvidenceProjection: MetaAdvisoryEvidenceProjectionV1Schema.nullable(),
}).strict();

const AdvisoryProviderInputBase = {
  schemaVersion: SchemaVersionV1Schema,
  mode: z.literal("OWNER_ADVISORY_READ_ONLY"),
  sessionId: UuidSchema,
  runId: UuidSchema,
  contributionId: UuidSchema,
  context: AdvisoryProviderContextV1Schema,
} as const;

export const AdvisoryAllowedMetaEvidenceSourceV1Schema = z
  .object({
    sourceType: z.literal("META_PERFORMANCE_SNAPSHOT"),
    sourceReference: UuidSchema,
    provenance: z.literal("SAVED_REAL_META_SNAPSHOT"),
    evidenceKind: z.literal("REAL"),
  })
  .strict();

export const AdsAdvisoryProviderInputV1Schema = z
  .object({
    ...AdvisoryProviderInputBase,
    context: AdsAdvisoryProviderContextV1Schema,
    contributionType: z.literal("ADS_EVIDENCE"),
    agentId: z.literal("ads-specialist"),
    specialistContributions: z.tuple([]),
    allowedEvidenceSources: z.array(AdvisoryAllowedMetaEvidenceSourceV1Schema).max(1),
    metricRequestContract: MetaAnalysisRequestContractV1Schema,
    certificationTemporaryCompanyBrain: TemporaryCompanyBrainCertificationProjectionV1Schema
      .refine((value) => value.role === "ADS_SPECIALIST", "Ads temporary Brain role mismatch.")
      .nullable()
      .optional()
      .default(null),
  })
  .strict()
  .check((context) => {
    const evidence = context.value.context.metaEvidence;
    const allowed = context.value.allowedEvidenceSources;
    if (evidence.used) {
      if (
        allowed.length !== 1 ||
        allowed[0]?.sourceReference !== evidence.snapshotId ||
        context.value.context.metaEvidenceProjection?.source.sourceReference !== evidence.snapshotId
      ) {
        context.issues.push({
          code: "custom",
          input: allowed,
          message: "Used Meta evidence requires its exact pinned REAL snapshot source reference.",
          path: ["allowedEvidenceSources"],
        });
      }
    } else if (allowed.length !== 0 || context.value.context.metaEvidenceProjection !== null) {
      context.issues.push({
        code: "custom",
        input: allowed,
        message: "Unavailable Meta evidence cannot expose an allowed evidence source.",
        path: ["allowedEvidenceSources"],
      });
    }
  });

export const BrandAdvisoryProviderInputV1Schema = z
  .object({
    ...AdvisoryProviderInputBase,
    contributionType: z.literal("BRAND_DIRECTION"),
    agentId: z.literal("brand-ambassador"),
    specialistContributions: z.tuple([]),
    certificationTemporaryCompanyBrain: TemporaryCompanyBrainCertificationProjectionV1Schema
      .refine((value) => value.role === "BRAND_AMBASSADOR", "Brand temporary Brain role mismatch.")
      .nullable()
      .optional()
      .default(null),
  })
  .strict();

export const MarketingAdvisoryProviderInputV1Schema = z
  .object({
    ...AdvisoryProviderInputBase,
    contributionType: z.literal("MARKETING_SYNTHESIS"),
    agentId: z.literal("marketing-manager"),
    specialistContributions: z
      .array(
        z.discriminatedUnion("contributionType", [
          AdsEvidenceContributionV1Schema,
          BrandDirectionContributionV1Schema,
        ]),
      )
      .max(2),
    certificationTemporaryCompanyBrain: TemporaryCompanyBrainCertificationProjectionV1Schema
      .refine((value) => value.role === "MARKETING_MANAGER", "Marketing temporary Brain role mismatch.")
      .nullable()
      .optional()
      .default(null),
  })
  .strict();

export const AdvisoryProviderInputV1Schema = z.discriminatedUnion("contributionType", [
  AdsAdvisoryProviderInputV1Schema,
  BrandAdvisoryProviderInputV1Schema,
  MarketingAdvisoryProviderInputV1Schema,
]);

export type AdvisoryProviderInputV1 = z.infer<typeof AdvisoryProviderInputV1Schema>;
