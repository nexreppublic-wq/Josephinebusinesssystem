import type { MetaAdvisoryEvidenceProjectionV1 } from "../../../schemas/advisory/v1/meta-advisory-evidence-projection.schema.js";
import {
  MetaAnalysisRequestContractV1Schema,
  type MetaAnalysisRequestContractV1,
} from "../../../schemas/advisory/v1/meta-analysis-request.schema.js";

type MetricName = keyof MetaAdvisoryEvidenceProjectionV1["accountTotals"]["metrics"];

const metricOrder: MetricName[] = [
  "spend", "impressions", "reach", "clicks", "ctr", "cpc", "cpm", "leads", "cpl",
];

const explicitPatterns: Record<MetricName, RegExp> = {
  spend: /(?:花费|支出|spend)/i,
  impressions: /(?:展示(?:次数|量)?|impressions?)/i,
  reach: /(?:触达|reach)/i,
  clicks: /(?:点击(?:次数|量)?|clicks?)/i,
  ctr: /(?:\bctr\b|点击率)/i,
  cpc: /(?:\bcpc\b|单次点击成本|每次点击成本)/i,
  cpm: /(?:\bcpm\b|千次展示成本)/i,
  leads: /(?:线索|潜在客户|\bleads?\b)/i,
  cpl: /(?:\bcpl\b|每条线索成本|单条线索成本|获客成本)/i,
};

export function resolveMetaAnalysisRequestContract(input: {
  question: string;
  projection: MetaAdvisoryEvidenceProjectionV1 | null;
}): MetaAnalysisRequestContractV1 {
  const explicitlyRequestedMetrics = metricOrder.filter((metric) =>
    explicitPatterns[metric].test(input.question));
  const availableMetrics = input.projection
    ? metricOrder.filter((metric) =>
        input.projection!.accountTotals.metrics[metric].value !== null)
    : [];
  const available = new Set(availableMetrics);
  const requested = new Set(explicitlyRequestedMetrics);
  const unavailableRequestedMetrics = explicitlyRequestedMetrics.filter((metric) => !available.has(metric));
  const unavailableOptionalMetrics = input.projection
    ? metricOrder.filter((metric) => !available.has(metric) && !requested.has(metric))
    : [];
  const dataState = !input.projection
    ? "NO_DATA"
    : input.projection.freshness === "STALE"
      ? "STALE"
      : "CURRENT";
  return MetaAnalysisRequestContractV1Schema.parse({
    mode: explicitlyRequestedMetrics.length > 0
      ? "EXPLICIT_METRIC_ANALYSIS"
      : "GENERAL_ADS_ANALYSIS",
    dataState,
    explicitlyRequestedMetrics,
    unavailableRequestedMetrics,
    unavailableOptionalMetrics,
    availableMetrics,
    availableMetricsMayBeAnalyzed: availableMetrics.length > 0,
    unavailableRequestedMetricsRequireAskHuman: true,
    unavailableMetricsMayBeInferred: false,
    missingOptionalMetricsBlockWholeAnalysis: false,
  });
}
