import { createHash } from "node:crypto";

import {
  MetaAdvisoryEvidenceProjectionV1Schema,
  type MetaAdvisoryEvidenceProjectionV1,
} from "../../../schemas/advisory/v1/meta-advisory-evidence-projection.schema.js";
import type { MetaPerformanceSnapshot, Metric } from "../../../schemas/meta/v1/meta.schema.js";

export const META_ADVISORY_METRIC_ALLOWLIST = [
  "spend",
  "impressions",
  "reach",
  "clicks",
  "ctr",
  "cpm",
  "cpc",
  "leads",
  "cpl",
] as const;

export const META_ADVISORY_ACTION_ALLOWLIST = [
  "link_click",
  "landing_page_view",
  "omni_landing_page_view",
  "video_view",
  "post_engagement",
  "page_engagement",
  "onsite_conversion.messaging_conversation_started_7d",
  "onsite_conversion.messaging_first_reply",
  "onsite_conversion.total_messaging_connection",
] as const;

type LeadCplSafety = MetaAdvisoryEvidenceProjectionV1["leadCplSafety"];
type MetaEntity = MetaPerformanceSnapshot["entities"][number];

function canonicalValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .filter(([, item]) => item !== undefined)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonicalValue(item)]),
    );
  }
  return value;
}

function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(canonicalValue(value))).digest("hex");
}

function unavailableMetric(): Metric {
  return { value: null, provenance: "UNAVAILABLE", source: null };
}

function safeMetrics(entity: MetaEntity, safety: LeadCplSafety) {
  return {
    spend: entity.metrics.spend,
    impressions: entity.metrics.impressions,
    reach: entity.metrics.reach,
    clicks: entity.metrics.clicks,
    ctr: entity.metrics.ctr,
    cpm: entity.metrics.cpm,
    cpc: entity.metrics.cpc,
    leads: safety.leadsAvailable ? entity.metrics.leads : unavailableMetric(),
    cpl: safety.cplAvailable ? entity.metrics.cpl : unavailableMetric(),
  };
}

function numeric(entity: MetaEntity, key: "spend" | "impressions" | "clicks" | "ctr"): number {
  return entity.metrics[key].value ?? -1;
}

function compareDecisionRows(left: MetaEntity, right: MetaEntity): number {
  return numeric(right, "spend") - numeric(left, "spend") ||
    numeric(right, "impressions") - numeric(left, "impressions") ||
    numeric(right, "clicks") - numeric(left, "clicks") ||
    numeric(right, "ctr") - numeric(left, "ctr") ||
    left.id.localeCompare(right.id);
}

function selectedBecause(entity: MetaEntity, safety: LeadCplSafety) {
  const reasons: Array<MetaAdvisoryEvidenceProjectionV1["decisionRows"][number]["selectedBecause"][number]> = [];
  const metrics = safeMetrics(entity, safety);
  if (Object.values(metrics).some((metric) => metric.value !== null)) reasons.push("NON_NULL_DELIVERY");
  if (metrics.spend.value !== null) reasons.push("TOP_SPEND");
  if (metrics.impressions.value !== null) reasons.push("TOP_IMPRESSIONS");
  if (metrics.clicks.value !== null) reasons.push("TOP_CLICKS");
  if (metrics.ctr.value !== null) reasons.push("TOP_CTR");
  if (metrics.leads.value !== null || metrics.cpl.value !== null) reasons.push("VERIFIED_LEAD_CPL");
  return reasons;
}

export interface BuildMetaAdvisoryEvidenceProjectionInput {
  snapshot: MetaPerformanceSnapshot;
  sourceDigestSha256: string;
  freshness: "FRESH" | "STALE";
  leadCplSafety: LeadCplSafety;
}

export function buildMetaAdvisoryEvidenceProjection(
  input: BuildMetaAdvisoryEvidenceProjectionInput,
): MetaAdvisoryEvidenceProjectionV1 {
  const accounts = input.snapshot.entities.filter((entity) => entity.level === "account");
  if (accounts.length !== 1) {
    throw new Error("META_PROJECTION_REQUIRES_ONE_ACCOUNT_TOTAL_ROW");
  }
  const account = accounts[0]!;
  const levels = ["campaign", "adset", "ad"] as const;
  const eligibleByLevel = Object.fromEntries(
    levels.map((level) => [
      level,
      input.snapshot.entities
        .filter((entity) => entity.level === level)
        .filter((entity) => selectedBecause(entity, input.leadCplSafety).length > 0)
        .sort(compareDecisionRows),
    ]),
  ) as Record<(typeof levels)[number], MetaEntity[]>;
  const selected = levels.flatMap((level) => eligibleByLevel[level].slice(0, 8));
  const selectedKeys = new Set([
    `account:${account.id}`,
    ...selected.map((entity) => `${entity.level}:${entity.id}`),
  ]);
  const omittedIds = input.snapshot.entities
    .filter((entity) => !selectedKeys.has(`${entity.level}:${entity.id}`))
    .map((entity) => `${entity.level}:${entity.id}`)
    .sort();
  const levelCount = (level: MetaEntity["level"]) => {
    const source = input.snapshot.entities.filter((entity) => entity.level === level).length;
    const included = level === "account"
      ? 1
      : selected.filter((entity) => entity.level === level).length;
    return { source, included, omitted: source - included };
  };
  const withoutDigest = {
    schemaVersion: "1.0.0" as const,
    source: {
      sourceType: "META_PERFORMANCE_SNAPSHOT" as const,
      sourceReference: input.snapshot.snapshotId,
      sourceDigestSha256: input.sourceDigestSha256,
      provenance: "SAVED_REAL_META_SNAPSHOT" as const,
      evidenceKind: "REAL" as const,
    },
    actualRange: input.snapshot.dateRange,
    capturedAt: input.snapshot.capturedAt,
    freshness: input.freshness,
    currency: account.currency,
    accountTimezone: input.snapshot.accountTimezone ?? null,
    accountTotals: {
      evidenceKey: "META_E000" as const,
      entityId: account.id,
      name: account.name,
      metrics: safeMetrics(account, input.leadCplSafety),
    },
    decisionRows: selected.map((entity, index) => ({
      evidenceKey: `META_E${String(index + 1).padStart(3, "0")}`,
      level: entity.level as "campaign" | "adset" | "ad",
      entityId: entity.id,
      name: entity.name,
      objective: entity.objective ?? null,
      campaignId: entity.campaignId,
      adSetId: entity.adSetId,
      status: entity.status,
      effectiveStatus: entity.effectiveStatus,
      currency: entity.currency,
      metrics: safeMetrics(entity, input.leadCplSafety),
      selectedBecause: selectedBecause(entity, input.leadCplSafety),
    })),
    accountActions: account.actions
      .filter((action) => META_ADVISORY_ACTION_ALLOWLIST.includes(
        action.actionType as (typeof META_ADVISORY_ACTION_ALLOWLIST)[number],
      ))
      .sort((left, right) => left.actionType.localeCompare(right.actionType))
      .map(({ actionType, count, costPerResult }) => ({ actionType, count, costPerResult })),
    omissionManifest: {
      sourceEntityCount: input.snapshot.entities.length,
      includedEntityCount: 1 + selected.length,
      omittedEntityCount: input.snapshot.entities.length - 1 - selected.length,
      byLevel: {
        account: levelCount("account"),
        campaign: levelCount("campaign"),
        adSet: levelCount("adset"),
        ad: levelCount("ad"),
      },
      eligibleDecisionRowCount: levels.reduce((count, level) => count + eligibleByLevel[level].length, 0),
      omittedEligibleRowsByLimit: levels.reduce(
        (count, level) => count + Math.max(eligibleByLevel[level].length - 8, 0),
        0,
      ),
      maxRowsPerLevel: { campaign: 8 as const, adSet: 8 as const, ad: 8 as const },
      selectionRuleVersion: "META_ADVISORY_DECISION_ROWS_V1" as const,
      omittedEntityDigestSha256: digest(omittedIds),
      sourceEntitiesTruncated: false as const,
    },
    leadCplSafety: input.leadCplSafety,
  };
  return MetaAdvisoryEvidenceProjectionV1Schema.parse({
    ...withoutDigest,
    projectionDigestSha256: digest(withoutDigest),
  });
}
