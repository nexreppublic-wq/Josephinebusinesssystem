import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { ControlledAdvisoryProviderFactory } from "../../core/advisory/providers/controlled-advisory-provider.adapter.js";
import { OwnerStrategyWorkerRepository } from "../../core/advisory/repositories/owner-strategy-worker.repository.js";
import { OwnerStrategyContextService } from "../../core/advisory/services/owner-strategy-context.service.js";
import { AdvisoryUnknownProviderOutcomeError } from "../../core/advisory/services/owner-strategy-execution.service.js";
import { OwnerStrategyRunWorker } from "../../core/advisory/workers/owner-strategy-run.worker.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import { SqlConversationService } from "../../core/conversations/services/sql-conversation.service.js";
import {
  DeploymentConfigurationV1Schema,
  PortableConfigurationDefaults,
} from "../../core/deployment-config/configuration.js";
import type { ApplicationDatabase } from "../../database/database.js";
import {
  AdvisoryProviderInputV1Schema,
  type AdvisoryProviderInputV1,
} from "../../schemas/advisory/v1/advisory-provider.schema.js";
import type {
  AdsEvidenceContributionV1,
  BrandDirectionContributionV1,
} from "../../schemas/advisory/v1/strategy-contribution.schema.js";
import type { MarketingSynthesisProviderOutputV1 } from "../../schemas/advisory/v1/marketing-synthesis-provider-output.schema.js";
import { companyBrainContent } from "../fixtures/phase-04.js";
import { createBaseWorkflow, createTestDatabase } from "../helpers/workflow-test-context.js";

const NOW = "2026-09-30T04:00:00.000Z";

async function counts(database: ApplicationDatabase) {
  const result = await database.query<Record<string, number>>(`SELECT
    (SELECT count(*)::int FROM campaigns) AS campaigns,
    (SELECT count(*)::int FROM tasks) AS tasks,
    (SELECT count(*)::int FROM approvals) AS approvals,
    (SELECT count(*)::int FROM handoffs) AS handoffs`);
  return result.rows[0]!;
}

async function fixture() {
  const database = await createTestDatabase();
  const base = await createBaseWorkflow(database);
  const brain = new CompanyBrainRuntimeService(database, { now: () => NOW });
  const draft = await brain.createDraft(base.companyBrainId, companyBrainContent("Phase Four"));
  await brain.activate(base.companyBrainId, draft.versionNumber);
  const configuration = DeploymentConfigurationV1Schema.parse({
    ...PortableConfigurationDefaults,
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
  const question = "请根据 Company Brain 提供十月内容与广告策略。";
  const conversations = new SqlConversationService(database);
  await conversations.create({
    schemaVersion: "1.0.0", id: conversationId, campaignId: null, taskId: null,
    conversationType: "AI_TEAM", workspaceAgentId: null, title: "Phase 4 worker",
    status: "OPEN", metadata: {}, createdAt: NOW, updatedAt: NOW,
  });
  await conversations.appendMessage({
    schemaVersion: "1.0.0", id: requestMessageId, conversationId,
    senderType: "HUMAN", senderId: "owner", content: question,
    assetReferenceIds: [], metadata: {}, createdAt: NOW,
  });
  const service = new OwnerStrategyContextService(database, () => NOW);
  const prepared = await service.prepare({ requestId, conversationId, requestMessageId, ownerQuestion: question });
  return { database, base, requestId, conversationId, requestMessageId, question, service, prepared };
}

function outputFor(value: unknown) {
  const input = AdvisoryProviderInputV1Schema.parse(value);
  const common = {
    schemaVersion: "1.0.0" as const,
    contributionId: input.contributionId,
    sessionId: input.sessionId,
    runId: input.runId,
    workingLanguage: input.context.workspace.aiWorkingLanguage,
    sourceReferences: input.context.sourceReferences,
    generatedAt: NOW,
    metadata: {},
  };
  if (input.contributionType === "ADS_EVIDENCE") {
    return {
      schemaVersion: "1.0.0" as const,
      contributionType: "ADS_EVIDENCE" as const,
      agentId: "ads-specialist" as const,
      workingLanguage: input.context.workspace.aiWorkingLanguage,
      evidenceObservations: [],
      findings: ["当前没有可用的已保存 Meta 证据。"],
      recommendations: ["先建立可验证的内容与广告测试。"],
      limitations: ["不得推断 Leads 或 CPL。"],
      leadCplSafetyStatement: "Leads/CPL unavailable.",
      writeCapabilityUsed: false as const,
      metaActionsExecuted: false as const,
    };
  }
  if (input.contributionType === "BRAND_DIRECTION") {
    return {
      ...common,
      contributionType: "BRAND_DIRECTION" as const,
      agentId: "brand-ambassador" as const,
      audienceInterpretation: ["需要实用 AI 工作流程的小企业经营者。"],
      contentPillars: ["实用 AI", "Owner 控制"],
      channelDirections: ["教育型短内容与流程示范。"],
      creativeGuardrails: ["不作未经证实的业绩承诺。"],
      productionPrompts: [{ kind: "IMAGE_PROMPT", prompt: "文字版课堂场景制作提示词。" }],
      assumptions: [],
      unknowns: ["十月活动日期待确认。"],
      assetsGenerated: false as const,
    } satisfies BrandDirectionContributionV1;
  }
  const ads = input.specialistContributions.find(
    (item): item is AdsEvidenceContributionV1 => item.contributionType === "ADS_EVIDENCE",
  );
  const brand = input.specialistContributions.find(
    (item): item is BrandDirectionContributionV1 => item.contributionType === "BRAND_DIRECTION",
  );
  assert.ok(ads);
  assert.ok(brand);
  return {
    schemaVersion: "1.0.0" as const,
    workingLanguage: "zh" as const,
    answer: {
      schemaVersion: "1.0.0" as const,
      workingLanguage: "zh" as const,
      title: "十月策略",
      executiveSummary: "先用内容建立信任，再进行受控广告测试。",
      businessContextUsed: ["Company Brain"],
      recommendedStrategy: "以教育内容和小规模广告测试验证信息角度。",
      priorityActions: [{ priority: 1, action: "确认受众", rationale: "避免猜测。", ownerDecisionRequired: true }],
      contentStrategy: { summary: "教育优先。", directions: brand.contentPillars },
      adsStrategy: { summary: "受控测试。", recommendations: ads.recommendations, evidenceLimitations: ads.limitations },
      measurementPlan: [{ metric: "CTR", target: null, dataSource: "未来真实快照", limitation: "当前不可用" }],
      assumptions: [], unknowns: brand.unknowns, risks: ["不得虚构 Leads/CPL。"],
      ownerDecisionsRequired: ["确认十月日期。"],
      campaignProposal: { suggestedName: "十月教育推广", suggestedObjective: "验证内容与广告方向。" },
    },
  } satisfies MarketingSynthesisProviderOutputV1;
}

test("Phase 4 atomically claims one queued run and browser retries do not duplicate execution", async () => {
  const value = await fixture();
  try {
    const duplicate = await value.service.prepare({
      requestId: value.requestId,
      conversationId: value.conversationId,
      requestMessageId: value.requestMessageId,
      ownerQuestion: value.question,
    });
    assert.equal(duplicate.duplicate, true);
    assert.equal(duplicate.session.sessionId, value.prepared.session.sessionId);
    const before = await counts(value.database);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let first = true;
    const factory = new ControlledAdvisoryProviderFactory(async (_definition, request) => {
      if (first) { first = false; await gate; }
      return outputFor(request.context);
    }, () => NOW);
    const firstWorker = new OwnerStrategyRunWorker(value.database, factory, { workerId: "worker-a", now: () => NOW });
    const secondWorker = new OwnerStrategyRunWorker(value.database, factory, { workerId: "worker-b", now: () => NOW });
    const running = firstWorker.runOnce();
    await new Promise((resolve) => setTimeout(resolve, 25));
    const competing = await secondWorker.runOnce();
    assert.equal(competing.status, "IDLE");
    release();
    const completed = await running;
    assert.equal(completed.status, "SUCCEEDED");
    assert.equal(factory.providers.reduce((sum, provider) => sum + provider.calls, 0), 3);
    assert.deepEqual(await counts(value.database), before);
    const state = await value.database.query<{ sessions: number; runs: number; finals: number; usage: number }>(`SELECT
      (SELECT count(*)::int FROM owner_strategy_sessions) AS sessions,
      (SELECT count(*)::int FROM owner_strategy_runs) AS runs,
      (SELECT count(*)::int FROM owner_strategy_contributions WHERE contribution_type='MARKETING_SYNTHESIS' AND status='SUCCEEDED') AS finals,
      (SELECT count(*)::int FROM provider_usage_records) AS usage`);
    assert.deepEqual(state.rows[0], { sessions: 1, runs: 1, finals: 1, usage: 3 });
    assert.equal((await firstWorker.runOnce()).status, "IDLE");
  } finally { await value.database.close(); }
});

test("Phase 4 restart resumes only Marketing after persisted Ads and Brand success", async () => {
  const value = await fixture();
  try {
    const firstCalls: string[] = [];
    const firstFactory = new ControlledAdvisoryProviderFactory((definition, request) => {
      firstCalls.push(definition.contributionType);
      if (definition.contributionType === "MARKETING_SYNTHESIS") return { invalid: true };
      return outputFor(request.context);
    }, () => NOW);
    assert.equal((await new OwnerStrategyRunWorker(value.database, firstFactory, { now: () => NOW }).runOnce()).status, "FAILED");
    assert.deepEqual(firstCalls, ["ADS_EVIDENCE", "BRAND_DIRECTION", "MARKETING_SYNTHESIS"]);
    await value.database.transaction(async (transaction) => {
      await transaction.query("DELETE FROM owner_strategy_contributions WHERE run_id=$1 AND contribution_type='MARKETING_SYNTHESIS'", [value.prepared.run.runId]);
      await transaction.query("UPDATE owner_strategy_runs SET status='RUNNING',error=NULL,finished_at=NULL,lease_owner='dead-worker',lease_expires_at=$2 WHERE run_id=$1", [value.prepared.run.runId, "2026-09-30T03:59:00.000Z"]);
      await transaction.query("UPDATE owner_strategy_sessions SET status='RUNNING',completed_at=NULL WHERE session_id=$1", [value.prepared.session.sessionId]);
    });
    const resumedCalls: string[] = [];
    const resumedFactory = new ControlledAdvisoryProviderFactory((definition, request) => {
      resumedCalls.push(definition.contributionType);
      return outputFor(request.context);
    }, () => NOW);
    const result = await new OwnerStrategyRunWorker(value.database, resumedFactory, { workerId: "restarted", now: () => NOW }).runOnce();
    assert.equal(result.status, "SUCCEEDED");
    assert.equal(result.recoveredExpiredLease, true);
    assert.deepEqual(resumedCalls, ["MARKETING_SYNTHESIS"]);
    const contributions = await value.database.query<{ type: string; count: number }>(
      "SELECT contribution_type AS type,count(*)::int AS count FROM owner_strategy_contributions GROUP BY contribution_type ORDER BY type",
    );
    assert.deepEqual(contributions.rows, [
      { type: "ADS_EVIDENCE", count: 1 },
      { type: "BRAND_DIRECTION", count: 1 },
      { type: "MARKETING_SYNTHESIS", count: 1 },
    ]);
  } finally { await value.database.close(); }
});

test("Phase 4 Human retry preserves the failed attempt and reuses proven specialists without charges", async () => {
  const value = await fixture();
  try {
    const firstFactory = new ControlledAdvisoryProviderFactory((definition, request) =>
      definition.contributionType === "MARKETING_SYNTHESIS" ? { invalid: true } : outputFor(request.context), () => NOW);
    const worker = new OwnerStrategyRunWorker(value.database, firstFactory, { now: () => NOW });
    assert.equal((await worker.runOnce()).status, "FAILED");
    const retry = await worker.requestHumanRetry({
      sessionId: value.prepared.session.sessionId,
      authorizedBy: "owner",
      possiblePriorCostAcknowledged: true,
    });
    assert.equal(retry.run.attempt, 2);
    assert.equal(retry.reusedContributionCount, 2);
    const retryCalls: string[] = [];
    const retryFactory = new ControlledAdvisoryProviderFactory((definition, request) => {
      retryCalls.push(definition.contributionType);
      return outputFor(request.context);
    }, () => NOW);
    assert.equal((await new OwnerStrategyRunWorker(value.database, retryFactory, { now: () => NOW }).runOnce()).status, "SUCCEEDED");
    assert.deepEqual(retryCalls, ["MARKETING_SYNTHESIS"]);
    const state = await value.database.query<{ attempts: number; failed: number; succeeded: number; reused: number; usage: number }>(`SELECT
      (SELECT count(*)::int FROM owner_strategy_runs) AS attempts,
      (SELECT count(*)::int FROM owner_strategy_runs WHERE status='FAILED') AS failed,
      (SELECT count(*)::int FROM owner_strategy_runs WHERE status='SUCCEEDED') AS succeeded,
      (SELECT count(*)::int FROM owner_strategy_contributions WHERE reused_from_contribution_id IS NOT NULL) AS reused,
      (SELECT count(*)::int FROM provider_usage_records) AS usage`);
    assert.deepEqual(state.rows[0], { attempts: 2, failed: 1, succeeded: 1, reused: 2, usage: 4 });
  } finally { await value.database.close(); }
});

test("Phase 4 expired in-flight provider stage becomes UNKNOWN and is never automatically retried", async () => {
  const value = await fixture();
  try {
    const repository = new OwnerStrategyWorkerRepository(value.database);
    const claim = await repository.claimNext("dead-worker", NOW, 1_000);
    assert.ok(claim);
    await value.database.query(
      `INSERT INTO owner_strategy_contributions (
        contribution_id,schema_version,run_id,agent_id,contribution_type,status,sequence,
        agent_package_version,provider,model,provider_call_key,usage_call_key,
        reused_from_contribution_id,input_context_digest_sha256,output,error,
        started_at,finished_at,created_at,updated_at
      ) VALUES ($1,'1.0.0',$2,'ads-specialist','ADS_EVIDENCE','RUNNING',10,
        '1.0.0','controlled-test','fixture','interrupted-call',NULL,NULL,$3,NULL,NULL,$4,NULL,$4,$4)`,
      [randomUUID(), claim.runId, value.prepared.context.contextDigestSha256, NOW],
    );
    const later = "2026-09-30T04:00:02.000Z";
    const factory = new ControlledAdvisoryProviderFactory((_definition, request) => outputFor(request.context), () => later);
    const worker = new OwnerStrategyRunWorker(value.database, factory, { workerId: "recovery", now: () => later });
    const recovered = await worker.runOnce();
    assert.equal(recovered.status, "UNKNOWN_PROVIDER_OUTCOME");
    assert.equal(recovered.recoveredExpiredLease, true);
    assert.equal(factory.providers.length, 0);
    assert.equal((await worker.runOnce()).status, "IDLE");
    const state = await value.database.query<{ run: string; contribution: string; possibleCost: boolean }>(`SELECT
      r.status AS run,c.status AS contribution,
      (r.error->>'possiblePriorProviderCost')::boolean AS "possibleCost"
      FROM owner_strategy_runs r JOIN owner_strategy_contributions c ON c.run_id=r.run_id`);
    assert.deepEqual(state.rows[0], {
      run: "UNKNOWN_PROVIDER_OUTCOME",
      contribution: "UNKNOWN_PROVIDER_OUTCOME",
      possibleCost: true,
    });
    const explicitRetry = await worker.requestHumanRetry({
      sessionId: value.prepared.session.sessionId,
      authorizedBy: "owner",
      possiblePriorCostAcknowledged: true,
    });
    assert.equal(explicitRetry.run.attempt, 2);
    assert.equal(explicitRetry.run.trigger, "HUMAN_RETRY");
    assert.equal(explicitRetry.reusedContributionCount, 0);
    assert.equal(factory.providers.length, 0);
  } finally { await value.database.close(); }
});
