import { z } from "zod";

import {
  SchemaVersionV1Schema,
  SemverSchema,
  TimestampSchema,
  UuidSchema,
} from "../../common/v1/common.schema.js";

// Provider-facing advisory metadata is intentionally closed. Owner Strategy V1
// has explicit provenance fields, so arbitrary recursive JSON is neither needed
// nor safe for OpenAI strict Structured Outputs.
export const AdvisoryOutputMetadataV1Schema = z.object({}).strict();

export const AdvisoryWorkingLanguageSchema = z.enum(["zh", "en"]);
export const Sha256Schema = z.string().regex(/^[a-f0-9]{64}$/);
export const AdvisoryAgentIdSchema = z.enum([
  "marketing-manager",
  "brand-ambassador",
  "ads-specialist",
]);
export const AdvisorySourceTypeSchema = z.enum([
  "OWNER_MESSAGE",
  "COMPANY_BRAIN_VERSION",
  "META_PERFORMANCE_SNAPSHOT",
  "CONVERSATION_MESSAGE",
  "DEPLOYMENT_CONFIGURATION",
  "AGENT_WORKING_PREFERENCE",
]);

export const AdvisorySourceReferenceV1Schema = z
  .object({
    sourceType: AdvisorySourceTypeSchema,
    sourceReference: z.string().trim().min(1).max(300),
    provenance: z.string().trim().min(1).max(120),
    sourceDigestSha256: Sha256Schema,
    capturedAt: TimestampSchema,
    metadata: AdvisoryOutputMetadataV1Schema,
  })
  .strict();

export const AdvisoryMetaEvidenceV1Schema = z
  .object({
    used: z.boolean(),
    snapshotId: UuidSchema.nullable(),
    dateRange: z
      .object({
        since: z.iso.date(),
        until: z.iso.date(),
      })
      .strict()
      .nullable(),
    freshness: z.enum(["FRESH", "STALE", "UNAVAILABLE"]),
    evidenceKind: z.enum(["REAL", "UNAVAILABLE"]),
  })
  .strict()
  .check((context) => {
    const evidence = context.value;
    if (evidence.used) {
      if (evidence.snapshotId === null || evidence.dateRange === null) {
        context.issues.push({
          code: "custom",
          input: evidence,
          message: "Used Meta evidence requires a snapshot and date range.",
          path: ["snapshotId"],
        });
      }
      if (evidence.evidenceKind !== "REAL") {
        context.issues.push({
          code: "custom",
          input: evidence.evidenceKind,
          message: "Owner Strategy V1 may only use REAL saved Meta evidence.",
          path: ["evidenceKind"],
        });
      }
    } else if (
      evidence.snapshotId !== null ||
      evidence.dateRange !== null ||
      evidence.evidenceKind !== "UNAVAILABLE"
    ) {
      context.issues.push({
        code: "custom",
        input: evidence,
        message: "Unused Meta evidence must not claim a snapshot or provenance.",
        path: ["used"],
      });
    }
  });

const PriorityActionV1Schema = z
  .object({
    priority: z.number().int().positive().max(20),
    action: z.string().trim().min(1).max(2_000),
    rationale: z.string().trim().min(1).max(4_000),
    ownerDecisionRequired: z.boolean(),
  })
  .strict();

const MeasurementItemV1Schema = z
  .object({
    metric: z.string().trim().min(1).max(160),
    target: z.string().trim().min(1).max(500).nullable(),
    dataSource: z.string().trim().min(1).max(300),
    limitation: z.string().trim().min(1).max(1_000).nullable(),
  })
  .strict();

export const OwnerStrategyAnswerV1Schema = z
  .object({
    schemaVersion: SchemaVersionV1Schema,
    sessionId: UuidSchema,
    workingLanguage: AdvisoryWorkingLanguageSchema,
    title: z.string().trim().min(1).max(300),
    executiveSummary: z.string().trim().min(1).max(5_000),
    businessContextUsed: z.array(z.string().trim().min(1).max(500)).max(100),
    recommendedStrategy: z.string().trim().min(1).max(10_000),
    priorityActions: z.array(PriorityActionV1Schema).min(1).max(20),
    contentStrategy: z
      .object({
        summary: z.string().trim().min(1).max(5_000),
        directions: z.array(z.string().trim().min(1).max(2_000)).max(30),
      })
      .strict(),
    adsStrategy: z
      .object({
        summary: z.string().trim().min(1).max(5_000),
        recommendations: z.array(z.string().trim().min(1).max(2_000)).max(30),
        evidenceLimitations: z.array(z.string().trim().min(1).max(2_000)).max(30),
      })
      .strict(),
    measurementPlan: z.array(MeasurementItemV1Schema).max(30),
    assumptions: z.array(z.string().trim().min(1).max(2_000)).max(30),
    unknowns: z.array(z.string().trim().min(1).max(2_000)).max(30),
    risks: z.array(z.string().trim().min(1).max(2_000)).max(30),
    ownerDecisionsRequired: z.array(z.string().trim().min(1).max(2_000)).max(30),
    campaignProposal: z
      .object({
        suggestedName: z.string().trim().min(1).max(250),
        suggestedObjective: z.string().trim().min(1).max(5_000),
      })
      .strict()
      .nullable(),
    contributors: z
      .array(
        z
          .object({
            agentId: AdvisoryAgentIdSchema,
            contributionId: UuidSchema,
            agentPackageVersion: SemverSchema,
            // Additive audit fields. They are optional so previously persisted
            // Phase 1-3 answers remain readable; every newly system-bound
            // synthesis is required to populate and verify them at runtime.
            contributionType: z
              .enum(["ADS_EVIDENCE", "BRAND_DIRECTION", "MARKETING_SYNTHESIS"])
              .optional(),
            advisoryRunId: UuidSchema.optional(),
            advisorySessionId: UuidSchema.optional(),
            inputContextDigestSha256: Sha256Schema.optional(),
            outputDigestSha256: Sha256Schema.optional(),
          })
          .strict(),
      )
      .min(1)
      .max(3),
    synthesisInputDigestSha256: Sha256Schema.optional(),
    sourceReferences: z.array(AdvisorySourceReferenceV1Schema).min(1).max(100),
    metaEvidence: AdvisoryMetaEvidenceV1Schema,
    companyBrainVersion: z
      .object({
        id: UuidSchema,
        versionNumber: z.number().int().positive(),
        checksumSha256: Sha256Schema,
      })
      .strict(),
    generatedAt: TimestampSchema,
    campaignMutationExecuted: z.literal(false),
    taskMutationExecuted: z.literal(false),
    approvalCreated: z.literal(false),
    metaActionsExecuted: z.literal(false),
  })
  .strict();

export type AdvisorySourceReferenceV1 = z.infer<typeof AdvisorySourceReferenceV1Schema>;
export type OwnerStrategyAnswerV1 = z.infer<typeof OwnerStrategyAnswerV1Schema>;
