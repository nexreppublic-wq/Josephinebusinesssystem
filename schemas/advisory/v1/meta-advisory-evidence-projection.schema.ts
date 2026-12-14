import { z } from "zod";

import { SchemaVersionV1Schema, TimestampSchema, UuidSchema } from "../../common/v1/common.schema.js";
import { MetaIdSchema, MetaRangeSchema, MetricSchema } from "../../meta/v1/meta.schema.js";
import { Sha256Schema } from "./owner-strategy-answer.schema.js";

export const MetaAdvisoryMetricNameV1Schema = z.enum([
  "spend",
  "impressions",
  "reach",
  "clicks",
  "ctr",
  "cpm",
  "cpc",
  "leads",
  "cpl",
]);

export const MetaAdvisoryEvidenceKeyV1Schema = z.string().regex(/^META_E\d{3}$/);

export const MetaAdvisoryActionTypeV1Schema = z.enum([
  "link_click",
  "landing_page_view",
  "omni_landing_page_view",
  "video_view",
  "post_engagement",
  "page_engagement",
  "onsite_conversion.messaging_conversation_started_7d",
  "onsite_conversion.messaging_first_reply",
  "onsite_conversion.total_messaging_connection",
]);

const MetaAdvisoryMetricsV1Schema = z
  .object({
    spend: MetricSchema,
    impressions: MetricSchema,
    reach: MetricSchema,
    clicks: MetricSchema,
    ctr: MetricSchema,
    cpm: MetricSchema,
    cpc: MetricSchema,
    leads: MetricSchema,
    cpl: MetricSchema,
  })
  .strict();

const ProjectionLevelCountV1Schema = z
  .object({
    source: z.number().int().nonnegative(),
    included: z.number().int().nonnegative(),
    omitted: z.number().int().nonnegative(),
  })
  .strict()
  .check((context) => {
    if (context.value.source !== context.value.included + context.value.omitted) {
      context.issues.push({
        code: "custom",
        input: context.value,
        message: "Projection level source count must equal included plus omitted.",
      });
    }
  });

export const MetaAdvisoryEvidenceProjectionV1Schema = z
  .object({
    schemaVersion: SchemaVersionV1Schema,
    source: z
      .object({
        sourceType: z.literal("META_PERFORMANCE_SNAPSHOT"),
        sourceReference: UuidSchema,
        sourceDigestSha256: Sha256Schema,
        provenance: z.literal("SAVED_REAL_META_SNAPSHOT"),
        evidenceKind: z.literal("REAL"),
      })
      .strict(),
    actualRange: MetaRangeSchema,
    capturedAt: TimestampSchema,
    freshness: z.enum(["FRESH", "STALE"]),
    currency: z.string().regex(/^[A-Z]{3}$/),
    accountTimezone: z.string().trim().min(1).max(100).nullable(),
    accountTotals: z
      .object({
        evidenceKey: z.literal("META_E000"),
        entityId: MetaIdSchema,
        name: z.string().max(300).nullable(),
        metrics: MetaAdvisoryMetricsV1Schema,
      })
      .strict(),
    decisionRows: z
      .array(
        z
          .object({
            evidenceKey: MetaAdvisoryEvidenceKeyV1Schema,
            level: z.enum(["campaign", "adset", "ad"]),
            entityId: MetaIdSchema,
            name: z.string().max(300).nullable(),
            objective: z.string().max(120).nullable(),
            campaignId: MetaIdSchema.nullable(),
            adSetId: MetaIdSchema.nullable(),
            status: z.string().max(80).nullable(),
            effectiveStatus: z.string().max(80).nullable(),
            currency: z.string().regex(/^[A-Z]{3}$/),
            metrics: MetaAdvisoryMetricsV1Schema,
            selectedBecause: z
              .array(
                z.enum([
                  "NON_NULL_DELIVERY",
                  "TOP_SPEND",
                  "TOP_IMPRESSIONS",
                  "TOP_CLICKS",
                  "TOP_CTR",
                  "VERIFIED_LEAD_CPL",
                ]),
              )
              .min(1)
              .max(6),
          })
          .strict(),
      )
      .max(24),
    accountActions: z
      .array(
        z
          .object({
            actionType: MetaAdvisoryActionTypeV1Schema,
            count: MetricSchema,
            costPerResult: MetricSchema,
          })
          .strict(),
      )
      .max(9),
    omissionManifest: z
      .object({
        sourceEntityCount: z.number().int().positive(),
        includedEntityCount: z.number().int().positive(),
        omittedEntityCount: z.number().int().nonnegative(),
        byLevel: z
          .object({
            account: ProjectionLevelCountV1Schema,
            campaign: ProjectionLevelCountV1Schema,
            adSet: ProjectionLevelCountV1Schema,
            ad: ProjectionLevelCountV1Schema,
          })
          .strict(),
        eligibleDecisionRowCount: z.number().int().nonnegative(),
        omittedEligibleRowsByLimit: z.number().int().nonnegative(),
        maxRowsPerLevel: z
          .object({ campaign: z.literal(8), adSet: z.literal(8), ad: z.literal(8) })
          .strict(),
        selectionRuleVersion: z.literal("META_ADVISORY_DECISION_ROWS_V1"),
        omittedEntityDigestSha256: Sha256Schema,
        sourceEntitiesTruncated: z.literal(false),
      })
      .strict(),
    leadCplSafety: z
      .object({
        leadsAvailable: z.boolean(),
        cplAvailable: z.boolean(),
        rule: z.string().trim().min(1).max(500),
        genericResultsRenamedAsLeads: z.literal(false),
      })
      .strict(),
    projectionDigestSha256: Sha256Schema,
  })
  .strict()
  .check((context) => {
    const value = context.value;
    if (value.omissionManifest.sourceEntityCount !== value.omissionManifest.includedEntityCount + value.omissionManifest.omittedEntityCount) {
      context.issues.push({
        code: "custom",
        input: value.omissionManifest,
        message: "Projection source count must equal included plus omitted.",
        path: ["omissionManifest"],
      });
    }
    const included = 1 + value.decisionRows.length;
    if (value.omissionManifest.includedEntityCount !== included) {
      context.issues.push({
        code: "custom",
        input: value.omissionManifest.includedEntityCount,
        message: "Projection included count must match account totals plus decision rows.",
        path: ["omissionManifest", "includedEntityCount"],
      });
    }
    const levelCounts = Object.values(value.omissionManifest.byLevel);
    if (
      levelCounts.reduce((sum, level) => sum + level.source, 0) !== value.omissionManifest.sourceEntityCount ||
      levelCounts.reduce((sum, level) => sum + level.included, 0) !== value.omissionManifest.includedEntityCount ||
      levelCounts.reduce((sum, level) => sum + level.omitted, 0) !== value.omissionManifest.omittedEntityCount
    ) {
      context.issues.push({
        code: "custom",
        input: value.omissionManifest.byLevel,
        message: "Projection by-level counts must reconcile with the overall omission manifest.",
        path: ["omissionManifest", "byLevel"],
      });
    }
    if (
      value.omissionManifest.eligibleDecisionRowCount !==
      value.decisionRows.length + value.omissionManifest.omittedEligibleRowsByLimit
    ) {
      context.issues.push({
        code: "custom",
        input: value.omissionManifest.eligibleDecisionRowCount,
        message: "Eligible decision rows must reconcile with selected and limit-omitted rows.",
        path: ["omissionManifest", "eligibleDecisionRowCount"],
      });
    }
    for (const [level, limit] of [["campaign", 8], ["adset", 8], ["ad", 8]] as const) {
      if (value.decisionRows.filter((row) => row.level === level).length > limit) {
        context.issues.push({
          code: "custom",
          input: level,
          message: "Projection decision rows exceed the per-level maximum.",
          path: ["decisionRows"],
        });
      }
    }
    const evidenceKeys = [
      value.accountTotals.evidenceKey,
      ...value.decisionRows.map((row) => row.evidenceKey),
    ];
    if (new Set(evidenceKeys).size !== evidenceKeys.length) {
      context.issues.push({
        code: "custom",
        input: evidenceKeys,
        message: "Projection evidence keys must be unique.",
        path: ["decisionRows"],
      });
    }
    if (!value.leadCplSafety.leadsAvailable || !value.leadCplSafety.cplAvailable) {
      const unsafe = [value.accountTotals, ...value.decisionRows].some((row) =>
        (!value.leadCplSafety.leadsAvailable && row.metrics.leads.value !== null) ||
        (!value.leadCplSafety.cplAvailable && row.metrics.cpl.value !== null));
      if (unsafe) {
        context.issues.push({
          code: "custom",
          input: value.leadCplSafety,
          message: "Projection must mask unavailable Leads and CPL evidence.",
          path: ["leadCplSafety"],
        });
      }
    }
  });

export type MetaAdvisoryEvidenceProjectionV1 = z.infer<
  typeof MetaAdvisoryEvidenceProjectionV1Schema
>;
