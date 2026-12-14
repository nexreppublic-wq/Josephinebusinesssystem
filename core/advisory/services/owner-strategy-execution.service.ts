import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

import { z } from "zod";
import { safeExecutionTrace } from "../../collaboration/safe-execution-trace.js";
import { affirmativeActionText } from "../../collaboration/affirmative-action-text.js";

import type { ApplicationDatabase } from "../../../database/database.js";
import {
  AdsEvidenceContributionV1Schema,
  BrandDirectionContributionV1Schema,
  MarketingSynthesisContributionV1Schema,
  type AdsEvidenceContributionV1,
  type BrandDirectionContributionV1,
  type MarketingSynthesisContributionV1,
  type StrategyContributionV1,
} from "../../../schemas/advisory/v1/strategy-contribution.schema.js";
import {
  AdsAdvisoryProviderInputV1Schema,
  BrandAdvisoryProviderInputV1Schema,
  MarketingAdvisoryProviderInputV1Schema,
  type AdvisoryProviderInputV1,
} from "../../../schemas/advisory/v1/advisory-provider.schema.js";
import type { OwnerStrategyAnswerV1 } from "../../../schemas/advisory/v1/owner-strategy-answer.schema.js";
import type { OwnerStrategyContextV1 } from "../../../schemas/advisory/v1/owner-strategy-context.schema.js";
import type { TemporaryCompanyBrainCertificationProjectionSetV1 } from "../../../schemas/advisory/v1/temporary-company-brain-certification.schema.js";
import { AdsEvidenceProviderOutputV1Schema } from "../../../schemas/advisory/v1/ads-evidence-provider-output.schema.js";
import { MarketingSynthesisProviderOutputV1Schema } from "../../../schemas/advisory/v1/marketing-synthesis-provider-output.schema.js";
import {
  OwnerStrategyContributionRecordV1Schema,
  type OwnerStrategyContributionRecordV1,
} from "../../../schemas/advisory/v1/owner-strategy-session.schema.js";
import { AgentPackageLoader } from "../../agent-packages/agent-package-loader.js";
import { AgentInstructionComposer } from "../../agent-packages/instruction-composer.js";
import { OpenAIProviderError } from "../../agent-runtime/providers/openai-responses-provider.adapter.js";
import type { StructuredModelProviderRequest } from "../../agent-runtime/providers/model-provider.adapter.js";
import { assertNoSecrets } from "../../agent-runtime/secret-guard.js";
import { ProviderUsageService } from "../../usage/provider-usage.service.js";
import { resolveMetaAnalysisRequestContract } from "../intent/meta-analysis-metric-requirements.js";
import type {
  AdvisoryProviderAdapter,
  AdvisoryProviderDefinition,
  AdvisoryProviderFactory,
} from "../providers/advisory-provider.adapter.js";
import { toOpenAIStrictJsonSchema } from "../providers/openai-structured-output-schema.js";
import { OwnerStrategyExecutionRepository } from "../repositories/owner-strategy-execution.repository.js";
import { SqlOwnerStrategyRepository } from "../repositories/sql-owner-strategy.repository.js";
import { estimateAdvisoryProviderInputTokens } from "./advisory-provider-token-budget.js";
import { buildAdvisoryCompanyBrainProjection } from "./advisory-company-brain-projection.service.js";
import {
  bindAdsEvidenceProviderOutput,
  MetaAdvisoryEvidenceBindingError,
  metaEvidenceKeyMappingDigest,
} from "./meta-advisory-evidence-binding.service.js";
import {
  bindMarketingSynthesisProviderOutput,
  MarketingSynthesisAttributionError,
  pinPersistedSpecialistContribution,
  verifySystemBoundMarketingAttribution,
  type PinnedSpecialistContributionV1,
} from "./marketing-synthesis-attribution.service.js";

const projectRoot = fileURLToPath(new URL("../../../", import.meta.url));

const contributionDefinitions = {
  ADS_EVIDENCE: {
    agentId: "ads-specialist",
    packagePath: "agents/ads-specialist",
    sequence: 10,
    structuredOutputName: "owner_strategy_ads_evidence_v1",
    schema: AdsEvidenceContributionV1Schema,
    providerSchema: AdsEvidenceProviderOutputV1Schema,
  },
  BRAND_DIRECTION: {
    agentId: "brand-ambassador",
    packagePath: "agents/brand-ambassador",
    sequence: 20,
    structuredOutputName: "owner_strategy_brand_direction_v1",
    schema: BrandDirectionContributionV1Schema,
    providerSchema: BrandDirectionContributionV1Schema,
  },
  MARKETING_SYNTHESIS: {
    agentId: "marketing-manager",
    packagePath: "agents/marketing-manager",
    sequence: 30,
    structuredOutputName: "owner_strategy_marketing_synthesis_v1",
    schema: MarketingSynthesisContributionV1Schema,
    providerSchema: MarketingSynthesisProviderOutputV1Schema,
  },
} as const;

type ContributionType = keyof typeof contributionDefinitions;

export interface OwnerStrategyExecutionResult {
  sessionId: string;
  runId: string;
  answer: OwnerStrategyAnswerV1;
  contributions: StrategyContributionV1[];
  duplicate: boolean;
}

export class OwnerStrategyExecutionError extends Error {
  constructor(
    readonly code: string,
    readonly retryAutomatically = false,
  ) {
    super(`Owner Strategy execution stopped safely (${code}).`);
    this.name = "OwnerStrategyExecutionError";
  }
}

export class AdvisoryUnknownProviderOutcomeError extends Error {
  constructor() {
    super("Provider outcome could not be verified.");
    this.name = "AdvisoryUnknownProviderOutcomeError";
  }
}

export function advisoryFailureDiagnostics(
  error: unknown,
  stage: string,
  provider?: AdvisoryProviderAdapter,
  tokenEstimate?: ReturnType<typeof estimateAdvisoryProviderInputTokens> | null,
): Record<string, unknown> {
  const code = error instanceof OwnerStrategyExecutionError
    ? error.code
    : error instanceof OpenAIProviderError
      ? error.code
      : error instanceof z.ZodError
        ? "INVALID_STRUCTURED_OUTPUT"
        : error instanceof AdvisoryUnknownProviderOutcomeError
          ? "UNKNOWN_PROVIDER_OUTCOME"
          : "ADVISORY_PROVIDER_FAILURE";
  const requestDiagnostics = provider?.lastUsageRecord?.requestDiagnostics;
  const providerTransport = error instanceof OpenAIProviderError ? error.transportDiagnostics : undefined;
  const httpAttempted = providerTransport?.httpRequestAttempted ?? requestDiagnostics?.httpAttempted ?? false;
  const httpStatus = providerTransport?.httpStatus ?? requestDiagnostics?.httpStatus ?? null;
  const failureStage = providerTransport?.failureStage
    ?? (code === "ADVISORY_INPUT_TOKEN_HARD_LIMIT_EXCEEDED"
      ? "REQUEST_VALIDATION"
      : httpAttempted && httpStatus !== null
        ? "POST_RESPONSE_VALIDATION"
        : stage);
  return {
    code,
    stage,
    failureCode: code,
    failureStage,
    model: provider?.modelKey ?? null,
    estimatedInputTokens: tokenEstimate?.estimatedInputTokens ?? null,
    tokenHardLimitTokens: tokenEstimate?.hardLimitTokens ?? null,
    httpAttempted,
    httpStatus,
    retryAutomatically: false,
    ...(providerTransport ? { providerTransport } : {}),
  };
}

function needsAds(question: string, metaUsed: boolean): boolean {
  return metaUsed || /(?:广告|投放|成效|表现|meta|ads?\b|advertis|performance|cpl|lead)/i.test(
    affirmativeActionText(question),
  );
}

function needsBrand(question: string): boolean {
  return /(?:内容|创意|素材|品牌|文案|content|creative|brand|message|messaging)/i.test(question);
}

function advisoryModeInstruction(type: ContributionType, usesTemporaryBrain: boolean): string {
  const role = {
    ADS_EVIDENCE: "Return evidence reasoning and bounded recommendations only. Never call, refresh, or write Meta. For every evidenceObservations item, select only an evidenceKey supplied in context.metaEvidenceProjection and one metric displayed on that exact row. Never output or reconstruct snapshot IDs, sourceReference, entity IDs, metric values, or provenance; the application binds those authoritative facts after validation. Do not reference omitted evidence. Follow metricRequestContract exactly: analyze confirmed available metrics for a general request; report optional unavailable metrics without blocking the whole analysis; when an explicitly requested metric is unavailable, fail closed only for that metric and ask the Human instead of inferring it. Preserve Lead/CPL limitations in leadCplSafetyStatement. Messaging, clicks, engagement, Actions, and generic Results are not Leads. If no Meta projection is supplied, return no evidence observations and do not fabricate evidence.",
    BRAND_DIRECTION: "Return messaging, text content direction, and bounded IMAGE_PROMPT / VIDEO_PROMPT production prompts only. These are text instructions for a Human-controlled future production step. Do not call any image, video, avatar, or media tool. Do not generate assets, claim rights, publish, or mutate business records. Keep assetsGenerated strictly false.",
    MARKETING_SYNTHESIS: "Synthesize only the supplied successful specialist business contributions. Output business strategy content only. Do not output, infer, copy, or alter contributor IDs, Agent Package versions, advisory run/session IDs, provenance references, digests, or mutation audit fields; the application binds all authoritative audit identity after validation. Do not create Campaigns, Tasks, Approvals, Handoffs, or authorize execution.",
  }[type];
  const temporaryBoundary = usesTemporaryBrain
    ? "\nThe certificationTemporaryCompanyBrain is TEMP 0.1, NexRep-only, and HUMAN_REVIEW_PENDING. Use only its selected facts. Preserve every TEMP/HISTORICAL/UNKNOWN qualification. Never present it as Active Company Brain V1.0, and never turn historical pricing into a current offer. The database Company Brain identity is technical output compatibility only and must not override this bounded certification source."
    : "";
  return `<!-- OWNER_ADVISORY_MODE_V1 -->\nYou are operating in bounded, read-only Owner Advisory Mode.\n${role}${temporaryBoundary}\ncontext.companyBrain is a deterministic task-bounded projection of the exact pinned ACTIVE Company Brain. Every included value is exact. Treat omitted facts as unknown and Ask Human when the projection cannot confirm a business fact.\nReturn only the required structured output. Internal codes remain schema-valid; human-facing content follows workingLanguage.`;
}

function sameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function sourceKey(source: {
  sourceType: string;
  sourceReference: string;
  sourceDigestSha256: string;
}): string {
  return `${source.sourceType}:${source.sourceReference}:${source.sourceDigestSha256}`;
}

function allowedMetaEvidenceSources(context: OwnerStrategyContextV1) {
  if (!context.metaEvidence.used) return [];
  const sources = context.sourceReferences.filter(
    (source) =>
      source.sourceType === "META_PERFORMANCE_SNAPSHOT" &&
      source.provenance === "SAVED_REAL_META_SNAPSHOT" &&
      source.sourceReference === context.metaEvidence.snapshotId,
  );
  if (sources.length !== 1) {
    throw new OwnerStrategyExecutionError("META_SOURCE_MANIFEST_INVALID");
  }
  return sources.map((source) => ({
    sourceType: "META_PERFORMANCE_SNAPSHOT" as const,
    sourceReference: source.sourceReference,
    provenance: "SAVED_REAL_META_SNAPSHOT" as const,
    evidenceKind: "REAL" as const,
  }));
}

export class OwnerStrategyExecutionService {
  readonly #executionRepository: OwnerStrategyExecutionRepository;
  readonly #usage: ProviderUsageService;

  constructor(
    readonly database: ApplicationDatabase,
    readonly providerFactory: AdvisoryProviderFactory,
    readonly now: () => string = () => new Date().toISOString(),
    readonly generateId: () => string = randomUUID,
    readonly certificationTemporaryCompanyBrain: TemporaryCompanyBrainCertificationProjectionSetV1 | null = null,
  ) {
    this.#executionRepository = new OwnerStrategyExecutionRepository(database);
    this.#usage = new ProviderUsageService(database);
  }

  async executePreparedRequest(requestId: string): Promise<OwnerStrategyExecutionResult> {
    const prepared = await new SqlOwnerStrategyRepository(this.database).findPreparedByRequestId(
      z.uuid().parse(requestId),
    );
    if (!prepared) throw new OwnerStrategyExecutionError("PREPARED_SESSION_NOT_FOUND");
    return this.#executePrepared(prepared, null);
  }

  async executeClaimedRun(runId: string, leaseOwner: string): Promise<OwnerStrategyExecutionResult> {
    const prepared = await new SqlOwnerStrategyRepository(this.database).findPreparedByRunId(
      z.uuid().parse(runId),
    );
    if (!prepared) throw new OwnerStrategyExecutionError("PREPARED_RUN_NOT_FOUND");
    await this.#executionRepository.assertLease(runId, leaseOwner, this.now());
    return this.#executePrepared(prepared, leaseOwner);
  }

  async #executePrepared(
    prepared: Awaited<ReturnType<SqlOwnerStrategyRepository["findPreparedByRunId"]>> & {},
    leaseOwner: string | null,
  ): Promise<OwnerStrategyExecutionResult> {
    const existing = await this.#executionRepository.successfulOutputs(prepared.run.runId);
    const existingSynthesis = existing.find(
      (value): value is MarketingSynthesisContributionV1 =>
        value.contributionType === "MARKETING_SYNTHESIS",
    );
    if (existingSynthesis) {
      return {
        sessionId: prepared.session.sessionId,
        runId: prepared.run.runId,
        answer: existingSynthesis.answer,
        contributions: existing,
        duplicate: true,
      };
    }
    if (["FAILED", "UNKNOWN_PROVIDER_OUTCOME", "CANCELLED", "SUCCEEDED"].includes(prepared.run.status)) {
      throw new OwnerStrategyExecutionError(
        prepared.run.status === "UNKNOWN_PROVIDER_OUTCOME"
          ? "UNKNOWN_PROVIDER_OUTCOME_REQUIRES_HUMAN_REVIEW"
          : "RUN_NOT_EXECUTABLE",
      );
    }

    await this.#executionRepository.markRunStarted(
      prepared.session.sessionId,
      prepared.run.runId,
      this.now(),
      leaseOwner,
    );
    const guard = leaseOwner === null
      ? async () => undefined
      : async () => this.#executionRepository.assertLease(prepared.run.runId, leaseOwner, this.now());
    const specialistContributions: Array<AdsEvidenceContributionV1 | BrandDirectionContributionV1> = [];
    try {
      await guard();
      if (needsAds(prepared.context.ownerQuestion.content, prepared.context.metaEvidence.used)) {
        specialistContributions.push(
          await this.#executeContribution("ADS_EVIDENCE", prepared.context, [], guard),
        );
      }
      await guard();
      if (needsBrand(prepared.context.ownerQuestion.content)) {
        specialistContributions.push(
          await this.#executeContribution("BRAND_DIRECTION", prepared.context, [], guard),
        );
      }
      await guard();
      const synthesis = await this.#executeContribution(
        "MARKETING_SYNTHESIS",
        prepared.context,
        specialistContributions,
        guard,
      );
      await guard();
      const finishedAt = this.now();
      await this.#executionRepository.markSynthesisReady(
        prepared.session.sessionId,
        prepared.run.runId,
        synthesis.contributionId,
        finishedAt,
        leaseOwner,
      );
      return {
        sessionId: prepared.session.sessionId,
        runId: prepared.run.runId,
        answer: synthesis.answer,
        contributions: [...specialistContributions, synthesis],
        duplicate: false,
      };
    } catch (error) {
      const status = this.#unknownOutcome(error) ? "UNKNOWN_PROVIDER_OUTCOME" : "FAILED";
      await this.#executionRepository.markRunFailed(
        prepared.session.sessionId,
        prepared.run.runId,
        status,
        this.#safeError(error, "ADVISORY_EXECUTION"),
        this.now(),
        leaseOwner,
      );
      throw error;
    }
  }

  async #executeContribution(
    type: "ADS_EVIDENCE",
    context: OwnerStrategyContextV1,
    specialists: [],
    guard?: () => Promise<void>,
  ): Promise<AdsEvidenceContributionV1>;
  async #executeContribution(
    type: "BRAND_DIRECTION",
    context: OwnerStrategyContextV1,
    specialists: [],
    guard?: () => Promise<void>,
  ): Promise<BrandDirectionContributionV1>;
  async #executeContribution(
    type: "MARKETING_SYNTHESIS",
    context: OwnerStrategyContextV1,
    specialists: Array<AdsEvidenceContributionV1 | BrandDirectionContributionV1>,
    guard?: () => Promise<void>,
  ): Promise<MarketingSynthesisContributionV1>;
  async #executeContribution(
    type: ContributionType,
    context: OwnerStrategyContextV1,
    specialists: Array<AdsEvidenceContributionV1 | BrandDirectionContributionV1>,
    guard: () => Promise<void> = async () => undefined,
  ): Promise<StrategyContributionV1> {
    await guard();
    const prior = await this.#executionRepository.contribution(context.runId, type);
    if (prior) {
      if (prior.status === "SUCCEEDED" && prior.output) {
        return contributionDefinitions[type].schema.parse(prior.output) as StrategyContributionV1;
      }
      throw new OwnerStrategyExecutionError(
        prior.status === "UNKNOWN_PROVIDER_OUTCOME"
          ? "UNKNOWN_PROVIDER_OUTCOME_REQUIRES_HUMAN_REVIEW"
          : "CONTRIBUTION_ALREADY_ATTEMPTED",
      );
    }

    let pinnedSpecialists: PinnedSpecialistContributionV1[] = [];
    if (type === "MARKETING_SYNTHESIS") {
      try {
        pinnedSpecialists = await this.#pinSpecialists(context, specialists);
      } catch (error) {
        if (error instanceof MarketingSynthesisAttributionError) {
          throw new OwnerStrategyExecutionError(error.code);
        }
        throw error;
      }
    }

    const definition = contributionDefinitions[type];
    const contributionId = this.generateId();
    const agentPackage = await new AgentPackageLoader(projectRoot).load(definition.packagePath);
    if (!agentPackage.readyForRuntime || agentPackage.manifest.agentId !== definition.agentId) {
      throw new OwnerStrategyExecutionError("CANONICAL_AGENT_PACKAGE_NOT_READY");
    }
    const composed = new AgentInstructionComposer().compose(agentPackage);
    const instructions = {
      ...composed,
      content: `${composed.content}\n\n${advisoryModeInstruction(type, this.certificationTemporaryCompanyBrain !== null)}`,
    };
    const providerDefinition: AdvisoryProviderDefinition = {
      agentId: definition.agentId,
      contributionType: type,
      structuredOutputName: definition.structuredOutputName,
      structuredOutputSchema: toOpenAIStrictJsonSchema(definition.providerSchema),
      advisoryRunId: context.runId,
      contributionId,
    };
    const provider = this.providerFactory.create(providerDefinition);
    const at = this.now();
    const record = OwnerStrategyContributionRecordV1Schema.parse({
      schemaVersion: "1.0.0",
      contributionId,
      runId: context.runId,
      agentId: definition.agentId,
      contributionType: type,
      status: "RUNNING",
      sequence: definition.sequence,
      agentPackageVersion: agentPackage.manifest.packageVersion,
      provider: provider.providerKey,
      model: provider.modelKey,
      providerCallKey: `owner-strategy:${context.runId}:${type}:1`,
      usageCallKey: null,
      reusedFromContributionId: null,
      inputContextDigestSha256: context.contextDigestSha256,
      output: null,
      error: null,
      startedAt: at,
      finishedAt: null,
      createdAt: at,
      updatedAt: at,
    });
    const inserted = await this.#executionRepository.beginContribution(record);
    if (!inserted) throw new OwnerStrategyExecutionError("CONTRIBUTION_CONCURRENTLY_CLAIMED");

    const pinnedSpecialistOutputs = pinnedSpecialists.map((specialist) => specialist.output);
    const input = this.#providerInput(
      type,
      contributionId,
      context,
      type === "MARKETING_SYNTHESIS" ? pinnedSpecialistOutputs : specialists,
    );
    const request: StructuredModelProviderRequest = {
      agentPackage,
      instructions,
      task: {
        id: contributionId,
        title: `Owner Strategy ${type}`,
        taskType: `owner-strategy-${type.toLowerCase().replaceAll("_", "-")}`,
      },
      context: input,
      usageIdentity: {
        agentId: definition.agentId,
        taskId: null,
        campaignId: null,
        advisoryRunId: context.runId,
        contributionId,
        advisoryPurpose: type,
      },
    };
    assertNoSecrets({ instructions, input }, "Owner Strategy provider request");

    let tokenEstimate: ReturnType<typeof estimateAdvisoryProviderInputTokens> | null = null;
    try {
      await guard();
      tokenEstimate = estimateAdvisoryProviderInputTokens({
        type,
        instructions: instructions.content,
        task: request.task,
        context: input,
        structuredOutputSchema: providerDefinition.structuredOutputSchema,
      });
      if (tokenEstimate.hardLimitExceeded) {
        throw new OwnerStrategyExecutionError("ADVISORY_INPUT_TOKEN_HARD_LIMIT_EXCEEDED");
      }
      const raw = await provider.generateStructured(request);
      await this.#persistUsage(provider, context.runId, contributionId, definition.agentId, type);
      await guard();
      let output: StrategyContributionV1;
      if (type === "ADS_EVIDENCE") {
        try {
          output = bindAdsEvidenceProviderOutput({
            raw,
            context,
            contributionId,
            generatedAt: this.now(),
          });
        } catch (error) {
          if (error instanceof MetaAdvisoryEvidenceBindingError) {
            throw new OwnerStrategyExecutionError(error.code);
          }
          throw error;
        }
      } else if (type === "MARKETING_SYNTHESIS") {
        try {
          output = bindMarketingSynthesisProviderOutput({
            raw,
            context,
            contributionId,
            agentPackageVersion: agentPackage.manifest.packageVersion,
            generatedAt: this.now(),
            specialists: pinnedSpecialists,
          });
        } catch (error) {
          if (error instanceof MarketingSynthesisAttributionError) {
            throw new OwnerStrategyExecutionError(error.code);
          }
          throw error;
        }
      } else {
        output = definition.schema.parse(raw) as StrategyContributionV1;
      }
      await this.#verifyOutput(
        type,
        output,
        context,
        pinnedSpecialistOutputs,
        contributionId,
        agentPackage.manifest.packageVersion,
        pinnedSpecialists,
      );
      await guard();
      await this.#executionRepository.succeedContribution(
        contributionId,
        output,
        provider.lastUsageRecord?.callKey ?? null,
        this.now(),
      );
      return output;
    } catch (error) {
      await this.#persistUsage(provider, context.runId, contributionId, definition.agentId, type);
      await guard();
      const status = this.#unknownOutcome(error) ? "UNKNOWN_PROVIDER_OUTCOME" : "FAILED";
      await this.#executionRepository.failContribution(
        contributionId,
        status,
        this.#safeError(error, type, provider, tokenEstimate),
        provider.lastUsageRecord?.callKey ?? null,
        this.now(),
      );
      const diagnostic = this.#safeError(error, type, provider, tokenEstimate);
      await safeExecutionTrace({
        requestId: context.ownerQuestion.messageId,
        employee: definition.agentId,
        workflowState: "OWNER_ADVISORY_FAILED",
        error,
        failureStage: String(diagnostic.failureStage ?? type),
        failureCode: String(diagnostic.failureCode ?? diagnostic.code ?? "ADVISORY_PROVIDER_FAILURE"),
        providerModel: typeof diagnostic.model === "string" ? diagnostic.model : provider.modelKey,
        estimatedInputTokens: typeof diagnostic.estimatedInputTokens === "number" ? diagnostic.estimatedInputTokens : null,
        tokenHardLimitTokens: typeof diagnostic.tokenHardLimitTokens === "number" ? diagnostic.tokenHardLimitTokens : null,
        httpAttempted: typeof diagnostic.httpAttempted === "boolean" ? diagnostic.httpAttempted : null,
        providerHttpStatus: typeof diagnostic.httpStatus === "number" ? diagnostic.httpStatus : null,
      });
      throw error;
    }
  }

  async #pinSpecialists(
    context: OwnerStrategyContextV1,
    specialists: Array<AdsEvidenceContributionV1 | BrandDirectionContributionV1>,
  ): Promise<PinnedSpecialistContributionV1[]> {
    const pinned: PinnedSpecialistContributionV1[] = [];
    for (const expected of specialists) {
      const record = await this.#executionRepository.contribution(
        context.runId,
        expected.contributionType,
      );
      if (!record) {
        throw new MarketingSynthesisAttributionError("SPECIALIST_CONTRIBUTION_NOT_PERSISTED");
      }
      pinned.push(pinPersistedSpecialistContribution({ record, expected, context }));
    }
    return pinned.sort((left, right) => left.record.sequence - right.record.sequence);
  }

  #providerInput(
    type: ContributionType,
    contributionId: string,
    context: OwnerStrategyContextV1,
    specialists: Array<AdsEvidenceContributionV1 | BrandDirectionContributionV1>,
  ): AdvisoryProviderInputV1 {
    const {
      metaPayload: _rawMetaPayload,
      metaEvidenceProjection,
      companyBrain: sourceCompanyBrain,
      ...providerSafeContext
    } = context;
    const companyBrain = buildAdvisoryCompanyBrainProjection({
      source: sourceCompanyBrain,
      contributionType: type,
      ownerQuestion: context.ownerQuestion.content,
    });
    const base = {
      schemaVersion: "1.0.0" as const,
      mode: "OWNER_ADVISORY_READ_ONLY" as const,
      sessionId: context.sessionId,
      runId: context.runId,
      contributionId,
      context: { ...providerSafeContext, companyBrain },
    };
    const temporaryCompanyBrain = type === "ADS_EVIDENCE"
      ? this.certificationTemporaryCompanyBrain?.ads ?? null
      : type === "BRAND_DIRECTION"
        ? this.certificationTemporaryCompanyBrain?.brand ?? null
        : this.certificationTemporaryCompanyBrain?.marketing ?? null;
    if (type === "ADS_EVIDENCE") {
      return AdsAdvisoryProviderInputV1Schema.parse({
        ...base,
        context: {
          ...providerSafeContext,
          companyBrain,
          metaEvidenceProjection,
        },
        contributionType: type,
        agentId: "ads-specialist",
        specialistContributions: [],
        allowedEvidenceSources: allowedMetaEvidenceSources(context),
        metricRequestContract: resolveMetaAnalysisRequestContract({
          question: context.ownerQuestion.content,
          projection: metaEvidenceProjection,
        }),
        certificationTemporaryCompanyBrain: temporaryCompanyBrain,
      });
    }
    if (type === "BRAND_DIRECTION") {
      return BrandAdvisoryProviderInputV1Schema.parse({
        ...base,
        contributionType: type,
        agentId: "brand-ambassador",
        specialistContributions: [],
        certificationTemporaryCompanyBrain: temporaryCompanyBrain,
      });
    }
    return MarketingAdvisoryProviderInputV1Schema.parse({
      ...base,
      contributionType: type,
      agentId: "marketing-manager",
      specialistContributions: specialists,
      certificationTemporaryCompanyBrain: temporaryCompanyBrain,
    });
  }

  async #verifyOutput(
    type: ContributionType,
    output: StrategyContributionV1,
    context: OwnerStrategyContextV1,
    specialists: Array<AdsEvidenceContributionV1 | BrandDirectionContributionV1>,
    contributionId: string,
    packageVersion: string,
    pinnedSpecialists: readonly PinnedSpecialistContributionV1[] = [],
  ): Promise<void> {
    if (
      output.contributionType !== type ||
      output.contributionId !== contributionId ||
      output.sessionId !== context.sessionId ||
      output.runId !== context.runId ||
      output.workingLanguage !== context.workspace.aiWorkingLanguage
    ) {
      throw new OwnerStrategyExecutionError("CONTRIBUTION_IDENTITY_MISMATCH");
    }
    const allowedSources = new Set(context.sourceReferences.map(sourceKey));
    if (output.sourceReferences.some((source) => !allowedSources.has(sourceKey(source)))) {
      throw new OwnerStrategyExecutionError("UNVERIFIED_SOURCE_REFERENCE");
    }
    if (output.contributionType === "ADS_EVIDENCE") {
      if (!sameJson(output.metaEvidence, context.metaEvidence)) {
        throw new OwnerStrategyExecutionError("META_PROVENANCE_MISMATCH");
      }
      const safety = context.metaEvidenceProjection?.leadCplSafety;
      if (
        output.leadCplSafety.leadsAvailable !== Boolean(safety?.leadsAvailable) ||
        output.leadCplSafety.cplAvailable !== Boolean(safety?.cplAvailable)
      ) {
        throw new OwnerStrategyExecutionError("LEAD_CPL_PROVENANCE_MISMATCH");
      }
      const allowedObservationReferences = new Set(
        allowedMetaEvidenceSources(context).map((source) => source.sourceReference),
      );
      if (!context.metaEvidence.used && output.performanceObservations.length > 0) {
        throw new OwnerStrategyExecutionError("UNAVAILABLE_META_EVIDENCE_CLAIMED");
      }
      for (const observation of output.performanceObservations) {
        if (
          context.metaEvidence.used &&
          !allowedObservationReferences.has(observation.sourceReference)
        ) {
          throw new OwnerStrategyExecutionError("META_OBSERVATION_SOURCE_MISMATCH");
        }
        if (
          !context.metaEvidence.used &&
          (observation.value !== null || observation.provenance !== "UNAVAILABLE")
        ) {
          throw new OwnerStrategyExecutionError("UNAVAILABLE_META_EVIDENCE_CLAIMED");
        }
        if (
          ["leads", "cpl"].includes(observation.metric.toLowerCase()) &&
          ((observation.metric.toLowerCase() === "leads" && !safety?.leadsAvailable) ||
            (observation.metric.toLowerCase() === "cpl" && !safety?.cplAvailable)) &&
          (observation.value !== null || observation.provenance !== "UNAVAILABLE")
        ) {
          throw new OwnerStrategyExecutionError("UNVERIFIED_LEAD_CPL_VALUE");
        }
        const projection = context.metaEvidenceProjection;
        if (context.metaEvidence.used) {
          const projectedRow = projection && projection.accountTotals.evidenceKey === observation.evidenceKey
            ? { level: "account" as const, ...projection.accountTotals }
            : projection?.decisionRows.find((row) => row.evidenceKey === observation.evidenceKey);
          const projectedMetric = projectedRow?.metrics[
            observation.metric as keyof typeof projectedRow.metrics
          ];
          const expectedLevel = projectedRow?.level === "account"
            ? "ACCOUNT"
            : projectedRow?.level === "campaign"
              ? "CAMPAIGN"
              : projectedRow?.level === "adset"
                ? "AD_SET"
                : projectedRow?.level === "ad"
                  ? "AD"
                  : null;
          if (
            !projection ||
            !observation.evidenceKey ||
            observation.projectionDigestSha256 !== projection.projectionDigestSha256 ||
            observation.evidenceMappingDigestSha256 !== metaEvidenceKeyMappingDigest(projection) ||
            !projectedRow ||
            !projectedMetric ||
            observation.entityLevel !== expectedLevel ||
            observation.entityId !== projectedRow.entityId ||
            observation.value !== projectedMetric.value ||
            observation.provenance !== projectedMetric.provenance ||
            observation.sourceReference !== projection.source.sourceReference
          ) {
            throw new OwnerStrategyExecutionError("SYSTEM_BOUND_META_PROVENANCE_MISMATCH");
          }
        }
      }
    }
    if (output.contributionType === "MARKETING_SYNTHESIS") {
      const answer = output.answer;
      if (
        answer.workingLanguage !== context.workspace.aiWorkingLanguage ||
        !sameJson(answer.metaEvidence, context.metaEvidence) ||
        answer.companyBrainVersion.id !== context.companyBrain.versionId ||
        answer.companyBrainVersion.versionNumber !== context.companyBrain.versionNumber ||
        answer.companyBrainVersion.checksumSha256 !== context.companyBrain.checksumSha256
      ) {
        throw new OwnerStrategyExecutionError("SYNTHESIS_PROVENANCE_MISMATCH");
      }
      if (answer.sourceReferences.some((source) => !allowedSources.has(sourceKey(source)))) {
        throw new OwnerStrategyExecutionError("SYNTHESIS_SOURCE_MISMATCH");
      }
      try {
        verifySystemBoundMarketingAttribution({
          output,
          context,
          contributionId,
          agentPackageVersion: packageVersion,
          specialists: pinnedSpecialists,
        });
      } catch (error) {
        if (error instanceof MarketingSynthesisAttributionError) {
          throw new OwnerStrategyExecutionError(error.code);
        }
        throw error;
      }
    }
  }

  async #persistUsage(
    provider: AdvisoryProviderAdapter,
    runId: string,
    contributionId: string,
    agentId: string,
    purpose: ContributionType,
  ): Promise<void> {
    const usage = provider.lastUsageRecord;
    if (!usage) return;
    if (
      usage.advisoryRunId !== runId ||
      usage.contributionId !== contributionId ||
      usage.agentKey !== agentId ||
      usage.advisoryPurpose !== purpose ||
      usage.taskId !== null ||
      usage.campaignId !== null
    ) {
      throw new OwnerStrategyExecutionError("PROVIDER_USAGE_CORRELATION_INVALID");
    }
    await this.#usage.ingest(usage);
  }

  #unknownOutcome(error: unknown): boolean {
    if (error instanceof AdvisoryUnknownProviderOutcomeError) return true;
    return error instanceof OpenAIProviderError &&
      error.transportDiagnostics?.httpRequestAttempted === true &&
      error.transportDiagnostics.httpStatus === null;
  }

  #safeError(
    error: unknown,
    stage: string,
    provider?: AdvisoryProviderAdapter,
    tokenEstimate?: ReturnType<typeof estimateAdvisoryProviderInputTokens> | null,
  ): Record<string, unknown> {
    return advisoryFailureDiagnostics(error, stage, provider, tokenEstimate);
  }
}
