import { z } from "zod";

import { SchemaVersionV1Schema, UuidSchema } from "../../common/v1/common.schema.js";
import { Sha256Schema } from "./owner-strategy-answer.schema.js";

export const AdvisoryCompanyBrainRoleV1Schema = z.enum([
  "ADS_SPECIALIST",
  "BRAND_AMBASSADOR",
  "MARKETING_MANAGER",
]);

export const AdvisoryCompanyBrainProjectionV1Schema = z
  .object({
    schemaVersion: SchemaVersionV1Schema,
    role: AdvisoryCompanyBrainRoleV1Schema,
    source: z
      .object({
        companyBrainId: UuidSchema,
        versionId: UuidSchema,
        versionNumber: z.number().int().positive(),
        checksumSha256: Sha256Schema,
        provenance: z.literal("ACTIVE_VERSION_PINNED"),
      })
      .strict(),
    facts: z
      .array(
        z
          .object({
            sourcePath: z.string().trim().min(1).max(300),
            value: z.string().trim().min(1).max(10_000),
          })
          .strict(),
      )
      .min(1)
      .max(20),
    omissionManifest: z
      .object({
        eligibleFactCount: z.number().int().positive(),
        includedFactCount: z.number().int().positive().max(20),
        omittedFactCount: z.number().int().nonnegative(),
        maxIncludedFacts: z.literal(20),
        maxIncludedTextCharacters: z.literal(4_000),
        selectionRuleVersion: z.literal("OWNER_ADVISORY_COMPANY_BRAIN_TASK_PROJECTION_V1"),
        omittedFactDigestSha256: Sha256Schema,
      })
      .strict(),
    safety: z
      .object({
        sourceValuesCopiedExactly: z.literal(true),
        omittedFactsAreUnknown: z.literal(true),
        askHumanWhenProjectionCannotConfirm: z.literal(true),
      })
      .strict(),
    projectionDigestSha256: Sha256Schema,
  })
  .strict()
  .check((context) => {
    const value = context.value;
    if (
      value.omissionManifest.includedFactCount !== value.facts.length ||
      value.omissionManifest.eligibleFactCount !==
        value.omissionManifest.includedFactCount + value.omissionManifest.omittedFactCount
    ) {
      context.issues.push({
        code: "custom",
        input: value.omissionManifest,
        message: "Company Brain projection omission counts must reconcile.",
        path: ["omissionManifest"],
      });
    }
    const includedCharacters = value.facts.reduce(
      (total, fact) => total + fact.sourcePath.length + fact.value.length,
      0,
    );
    if (includedCharacters > value.omissionManifest.maxIncludedTextCharacters) {
      context.issues.push({
        code: "custom",
        input: includedCharacters,
        message: "Company Brain projection exceeds its text budget.",
        path: ["facts"],
      });
    }
    if (new Set(value.facts.map((fact) => fact.sourcePath)).size !== value.facts.length) {
      context.issues.push({
        code: "custom",
        input: value.facts,
        message: "Company Brain projection paths must be unique.",
        path: ["facts"],
      });
    }
  });

export type AdvisoryCompanyBrainProjectionV1 = z.infer<
  typeof AdvisoryCompanyBrainProjectionV1Schema
>;
