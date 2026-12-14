import { z } from "zod";

import {
  JsonObjectSchema,
  SchemaVersionV1Schema,
  TimestampSchema,
  UuidSchema,
} from "../../common/v1/common.schema.js";
import { CompanyBrainContentV1Schema } from "../../company-brain/v1/company-brain-version.schema.js";
import {
  AdvisoryMetaEvidenceV1Schema,
  AdvisorySourceReferenceV1Schema,
  AdvisoryWorkingLanguageSchema,
  Sha256Schema,
} from "./owner-strategy-answer.schema.js";
import { MetaAdvisoryEvidenceProjectionV1Schema } from "./meta-advisory-evidence-projection.schema.js";

export const OwnerStrategyContextShapeV1Schema = z
  .object({
    schemaVersion: SchemaVersionV1Schema,
    sessionId: UuidSchema,
    runId: UuidSchema,
    ownerQuestion: z
      .object({
        messageId: UuidSchema,
        content: z.string().trim().min(1).max(10_000),
        digestSha256: Sha256Schema,
      })
      .strict(),
    workspace: z
      .object({
        workspaceId: UuidSchema,
        deploymentConfigurationRevision: z.number().int().positive(),
        interfaceLanguage: z.enum(["zh", "en"]),
        aiWorkingLanguage: AdvisoryWorkingLanguageSchema,
        businessCurrency: z.string().regex(/^[A-Z]{3}$/),
        providerBillingCurrency: z.literal("USD"),
      })
      .strict(),
    companyBrain: z
      .object({
        companyBrainId: UuidSchema,
        versionId: UuidSchema,
        versionNumber: z.number().int().positive(),
        checksumSha256: Sha256Schema,
        content: CompanyBrainContentV1Schema,
      })
      .strict(),
    workingPreferences: z
      .array(
        z.object({
          preferenceId: UuidSchema,
          versionId: UuidSchema,
          versionNumber: z.number().int().positive(),
          scope: z.enum(["GLOBAL", "MARKETING", "BRAND", "ADS", "SALES", "WORKFLOW"]),
          instruction: z.string().trim().min(1).max(4_000),
        }).strict(),
      )
      .max(50)
      .optional()
      .default([]),
    conversation: z
      .object({
        conversationId: UuidSchema,
        messages: z
          .array(
            z
              .object({
                messageId: UuidSchema,
                senderType: z.enum(["HUMAN", "AGENT", "SYSTEM"]),
                senderId: z.string().trim().min(1).max(120).nullable(),
                content: z.string().min(1).max(100_000),
                createdAt: TimestampSchema,
                digestSha256: Sha256Schema,
              })
              .strict(),
          )
          .max(12),
      })
      .strict(),
    metaEvidence: AdvisoryMetaEvidenceV1Schema,
    metaPayload: JsonObjectSchema.nullable(),
    // Optional only for backward-compatible reads of Phase 1-3 persisted contexts.
    // New contexts always populate it, and provider-facing Ads input fails closed
    // when REAL Meta evidence has no projection.
    metaEvidenceProjection: MetaAdvisoryEvidenceProjectionV1Schema.nullable().optional().default(null),
    pendingApprovals: z
      .array(
        z
          .object({
            approvalId: UuidSchema,
            campaignId: UuidSchema,
            outputType: z.string().trim().min(1).max(160),
          })
          .strict(),
      )
      .max(50),
    sourceReferences: z.array(AdvisorySourceReferenceV1Schema).min(2).max(100),
    contextDigestSha256: Sha256Schema,
  })
  .strict();

export const OwnerStrategyContextV1Schema = OwnerStrategyContextShapeV1Schema.check((context) => {
    if (context.value.metaEvidence.used !== (context.value.metaPayload !== null)) {
      context.issues.push({
        code: "custom",
        input: context.value.metaPayload,
        message: "Meta payload presence must match the declared Meta evidence use.",
        path: ["metaPayload"],
      });
    }
    if (!context.value.metaEvidence.used && context.value.metaEvidenceProjection !== null) {
      context.issues.push({
        code: "custom",
        input: context.value.metaEvidenceProjection,
        message: "Unavailable Meta evidence cannot include a Meta projection.",
        path: ["metaEvidenceProjection"],
      });
    }
    const projection = context.value.metaEvidenceProjection;
    if (projection && context.value.metaEvidence.used) {
      if (
        projection.source.sourceReference !== context.value.metaEvidence.snapshotId ||
        projection.actualRange.since !== context.value.metaEvidence.dateRange?.since ||
        projection.actualRange.until !== context.value.metaEvidence.dateRange?.until ||
        projection.freshness !== context.value.metaEvidence.freshness
      ) {
        context.issues.push({
          code: "custom",
          input: projection.source,
          message: "Meta projection must preserve the pinned snapshot, range, and freshness exactly.",
          path: ["metaEvidenceProjection"],
        });
      }
    }
    const metaSources = context.value.sourceReferences.filter(
      (source) => source.sourceType === "META_PERFORMANCE_SNAPSHOT",
    );
    if (context.value.metaEvidence.used) {
      if (
        metaSources.length !== 1 ||
        metaSources[0]?.sourceReference !== context.value.metaEvidence.snapshotId ||
        metaSources[0]?.provenance !== "SAVED_REAL_META_SNAPSHOT" ||
        projection?.source.sourceDigestSha256 !== metaSources[0]?.sourceDigestSha256
      ) {
        context.issues.push({
          code: "custom",
          input: metaSources,
          message: "Meta evidence must map to exactly one pinned saved REAL snapshot source.",
          path: ["sourceReferences"],
        });
      }
    } else if (metaSources.length !== 0) {
      context.issues.push({
        code: "custom",
        input: metaSources,
        message: "Unavailable Meta evidence cannot include a Meta snapshot source.",
        path: ["sourceReferences"],
      });
    }
  });

export type OwnerStrategyContextV1 = z.infer<typeof OwnerStrategyContextV1Schema>;
