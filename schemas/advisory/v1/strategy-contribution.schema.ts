import { z } from "zod";

import {
  SchemaVersionV1Schema,
  TimestampSchema,
  UuidSchema,
} from "../../common/v1/common.schema.js";
import {
  AdvisoryOutputMetadataV1Schema,
  AdvisoryMetaEvidenceV1Schema,
  AdvisorySourceReferenceV1Schema,
  AdvisoryWorkingLanguageSchema,
  OwnerStrategyAnswerV1Schema,
} from "./owner-strategy-answer.schema.js";
import { MetaAdvisoryEvidenceKeyV1Schema } from "./meta-advisory-evidence-projection.schema.js";
import { Sha256Schema } from "./owner-strategy-answer.schema.js";

const ContributionBase = {
  schemaVersion: SchemaVersionV1Schema,
  contributionId: UuidSchema,
  sessionId: UuidSchema,
  runId: UuidSchema,
  workingLanguage: AdvisoryWorkingLanguageSchema,
  sourceReferences: z.array(AdvisorySourceReferenceV1Schema).min(1).max(100),
  generatedAt: TimestampSchema,
  metadata: AdvisoryOutputMetadataV1Schema,
} as const;

export const AdsEvidenceContributionV1Schema = z
  .object({
    ...ContributionBase,
    contributionType: z.literal("ADS_EVIDENCE"),
    agentId: z.literal("ads-specialist"),
    metaEvidence: AdvisoryMetaEvidenceV1Schema,
    performanceObservations: z
      .array(
        z
          .object({
            evidenceKey: MetaAdvisoryEvidenceKeyV1Schema.optional(),
            entityLevel: z.enum(["ACCOUNT", "CAMPAIGN", "AD_SET", "AD"]),
            entityId: z.string().trim().min(1).max(160).nullable(),
            metric: z.string().trim().min(1).max(160),
            value: z.number().finite().nullable(),
            provenance: z.enum(["META_RAW", "DERIVED", "UNAVAILABLE"]),
            sourceReference: z.string().trim().min(1).max(300),
            projectionDigestSha256: Sha256Schema.optional(),
            evidenceMappingDigestSha256: Sha256Schema.optional(),
            interpretation: z.string().trim().min(1).max(2_000).optional(),
            implication: z.string().trim().min(1).max(2_000).optional(),
          })
          .strict(),
      )
      .max(200),
    findings: z.array(z.string().trim().min(1).max(2_000)).max(50),
    recommendations: z.array(z.string().trim().min(1).max(2_000)).max(50),
    limitations: z.array(z.string().trim().min(1).max(2_000)).max(50),
    leadCplSafety: z
      .object({
        leadsAvailable: z.boolean(),
        cplAvailable: z.boolean(),
        statement: z.string().trim().min(1).max(2_000),
      })
      .strict(),
    writeCapabilityUsed: z.literal(false),
    metaActionsExecuted: z.literal(false),
  })
  .strict();

export const BrandDirectionContributionV1Schema = z
  .object({
    ...ContributionBase,
    contributionType: z.literal("BRAND_DIRECTION"),
    agentId: z.literal("brand-ambassador"),
    audienceInterpretation: z.array(z.string().trim().min(1).max(2_000)).max(30),
    contentPillars: z.array(z.string().trim().min(1).max(2_000)).max(30),
    channelDirections: z.array(z.string().trim().min(1).max(2_000)).max(30),
    creativeGuardrails: z.array(z.string().trim().min(1).max(2_000)).max(30),
    productionPrompts: z
      .array(
        z
          .object({
            kind: z.enum(["IMAGE_PROMPT", "VIDEO_PROMPT"]),
            prompt: z.string().trim().min(1).max(2_000),
          })
          .strict(),
      )
      .max(12),
    assumptions: z.array(z.string().trim().min(1).max(2_000)).max(30),
    unknowns: z.array(z.string().trim().min(1).max(2_000)).max(30),
    assetsGenerated: z.literal(false),
  })
  .strict();

export const MarketingSynthesisContributionV1Schema = z
  .object({
    ...ContributionBase,
    contributionType: z.literal("MARKETING_SYNTHESIS"),
    agentId: z.literal("marketing-manager"),
    answer: OwnerStrategyAnswerV1Schema,
  })
  .strict()
  .check((context) => {
    if (context.value.answer.sessionId !== context.value.sessionId) {
      context.issues.push({
        code: "custom",
        input: context.value.answer.sessionId,
        message: "Marketing synthesis answer must belong to the same advisory session.",
        path: ["answer", "sessionId"],
      });
    }
  });

export const StrategyContributionV1Schema = z.discriminatedUnion("contributionType", [
  AdsEvidenceContributionV1Schema,
  BrandDirectionContributionV1Schema,
  MarketingSynthesisContributionV1Schema,
]);

export type AdsEvidenceContributionV1 = z.infer<typeof AdsEvidenceContributionV1Schema>;
export type BrandDirectionContributionV1 = z.infer<typeof BrandDirectionContributionV1Schema>;
export type MarketingSynthesisContributionV1 = z.infer<
  typeof MarketingSynthesisContributionV1Schema
>;
export type StrategyContributionV1 = z.infer<typeof StrategyContributionV1Schema>;
