import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { OwnerStrategyContextService } from "../../core/advisory/services/owner-strategy-context.service.js";
import { resolveMetaAnalysisRequestContract } from "../../core/advisory/intent/meta-analysis-metric-requirements.js";
import { buildAdvisoryCompanyBrainProjection } from "../../core/advisory/services/advisory-company-brain-projection.service.js";
import {
  AdvisoryUnknownProviderOutcomeError,
  OwnerStrategyExecutionError,
  OwnerStrategyExecutionService,
} from "../../core/advisory/services/owner-strategy-execution.service.js";
import {
  MarketingSynthesisAttributionError,
  pinPersistedSpecialistContribution,
  synthesisInputDigest,
} from "../../core/advisory/services/marketing-synthesis-attribution.service.js";
import { ControlledAdvisoryProviderFactory } from "../../core/advisory/providers/controlled-advisory-provider.adapter.js";
import { OwnerStrategyExecutionRepository } from "../../core/advisory/repositories/owner-strategy-execution.repository.js";
import { OpenAIProviderError } from "../../core/agent-runtime/providers/openai-responses-provider.adapter.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import { SqlConversationService } from "../../core/conversations/services/sql-conversation.service.js";
import {
  DeploymentConfigurationV1Schema,
  PortableConfigurationDefaults,
} from "../../core/deployment-config/configuration.js";
import type { ApplicationDatabase } from "../../database/database.js";
import { MetaRepository } from "../../integrations/meta-ads/repository.js";
import { dateRangeForPreset } from "../../integrations/meta-ads/performance-service.js";
import {
  AdsAdvisoryProviderInputV1Schema,
  AdvisoryProviderInputV1Schema,
  type AdvisoryProviderInputV1,
} from "../../schemas/advisory/v1/advisory-provider.schema.js";
import type { MetaPerformanceSnapshot } from "../../schemas/meta/v1/meta.schema.js";
import {
  AdsEvidenceContributionV1Schema,
  BrandDirectionContributionV1Schema,
  type AdsEvidenceContributionV1,
  type BrandDirectionContributionV1,
  type MarketingSynthesisContributionV1,
} from "../../schemas/advisory/v1/strategy-contribution.schema.js";
import type { MarketingSynthesisProviderOutputV1 } from "../../schemas/advisory/v1/marketing-synthesis-provider-output.schema.js";
import { MarketingSynthesisProviderOutputV1Schema } from "../../schemas/advisory/v1/marketing-synthesis-provider-output.schema.js";
import { companyBrainContent } from "../fixtures/phase-04.js";
import { createBaseWorkflow, createTestDatabase } from "../helpers/workflow-test-context.js";

const NOW = "2026-09-23T06:00:00.000Z";
const AD_ACCOUNT_ID = "1234567890123456";

function metric(value: number | null, source: string | null = null) {
  return value === null
    ? { value: null, provenance: "UNAVAILABLE" as const, source: null }
    : { value, provenance: "META_RAW" as const, source };
}

async function businessCounts(database: ApplicationDatabase) {
  const result = await database.query<{
    campaigns: number;
    tasks: number;
    approvals: number;
    handoffs: number;
  }>(`SELECT
    (SELECT count(*)::int FROM campaigns) AS campaigns,
    (SELECT count(*)::int FROM tasks) AS tasks,
    (SELECT count(*)::int FROM approvals) AS approvals,
    (SELECT count(*)::int FROM handoffs) AS handoffs`);
  return result.rows[0]!;
}

async function phase3Fixture(options: {
  withMeta?: boolean;
  question?: string;
  largeCompanyBrain?: boolean;
} = {}) {
  const database = await createTestDatabase();
  const base = await createBaseWorkflow(database);
  const brainRuntime = new CompanyBrainRuntimeService(database, { now: () => NOW });
  const brainContent = companyBrainContent("Phase Three");
  if (options.largeCompanyBrain) {
    brainContent.restrictions = Array.from({ length: 200 }, (_, index) =>
      `限制 ${index + 1}：广告与营销结论必须来自已确认 Company Brain 或真实 Provider evidence。`);
    brainContent.callsToAction = Array.from({ length: 138 }, (_, index) =>
      `行动 ${index + 1}：只使用当前 Human 已确认的业务方向。`);
    brainContent.evidenceAndProof = Array.from({ length: 114 }, (_, index) =>
      `证据 ${index + 1}：不得把 Messaging、Click 或 Engagement 冒充 Lead。`);
  }
  const draft = await brainRuntime.createDraft(base.companyBrainId, brainContent);
  await brainRuntime.activate(base.companyBrainId, draft.versionNumber);
  const configuration = DeploymentConfigurationV1Schema.parse({
    ...PortableConfigurationDefaults,
    profile: { ...PortableConfigurationDefaults.profile, timezone: "Asia/Kuala_Lumpur" },
    language: { interface: "zh", aiWorking: "zh" },
    business: { currency: "MYR" },
  });
  await database.query(
    "INSERT INTO deployment_configuration(singleton,content,revision) VALUES(true,$1::jsonb,1)",
    [JSON.stringify(configuration)],
  );
  const conversationId = randomUUID();
  const requestMessageId = randomUUID();
  const requestId = randomUUID();
  const question = options.question ?? "根据我最近30天的广告表现，我10月份应该如何推广 AI Business System？Content 和 Ads 应该怎样安排？";
  const conversations = new SqlConversationService(database);
  await conversations.create({
    schemaVersion: "1.0.0",
    id: conversationId,
    campaignId: null,
    taskId: null,
    conversationType: "AI_TEAM",
    workspaceAgentId: null,
    title: "Phase 3 controlled advisory",
    status: "OPEN",
    metadata: {},
    createdAt: "2026-09-23T05:00:00.000Z",
    updatedAt: NOW,
  });
  await conversations.appendMessage({
    schemaVersion: "1.0.0",
    id: randomUUID(),
    conversationId,
    senderType: "HUMAN",
    senderId: "owner",
    content: "Business System 的目标是帮助小企业建立可执行的 AI 工作流程。",
    assetReferenceIds: [],
    metadata: {},
    createdAt: "2026-09-23T05:10:00.000Z",
  });
  await conversations.appendMessage({
    schemaVersion: "1.0.0",
    id: requestMessageId,
    conversationId,
    senderType: "HUMAN",
    senderId: "owner",
    content: question,
    assetReferenceIds: [],
    metadata: {},
    createdAt: "2026-09-23T05:30:00.000Z",
  });

  if (options.withMeta !== false) {
    const meta = new MetaRepository(database);
    const workspaceId = await meta.deploymentWorkspaceId();
    const connection = await meta.prepare(workspaceId, {
      adAccountId: AD_ACCOUNT_ID,
      businessId: null,
      graphVersion: "v26.0",
    });
    assert.ok(connection);
    const dateRange = dateRangeForPreset(30, "Asia/Kuala_Lumpur", new Date(NOW));
    const snapshot: MetaPerformanceSnapshot = {
    schemaVersion: "1.0.0",
    snapshotId: randomUUID(),
    workspaceId,
    connectionId: connection.connectionId,
    adAccountId: AD_ACCOUNT_ID,
    accountName: "Portable Test Ad Account",
    accountTimezone: "Asia/Kuala_Lumpur",
    capturedAt: "2026-09-23T05:45:00.000Z",
    evidenceKind: "REAL",
    dateRange,
    entities: [
      {
        level: "account",
        id: AD_ACCOUNT_ID,
        name: "Portable Test Ad Account",
        objective: null,
        campaignId: null,
        adSetId: null,
        status: "ACTIVE",
        effectiveStatus: "ACTIVE",
        statusProvenance: "META_RAW",
        creativeAssetReference: null,
        dateRange,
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
    ],
    };
    await meta.save(snapshot);
  }
  const prepared = await new OwnerStrategyContextService(database, () => NOW).prepare({
    requestId,
    conversationId,
    requestMessageId,
    ownerQuestion: question,
  });
  return { database, base, requestId, prepared };
}

function outputFor(inputValue: unknown) {
  const input = AdvisoryProviderInputV1Schema.parse(inputValue);
  const sources = input.context.sourceReferences;
  const common = {
    schemaVersion: "1.0.0" as const,
    contributionId: input.contributionId,
    sessionId: input.sessionId,
    runId: input.runId,
    workingLanguage: input.context.workspace.aiWorkingLanguage,
    sourceReferences: sources,
    generatedAt: NOW,
    metadata: {},
  };
  if (input.contributionType === "ADS_EVIDENCE") {
    const projection = input.context.metaEvidenceProjection;
    assert.ok(projection);
    return {
      schemaVersion: "1.0.0" as const,
      contributionType: "ADS_EVIDENCE" as const,
      agentId: "ads-specialist" as const,
      workingLanguage: input.context.workspace.aiWorkingLanguage,
      evidenceObservations: [
        {
          evidenceKey: projection.accountTotals.evidenceKey,
          metric: "spend" as const,
          observation: "账户广告花费有真实 Meta 证据。",
          implication: "可依据已验证花费安排受控测试。",
        },
        {
          evidenceKey: projection.accountTotals.evidenceKey,
          metric: "leads" as const,
          observation: "Lead 目前不可用。",
          implication: "不得声称 Lead 或 CPL。",
        },
      ],
      findings: ["近30天广告有可用的 Spend 与点击表现证据。"],
      recommendations: ["先以已验证指标规划测试节奏，不推断 Lead。"],
      limitations: ["Lead 与 CPL 尚无已验证映射。"],
      leadCplSafetyStatement: "Lead 与 CPL 保持不可用，未把通用 Results 当作 Lead。",
      writeCapabilityUsed: false as const,
      metaActionsExecuted: false as const,
    };
  }
  if (input.contributionType === "BRAND_DIRECTION") {
    return {
      ...common,
      contributionType: "BRAND_DIRECTION" as const,
      agentId: "brand-ambassador" as const,
      audienceInterpretation: ["面向需要建立 AI 工作流程的小企业经营者。"],
      contentPillars: ["业务流程诊断", "AI 员工协作", "Owner 审批控制"],
      channelDirections: ["用短内容解释痛点，用长内容展示完整流程。"],
      creativeGuardrails: ["不使用未经证实的业绩承诺。"],
      productionPrompts: [{ kind: "VIDEO_PROMPT", prompt: "文字版三十秒课堂流程制作提示词。" }],
      assumptions: ["Owner 希望以教育型内容建立信任。"],
      unknowns: ["具体十月活动日期仍需 Owner 确认。"],
      assetsGenerated: false as const,
    } satisfies BrandDirectionContributionV1;
  }
  const ads = input.specialistContributions.find(
    (value): value is AdsEvidenceContributionV1 => value.contributionType === "ADS_EVIDENCE",
  );
  const brand = input.specialistContributions.find(
    (value): value is BrandDirectionContributionV1 => value.contributionType === "BRAND_DIRECTION",
  );
  return {
    schemaVersion: "1.0.0" as const,
    workingLanguage: input.context.workspace.aiWorkingLanguage,
    answer: {
      schemaVersion: "1.0.0" as const,
      workingLanguage: input.context.workspace.aiWorkingLanguage,
      title: "十月 Business System 推广策略",
      executiveSummary: "以教育型内容建立信任，并以真实广告指标安排小规模测试。",
      businessContextUsed: ["Company Brain", "近30天 REAL Meta snapshot"],
      recommendedStrategy: "先解释业务痛点，再展示 AI Team 流程，并以受控广告测试验证信息角度。",
      priorityActions: [
        { priority: 1, action: "确认十月核心受众", rationale: "避免模型猜测受众。", ownerDecisionRequired: true },
      ],
      contentStrategy: { summary: brand ? "教育优先。" : "本次仅执行广告数据分析。", directions: brand?.contentPillars ?? [] },
      adsStrategy: {
        summary: "以现有真实指标为证据规划测试。",
        recommendations: ads?.recommendations ?? ["本次没有请求广告分析。"],
        evidenceLimitations: ads?.limitations ?? ["本次没有使用 Meta 广告资料。"],
      },
      measurementPlan: [
        { metric: "CTR", target: null, dataSource: "REAL Meta snapshot", limitation: "Lead/CPL unavailable" },
      ],
      assumptions: brand?.assumptions ?? [],
      unknowns: brand?.unknowns ?? [],
      risks: ["在 Lead 定义确认前不得声称 CPL。"],
      ownerDecisionsRequired: ["确认受众与十月日期。"],
      campaignProposal: {
        suggestedName: "Business System 十月教育推广",
        suggestedObjective: "建立认知并验证内容与广告信息角度。",
      },
    },
  } satisfies MarketingSynthesisProviderOutputV1;
}

test("Phase 3 executes Ads → Brand → Marketing through the controlled provider and persists exact attribution", async () => {
  const fixture = await phase3Fixture();
  try {
    const sequence: string[] = [];
    const instructionEvidence: Array<{ agentId: string; content: string; schemaType: unknown }> = [];
    let marketingInput: AdvisoryProviderInputV1 | null = null;
    const factory = new ControlledAdvisoryProviderFactory((definition, request) => {
      sequence.push(definition.contributionType);
      instructionEvidence.push({
        agentId: request.agentPackage.manifest.agentId,
        content: request.instructions.content,
        schemaType: definition.structuredOutputSchema.type,
      });
      const input = AdvisoryProviderInputV1Schema.parse(request.context);
      assert.equal("metaPayload" in input.context, false);
      assert.equal(input.certificationTemporaryCompanyBrain, null);
      if (input.contributionType === "ADS_EVIDENCE") {
        assert.ok(input.context.metaEvidenceProjection);
        assert.deepEqual(input.allowedEvidenceSources, [{
          sourceType: "META_PERFORMANCE_SNAPSHOT",
          sourceReference: input.context.metaEvidence.snapshotId,
          provenance: "SAVED_REAL_META_SNAPSHOT",
          evidenceKind: "REAL",
        }]);
        assert.equal(
          request.instructions.content.includes("the application binds those authoritative facts"),
          true,
        );
        assert.equal(request.instructions.content.includes("copy sourceReference byte-for-byte"), false);
      }
      if (input.contributionType === "BRAND_DIRECTION") {
        assert.equal("metaEvidenceProjection" in input.context, false);
      }
      if (input.contributionType === "MARKETING_SYNTHESIS") {
        assert.equal("metaEvidenceProjection" in input.context, false);
      }
      if (input.contributionType === "MARKETING_SYNTHESIS") marketingInput = input;
      return outputFor(input);
    }, () => NOW);
    const before = await businessCounts(fixture.database);
    const service = new OwnerStrategyExecutionService(fixture.database, factory, () => NOW);
    const result = await service.executePreparedRequest(fixture.requestId);
    const after = await businessCounts(fixture.database);

    assert.deepEqual(sequence, ["ADS_EVIDENCE", "BRAND_DIRECTION", "MARKETING_SYNTHESIS"]);
    assert.deepEqual(instructionEvidence.map((value) => value.agentId), [
      "ads-specialist",
      "brand-ambassador",
      "marketing-manager",
    ]);
    assert.equal(instructionEvidence.every((value) => value.content.includes("SOURCE_BOUNDARY")), true);
    assert.equal(instructionEvidence.every((value) => value.content.includes("OWNER_ADVISORY_MODE_V1")), true);
    assert.equal(instructionEvidence.every((value) => value.schemaType === "object"), true);
    assert.equal(result.duplicate, false);
    assert.equal(result.contributions.length, 3);
    assert.equal(result.answer.contributors.length, 3);
    assert.match(result.answer.synthesisInputDigestSha256 ?? "", /^[a-f0-9]{64}$/);
    assert.deepEqual(
      result.answer.contributors.map((contributor) => contributor.contributionType),
      ["ADS_EVIDENCE", "BRAND_DIRECTION", "MARKETING_SYNTHESIS"],
    );
    assert.equal(result.answer.contributors.every(
      (contributor) =>
        contributor.advisoryRunId === result.runId &&
        contributor.advisorySessionId === result.sessionId &&
        /^[a-f0-9]{64}$/.test(contributor.inputContextDigestSha256 ?? "") &&
        /^[a-f0-9]{64}$/.test(contributor.outputDigestSha256 ?? ""),
    ), true);
    assert.deepEqual(after, before);
    assert.ok(marketingInput);
    const capturedMarketing = marketingInput as unknown as Extract<
      AdvisoryProviderInputV1,
      { contributionType: "MARKETING_SYNTHESIS" }
    >;
    assert.deepEqual(
      capturedMarketing.specialistContributions,
      result.contributions.slice(0, 2),
    );

    const rows = await fixture.database.query<{
      type: string;
      status: string;
      output: unknown;
      usageCallKey: string | null;
      contributionId: string;
      agentId: string;
      agentPackageVersion: string;
      inputContextDigestSha256: string;
    }>(`SELECT contribution_type AS type,status,output,usage_call_key AS "usageCallKey"
      ,contribution_id AS "contributionId",agent_id AS "agentId",
      agent_package_version AS "agentPackageVersion",
      input_context_digest_sha256 AS "inputContextDigestSha256"
      FROM owner_strategy_contributions WHERE run_id=$1 ORDER BY sequence`, [result.runId]);
    assert.deepEqual(rows.rows.map((row) => row.type), sequence);
    assert.deepEqual(rows.rows.map((row) => row.status), ["SUCCEEDED", "SUCCEEDED", "SUCCEEDED"]);
    assert.equal(rows.rows.every((row) => row.output !== null && row.usageCallKey !== null), true);
    assert.deepEqual(rows.rows[2]?.output, result.contributions[2]);
    assert.deepEqual(
      capturedMarketing.specialistContributions,
      rows.rows.slice(0, 2).map((row) => row.output),
    );
    assert.deepEqual(
      result.answer.contributors.map((contributor) => ({
        agentId: contributor.agentId,
        contributionId: contributor.contributionId,
        agentPackageVersion: contributor.agentPackageVersion,
        contributionType: contributor.contributionType,
        advisoryRunId: contributor.advisoryRunId,
        inputContextDigestSha256: contributor.inputContextDigestSha256,
      })),
      rows.rows.map((row) => ({
        agentId: row.agentId,
        contributionId: row.contributionId,
        agentPackageVersion: row.agentPackageVersion,
        contributionType: row.type,
        advisoryRunId: result.runId,
        inputContextDigestSha256: row.inputContextDigestSha256,
      })),
    );

    const session = await fixture.database.query<{
      status: string;
      finalContributionId: string | null;
      finalResponseMessageId: string | null;
      phase: string;
      runStatus: string;
    }>(`SELECT s.status,s.final_contribution_id AS "finalContributionId",
      s.final_response_message_id AS "finalResponseMessageId",s.metadata->>'phase' AS phase,
      r.status AS "runStatus" FROM owner_strategy_sessions s
      JOIN owner_strategy_runs r ON r.session_id=s.session_id WHERE s.session_id=$1`, [result.sessionId]);
    assert.equal(session.rows[0]?.status, "RUNNING");
    assert.equal(session.rows[0]?.phase, "SYNTHESIS_READY");
    assert.equal(session.rows[0]?.runStatus, "SUCCEEDED");
    assert.equal(session.rows[0]?.finalContributionId, result.contributions[2]?.contributionId);
    assert.equal(session.rows[0]?.finalResponseMessageId, null);

    const usage = await fixture.database.query<{ record: Record<string, unknown> }>(
      "SELECT record FROM provider_usage_records ORDER BY record->>'advisoryPurpose'",
    );
    assert.equal(usage.rows.length, 3);
    for (const row of usage.rows) {
      assert.equal(row.record.advisoryRunId, result.runId);
      assert.equal(typeof row.record.contributionId, "string");
      assert.equal(row.record.taskId, null);
      assert.equal(row.record.campaignId, null);
      assert.equal(row.record.inputTokens, 120);
      assert.equal(row.record.cachedInputTokens, 20);
      assert.equal(row.record.outputTokens, 80);
      assert.equal(row.record.totalTokens, 200);
      assert.equal(row.record.estimatedCostUsd, 0);
      assert.equal(row.record.billingCurrency, "USD");
      assert.equal(row.record.outcome, "success");
    }

    const second = await service.executePreparedRequest(fixture.requestId);
    assert.equal(second.duplicate, true);
    assert.equal(
      second.answer.synthesisInputDigestSha256,
      result.answer.synthesisInputDigestSha256,
    );
    assert.deepEqual(second.answer.contributors, result.answer.contributors);
    assert.equal(factory.providers.reduce((sum, provider) => sum + provider.calls, 0), 3);
    const usageAfter = await fixture.database.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM provider_usage_records",
    );
    assert.equal(usageAfter.rows[0]?.count, 3);
  } finally {
    await fixture.database.close();
  }
});

test("Owner UAT exact 7-day Ads request stays within the provider hard limit with a full authoritative Brain", async () => {
  const fixture = await phase3Fixture({
    question: "总结一下最近7天的广告分析",
    largeCompanyBrain: true,
  });
  try {
    const sequence: string[] = [];
    const factory = new ControlledAdvisoryProviderFactory((definition, request) => {
      sequence.push(definition.contributionType);
      const input = AdvisoryProviderInputV1Schema.parse(request.context);
      assert.equal("content" in input.context.companyBrain, false);
      assert.equal(input.context.companyBrain.facts.length <= 20, true);
      assert.equal(input.context.companyBrain.omissionManifest.omittedFactCount > 0, true);
      assert.equal(input.context.companyBrain.safety.omittedFactsAreUnknown, true);
      if (input.contributionType === "ADS_EVIDENCE") {
        assert.equal(input.metricRequestContract.mode, "GENERAL_ADS_ANALYSIS");
        assert.deepEqual(input.metricRequestContract.unavailableRequestedMetrics, []);
        assert.deepEqual(input.metricRequestContract.unavailableOptionalMetrics, ["leads", "cpl"]);
        assert.equal(input.metricRequestContract.missingOptionalMetricsBlockWholeAnalysis, false);
      }
      return outputFor(input);
    }, () => NOW);
    const result = await new OwnerStrategyExecutionService(
      fixture.database,
      factory,
      () => NOW,
    ).executePreparedRequest(fixture.requestId);
    assert.equal(result.answer.workingLanguage, "zh");
    assert.deepEqual(sequence, ["ADS_EVIDENCE", "MARKETING_SYNTHESIS"]);
    assert.equal(result.contributions[0]?.contributionType, "ADS_EVIDENCE");
    assert.equal(
      (result.contributions[0] as AdsEvidenceContributionV1).leadCplSafety.leadsAvailable,
      false,
    );
  } finally {
    await fixture.database.close();
  }
});

test("Phase 3 system-binds exact Meta provenance without asking the provider for opaque references", async () => {
  const fixture = await phase3Fixture();
  try {
    const factory = new ControlledAdvisoryProviderFactory((_definition, request) => outputFor(request.context), () => NOW);
    const result = await new OwnerStrategyExecutionService(
      fixture.database,
      factory,
      () => NOW,
    ).executePreparedRequest(fixture.requestId);
    const ads = AdsEvidenceContributionV1Schema.parse(result.contributions[0]);
    const projection = fixture.prepared.context.metaEvidenceProjection;
    assert.ok(projection);
    assert.equal(ads.performanceObservations.every(
      (observation) => observation.sourceReference === projection.source.sourceReference,
    ), true);
    assert.equal(ads.performanceObservations.every(
      (observation) => observation.projectionDigestSha256 === projection.projectionDigestSha256,
    ), true);
  } finally {
    await fixture.database.close();
  }
});

test("Ads provider input rejects MOCK, HISTORICAL, wrong, or missing evidence manifests", async () => {
  const fixture = await phase3Fixture();
  try {
    const {
      metaPayload: _rawMetaPayload,
      metaEvidenceProjection,
      companyBrain: sourceCompanyBrain,
      ...providerSafeContext
    } = fixture.prepared.context;
    const companyBrain = buildAdvisoryCompanyBrainProjection({
      source: sourceCompanyBrain,
      contributionType: "ADS_EVIDENCE",
      ownerQuestion: fixture.prepared.context.ownerQuestion.content,
    });
    const base = {
      schemaVersion: "1.0.0",
      mode: "OWNER_ADVISORY_READ_ONLY",
      sessionId: fixture.prepared.context.sessionId,
      runId: fixture.prepared.context.runId,
      contributionId: randomUUID(),
      context: { ...providerSafeContext, companyBrain, metaEvidenceProjection },
      contributionType: "ADS_EVIDENCE",
      agentId: "ads-specialist",
      specialistContributions: [],
      metricRequestContract: resolveMetaAnalysisRequestContract({
        question: fixture.prepared.context.ownerQuestion.content,
        projection: metaEvidenceProjection,
      }),
    };
    const exact = fixture.prepared.context.metaEvidence.snapshotId;
    assert.ok(exact);
    assert.equal(AdsAdvisoryProviderInputV1Schema.safeParse({
      ...base,
      allowedEvidenceSources: [{
        sourceType: "META_PERFORMANCE_SNAPSHOT",
        sourceReference: exact,
        provenance: "SAVED_REAL_META_SNAPSHOT",
        evidenceKind: "REAL",
      }],
    }).success, true);
    for (const allowedEvidenceSources of [
      [],
      [{ sourceType: "META_PERFORMANCE_SNAPSHOT", sourceReference: randomUUID(), provenance: "SAVED_REAL_META_SNAPSHOT", evidenceKind: "REAL" }],
      [{ sourceType: "META_PERFORMANCE_SNAPSHOT", sourceReference: exact, provenance: "SAVED_REAL_META_SNAPSHOT", evidenceKind: "MOCK" }],
      [{ sourceType: "META_PERFORMANCE_SNAPSHOT", sourceReference: exact, provenance: "HISTORICAL", evidenceKind: "REAL" }],
    ]) {
      assert.equal(AdsAdvisoryProviderInputV1Schema.safeParse({
        ...base,
        allowedEvidenceSources,
      }).success, false);
    }
  } finally {
    await fixture.database.close();
  }
});

test("Phase 3 cannot fabricate an Ads observation when Meta evidence is unavailable", async () => {
  const fixture = await phase3Fixture({
    withMeta: false,
    question: "请分析广告策略，但目前没有保存的 Meta 数据。",
  });
  try {
    const factory = new ControlledAdvisoryProviderFactory((definition, request) => {
      const input = AdvisoryProviderInputV1Schema.parse(request.context);
      assert.equal(definition.contributionType, "ADS_EVIDENCE");
      assert.equal(input.contributionType, "ADS_EVIDENCE");
      assert.deepEqual(input.allowedEvidenceSources, []);
      return {
        schemaVersion: "1.0.0",
        contributionType: "ADS_EVIDENCE",
        agentId: "ads-specialist",
        workingLanguage: input.context.workspace.aiWorkingLanguage,
        evidenceObservations: [{
          evidenceKey: "META_E999",
          metric: "spend",
          observation: "Invented observation.",
          implication: "Must be rejected.",
        }],
        findings: [],
        recommendations: [],
        limitations: ["Meta evidence is unavailable."],
        leadCplSafetyStatement: "Lead and CPL remain unavailable.",
        writeCapabilityUsed: false,
        metaActionsExecuted: false,
      };
    }, () => NOW);
    await assert.rejects(
      () => new OwnerStrategyExecutionService(
        fixture.database,
        factory,
        () => NOW,
      ).executePreparedRequest(fixture.requestId),
      (error: unknown) => error instanceof OwnerStrategyExecutionError &&
        error.code === "UNAVAILABLE_META_EVIDENCE_CLAIMED",
    );
  } finally {
    await fixture.database.close();
  }
});

test("Phase 3 invalid Ads output fails safely before Brand/Marketing and cannot auto-replay", async () => {
  const fixture = await phase3Fixture();
  try {
    const sequence: string[] = [];
    const factory = new ControlledAdvisoryProviderFactory((definition) => {
      sequence.push(definition.contributionType);
      return {};
    }, () => NOW);
    const before = await businessCounts(fixture.database);
    const service = new OwnerStrategyExecutionService(fixture.database, factory, () => NOW);
    await assert.rejects(() => service.executePreparedRequest(fixture.requestId));
    await assert.rejects(
      () => service.executePreparedRequest(fixture.requestId),
      (error: unknown) => error instanceof OwnerStrategyExecutionError && error.code === "RUN_NOT_EXECUTABLE",
    );
    assert.deepEqual(sequence, ["ADS_EVIDENCE"]);
    assert.deepEqual(await businessCounts(fixture.database), before);
    const state = await fixture.database.query<{
      contributionStatus: string;
      runStatus: string;
      sessionStatus: string;
      contributions: number;
      usage: number;
    }>(`SELECT c.status AS "contributionStatus",r.status AS "runStatus",s.status AS "sessionStatus",
      (SELECT count(*)::int FROM owner_strategy_contributions) AS contributions,
      (SELECT count(*)::int FROM provider_usage_records) AS usage
      FROM owner_strategy_contributions c JOIN owner_strategy_runs r ON r.run_id=c.run_id
      JOIN owner_strategy_sessions s ON s.session_id=r.session_id`);
    assert.deepEqual(state.rows[0], {
      contributionStatus: "FAILED",
      runStatus: "FAILED",
      sessionStatus: "FAILED",
      contributions: 1,
      usage: 1,
    });
  } finally {
    await fixture.database.close();
  }
});

test("Phase 3 specialist failure prevents false attribution and Marketing execution", async () => {
  const fixture = await phase3Fixture();
  try {
    const sequence: string[] = [];
    const factory = new ControlledAdvisoryProviderFactory((definition, request) => {
      sequence.push(definition.contributionType);
      if (definition.contributionType === "BRAND_DIRECTION") return { invalid: true };
      return outputFor(request.context);
    }, () => NOW);
    await assert.rejects(() => new OwnerStrategyExecutionService(
      fixture.database,
      factory,
      () => NOW,
    ).executePreparedRequest(fixture.requestId));
    assert.deepEqual(sequence, ["ADS_EVIDENCE", "BRAND_DIRECTION"]);
    const rows = await fixture.database.query<{ type: string; status: string }>(
      "SELECT contribution_type AS type,status FROM owner_strategy_contributions ORDER BY sequence",
    );
    assert.deepEqual(rows.rows, [
      { type: "ADS_EVIDENCE", status: "SUCCEEDED" },
      { type: "BRAND_DIRECTION", status: "FAILED" },
    ]);
    const final = await fixture.database.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM owner_strategy_contributions WHERE contribution_type='MARKETING_SYNTHESIS'",
    );
    assert.equal(final.rows[0]?.count, 0);
  } finally {
    await fixture.database.close();
  }
});

test("Marketing provider cannot invent or override authoritative contributor identity", async () => {
  const fixture = await phase3Fixture();
  try {
    const factory = new ControlledAdvisoryProviderFactory((definition, request) => {
      const output = outputFor(request.context);
      if (definition.contributionType !== "MARKETING_SYNTHESIS") return output;
      assert.equal(MarketingSynthesisProviderOutputV1Schema.safeParse(output).success, true);
      const invented = {
        ...output,
        contributors: [{
          agentId: "ads-specialist",
          contributionId: randomUUID(),
          agentPackageVersion: "999.0.0",
        }],
      };
      assert.equal(MarketingSynthesisProviderOutputV1Schema.safeParse(invented).success, false);
      assert.equal(MarketingSynthesisProviderOutputV1Schema.safeParse({
        ...output,
        contributionId: randomUUID(),
      }).success, false);
      assert.equal(MarketingSynthesisProviderOutputV1Schema.safeParse({
        ...output,
        agentPackageVersion: "999.0.0",
      }).success, false);
      return invented;
    }, () => NOW);
    await assert.rejects(
      () => new OwnerStrategyExecutionService(
        fixture.database,
        factory,
        () => NOW,
      ).executePreparedRequest(fixture.requestId),
    );
    const state = await fixture.database.query<{
      marketingStatus: string;
      finalContributionId: string | null;
      runStatus: string;
    }>(`SELECT c.status AS "marketingStatus",s.final_contribution_id AS "finalContributionId",
      r.status AS "runStatus" FROM owner_strategy_contributions c
      JOIN owner_strategy_runs r ON r.run_id=c.run_id
      JOIN owner_strategy_sessions s ON s.session_id=r.session_id
      WHERE c.contribution_type='MARKETING_SYNTHESIS'`);
    assert.deepEqual(state.rows[0], {
      marketingStatus: "FAILED",
      finalContributionId: null,
      runStatus: "FAILED",
    });
  } finally {
    await fixture.database.close();
  }
});

test("system-bound pinning rejects failed, skipped, another-run, and substituted specialist inputs", async () => {
  const fixture = await phase3Fixture();
  try {
    const factory = new ControlledAdvisoryProviderFactory((_definition, request) => outputFor(request.context), () => NOW);
    const result = await new OwnerStrategyExecutionService(
      fixture.database,
      factory,
      () => NOW,
    ).executePreparedRequest(fixture.requestId);
    const ads = AdsEvidenceContributionV1Schema.parse(result.contributions[0]);
    const brand = result.contributions[1] as BrandDirectionContributionV1;
    const repository = new OwnerStrategyExecutionRepository(fixture.database);
    const record = await repository.contribution(
      result.runId,
      "ADS_EVIDENCE",
    );
    const brandRecord = await repository.contribution(result.runId, "BRAND_DIRECTION");
    assert.ok(record);
    assert.ok(brandRecord);
    const pinned = pinPersistedSpecialistContribution({
      record,
      expected: ads,
      context: fixture.prepared.context,
    });
    const pinnedBrand = pinPersistedSpecialistContribution({
      record: brandRecord,
      expected: brand,
      context: fixture.prepared.context,
    });
    assert.equal(
      synthesisInputDigest([pinned, pinnedBrand]),
      synthesisInputDigest([pinnedBrand, pinned]),
    );

    for (const status of ["FAILED", "SKIPPED"] as const) {
      assert.throws(
        () => pinPersistedSpecialistContribution({
          record: { ...record, status },
          expected: ads,
          context: fixture.prepared.context,
        }),
        (error: unknown) => error instanceof MarketingSynthesisAttributionError &&
          error.code === "SPECIALIST_CONTRIBUTION_NOT_SUCCESSFUL",
      );
    }
    assert.throws(
      () => pinPersistedSpecialistContribution({
        record: { ...record, runId: randomUUID() },
        expected: ads,
        context: fixture.prepared.context,
      }),
      (error: unknown) => error instanceof MarketingSynthesisAttributionError &&
        error.code === "SPECIALIST_CONTRIBUTION_IDENTITY_MISMATCH",
    );
    assert.throws(
      () => pinPersistedSpecialistContribution({
        record: { ...record, inputContextDigestSha256: "f".repeat(64) },
        expected: ads,
        context: fixture.prepared.context,
      }),
      (error: unknown) => error instanceof MarketingSynthesisAttributionError &&
        error.code === "SPECIALIST_CONTRIBUTION_IDENTITY_MISMATCH",
    );
    assert.throws(
      () => pinPersistedSpecialistContribution({
        record,
        expected: { ...ads, findings: [...ads.findings, "unpersisted substitution"] },
        context: fixture.prepared.context,
      }),
      (error: unknown) => error instanceof MarketingSynthesisAttributionError &&
        error.code === "SPECIALIST_SYNTHESIS_INPUT_SUBSTITUTED",
    );
  } finally {
    await fixture.database.close();
  }
});

test("Phase 3 UNKNOWN provider outcome is persisted and never automatically retried", async () => {
  const fixture = await phase3Fixture();
  try {
    const factory = new ControlledAdvisoryProviderFactory(() => {
      throw new AdvisoryUnknownProviderOutcomeError();
    }, () => NOW);
    const service = new OwnerStrategyExecutionService(fixture.database, factory, () => NOW);
    await assert.rejects(() => service.executePreparedRequest(fixture.requestId));
    await assert.rejects(
      () => service.executePreparedRequest(fixture.requestId),
      (error: unknown) => error instanceof OwnerStrategyExecutionError &&
        error.code === "UNKNOWN_PROVIDER_OUTCOME_REQUIRES_HUMAN_REVIEW",
    );
    assert.equal(factory.providers.reduce((sum, provider) => sum + provider.calls, 0), 1);
    const state = await fixture.database.query<{
      contribution: string;
      run: string;
      session: string;
      outcome: string;
    }>(`SELECT c.status AS contribution,r.status AS run,s.status AS session,
      u.record->>'outcome' AS outcome FROM owner_strategy_contributions c
      JOIN owner_strategy_runs r ON r.run_id=c.run_id
      JOIN owner_strategy_sessions s ON s.session_id=r.session_id
      JOIN provider_usage_records u ON u.call_key=c.usage_call_key`);
    assert.deepEqual(state.rows[0], {
      contribution: "UNKNOWN_PROVIDER_OUTCOME",
      run: "UNKNOWN_PROVIDER_OUTCOME",
      session: "UNKNOWN_PROVIDER_OUTCOME",
      outcome: "failure",
    });
  } finally {
    await fixture.database.close();
  }
});

test("Phase 3 persists sanitized OpenAI HTTP rejection diagnostics without business payloads", async () => {
  const fixture = await phase3Fixture();
  try {
    const providerError = new OpenAIProviderError("INVALID_REQUEST");
    providerError.transportDiagnostics = {
      failureStage: "HTTP_RESPONSE",
      provider: "openai",
      model: "offline-model",
      httpRequestAttempted: true,
      httpStatus: 400,
      networkErrorCode: null,
      causeCode: null,
      errorName: null,
      errorType: null,
      causeName: null,
      causeType: null,
      timeout: false,
      retryCount: 0,
      requestDurationMs: 12,
      providerErrorCategory: "PROVIDER_4XX",
      sanitizedErrorMessage: "OpenAI Provider rejected the request.",
      providerErrorType: "invalid_request_error",
      providerErrorCode: "invalid_json_schema",
      providerErrorParam: "text.format.schema",
      providerRequestId: "req_safe_789",
      sanitizedProviderMessage: "Invalid schema: additionalProperties must be false.",
    };
    const factory = {
      create: () => ({
        providerKey: "openai",
        modelKey: "offline-model",
        lastResponseMetrics: null,
        lastUsageRecord: null,
        generateStructured: async () => { throw providerError; },
      }),
    };
    await assert.rejects(
      () => new OwnerStrategyExecutionService(fixture.database, factory).executePreparedRequest(fixture.requestId),
      (error: unknown) => error === providerError,
    );
    const row = await fixture.database.query<{ error: Record<string, unknown> }>(
      "SELECT error FROM owner_strategy_contributions WHERE contribution_type='ADS_EVIDENCE'",
    );
    const serialized = JSON.stringify(row.rows[0]?.error);
    assert.equal(serialized.includes("invalid_json_schema"), true);
    assert.equal(serialized.includes("additionalProperties must be false"), true);
    assert.equal(serialized.includes("Company Brain"), false);
    assert.equal(serialized.includes("根据我最近30天"), false);
  } finally {
    await fixture.database.close();
  }
});
