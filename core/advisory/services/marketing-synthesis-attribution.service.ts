import {
  MarketingSynthesisProviderAnswerV1Schema,
  MarketingSynthesisProviderOutputV1Schema,
} from "../../../schemas/advisory/v1/marketing-synthesis-provider-output.schema.js";
import type { OwnerStrategyContextV1 } from "../../../schemas/advisory/v1/owner-strategy-context.schema.js";
import type { OwnerStrategyContributionRecordV1 } from "../../../schemas/advisory/v1/owner-strategy-session.schema.js";
import {
  AdsEvidenceContributionV1Schema,
  BrandDirectionContributionV1Schema,
  MarketingSynthesisContributionV1Schema,
  type AdsEvidenceContributionV1,
  type BrandDirectionContributionV1,
  type MarketingSynthesisContributionV1,
} from "../../../schemas/advisory/v1/strategy-contribution.schema.js";
import { advisoryDigest } from "./owner-strategy-context.service.js";

export type SpecialistContributionV1 =
  | AdsEvidenceContributionV1
  | BrandDirectionContributionV1;

export interface PinnedSpecialistContributionV1 {
  record: OwnerStrategyContributionRecordV1;
  output: SpecialistContributionV1;
  outputDigestSha256: string;
}

export class MarketingSynthesisAttributionError extends Error {
  constructor(readonly code: string) {
    super(`Marketing synthesis attribution stopped safely (${code}).`);
    this.name = "MarketingSynthesisAttributionError";
  }
}

function parseSpecialistOutput(record: OwnerStrategyContributionRecordV1): SpecialistContributionV1 {
  if (record.contributionType === "ADS_EVIDENCE") {
    return AdsEvidenceContributionV1Schema.parse(record.output);
  }
  if (record.contributionType === "BRAND_DIRECTION") {
    return BrandDirectionContributionV1Schema.parse(record.output);
  }
  throw new MarketingSynthesisAttributionError("MARKETING_CANNOT_PIN_ITSELF_AS_SPECIALIST");
}

export function pinPersistedSpecialistContribution(input: {
  record: OwnerStrategyContributionRecordV1;
  expected: SpecialistContributionV1;
  context: OwnerStrategyContextV1;
}): PinnedSpecialistContributionV1 {
  const { record, expected, context } = input;
  if (record.status !== "SUCCEEDED" || record.output === null) {
    throw new MarketingSynthesisAttributionError("SPECIALIST_CONTRIBUTION_NOT_SUCCESSFUL");
  }
  if (
    record.runId !== context.runId ||
    record.inputContextDigestSha256 !== context.contextDigestSha256 ||
    record.contributionType !== expected.contributionType ||
    record.contributionId !== expected.contributionId ||
    record.agentId !== expected.agentId
  ) {
    throw new MarketingSynthesisAttributionError("SPECIALIST_CONTRIBUTION_IDENTITY_MISMATCH");
  }
  const output = parseSpecialistOutput(record);
  if (
    output.runId !== context.runId ||
    output.sessionId !== context.sessionId ||
    output.contributionId !== record.contributionId ||
    output.agentId !== record.agentId ||
    output.contributionType !== record.contributionType
  ) {
    throw new MarketingSynthesisAttributionError("PERSISTED_SPECIALIST_OUTPUT_IDENTITY_MISMATCH");
  }
  if (advisoryDigest(output) !== advisoryDigest(expected)) {
    throw new MarketingSynthesisAttributionError("SPECIALIST_SYNTHESIS_INPUT_SUBSTITUTED");
  }
  return {
    record,
    output,
    outputDigestSha256: advisoryDigest(output),
  };
}

export function synthesisInputDigest(
  specialists: readonly PinnedSpecialistContributionV1[],
): string {
  return advisoryDigest(
    [...specialists]
      .sort((left, right) => left.record.sequence - right.record.sequence)
      .map(({ record, outputDigestSha256 }) => ({
        contributionId: record.contributionId,
        contributionType: record.contributionType,
        agentId: record.agentId,
        agentPackageVersion: record.agentPackageVersion,
        advisoryRunId: record.runId,
        inputContextDigestSha256: record.inputContextDigestSha256,
        outputDigestSha256,
      })),
  );
}

function authoritativeContributors(input: {
  specialists: readonly PinnedSpecialistContributionV1[];
  context: OwnerStrategyContextV1;
  marketingContributionId: string;
  marketingPackageVersion: string;
  marketingBusinessOutputDigestSha256: string;
}) {
  const seenTypes = new Set<string>();
  for (const specialist of input.specialists) {
    if (
      specialist.record.status !== "SUCCEEDED" ||
      specialist.record.output === null ||
      specialist.record.runId !== input.context.runId ||
      specialist.output.runId !== input.context.runId ||
      specialist.output.sessionId !== input.context.sessionId ||
      specialist.record.inputContextDigestSha256 !== input.context.contextDigestSha256 ||
      specialist.outputDigestSha256 !== advisoryDigest(specialist.output) ||
      seenTypes.has(specialist.record.contributionType)
    ) {
      throw new MarketingSynthesisAttributionError("PINNED_SPECIALIST_INTEGRITY_INVALID");
    }
    seenTypes.add(specialist.record.contributionType);
  }
  const specialistContributors = [...input.specialists]
    .sort((left, right) => left.record.sequence - right.record.sequence)
    .map(({ record, outputDigestSha256 }) => ({
      agentId: record.agentId,
      contributionId: record.contributionId,
      agentPackageVersion: record.agentPackageVersion,
      contributionType: record.contributionType,
      advisoryRunId: record.runId,
      advisorySessionId: input.context.sessionId,
      inputContextDigestSha256: record.inputContextDigestSha256,
      outputDigestSha256,
    }));
  return [
    ...specialistContributors,
    {
      agentId: "marketing-manager" as const,
      contributionId: input.marketingContributionId,
      agentPackageVersion: input.marketingPackageVersion,
      contributionType: "MARKETING_SYNTHESIS" as const,
      advisoryRunId: input.context.runId,
      advisorySessionId: input.context.sessionId,
      inputContextDigestSha256: input.context.contextDigestSha256,
      outputDigestSha256: input.marketingBusinessOutputDigestSha256,
    },
  ];
}

function providerBusinessAnswerFromPersisted(
  answer: MarketingSynthesisContributionV1["answer"],
) {
  return MarketingSynthesisProviderAnswerV1Schema.parse({
    schemaVersion: answer.schemaVersion,
    workingLanguage: answer.workingLanguage,
    title: answer.title,
    executiveSummary: answer.executiveSummary,
    businessContextUsed: answer.businessContextUsed,
    recommendedStrategy: answer.recommendedStrategy,
    priorityActions: answer.priorityActions,
    contentStrategy: answer.contentStrategy,
    adsStrategy: answer.adsStrategy,
    measurementPlan: answer.measurementPlan,
    assumptions: answer.assumptions,
    unknowns: answer.unknowns,
    risks: answer.risks,
    ownerDecisionsRequired: answer.ownerDecisionsRequired,
    campaignProposal: answer.campaignProposal,
  });
}

export function bindMarketingSynthesisProviderOutput(input: {
  raw: unknown;
  context: OwnerStrategyContextV1;
  contributionId: string;
  agentPackageVersion: string;
  generatedAt: string;
  specialists: readonly PinnedSpecialistContributionV1[];
}): MarketingSynthesisContributionV1 {
  const parsed = MarketingSynthesisProviderOutputV1Schema.parse(input.raw);
  if (
    parsed.workingLanguage !== input.context.workspace.aiWorkingLanguage ||
    parsed.answer.workingLanguage !== input.context.workspace.aiWorkingLanguage
  ) {
    throw new MarketingSynthesisAttributionError("MARKETING_WORKING_LANGUAGE_MISMATCH");
  }
  const businessOutputDigestSha256 = advisoryDigest(parsed.answer);
  const contributors = authoritativeContributors({
    specialists: input.specialists,
    context: input.context,
    marketingContributionId: input.contributionId,
    marketingPackageVersion: input.agentPackageVersion,
    marketingBusinessOutputDigestSha256: businessOutputDigestSha256,
  });
  return MarketingSynthesisContributionV1Schema.parse({
    schemaVersion: "1.0.0",
    contributionId: input.contributionId,
    sessionId: input.context.sessionId,
    runId: input.context.runId,
    contributionType: "MARKETING_SYNTHESIS",
    agentId: "marketing-manager",
    workingLanguage: input.context.workspace.aiWorkingLanguage,
    sourceReferences: input.context.sourceReferences,
    generatedAt: input.generatedAt,
    metadata: {},
    answer: {
      ...parsed.answer,
      schemaVersion: "1.0.0",
      sessionId: input.context.sessionId,
      workingLanguage: input.context.workspace.aiWorkingLanguage,
      contributors,
      synthesisInputDigestSha256: synthesisInputDigest(input.specialists),
      sourceReferences: input.context.sourceReferences,
      metaEvidence: input.context.metaEvidence,
      companyBrainVersion: {
        id: input.context.companyBrain.versionId,
        versionNumber: input.context.companyBrain.versionNumber,
        checksumSha256: input.context.companyBrain.checksumSha256,
      },
      generatedAt: input.generatedAt,
      campaignMutationExecuted: false,
      taskMutationExecuted: false,
      approvalCreated: false,
      metaActionsExecuted: false,
    },
  });
}

export function verifySystemBoundMarketingAttribution(input: {
  output: MarketingSynthesisContributionV1;
  context: OwnerStrategyContextV1;
  contributionId: string;
  agentPackageVersion: string;
  specialists: readonly PinnedSpecialistContributionV1[];
}): void {
  const expectedDigest = synthesisInputDigest(input.specialists);
  const marketingBusinessOutputDigestSha256 = advisoryDigest(
    providerBusinessAnswerFromPersisted(input.output.answer),
  );
  const expected = authoritativeContributors({
    specialists: input.specialists,
    context: input.context,
    marketingContributionId: input.contributionId,
    marketingPackageVersion: input.agentPackageVersion,
    marketingBusinessOutputDigestSha256,
  });
  if (
    input.output.answer.synthesisInputDigestSha256 !== expectedDigest ||
    advisoryDigest(input.output.answer.contributors) !== advisoryDigest(expected)
  ) {
    throw new MarketingSynthesisAttributionError("CONTRIBUTOR_ATTRIBUTION_MISMATCH");
  }
}
