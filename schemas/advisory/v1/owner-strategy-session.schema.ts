import { z } from "zod";

import {
  JsonObjectSchema,
  SchemaVersionV1Schema,
  SemverSchema,
  TimestampSchema,
  UuidSchema,
} from "../../common/v1/common.schema.js";
import {
  AdvisoryAgentIdSchema,
  AdvisorySourceTypeSchema,
  AdvisoryWorkingLanguageSchema,
  Sha256Schema,
} from "./owner-strategy-answer.schema.js";

export const OwnerStrategySessionStatusSchema = z.enum([
  "CREATED",
  "QUEUED",
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
  "UNKNOWN_PROVIDER_OUTCOME",
  "CONVERTED",
]);

export const OwnerStrategyRunStatusSchema = z.enum([
  "QUEUED",
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
  "UNKNOWN_PROVIDER_OUTCOME",
  "CANCELLED",
]);

export const OwnerStrategyContributionStatusSchema = z.enum([
  "PENDING",
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
  "SKIPPED",
  "UNKNOWN_PROVIDER_OUTCOME",
]);

export const OwnerStrategySessionV1Schema = z
  .object({
    schemaVersion: SchemaVersionV1Schema,
    sessionId: UuidSchema,
    requestId: UuidSchema,
    conversationId: UuidSchema,
    requestMessageId: UuidSchema,
    ownerQuestion: z.string().trim().min(1).max(10_000),
    workingLanguage: AdvisoryWorkingLanguageSchema,
    businessCurrency: z.string().regex(/^[A-Z]{3}$/),
    status: OwnerStrategySessionStatusSchema,
    companyBrainVersionId: UuidSchema,
    companyBrainVersionNumber: z.number().int().positive(),
    metaSnapshotId: UuidSchema.nullable(),
    finalContributionId: UuidSchema.nullable(),
    finalResponseMessageId: UuidSchema.nullable(),
    conversionId: UuidSchema.nullable(),
    contextDigestSha256: Sha256Schema,
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
    completedAt: TimestampSchema.nullable(),
    metadata: JsonObjectSchema.default({}),
  })
  .strict()
  .check((context) => {
    const session = context.value;
    if (
      ["SUCCEEDED", "CONVERTED"].includes(session.status) &&
      (session.finalContributionId === null ||
        session.finalResponseMessageId === null ||
        session.completedAt === null)
    ) {
      context.issues.push({
        code: "custom",
        input: session,
        message: "Successful advisory sessions require final contribution, response, and completion.",
        path: ["status"],
      });
    }
    if (session.status === "CONVERTED" && session.conversionId === null) {
      context.issues.push({
        code: "custom",
        input: session.conversionId,
        message: "Converted advisory sessions require a conversion record.",
        path: ["conversionId"],
      });
    }
  });

export const OwnerStrategyRunV1Schema = z
  .object({
    schemaVersion: SchemaVersionV1Schema,
    runId: UuidSchema,
    sessionId: UuidSchema,
    attempt: z.number().int().positive(),
    trigger: z.enum(["INITIAL", "HUMAN_RETRY"]),
    retryOfRunId: UuidSchema.nullable().default(null),
    retryAuthorizedBy: z.string().trim().min(1).max(120).nullable().default(null),
    retryAuthorizedAt: TimestampSchema.nullable().default(null),
    possiblePriorCostAcknowledged: z.boolean().default(false),
    status: OwnerStrategyRunStatusSchema,
    leaseOwner: z.string().trim().min(1).max(200).nullable(),
    leaseExpiresAt: TimestampSchema.nullable(),
    contextDigestSha256: Sha256Schema,
    startedAt: TimestampSchema.nullable(),
    finishedAt: TimestampSchema.nullable(),
    error: JsonObjectSchema.nullable(),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict()
  .check((context) => {
    const run = context.value;
    if ((run.leaseOwner === null) !== (run.leaseExpiresAt === null)) {
      context.issues.push({
        code: "custom",
        input: run,
        message: "Run lease owner and expiry must be set together.",
        path: ["leaseOwner"],
      });
    }
    if (["FAILED", "UNKNOWN_PROVIDER_OUTCOME"].includes(run.status) && run.error === null) {
      context.issues.push({
        code: "custom",
        input: run.error,
        message: "Failed runs require a sanitized error object.",
        path: ["error"],
      });
    }
    const retryFieldsComplete =
      run.retryOfRunId !== null &&
      run.retryAuthorizedBy !== null &&
      run.retryAuthorizedAt !== null &&
      run.possiblePriorCostAcknowledged;
    if (
      (run.trigger === "INITIAL" && (
        run.retryOfRunId !== null ||
        run.retryAuthorizedBy !== null ||
        run.retryAuthorizedAt !== null ||
        run.possiblePriorCostAcknowledged
      )) ||
      (run.trigger === "HUMAN_RETRY" && !retryFieldsComplete)
    ) {
      context.issues.push({
        code: "custom",
        input: run,
        message: "Human retry runs require explicit authorization and prior-cost acknowledgement.",
        path: ["trigger"],
      });
    }
  });

export const OwnerStrategyContextSourceV1Schema = z
  .object({
    schemaVersion: SchemaVersionV1Schema,
    sourceId: UuidSchema,
    runId: UuidSchema,
    sourceType: AdvisorySourceTypeSchema,
    sourceReference: z.string().trim().min(1).max(300),
    provenance: z.string().trim().min(1).max(120),
    sourceDigestSha256: Sha256Schema,
    capturedAt: TimestampSchema,
    metadata: JsonObjectSchema.default({}),
  })
  .strict();

export const OwnerStrategyContributionRecordV1Schema = z
  .object({
    schemaVersion: SchemaVersionV1Schema,
    contributionId: UuidSchema,
    runId: UuidSchema,
    agentId: AdvisoryAgentIdSchema,
    contributionType: z.enum(["ADS_EVIDENCE", "BRAND_DIRECTION", "MARKETING_SYNTHESIS"]),
    status: OwnerStrategyContributionStatusSchema,
    sequence: z.number().int().nonnegative(),
    agentPackageVersion: SemverSchema,
    provider: z.string().trim().min(1).max(120).nullable(),
    model: z.string().trim().min(1).max(200).nullable(),
    providerCallKey: z.string().trim().min(1).max(250),
    usageCallKey: z.string().trim().min(1).max(250).nullable(),
    reusedFromContributionId: UuidSchema.nullable().default(null),
    inputContextDigestSha256: Sha256Schema,
    output: JsonObjectSchema.nullable(),
    error: JsonObjectSchema.nullable(),
    startedAt: TimestampSchema.nullable(),
    finishedAt: TimestampSchema.nullable(),
    createdAt: TimestampSchema,
    updatedAt: TimestampSchema,
  })
  .strict()
  .check((context) => {
    const contribution = context.value;
    const expectedAgent = {
      ADS_EVIDENCE: "ads-specialist",
      BRAND_DIRECTION: "brand-ambassador",
      MARKETING_SYNTHESIS: "marketing-manager",
    }[contribution.contributionType];
    if (contribution.agentId !== expectedAgent) {
      context.issues.push({
        code: "custom",
        input: contribution.agentId,
        message: "Contribution type must be attributed to its authoritative employee.",
        path: ["agentId"],
      });
    }
    if (
      contribution.status === "SUCCEEDED" &&
      (contribution.output === null ||
        contribution.provider === null ||
        contribution.model === null ||
        contribution.finishedAt === null)
    ) {
      context.issues.push({
        code: "custom",
        input: contribution,
        message: "Successful contributions require output and provider execution evidence.",
        path: ["status"],
      });
    }
    if (contribution.reusedFromContributionId !== null && contribution.status !== "SUCCEEDED") {
      context.issues.push({
        code: "custom",
        input: contribution.reusedFromContributionId,
        message: "Only a proven successful contribution may be reused by a Human retry.",
        path: ["reusedFromContributionId"],
      });
    }
    if (
      ["FAILED", "UNKNOWN_PROVIDER_OUTCOME"].includes(contribution.status) &&
      contribution.error === null
    ) {
      context.issues.push({
        code: "custom",
        input: contribution.error,
        message: "Failed contributions require a sanitized error object.",
        path: ["error"],
      });
    }
  });

export const OwnerStrategyConversionV1Schema = z
  .object({
    schemaVersion: SchemaVersionV1Schema,
    conversionId: UuidSchema,
    sessionId: UuidSchema,
    requestId: UuidSchema,
    finalAnswerDigestSha256: Sha256Schema,
    confirmedBy: z.string().trim().min(1).max(120),
    confirmedAt: TimestampSchema,
    campaignId: UuidSchema,
    marketingTaskId: UuidSchema,
    status: z.literal("CREATED"),
    metadata: JsonObjectSchema.default({}),
  })
  .strict();

export type OwnerStrategySessionV1 = z.infer<typeof OwnerStrategySessionV1Schema>;
export type OwnerStrategyRunV1 = z.infer<typeof OwnerStrategyRunV1Schema>;
export type OwnerStrategyContextSourceV1 = z.infer<typeof OwnerStrategyContextSourceV1Schema>;
export type OwnerStrategyContributionRecordV1 = z.infer<
  typeof OwnerStrategyContributionRecordV1Schema
>;
export type OwnerStrategyConversionV1 = z.infer<typeof OwnerStrategyConversionV1Schema>;
