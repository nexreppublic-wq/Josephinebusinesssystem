import { createHash } from "node:crypto";

import {
  AdsEvidenceProviderOutputV1Schema,
  type AdsEvidenceProviderOutputV1,
} from "../../../schemas/advisory/v1/ads-evidence-provider-output.schema.js";
import type { MetaAdvisoryEvidenceProjectionV1 } from "../../../schemas/advisory/v1/meta-advisory-evidence-projection.schema.js";
import {
  AdsEvidenceContributionV1Schema,
  type AdsEvidenceContributionV1,
} from "../../../schemas/advisory/v1/strategy-contribution.schema.js";
import type { OwnerStrategyContextV1 } from "../../../schemas/advisory/v1/owner-strategy-context.schema.js";

export class MetaAdvisoryEvidenceBindingError extends Error {
  constructor(readonly code: string) {
    super(`Meta advisory evidence binding failed (${code}).`);
    this.name = "MetaAdvisoryEvidenceBindingError";
  }
}

type EvidenceRow = {
  evidenceKey: string;
  level: "account" | "campaign" | "adset" | "ad";
  entityId: string;
  metrics: MetaAdvisoryEvidenceProjectionV1["accountTotals"]["metrics"];
};

function rows(projection: MetaAdvisoryEvidenceProjectionV1): EvidenceRow[] {
  return [
    {
      evidenceKey: projection.accountTotals.evidenceKey,
      level: "account",
      entityId: projection.accountTotals.entityId,
      metrics: projection.accountTotals.metrics,
    },
    ...projection.decisionRows.map((row) => ({
      evidenceKey: row.evidenceKey,
      level: row.level,
      entityId: row.entityId,
      metrics: row.metrics,
    })),
  ];
}

export function metaEvidenceKeyMappingDigest(
  projection: MetaAdvisoryEvidenceProjectionV1,
): string {
  const mapping = rows(projection).map((row) => ({
    evidenceKey: row.evidenceKey,
    level: row.level,
    entityId: row.entityId,
    metrics: row.metrics,
  }));
  return createHash("sha256").update(JSON.stringify(mapping)).digest("hex");
}

function entityLevel(level: EvidenceRow["level"]): "ACCOUNT" | "CAMPAIGN" | "AD_SET" | "AD" {
  return level === "account"
    ? "ACCOUNT"
    : level === "campaign"
      ? "CAMPAIGN"
      : level === "adset"
        ? "AD_SET"
        : "AD";
}

export function bindAdsEvidenceProviderOutput(input: {
  raw: unknown;
  context: OwnerStrategyContextV1;
  contributionId: string;
  generatedAt: string;
}): AdsEvidenceContributionV1 {
  const model = AdsEvidenceProviderOutputV1Schema.parse(input.raw);
  if (model.workingLanguage !== input.context.workspace.aiWorkingLanguage) {
    throw new MetaAdvisoryEvidenceBindingError("WORKING_LANGUAGE_MISMATCH");
  }
  const projection = input.context.metaEvidenceProjection;
  if (input.context.metaEvidence.used && !projection) {
    throw new MetaAdvisoryEvidenceBindingError("REAL_EVIDENCE_PROJECTION_MISSING");
  }
  if (!input.context.metaEvidence.used && model.evidenceObservations.length > 0) {
    throw new MetaAdvisoryEvidenceBindingError("UNAVAILABLE_META_EVIDENCE_CLAIMED");
  }
  if (input.context.metaEvidence.used && model.evidenceObservations.length === 0) {
    throw new MetaAdvisoryEvidenceBindingError("REQUIRED_EVIDENCE_KEY_MISSING");
  }

  const projectedRows = new Map((projection ? rows(projection) : []).map((row) => [row.evidenceKey, row]));
  const evidenceMappingDigestSha256 = projection ? metaEvidenceKeyMappingDigest(projection) : null;
  const performanceObservations = model.evidenceObservations.map((observation) => {
    const row = projectedRows.get(observation.evidenceKey);
    if (!row) throw new MetaAdvisoryEvidenceBindingError("UNKNOWN_OR_OMITTED_EVIDENCE_KEY");
    const metric = row.metrics[observation.metric];
    if (!metric) throw new MetaAdvisoryEvidenceBindingError("EVIDENCE_METRIC_NOT_PROJECTED");
    return {
      evidenceKey: observation.evidenceKey,
      entityLevel: entityLevel(row.level),
      entityId: row.entityId,
      metric: observation.metric,
      value: metric.value,
      provenance: metric.provenance,
      sourceReference: projection!.source.sourceReference,
      projectionDigestSha256: projection!.projectionDigestSha256,
      evidenceMappingDigestSha256: evidenceMappingDigestSha256!,
      interpretation: observation.observation,
      implication: observation.implication,
    };
  });

  return AdsEvidenceContributionV1Schema.parse({
    schemaVersion: "1.0.0",
    contributionId: input.contributionId,
    sessionId: input.context.sessionId,
    runId: input.context.runId,
    workingLanguage: input.context.workspace.aiWorkingLanguage,
    sourceReferences: input.context.sourceReferences,
    generatedAt: input.generatedAt,
    metadata: {},
    contributionType: "ADS_EVIDENCE",
    agentId: "ads-specialist",
    metaEvidence: input.context.metaEvidence,
    performanceObservations,
    findings: model.findings,
    recommendations: model.recommendations,
    limitations: model.limitations,
    leadCplSafety: {
      leadsAvailable: projection?.leadCplSafety.leadsAvailable ?? false,
      cplAvailable: projection?.leadCplSafety.cplAvailable ?? false,
      statement: model.leadCplSafetyStatement,
    },
    writeCapabilityUsed: false,
    metaActionsExecuted: false,
  });
}

export type { AdsEvidenceProviderOutputV1 };
