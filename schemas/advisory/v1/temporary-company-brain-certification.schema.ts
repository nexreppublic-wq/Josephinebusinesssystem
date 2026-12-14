import { z } from "zod";

import { SchemaVersionV1Schema, TimestampSchema } from "../../common/v1/common.schema.js";
import { Sha256Schema } from "./owner-strategy-answer.schema.js";

export const TemporaryCompanyBrainFactQualificationV1Schema = z.enum([
  "CONFIRMED_USABLE_CONTEXT",
  "TEMP_HUMAN_REVIEW_PENDING_CONTEXT",
  "HISTORICAL_CONTEXT",
  "UNKNOWN_ASK_HUMAN",
]);

export const TemporaryCompanyBrainCertificationRoleV1Schema = z.enum([
  "ADS_SPECIALIST",
  "BRAND_AMBASSADOR",
  "MARKETING_MANAGER",
]);

export const TemporaryCompanyBrainSourceIdentityV1Schema = z
  .object({
    fileName: z.string().trim().min(1).max(260),
    byteLength: z.number().int().positive(),
    sourceDigestSha256: Sha256Schema,
    tempVersion: z.literal("TEMP 0.1"),
    reviewStatus: z.literal("HUMAN_REVIEW_PENDING"),
    scope: z.literal("NEXREP_ONLY"),
    activeCompanyBrainVersion: z.literal(false),
    studentTemplateData: z.literal(false),
    capturedDate: z.iso.date(),
    loadedAt: TimestampSchema,
  })
  .strict();

export const TemporaryCompanyBrainFactV1Schema = z
  .object({
    factReference: z.string().regex(/^TEMP-S\d{2}(?:-\d{2})?-F\d{3}$/),
    sectionId: z.string().regex(/^TEMP-S\d{2}(?:-\d{2})?$/),
    categoryReference: z.string().trim().min(1).max(120),
    qualification: TemporaryCompanyBrainFactQualificationV1Schema,
    text: z.string().trim().min(1).max(2_000),
    textDigestSha256: Sha256Schema,
  })
  .strict();

export const TemporaryCompanyBrainCertificationProjectionV1Schema = z
  .object({
    schemaVersion: SchemaVersionV1Schema,
    source: TemporaryCompanyBrainSourceIdentityV1Schema,
    role: TemporaryCompanyBrainCertificationRoleV1Schema,
    strategyQuestionDigestSha256: Sha256Schema,
    selectedSectionIds: z.array(z.string().regex(/^TEMP-S\d{2}(?:-\d{2})?$/)).min(1).max(20),
    selectedFacts: z.array(TemporaryCompanyBrainFactV1Schema).min(1).max(40),
    qualificationSummary: z
      .object({
        confirmedUsable: z.number().int().nonnegative(),
        tempHumanReviewPending: z.number().int().nonnegative(),
        historical: z.number().int().nonnegative(),
        unknownAskHuman: z.number().int().nonnegative(),
      })
      .strict(),
    omissionManifest: z
      .object({
        sourceFactCount: z.number().int().positive(),
        eligibleFactCount: z.number().int().positive(),
        selectedFactCount: z.number().int().positive(),
        omittedEligibleFactCount: z.number().int().nonnegative(),
        selectedContentCharacters: z.number().int().positive(),
        maxContentCharacters: z.number().int().positive(),
        selectionRuleVersion: z.literal("NEXREP_TEMP_BRAIN_ROLE_PROJECTION_V1"),
        omittedFactDigestSha256: Sha256Schema,
        factsTruncated: z.literal(false),
      })
      .strict(),
    safety: z
      .object({
        humanReviewPending: z.literal(true),
        historicalPricingIsCurrentOffer: z.literal(false),
        unknownsRequireHumanConfirmation: z.literal(true),
        sourceMayBePresentedAsActiveV1: z.literal(false),
      })
      .strict(),
    projectionDigestSha256: Sha256Schema,
  })
  .strict()
  .check((context) => {
    const value = context.value;
    if (
      value.omissionManifest.eligibleFactCount !==
      value.omissionManifest.selectedFactCount + value.omissionManifest.omittedEligibleFactCount ||
      value.omissionManifest.selectedFactCount !== value.selectedFacts.length
    ) {
      context.issues.push({
        code: "custom",
        input: value.omissionManifest,
        message: "Temporary Company Brain selection counts must reconcile.",
        path: ["omissionManifest"],
      });
    }
    if (value.omissionManifest.selectedContentCharacters > value.omissionManifest.maxContentCharacters) {
      context.issues.push({
        code: "custom",
        input: value.omissionManifest.selectedContentCharacters,
        message: "Temporary Company Brain projection exceeds its bounded content size.",
        path: ["omissionManifest", "selectedContentCharacters"],
      });
    }
    const summary = {
      confirmedUsable: value.selectedFacts.filter((fact) => fact.qualification === "CONFIRMED_USABLE_CONTEXT").length,
      tempHumanReviewPending: value.selectedFacts.filter((fact) => fact.qualification === "TEMP_HUMAN_REVIEW_PENDING_CONTEXT").length,
      historical: value.selectedFacts.filter((fact) => fact.qualification === "HISTORICAL_CONTEXT").length,
      unknownAskHuman: value.selectedFacts.filter((fact) => fact.qualification === "UNKNOWN_ASK_HUMAN").length,
    };
    if (JSON.stringify(summary) !== JSON.stringify(value.qualificationSummary)) {
      context.issues.push({
        code: "custom",
        input: value.qualificationSummary,
        message: "Temporary Company Brain qualification summary must match selected facts.",
        path: ["qualificationSummary"],
      });
    }
  });

export type TemporaryCompanyBrainFactV1 = z.infer<typeof TemporaryCompanyBrainFactV1Schema>;
export type TemporaryCompanyBrainCertificationRoleV1 = z.infer<
  typeof TemporaryCompanyBrainCertificationRoleV1Schema
>;
export type TemporaryCompanyBrainCertificationProjectionV1 = z.infer<
  typeof TemporaryCompanyBrainCertificationProjectionV1Schema
>;

export const TemporaryCompanyBrainCertificationProjectionSetV1Schema = z
  .object({
    ads: TemporaryCompanyBrainCertificationProjectionV1Schema.refine(
      (value) => value.role === "ADS_SPECIALIST",
      "Ads projection role mismatch.",
    ),
    brand: TemporaryCompanyBrainCertificationProjectionV1Schema.refine(
      (value) => value.role === "BRAND_AMBASSADOR",
      "Brand projection role mismatch.",
    ),
    marketing: TemporaryCompanyBrainCertificationProjectionV1Schema.refine(
      (value) => value.role === "MARKETING_MANAGER",
      "Marketing projection role mismatch.",
    ),
  })
  .strict();

export type TemporaryCompanyBrainCertificationProjectionSetV1 = z.infer<
  typeof TemporaryCompanyBrainCertificationProjectionSetV1Schema
>;
