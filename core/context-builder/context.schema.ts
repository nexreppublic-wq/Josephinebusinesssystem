import { z } from "zod";

import { JsonValueSchema, PortableRelativePathSchema, SemverSchema, SlugSchema, UuidSchema } from "../../schemas/common/v1/common.schema.js";
import { AdsAuthorizedHumanResolutionsV1Schema } from "../missing-input/ads-human-input-authority.js";
import { CurrentEffectiveAdsTaskInputV1Schema } from "../missing-input/ads-effective-input.js";

const ContextOutputSchema = z
  .object({
    id: UuidSchema,
    outputType: SlugSchema,
    payload: JsonValueSchema,
  })
  .strict();

export const AgentRuntimeContextV1Schema = z
  .object({
    schemaVersion: z.literal("1.0.0"),
    agentId: SlugSchema,
    deployment: z.object({
      workingLanguage: z.enum(["zh","en"]), languageSource: z.string(),
      businessCurrency: z.string().regex(/^[A-Z]{3}$/), adsCurrency: z.string().regex(/^[A-Z]{3}$/),
      adsCurrencySource: z.enum(["BUSINESS_SETTING","META_ACCOUNT"]), currencyMismatch: z.boolean(),
      providerBillingCurrency: z.literal("USD"),
    }).strict().optional(),
    companyBrain: z.union([
      z.object({
        id: UuidSchema,
        versionId: UuidSchema,
        versionNumber: z.number().int().positive(),
        activeDigest: z.string().regex(/^[0-9a-f]{64}$/),
        projectionDigest: z.string().regex(/^[0-9a-f]{64}$/),
        runtimeBinding: z.object({
          bindingGateVersion: z.literal("1.0.0"),
          agentId: z.enum(["marketing-manager", "brand-ambassador", "ads-specialist", "sales-consultant"]),
          role: z.enum(["marketing", "brand", "ads", "sales"]),
          companyBrain: z.object({
            companyId: UuidSchema,
            runtimeVersion: z.number().int().positive(),
            activeBrainVersionId: UuidSchema,
            activeBrainDigest: z.string().regex(/^[0-9a-f]{64}$/),
            packageId: UuidSchema,
            packageDigest: z.string().regex(/^[0-9a-f]{64}$/),
            brainRevision: z.string().min(1),
            contractVersion: z.literal("1.0.0"),
          }).strict(),
          projectionDigest: z.string().regex(/^[0-9a-f]{64}$/),
          projection: JsonValueSchema,
          bindingDigest: z.string().regex(/^[0-9a-f]{64}$/),
        }).strict(),
      }).strict(),
      z.object({
        id: UuidSchema,
        versionId: UuidSchema,
        versionNumber: z.number().int().positive(),
        content: JsonValueSchema,
        testFixtureOnly: z.literal(true),
      })
      .strict(),
    ]),
    agentPackage: z
      .object({
        packageVersion: SemverSchema,
        packagePath: PortableRelativePathSchema,
      })
      .strict(),
    campaign: z
      .object({ id: UuidSchema, name: z.string().min(1), objective: z.string().min(1) })
      .strict(),
    task: z
      .object({ id: UuidSchema, title: z.string().min(1), input: JsonValueSchema,
        authorizedHumanResolutions: AdsAuthorizedHumanResolutionsV1Schema.optional(),
        currentEffectiveAdsTaskInput: CurrentEffectiveAdsTaskInputV1Schema.optional() })
      .strict(),
    approvedUpstreamOutputs: z.array(ContextOutputSchema).max(100),
    revision: z
      .object({
        previousOutput: ContextOutputSchema.nullable(),
        humanFeedback: z
          .object({ approvalId: UuidSchema, note: z.string().min(1) })
          .strict()
          .nullable(),
      })
      .strict(),
  })
  .strict();

export type AgentRuntimeContextV1 = z.infer<typeof AgentRuntimeContextV1Schema>;
