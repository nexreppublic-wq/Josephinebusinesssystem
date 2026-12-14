import { z } from "zod";

import { TimestampSchema, UuidSchema } from "../../common/v1/common.schema.js";

const ProgressStateSchema = z.enum([
  "PENDING",
  "RUNNING",
  "SUCCEEDED",
  "FAILED",
  "UNKNOWN_PROVIDER_OUTCOME",
  "NOT_USED",
]);

export const OwnerStrategyChatViewV1Schema = z.object({
  schemaVersion: z.literal("1.0.0"),
  sessionId: UuidSchema,
  conversationId: UuidSchema,
  status: z.enum(["QUEUED", "RUNNING", "SUCCEEDED", "FAILED", "UNKNOWN_PROVIDER_OUTCOME"]),
  workingLanguage: z.enum(["zh", "en"]),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
  progress: z.array(z.object({
    key: z.enum(["UNDERSTANDING", "COMPANY_CONTEXT", "META_CONTEXT", "ADS_EVIDENCE", "BRAND_DIRECTION", "MARKETING_SYNTHESIS", "COMPLETE"]),
    state: ProgressStateSchema,
  }).strict()),
  contributors: z.array(z.enum(["marketing-manager", "brand-ambassador", "ads-specialist"])) ,
  evidence: z.object({
    companyBrain: z.object({
      versionLabel: z.string().min(1).max(80),
      reviewStatus: z.enum(["ACTIVE", "HUMAN_REVIEW_PENDING"]),
    }).strict(),
    meta: z.object({
      used: z.boolean(),
      since: z.iso.date().nullable(),
      until: z.iso.date().nullable(),
      freshness: z.enum(["FRESH", "STALE", "UNAVAILABLE"]),
    }).strict(),
  }).strict(),
  warnings: z.array(z.enum(["COMPANY_BRAIN_REVIEW_PENDING", "META_STALE", "META_RANGE_INCOMPLETE", "LEADS_UNAVAILABLE", "CPL_UNAVAILABLE"])),
  answer: z.object({
    title: z.string(),
    executiveSummary: z.string(),
    businessContextUsed: z.array(z.string()),
    recommendedStrategy: z.string(),
    priorityActions: z.array(z.object({ priority: z.number(), action: z.string(), rationale: z.string(), ownerDecisionRequired: z.boolean() }).strict()),
    contentStrategy: z.object({ summary: z.string(), directions: z.array(z.string()) }).strict(),
    adsStrategy: z.object({ summary: z.string(), recommendations: z.array(z.string()), evidenceLimitations: z.array(z.string()) }).strict(),
    measurementPlan: z.array(z.object({ metric: z.string(), target: z.string().nullable(), dataSource: z.string(), limitation: z.string().nullable() }).strict()),
    assumptions: z.array(z.string()),
    unknowns: z.array(z.string()),
    risks: z.array(z.string()),
    ownerDecisionsRequired: z.array(z.string()),
  }).strict().nullable(),
  failure: z.object({ kind: z.enum(["FAILED", "UNKNOWN_PROVIDER_OUTCOME"]), possiblePriorCost: z.boolean() }).strict().nullable(),
  retry: z.object({ allowed: z.boolean(), requiresExplicitConfirmation: z.literal(true), possiblePriorCostAcknowledgementRequired: z.boolean() }).strict(),
}).strict();

export type OwnerStrategyChatViewV1 = z.infer<typeof OwnerStrategyChatViewV1Schema>;
