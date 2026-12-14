import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  bindAdsEvidenceProviderOutput,
  MetaAdvisoryEvidenceBindingError,
  metaEvidenceKeyMappingDigest,
} from "../../core/advisory/services/meta-advisory-evidence-binding.service.js";
import { buildMetaAdvisoryEvidenceProjection } from "../../core/advisory/services/meta-advisory-evidence-projection.service.js";
import { AdsEvidenceProviderOutputV1Schema } from "../../schemas/advisory/v1/ads-evidence-provider-output.schema.js";
import type { OwnerStrategyContextV1 } from "../../schemas/advisory/v1/owner-strategy-context.schema.js";
import type { MetaPerformanceSnapshot } from "../../schemas/meta/v1/meta.schema.js";

const NOW = "2026-09-30T00:00:00.000Z";
const RANGE = { since: "2026-09-15", until: "2026-09-21" };

function metric(value: number | null, source: string | null = null) {
  return value === null
    ? { value: null, provenance: "UNAVAILABLE" as const, source: null }
    : { value, provenance: "META_RAW" as const, source };
}

function fixture() {
  const snapshotId = randomUUID();
  const snapshot: MetaPerformanceSnapshot = {
    schemaVersion: "1.0.0",
    snapshotId,
    workspaceId: randomUUID(),
    connectionId: randomUUID(),
    adAccountId: "100000000",
    accountName: "Binding Test Account",
    accountTimezone: "Asia/Kuala_Lumpur",
    capturedAt: NOW,
    evidenceKind: "REAL",
    dateRange: RANGE,
    entities: [
      {
        level: "account",
        id: "100000000",
        name: "Binding Test Account",
        objective: null,
        campaignId: null,
        adSetId: null,
        status: "ACTIVE",
        effectiveStatus: "ACTIVE",
        statusProvenance: "META_RAW",
        creativeAssetReference: null,
        dateRange: RANGE,
        dateRangeProvenance: "REQUEST_CONTEXT",
        currency: "MYR",
        currencyProvenance: "META_RAW",
        metrics: {
          spend: metric(120, "spend"),
          impressions: metric(10_000, "impressions"),
          reach: metric(8_000, "reach"),
          clicks: metric(400, "clicks"),
          ctr: metric(4, "ctr"),
          cpm: metric(12, "cpm"),
          cpc: metric(0.3, "cpc"),
          leads: metric(null),
          cpl: metric(null),
        },
        actions: [],
      },
      {
        level: "campaign",
        id: "200000001",
        name: "Projected Campaign",
        objective: "OUTCOME_TRAFFIC",
        campaignId: null,
        adSetId: null,
        status: "ACTIVE",
        effectiveStatus: "ACTIVE",
        statusProvenance: "META_RAW",
        creativeAssetReference: null,
        dateRange: RANGE,
        dateRangeProvenance: "REQUEST_CONTEXT",
        currency: "MYR",
        currencyProvenance: "META_RAW",
        metrics: {
          spend: metric(80, "spend"),
          impressions: metric(6_000, "impressions"),
          reach: metric(5_000, "reach"),
          clicks: metric(240, "clicks"),
          ctr: metric(4, "ctr"),
          cpm: metric(13.33, "cpm"),
          cpc: metric(0.33, "cpc"),
          leads: metric(null),
          cpl: metric(null),
        },
        actions: [],
      },
    ],
  };
  const projection = buildMetaAdvisoryEvidenceProjection({
    snapshot,
    sourceDigestSha256: "a".repeat(64),
    freshness: "STALE",
    leadCplSafety: {
      leadsAvailable: false,
      cplAvailable: false,
      rule: "Only verified Lead mappings may expose Leads or CPL.",
      genericResultsRenamedAsLeads: false,
    },
  });
  const context = {
    sessionId: randomUUID(),
    runId: randomUUID(),
    workspace: { aiWorkingLanguage: "zh" },
    metaEvidence: {
      used: true,
      snapshotId,
      dateRange: RANGE,
      freshness: "STALE",
      evidenceKind: "REAL",
    },
    metaEvidenceProjection: projection,
    sourceReferences: [{
      sourceType: "META_PERFORMANCE_SNAPSHOT",
      sourceReference: snapshotId,
      provenance: "SAVED_REAL_META_SNAPSHOT",
      sourceDigestSha256: "a".repeat(64),
      capturedAt: NOW,
      metadata: {},
    }],
  } as OwnerStrategyContextV1;
  const raw = {
    schemaVersion: "1.0.0",
    contributionType: "ADS_EVIDENCE",
    agentId: "ads-specialist",
    workingLanguage: "zh",
    evidenceObservations: [{
      evidenceKey: "META_E001",
      metric: "spend",
      observation: "该活动有已验证花费。",
      implication: "后续建议应依据真实花费而不是猜测。",
    }],
    findings: ["存在可用的真实投放证据。"],
    recommendations: ["以已验证指标安排下一轮测试。"],
    limitations: ["Lead 与 CPL 不可用。"],
    leadCplSafetyStatement: "不把 Results 当作 Leads。",
    writeCapabilityUsed: false,
    metaActionsExecuted: false,
  } as const;
  return { context, projection, raw };
}

test("valid evidence key resolves to exact pinned REAL provenance and stable mapping digest", () => {
  const first = fixture();
  const firstDigest = metaEvidenceKeyMappingDigest(first.projection);
  const secondDigest = metaEvidenceKeyMappingDigest(structuredClone(first.projection));
  assert.equal(firstDigest, secondDigest);

  const bound = bindAdsEvidenceProviderOutput({
    raw: first.raw,
    context: first.context,
    contributionId: randomUUID(),
    generatedAt: NOW,
  });
  const observation = bound.performanceObservations[0]!;
  assert.equal(observation.evidenceKey, "META_E001");
  assert.equal(observation.entityLevel, "CAMPAIGN");
  assert.equal(observation.entityId, "200000001");
  assert.equal(observation.metric, "spend");
  assert.equal(observation.value, 80);
  assert.equal(observation.provenance, "META_RAW");
  assert.equal(observation.sourceReference, first.projection.source.sourceReference);
  assert.equal(observation.projectionDigestSha256, first.projection.projectionDigestSha256);
  assert.equal(observation.evidenceMappingDigestSha256, firstDigest);
});

test("unknown, invented, omitted, or missing evidence keys fail closed", () => {
  const value = fixture();
  for (const evidenceKey of ["META_E999", "META_E024"]) {
    assert.throws(
      () => bindAdsEvidenceProviderOutput({
        raw: { ...value.raw, evidenceObservations: [{ ...value.raw.evidenceObservations[0], evidenceKey }] },
        context: value.context,
        contributionId: randomUUID(),
        generatedAt: NOW,
      }),
      (error: unknown) => error instanceof MetaAdvisoryEvidenceBindingError &&
        error.code === "UNKNOWN_OR_OMITTED_EVIDENCE_KEY",
    );
  }
  assert.equal(AdsEvidenceProviderOutputV1Schema.safeParse({
    ...value.raw,
    evidenceObservations: [{ metric: "spend", observation: "x", implication: "y" }],
  }).success, false);
});

test("model cannot override entity, value, provenance, sourceReference, or snapshot ID", () => {
  const value = fixture();
  const observation = value.raw.evidenceObservations[0];
  for (const injected of [
    { entityId: "invented" },
    { value: 999999 },
    { provenance: "MOCK" },
    { evidenceKind: "HISTORICAL" },
    { sourceReference: randomUUID() },
    { snapshotId: randomUUID() },
  ]) {
    assert.equal(AdsEvidenceProviderOutputV1Schema.safeParse({
      ...value.raw,
      evidenceObservations: [{ ...observation, ...injected }],
    }).success, false);
  }
  assert.equal(AdsEvidenceProviderOutputV1Schema.safeParse({
    ...value.raw,
    evidenceObservations: [{ ...observation, metric: "revenue" }],
  }).success, false);
});

test("Lead and CPL remain system-bound UNAVAILABLE evidence", () => {
  const value = fixture();
  for (const metricName of ["leads", "cpl"] as const) {
    const bound = bindAdsEvidenceProviderOutput({
      raw: {
        ...value.raw,
        evidenceObservations: [{ ...value.raw.evidenceObservations[0], metric: metricName }],
      },
      context: value.context,
      contributionId: randomUUID(),
      generatedAt: NOW,
    });
    assert.equal(bound.performanceObservations[0]?.value, null);
    assert.equal(bound.performanceObservations[0]?.provenance, "UNAVAILABLE");
    assert.equal(bound.leadCplSafety.leadsAvailable, false);
    assert.equal(bound.leadCplSafety.cplAvailable, false);
  }
});
