import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { resolveMetaAnalysisRequestContract } from "../../core/advisory/intent/meta-analysis-metric-requirements.js";
import { conservativeTokenEstimate } from "../../core/advisory/services/advisory-provider-token-budget.js";
import { buildAdvisoryCompanyBrainProjection } from "../../core/advisory/services/advisory-company-brain-projection.service.js";
import { buildMetaAdvisoryEvidenceProjection } from "../../core/advisory/services/meta-advisory-evidence-projection.service.js";
import type { OwnerStrategyContextV1 } from "../../schemas/advisory/v1/owner-strategy-context.schema.js";
import type { MetaPerformanceSnapshot, Metric } from "../../schemas/meta/v1/meta.schema.js";
import { companyBrainContent } from "../fixtures/phase-04.js";

const NOW = "2026-10-05T04:00:00.000Z";
const RANGE = { since: "2026-09-29", until: "2026-10-05" } as const;

function metric(value: number | null, source: string | null = null): Metric {
  return value === null
    ? { value: null, provenance: "UNAVAILABLE", source: null }
    : { value, provenance: "META_RAW", source };
}

function projection(options: { cpm?: number | null; stale?: boolean } = {}) {
  const accountId = ["157245", "7260537667"].join("");
  const snapshot: MetaPerformanceSnapshot = {
    schemaVersion: "1.0.0",
    snapshotId: randomUUID(),
    workspaceId: randomUUID(),
    connectionId: randomUUID(),
    adAccountId: accountId,
    accountName: "Owner UAT account",
    accountTimezone: "Asia/Kuala_Lumpur",
    capturedAt: NOW,
    evidenceKind: "REAL",
    dateRange: RANGE,
    entities: [{
      level: "account",
      id: accountId,
      name: "Owner UAT account",
      objective: null,
      campaignId: null,
      adSetId: null,
      status: "PAUSED",
      effectiveStatus: "PAUSED",
      statusProvenance: "META_RAW",
      creativeAssetReference: null,
      dateRange: RANGE,
      dateRangeProvenance: "META_RAW",
      currency: "MYR",
      currencyProvenance: "META_RAW",
      metrics: {
        spend: metric(3178.65, "spend"),
        impressions: metric(67687, "impressions"),
        reach: metric(29842, "reach"),
        clicks: metric(1838, "clicks"),
        ctr: metric(2.71544, "ctr"),
        cpc: metric(1.729407, "cpc"),
        cpm: metric(options.cpm === undefined ? 46.961012 : options.cpm, options.cpm === null ? null : "cpm"),
        leads: metric(null),
        cpl: metric(null),
      },
      actions: [{
        actionType: "onsite_conversion.messaging_conversation_started_7d",
        count: metric(266, "actions"),
        costPerResult: metric(11.949812, "cost_per_action_type"),
      }],
    }],
  };
  return buildMetaAdvisoryEvidenceProjection({
    snapshot,
    sourceDigestSha256: "a".repeat(64),
    freshness: options.stale ? "STALE" : "FRESH",
    leadCplSafety: {
      leadsAvailable: false,
      cplAvailable: false,
      rule: "Only an explicitly verified stored Lead action mapping may expose Leads or CPL.",
      genericResultsRenamedAsLeads: false,
    },
  });
}

test("Owner UAT general Ads analysis continues on confirmed metrics while Lead/CPL stay unavailable", () => {
  const contract = resolveMetaAnalysisRequestContract({
    question: "总结一下最近7天的广告分析",
    projection: projection(),
  });
  assert.equal(contract.mode, "GENERAL_ADS_ANALYSIS");
  assert.equal(contract.dataState, "CURRENT");
  assert.equal(contract.availableMetricsMayBeAnalyzed, true);
  assert.deepEqual(contract.unavailableRequestedMetrics, []);
  assert.deepEqual(contract.unavailableOptionalMetrics, ["leads", "cpl"]);
  assert.equal(contract.missingOptionalMetricsBlockWholeAnalysis, false);
  assert.equal(contract.unavailableMetricsMayBeInferred, false);
});

test("explicit Leads/CPL request fails closed only for unavailable requested metrics", () => {
  const contract = resolveMetaAnalysisRequestContract({
    question: "请分析最近7天的 Leads、CPL 与广告花费",
    projection: projection(),
  });
  assert.equal(contract.mode, "EXPLICIT_METRIC_ANALYSIS");
  assert.deepEqual(contract.explicitlyRequestedMetrics, ["spend", "leads", "cpl"]);
  assert.deepEqual(contract.unavailableRequestedMetrics, ["leads", "cpl"]);
  assert.equal(contract.availableMetrics.includes("spend"), true);
  assert.equal(contract.availableMetricsMayBeAnalyzed, true);
  assert.equal(contract.unavailableRequestedMetricsRequireAskHuman, true);
});

test("missing optional metric does not block a general analysis", () => {
  const contract = resolveMetaAnalysisRequestContract({
    question: "总结一下最近7天的广告分析",
    projection: projection({ cpm: null }),
  });
  assert.deepEqual(contract.unavailableRequestedMetrics, []);
  assert.deepEqual(contract.unavailableOptionalMetrics, ["cpm", "leads", "cpl"]);
  assert.equal(contract.availableMetricsMayBeAnalyzed, true);
});

test("missing explicitly requested metric is marked Ask-Human and is never inferred", () => {
  const contract = resolveMetaAnalysisRequestContract({
    question: "请只分析 CPM",
    projection: projection({ cpm: null }),
  });
  assert.deepEqual(contract.explicitlyRequestedMetrics, ["cpm"]);
  assert.deepEqual(contract.unavailableRequestedMetrics, ["cpm"]);
  assert.equal(contract.unavailableRequestedMetricsRequireAskHuman, true);
  assert.equal(contract.unavailableMetricsMayBeInferred, false);
});

test("no Meta data disables metric analysis without fabricating a fallback", () => {
  const contract = resolveMetaAnalysisRequestContract({
    question: "总结一下最近7天的广告分析",
    projection: null,
  });
  assert.equal(contract.dataState, "NO_DATA");
  assert.deepEqual(contract.availableMetrics, []);
  assert.equal(contract.availableMetricsMayBeAnalyzed, false);
  assert.equal(contract.unavailableMetricsMayBeInferred, false);
});

test("stale Meta data is explicitly classified while confirmed metrics remain bounded evidence", () => {
  const contract = resolveMetaAnalysisRequestContract({
    question: "总结一下最近7天的广告分析",
    projection: projection({ stale: true }),
  });
  assert.equal(contract.dataState, "STALE");
  assert.equal(contract.availableMetricsMayBeAnalyzed, true);
  assert.deepEqual(contract.unavailableOptionalMetrics, ["leads", "cpl"]);
});

test("full ACTIVE Brain remains untouched while provider receives a checksum-bound bounded task projection", () => {
  const sourceContent = companyBrainContent("Owner UAT bounded projection");
  sourceContent.restrictions = Array.from({ length: 200 }, (_, index) =>
    `限制 ${index + 1}：未经 Human 明确确认不得把未知业务事实当作已确认事实。`);
  sourceContent.callsToAction = Array.from({ length: 138 }, (_, index) =>
    `行动 ${index + 1}：只使用当前任务已确认的行动方向。`);
  sourceContent.evidenceAndProof = Array.from({ length: 114 }, (_, index) =>
    `证据 ${index + 1}：广告分析必须保持来源与指标 provenance。`);
  const source = {
    companyBrainId: randomUUID(),
    versionId: randomUUID(),
    versionNumber: 1,
    checksumSha256: "b".repeat(64),
    content: sourceContent,
  } satisfies OwnerStrategyContextV1["companyBrain"];
  const before = JSON.stringify(source);
  const bounded = buildAdvisoryCompanyBrainProjection({
    source,
    contributionType: "ADS_EVIDENCE",
    ownerQuestion: "总结一下最近7天的广告分析",
  });
  assert.equal(JSON.stringify(source), before);
  assert.equal(bounded.source.checksumSha256, source.checksumSha256);
  assert.equal(bounded.source.provenance, "ACTIVE_VERSION_PINNED");
  assert.equal(bounded.facts.length <= 20, true);
  assert.equal(bounded.omissionManifest.omittedFactCount > 0, true);
  assert.equal(bounded.safety.omittedFactsAreUnknown, true);
  assert.equal(conservativeTokenEstimate(JSON.stringify(bounded)) < 6_000, true);
});
