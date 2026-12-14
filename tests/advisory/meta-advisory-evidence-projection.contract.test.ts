import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  META_ADVISORY_ACTION_ALLOWLIST,
  META_ADVISORY_METRIC_ALLOWLIST,
  buildMetaAdvisoryEvidenceProjection,
} from "../../core/advisory/services/meta-advisory-evidence-projection.service.js";
import {
  ADVISORY_PROVIDER_TOKEN_BUDGETS,
  assertAdvisoryProviderInputWithinHardLimit,
  conservativeTokenEstimate,
} from "../../core/advisory/services/advisory-provider-token-budget.js";
import { MetaAdvisoryEvidenceProjectionV1Schema } from "../../schemas/advisory/v1/meta-advisory-evidence-projection.schema.js";
import type { MetaPerformanceSnapshot } from "../../schemas/meta/v1/meta.schema.js";

const RANGE = { since: "2026-09-15", until: "2026-09-21" };

function metric(value: number | null, source: string | null = null) {
  return value === null
    ? { value: null, provenance: "UNAVAILABLE" as const, source: null }
    : { value, provenance: "META_RAW" as const, source };
}

function entity(level: "account" | "campaign" | "adset" | "ad", index: number) {
  const prefix = { account: 1, campaign: 2, adset: 3, ad: 4 }[level];
  const id = `${prefix}${String(index).padStart(8, "0")}`;
  return {
    level,
    id,
    name: `${level}-${index}`,
    objective: level === "campaign" ? "OUTCOME_TRAFFIC" : null,
    campaignId: level === "account" || level === "campaign" ? null : "200000001",
    adSetId: level === "ad" ? "300000001" : null,
    status: "ACTIVE",
    effectiveStatus: "ACTIVE",
    statusProvenance: "META_RAW" as const,
    creativeAssetReference: null,
    dateRange: RANGE,
    dateRangeProvenance: "REQUEST_CONTEXT" as const,
    currency: "MYR",
    currencyProvenance: "META_RAW" as const,
    metrics: {
      spend: metric(500 - index, "spend"),
      impressions: metric(10_000 - index, "impressions"),
      reach: metric(8_000 - index, "reach"),
      clicks: metric(400 - index, "clicks"),
      ctr: metric(4 - index / 100, "ctr"),
      cpm: metric(12, "cpm"),
      cpc: metric(0.3, "cpc"),
      leads: metric(9, "actions:lead"),
      cpl: metric(10, "derived:spend/actions:lead"),
    },
    actions: level === "account"
      ? [
          { actionType: "video_view", count: metric(50, "actions:video_view"), costPerResult: metric(1, "cost_per_action_type:video_view") },
          { actionType: "lead", count: metric(9, "actions:lead"), costPerResult: metric(10, "cost_per_action_type:lead") },
        ]
      : [],
  };
}

function snapshot(): MetaPerformanceSnapshot {
  return {
    schemaVersion: "1.0.0",
    snapshotId: randomUUID(),
    workspaceId: randomUUID(),
    connectionId: randomUUID(),
    adAccountId: "100000000",
    accountName: "Student Test Account",
    accountTimezone: "Asia/Kuala_Lumpur",
    capturedAt: "2026-09-21T14:00:00.000Z",
    evidenceKind: "REAL",
    dateRange: RANGE,
    entities: [
      entity("account", 0),
      ...Array.from({ length: 35 }, (_, index) => entity("campaign", index + 1)),
      ...Array.from({ length: 36 }, (_, index) => entity("adset", index + 1)),
      ...Array.from({ length: 80 }, (_, index) => entity("ad", index + 1)),
    ],
  };
}

const leadSafety = {
  leadsAvailable: false,
  cplAvailable: false,
  rule: "Only an explicitly verified stored Lead action mapping may expose Leads or CPL.",
  genericResultsRenamedAsLeads: false as const,
};

test("MetaAdvisoryEvidenceProjectionV1 is deterministic, bounded, and preserves exact provenance", () => {
  const source = snapshot();
  const build = () => buildMetaAdvisoryEvidenceProjection({
    snapshot: source,
    sourceDigestSha256: "a".repeat(64),
    freshness: "STALE",
    leadCplSafety: leadSafety,
  });
  const first = build();
  const second = build();

  assert.deepEqual(first, second);
  assert.equal(first.source.sourceReference, source.snapshotId);
  assert.equal(first.source.sourceDigestSha256, "a".repeat(64));
  assert.deepEqual(first.actualRange, RANGE);
  assert.equal(first.freshness, "STALE");
  assert.equal(first.currency, "MYR");
  assert.equal(first.accountTotals.evidenceKey, "META_E000");
  assert.deepEqual(
    first.decisionRows.map((row) => row.evidenceKey),
    Array.from({ length: 24 }, (_, index) => `META_E${String(index + 1).padStart(3, "0")}`),
  );
  assert.equal(first.decisionRows.length, 24);
  assert.deepEqual(
    first.decisionRows.reduce<Record<string, number>>((counts, row) => {
      counts[row.level] = (counts[row.level] ?? 0) + 1;
      return counts;
    }, {}),
    { campaign: 8, adset: 8, ad: 8 },
  );
  assert.equal(first.omissionManifest.sourceEntityCount, 152);
  assert.equal(first.omissionManifest.includedEntityCount, 25);
  assert.equal(first.omissionManifest.omittedEntityCount, 127);
  assert.equal(first.omissionManifest.omittedEligibleRowsByLimit, 127);
  assert.equal(first.omissionManifest.sourceEntitiesTruncated, false);
  assert.equal(MetaAdvisoryEvidenceProjectionV1Schema.safeParse(first).success, true);
  assert.equal(MetaAdvisoryEvidenceProjectionV1Schema.safeParse({
    ...first,
    omissionManifest: { ...first.omissionManifest, omittedEntityCount: 126 },
  }).success, false);
  assert.equal(MetaAdvisoryEvidenceProjectionV1Schema.safeParse({
    ...first,
    omissionManifest: { ...first.omissionManifest, eligibleDecisionRowCount: 150 },
  }).success, false);
});

test("projection exposes only explicit metric/action allowlists and preserves Lead/CPL safety", () => {
  const projection = buildMetaAdvisoryEvidenceProjection({
    snapshot: snapshot(),
    sourceDigestSha256: "b".repeat(64),
    freshness: "FRESH",
    leadCplSafety: leadSafety,
  });
  assert.deepEqual(Object.keys(projection.accountTotals.metrics), [...META_ADVISORY_METRIC_ALLOWLIST]);
  assert.deepEqual(projection.accountActions.map((action) => action.actionType), ["video_view"]);
  assert.equal(
    projection.accountActions.every((action) => META_ADVISORY_ACTION_ALLOWLIST.includes(action.actionType)),
    true,
  );
  for (const row of [projection.accountTotals, ...projection.decisionRows]) {
    assert.equal(row.metrics.leads.value, null);
    assert.equal(row.metrics.leads.provenance, "UNAVAILABLE");
    assert.equal(row.metrics.cpl.value, null);
    assert.equal(row.metrics.cpl.provenance, "UNAVAILABLE");
  }
  assert.equal(projection.leadCplSafety.genericResultsRenamedAsLeads, false);
});

test("projection is substantially smaller than the 152-entity source and token guards fail closed", () => {
  const source = snapshot();
  const projection = buildMetaAdvisoryEvidenceProjection({
    snapshot: source,
    sourceDigestSha256: "c".repeat(64),
    freshness: "STALE",
    leadCplSafety: leadSafety,
  });
  const rawTokens = conservativeTokenEstimate(JSON.stringify(source));
  const projectedTokens = conservativeTokenEstimate(JSON.stringify(projection));
  assert.equal(projectedTokens < rawTokens / 2, true);
  assert.equal(projectedTokens < ADVISORY_PROVIDER_TOKEN_BUDGETS.ADS_EVIDENCE.target, true);
  assert.doesNotThrow(() => assertAdvisoryProviderInputWithinHardLimit({
    estimatedInputTokens: 27_999,
    targetTokens: 24_000,
    hardLimitTokens: 28_000,
    targetExceeded: true,
    hardLimitExceeded: false,
  }));
  assert.throws(
    () => assertAdvisoryProviderInputWithinHardLimit({
      estimatedInputTokens: 28_001,
      targetTokens: 24_000,
      hardLimitTokens: 28_000,
      targetExceeded: true,
      hardLimitExceeded: true,
    }),
    /ADVISORY_INPUT_TOKEN_HARD_LIMIT_EXCEEDED/,
  );
});
