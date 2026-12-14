import { z } from "zod";

import { MetaAdvisoryMetricNameV1Schema } from "./meta-advisory-evidence-projection.schema.js";

export const MetaAnalysisRequestContractV1Schema = z
  .object({
    mode: z.enum(["GENERAL_ADS_ANALYSIS", "EXPLICIT_METRIC_ANALYSIS"]),
    dataState: z.enum(["CURRENT", "STALE", "NO_DATA"]),
    explicitlyRequestedMetrics: z.array(MetaAdvisoryMetricNameV1Schema).max(9),
    unavailableRequestedMetrics: z.array(MetaAdvisoryMetricNameV1Schema).max(9),
    unavailableOptionalMetrics: z.array(MetaAdvisoryMetricNameV1Schema).max(9),
    availableMetrics: z.array(MetaAdvisoryMetricNameV1Schema).max(9),
    availableMetricsMayBeAnalyzed: z.boolean(),
    unavailableRequestedMetricsRequireAskHuman: z.literal(true),
    unavailableMetricsMayBeInferred: z.literal(false),
    missingOptionalMetricsBlockWholeAnalysis: z.literal(false),
  })
  .strict()
  .check((context) => {
    const value = context.value;
    const explicit = new Set(value.explicitlyRequestedMetrics);
    if (value.unavailableRequestedMetrics.some((metric) => !explicit.has(metric))) {
      context.issues.push({
        code: "custom",
        input: value.unavailableRequestedMetrics,
        message: "Unavailable requested metrics must have been explicitly requested.",
        path: ["unavailableRequestedMetrics"],
      });
    }
    if (value.dataState === "NO_DATA" && value.availableMetricsMayBeAnalyzed) {
      context.issues.push({
        code: "custom",
        input: value.dataState,
        message: "No-data analysis cannot claim available metrics.",
        path: ["availableMetricsMayBeAnalyzed"],
      });
    }
  });

export type MetaAnalysisRequestContractV1 = z.infer<
  typeof MetaAnalysisRequestContractV1Schema
>;
