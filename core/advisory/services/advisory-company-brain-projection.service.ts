import { createHash } from "node:crypto";

import {
  AdvisoryCompanyBrainProjectionV1Schema,
  type AdvisoryCompanyBrainProjectionV1,
} from "../../../schemas/advisory/v1/advisory-company-brain-projection.schema.js";
import type { OwnerStrategyContextV1 } from "../../../schemas/advisory/v1/owner-strategy-context.schema.js";

export type AdvisoryCompanyBrainContribution =
  | "ADS_EVIDENCE"
  | "BRAND_DIRECTION"
  | "MARKETING_SYNTHESIS";

type CompanyBrainSource = OwnerStrategyContextV1["companyBrain"];
type Fact = AdvisoryCompanyBrainProjectionV1["facts"][number];

const MAX_FACTS = 20;
const MAX_TEXT_CHARACTERS = 4_000;

const roleByContribution = {
  ADS_EVIDENCE: "ADS_SPECIALIST",
  BRAND_DIRECTION: "BRAND_AMBASSADOR",
  MARKETING_SYNTHESIS: "MARKETING_MANAGER",
} as const;

const allowedRoots: Record<AdvisoryCompanyBrainContribution, ReadonlySet<string>> = {
  ADS_EVIDENCE: new Set([
    "identity", "industry", "markets", "productsAndServices", "targetCustomers",
    "customerProblems", "desiredResults", "sellingPoints", "evidenceAndProof",
    "brandVoice", "languages", "marketingPlatforms", "businessGoals", "restrictions",
    "pendingInformation",
  ]),
  BRAND_DIRECTION: new Set([
    "identity", "industry", "markets", "productsAndServices", "targetCustomers",
    "customerProblems", "desiredResults", "commonObjections", "sellingPoints",
    "evidenceAndProof", "faq", "brandVoice", "languages", "marketingPlatforms",
    "businessGoals", "callsToAction", "restrictions", "pendingInformation",
  ]),
  MARKETING_SYNTHESIS: new Set([
    "identity", "industry", "markets", "productsAndServices", "targetCustomers",
    "customerProblems", "desiredResults", "commonObjections", "sellingPoints",
    "evidenceAndProof", "faq", "brandVoice", "languages", "marketingPlatforms",
    "businessGoals", "callsToAction", "restrictions", "pendingInformation",
  ]),
};

const anchorPaths = new Set([
  "identity.name",
  "identity.description",
  "industry",
]);

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, item]) => [key, canonical(item)]),
    );
  }
  return value;
}
function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

function flatten(value: unknown, path = ""): Fact[] {
  if (typeof value === "string") {
    const normalized = value.trim();
    return normalized ? [{ sourcePath: path, value: normalized }] : [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => flatten(item, `${path}[${index}]`));
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .flatMap(([key, item]) => flatten(item, path ? `${path}.${key}` : key));
  }
  return [];
}

function terms(question: string): string[] {
  const normalized = question.toLocaleLowerCase();
  const latin = normalized.match(/[a-z0-9][a-z0-9_-]{1,}/g) ?? [];
  const hanRuns = normalized.match(/[\p{Script=Han}]+/gu) ?? [];
  const han = hanRuns.flatMap((run) => {
    if (run.length < 2) return [run];
    return Array.from({ length: run.length - 1 }, (_, index) => run.slice(index, index + 2));
  });
  return [...new Set([...latin, ...han].filter((term) => term.length >= 2))];
}

function score(fact: Fact, requestedTerms: readonly string[]): number {
  const haystack = `${fact.sourcePath} ${fact.value}`.toLocaleLowerCase();
  return requestedTerms.reduce((total, term) => total + (haystack.includes(term) ? 1 : 0), 0);
}

function root(path: string): string {
  return path.split(/[.[]/, 1)[0] ?? path;
}

export function buildAdvisoryCompanyBrainProjection(input: {
  source: CompanyBrainSource;
  contributionType: AdvisoryCompanyBrainContribution;
  ownerQuestion: string;
}): AdvisoryCompanyBrainProjectionV1 {
  const eligible = flatten(input.source.content)
    .filter((fact) => allowedRoots[input.contributionType].has(root(fact.sourcePath)));
  const requestedTerms = terms(input.ownerQuestion);
  const ranked = eligible
    .map((fact, index) => ({ fact, index, score: score(fact, requestedTerms) }))
    .sort((left, right) =>
      Number(anchorPaths.has(right.fact.sourcePath)) - Number(anchorPaths.has(left.fact.sourcePath)) ||
      right.score - left.score ||
      left.index - right.index ||
      left.fact.sourcePath.localeCompare(right.fact.sourcePath));

  const facts: Fact[] = [];
  let textCharacters = 0;
  for (const candidate of ranked) {
    if (facts.length >= MAX_FACTS) break;
    const characters = candidate.fact.sourcePath.length + candidate.fact.value.length;
    if (textCharacters + characters > MAX_TEXT_CHARACTERS) continue;
    facts.push(candidate.fact);
    textCharacters += characters;
  }
  if (facts.length === 0) throw new Error("ADVISORY_COMPANY_BRAIN_PROJECTION_EMPTY");

  const selectedPaths = new Set(facts.map((fact) => fact.sourcePath));
  const omitted = eligible.filter((fact) => !selectedPaths.has(fact.sourcePath));
  const withoutDigest = {
    schemaVersion: "1.0.0" as const,
    role: roleByContribution[input.contributionType],
    source: {
      companyBrainId: input.source.companyBrainId,
      versionId: input.source.versionId,
      versionNumber: input.source.versionNumber,
      checksumSha256: input.source.checksumSha256,
      provenance: "ACTIVE_VERSION_PINNED" as const,
    },
    facts,
    omissionManifest: {
      eligibleFactCount: eligible.length,
      includedFactCount: facts.length,
      omittedFactCount: omitted.length,
      maxIncludedFacts: MAX_FACTS as 20,
      maxIncludedTextCharacters: MAX_TEXT_CHARACTERS as 4_000,
      selectionRuleVersion: "OWNER_ADVISORY_COMPANY_BRAIN_TASK_PROJECTION_V1" as const,
      omittedFactDigestSha256: digest(omitted),
    },
    safety: {
      sourceValuesCopiedExactly: true as const,
      omittedFactsAreUnknown: true as const,
      askHumanWhenProjectionCannotConfirm: true as const,
    },
  };
  return AdvisoryCompanyBrainProjectionV1Schema.parse({
    ...withoutDigest,
    projectionDigestSha256: digest(withoutDigest),
  });
}
