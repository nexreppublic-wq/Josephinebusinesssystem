import { z } from "zod";

import {
  SchemaVersionV1Schema,
  TimestampSchema,
  UuidSchema,
} from "../../common/v1/common.schema.js";

const KnowledgeTextSchema = z.string().trim().min(1).max(10_000);
const KnowledgeListSchema = z.array(KnowledgeTextSchema).max(200).default([]);

export const CompanyBrainContentV1Schema = z
  .object({
    identity: z
      .object({
        name: KnowledgeTextSchema,
        description: KnowledgeTextSchema,
      })
      .strict(),
    industry: KnowledgeTextSchema,
    markets: KnowledgeListSchema,
    productsAndServices: z
      .array(
        z
          .object({
            name: KnowledgeTextSchema,
            description: KnowledgeTextSchema,
            pricing: KnowledgeTextSchema.nullable().default(null),
            delivery: KnowledgeTextSchema.nullable().default(null),
          })
          .strict(),
      )
      .max(200)
      .default([]),
    targetCustomers: KnowledgeListSchema,
    customerProblems: KnowledgeListSchema,
    desiredResults: KnowledgeListSchema,
    commonObjections: KnowledgeListSchema,
    sellingPoints: KnowledgeListSchema,
    evidenceAndProof: KnowledgeListSchema,
    faq: z
      .array(
        z.object({ question: KnowledgeTextSchema, answer: KnowledgeTextSchema }).strict(),
      )
      .max(500)
      .default([]),
    brandVoice: z
      .object({
        tone: KnowledgeListSchema,
        preferredLanguage: KnowledgeListSchema,
        prohibitedLanguage: KnowledgeListSchema,
      })
      .strict(),
    languages: KnowledgeListSchema,
    marketingPlatforms: KnowledgeListSchema,
    businessGoals: KnowledgeListSchema,
    callsToAction: KnowledgeListSchema,
    restrictions: KnowledgeListSchema,
    pendingInformation: KnowledgeListSchema,
  })
  .strict();

export const CompanyBrainVersionStatusSchema = z.enum(["DRAFT", "ACTIVE", "ARCHIVED"]);

export const CompanyBrainVersionV1Schema = z
  .object({
    schemaVersion: SchemaVersionV1Schema,
    id: UuidSchema,
    companyBrainId: UuidSchema,
    versionNumber: z.number().int().positive(),
    status: CompanyBrainVersionStatusSchema,
    content: CompanyBrainContentV1Schema,
    checksumSha256: z.string().regex(/^[0-9a-f]{64}$/),
    createdAt: TimestampSchema,
    activatedAt: TimestampSchema.nullable(),
    archivedAt: TimestampSchema.nullable(),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.status === "ACTIVE" && value.activatedAt === null) {
      context.addIssue({ code: "custom", path: ["activatedAt"], message: "Active versions require activatedAt." });
    }
    if (value.status === "ARCHIVED" && value.archivedAt === null) {
      context.addIssue({ code: "custom", path: ["archivedAt"], message: "Archived versions require archivedAt." });
    }
  });

export type CompanyBrainContentV1 = z.infer<typeof CompanyBrainContentV1Schema>;
export type CompanyBrainVersionV1 = z.infer<typeof CompanyBrainVersionV1Schema>;
