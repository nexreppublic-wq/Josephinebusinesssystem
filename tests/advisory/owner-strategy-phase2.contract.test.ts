import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { FakeMarketingAgent } from "../../core/agent-runtime/adapters/fake-marketing-agent.js";
import {
  advisoryDigest,
  OwnerStrategyContextService,
} from "../../core/advisory/services/owner-strategy-context.service.js";
import {
  resolveOwnerAdvisoryIntent,
} from "../../core/advisory/intent/owner-advisory-intent.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import { SqlConversationService } from "../../core/conversations/services/sql-conversation.service.js";
import {
  DeploymentConfigurationV1Schema,
  PortableConfigurationDefaults,
} from "../../core/deployment-config/configuration.js";
import { AiTeamOrchestratorService } from "../../core/orchestrator/services/ai-team-orchestrator.service.js";
import type { ApplicationDatabase } from "../../database/database.js";
import { MetaRepository } from "../../integrations/meta-ads/repository.js";
import { dateRangeForPreset } from "../../integrations/meta-ads/performance-service.js";
import type { MetaPerformanceSnapshot } from "../../schemas/meta/v1/meta.schema.js";
import { companyBrainContent } from "../fixtures/phase-04.js";
import { createBaseWorkflow, createTestDatabase } from "../helpers/workflow-test-context.js";

const NOW = "2026-09-23T04:00:00.000Z";
const AD_ACCOUNT_ID = "1234567890123456";

function metric(value: number | null, source: string | null = null) {
  return value === null
    ? { value: null, provenance: "UNAVAILABLE" as const, source: null }
    : { value, provenance: "META_RAW" as const, source };
}

function snapshot(input: {
  workspaceId: string;
  connectionId: string;
  evidenceKind: "REAL" | "MOCK" | "HISTORICAL";
  capturedAt: string;
  since: string;
  until: string;
}): MetaPerformanceSnapshot {
  const dateRange = { since: input.since, until: input.until };
  return {
    schemaVersion: "1.0.0",
    snapshotId: randomUUID(),
    workspaceId: input.workspaceId,
    connectionId: input.connectionId,
    adAccountId: AD_ACCOUNT_ID,
    accountName: "Portable Test Ad Account",
    accountTimezone: "Asia/Kuala_Lumpur",
    capturedAt: input.capturedAt,
    evidenceKind: input.evidenceKind,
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
          // A generic result must never be relabelled as a Lead.
          leads: metric(10, "actions:generic_result"),
          cpl: metric(12, "derived:generic_result"),
        },
        actions: [
          {
            actionType: "link_click",
            count: metric(400, "actions:link_click"),
            costPerResult: metric(0.3, "cost_per_action_type:link_click"),
          },
        ],
      },
    ],
  };
}

async function countBusinessRows(database: ApplicationDatabase) {
  const result = await database.query<{
    campaigns: number;
    tasks: number;
    approvals: number;
    outputs: number;
    handoffs: number;
  }>(`SELECT
    (SELECT count(*)::int FROM campaigns) AS campaigns,
    (SELECT count(*)::int FROM tasks) AS tasks,
    (SELECT count(*)::int FROM approvals) AS approvals,
    (SELECT count(*)::int FROM agent_outputs) AS outputs,
    (SELECT count(*)::int FROM handoffs) AS handoffs`);
  return result.rows[0]!;
}

async function prepareFixture(options: {
  includeReal?: boolean;
  exactRange?: boolean;
  stale?: boolean;
  pendingApproval?: boolean;
} = {}) {
  const database = await createTestDatabase();
  const base = await createBaseWorkflow(database);
  const brainRuntime = new CompanyBrainRuntimeService(database, { now: () => NOW });
  const brainDraft = await brainRuntime.createDraft(base.companyBrainId, companyBrainContent("Advisory"));
  const activeBrain = await brainRuntime.activate(base.companyBrainId, brainDraft.versionNumber);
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
  if (options.pendingApproval) {
    await base.engine.runAgentTask(base.marketingTaskId, new FakeMarketingAgent());
  }

  const conversationId = randomUUID();
  const requestMessageId = randomUUID();
  const ownerQuestion = "根据我最近30天的广告表现，帮我规划10月份的 Content + Ads Strategy。";
  const conversation = new SqlConversationService(database);
  await conversation.create({
    schemaVersion: "1.0.0",
    id: conversationId,
    campaignId: null,
    taskId: null,
    conversationType: "AI_TEAM",
    workspaceAgentId: null,
    title: "Owner advisory fixture",
    status: "OPEN",
    metadata: {},
    createdAt: "2026-09-23T02:00:00.000Z",
    updatedAt: NOW,
  });
  for (let index = 0; index < 14; index += 1) {
    await conversation.appendMessage({
      schemaVersion: "1.0.0",
      id: randomUUID(),
      conversationId,
      senderType: index % 2 === 0 ? "HUMAN" : "SYSTEM",
      senderId: index % 2 === 0 ? "owner" : "ai-team-orchestrator",
      content: `Earlier marketing and content context ${index}: ${"portable context ".repeat(90)}`,
      assetReferenceIds: [],
      metadata: {},
      createdAt: new Date(Date.parse("2026-09-23T02:10:00.000Z") + index * 60_000).toISOString(),
    });
  }
  await conversation.appendMessage({
    schemaVersion: "1.0.0",
    id: randomUUID(),
    conversationId,
    senderType: "SYSTEM",
    senderId: "diagnostic",
    content: "debug trace OPENAI_API_KEY=not-for-advisory-context",
    assetReferenceIds: [],
    metadata: {},
    createdAt: "2026-09-23T03:00:00.000Z",
  });
  await conversation.appendMessage({
    schemaVersion: "1.0.0",
    id: requestMessageId,
    conversationId,
    senderType: "HUMAN",
    senderId: "owner",
    content: ownerQuestion,
    assetReferenceIds: [],
    metadata: {},
    createdAt: "2026-09-23T03:30:00.000Z",
  });
  // Later messages must not leak backwards into this request's context.
  await conversation.appendMessage({
    schemaVersion: "1.0.0",
    id: randomUUID(),
    conversationId,
    senderType: "HUMAN",
    senderId: "owner",
    content: "Future marketing instruction that did not exist when the request was made.",
    assetReferenceIds: [],
    metadata: {},
    createdAt: "2026-09-23T03:40:00.000Z",
  });

  const meta = new MetaRepository(database);
  const workspaceId = await meta.deploymentWorkspaceId();
  const connection = await meta.prepare(workspaceId, {
    adAccountId: AD_ACCOUNT_ID,
    businessId: null,
    graphVersion: "v26.0",
  });
  assert.ok(connection);
  const exactRange = dateRangeForPreset(30, "Asia/Kuala_Lumpur", new Date(NOW));
  const realSnapshot = snapshot({
    workspaceId,
    connectionId: connection.connectionId,
    evidenceKind: "REAL",
    capturedAt: options.stale ? "2026-09-15T00:00:00.000Z" : "2026-09-23T03:00:00.000Z",
    since: options.exactRange === false ? "2026-09-01" : exactRange.since,
    until: options.exactRange === false ? "2026-09-20" : exactRange.until,
  });
  if (options.includeReal !== false) await meta.save(realSnapshot);
  const mock = snapshot({
    workspaceId,
    connectionId: connection.connectionId,
    evidenceKind: "MOCK",
    capturedAt: "2026-09-23T03:59:00.000Z",
    since: exactRange.since,
    until: exactRange.until,
  });
  const historical = snapshot({
    workspaceId,
    connectionId: connection.connectionId,
    evidenceKind: "HISTORICAL",
    capturedAt: "2026-09-23T03:58:00.000Z",
    since: exactRange.since,
    until: exactRange.until,
  });
  await meta.save(mock);
  await meta.save(historical);

  return {
    database,
    base,
    activeBrain,
    conversationId,
    requestMessageId,
    ownerQuestion,
    realSnapshot,
    exactRange,
  };
}

test("Phase 2 intent resolution separates advisory questions from explicit workflow actions", () => {
  for (const question of [
    "10月份应该如何推广？",
    "根据最近30天表现给我建议。",
    "规划 Content + Ads Strategy。",
    "分析目前推广有什么问题。",
    "我应该怎样推广 AI Business System？",
  ]) {
    assert.equal(resolveOwnerAdvisoryIntent(question), "OWNER_ADVISORY_QUERY", question);
  }
  for (const action of [
    "我要推广下个月的 Business System",
    "创建一个营销活动",
    "Launch the campaign",
  ]) {
    assert.equal(resolveOwnerAdvisoryIntent(action), "WORKFLOW_ACTION", action);
  }
  assert.equal(resolveOwnerAdvisoryIntent("帮我处理一下"), "UNRESOLVED");
});

test("Phase 2 assembles bounded provenance context and selects only the exact saved REAL Meta snapshot", async () => {
  const fixture = await prepareFixture({ pendingApproval: true });
  try {
    const before = await countBusinessRows(fixture.database);
    const result = await new OwnerStrategyContextService(
      fixture.database,
      () => NOW,
    ).prepare({
      requestId: randomUUID(),
      conversationId: fixture.conversationId,
      requestMessageId: fixture.requestMessageId,
      ownerQuestion: fixture.ownerQuestion,
    });
    const after = await countBusinessRows(fixture.database);

    assert.equal(result.duplicate, false);
    assert.equal(result.session.status, "QUEUED");
    assert.equal(result.run.status, "QUEUED");
    assert.equal(result.context.companyBrain.versionId, fixture.activeBrain.id);
    assert.equal(result.context.companyBrain.checksumSha256, fixture.activeBrain.checksumSha256);
    assert.equal(result.context.workspace.aiWorkingLanguage, "zh");
    assert.equal(result.context.workspace.businessCurrency, "MYR");
    assert.equal(result.context.workspace.providerBillingCurrency, "USD");
    assert.equal(result.context.metaEvidence.used, true);
    assert.equal(result.context.metaEvidence.evidenceKind, "REAL");
    assert.equal(result.context.metaEvidence.snapshotId, fixture.realSnapshot.snapshotId);
    assert.deepEqual(result.context.metaEvidence.dateRange, fixture.exactRange);
    assert.equal(result.context.metaEvidence.freshness, "FRESH");
    assert.equal(result.session.metadata.metaRangeMatch, "EXACT");
    assert.equal(result.context.conversation.messages.length <= 12, true);
    assert.equal(
      result.context.conversation.messages.reduce((sum, message) => sum + message.content.length, 0) <= 20_000,
      true,
    );
    assert.equal(
      result.context.conversation.messages.some((message) => /OPENAI_API_KEY|Future marketing/.test(message.content)),
      false,
    );
    const payload = result.context.metaPayload as {
      evidenceKind: string;
      entities: Array<{ metrics: { leads: { value: number | null }; cpl: { value: number | null } } }>;
      leadCplSafety: { genericResultsRenamedAsLeads: boolean };
    };
    assert.equal(payload.evidenceKind, "REAL");
    assert.equal(payload.entities[0]?.metrics.leads.value, null);
    assert.equal(payload.entities[0]?.metrics.cpl.value, null);
    assert.equal(payload.leadCplSafety.genericResultsRenamedAsLeads, false);
    assert.ok(result.context.metaEvidenceProjection);
    assert.equal(
      result.context.metaEvidenceProjection.source.sourceReference,
      fixture.realSnapshot.snapshotId,
    );
    assert.deepEqual(result.context.metaEvidenceProjection.actualRange, fixture.exactRange);
    assert.equal(result.context.metaEvidenceProjection.freshness, "FRESH");
    assert.equal(result.context.metaEvidenceProjection.leadCplSafety.leadsAvailable, false);
    assert.equal(result.context.metaEvidenceProjection.leadCplSafety.cplAvailable, false);
    assert.equal(result.context.pendingApprovals.length, 1);
    assert.deepEqual(after, before);
    assert.equal(
      result.sources.some((source) => source.sourceType === "META_PERFORMANCE_SNAPSHOT"),
      true,
    );
    const contributions = await fixture.database.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM owner_strategy_contributions",
    );
    assert.equal(contributions.rows[0]?.count, 0);
  } finally {
    await fixture.database.close();
  }
});

test("Phase 2 request idempotency and hashes are deterministic without duplicate charges or records", async () => {
  const fixture = await prepareFixture();
  try {
    const requestId = randomUUID();
    const service = new OwnerStrategyContextService(fixture.database, () => NOW);
    const first = await service.prepare({
      requestId,
      conversationId: fixture.conversationId,
      requestMessageId: fixture.requestMessageId,
      ownerQuestion: fixture.ownerQuestion,
    });
    const second = await service.prepare({
      requestId,
      conversationId: fixture.conversationId,
      requestMessageId: fixture.requestMessageId,
      ownerQuestion: fixture.ownerQuestion,
    });
    assert.equal(second.duplicate, true);
    assert.equal(second.session.sessionId, first.session.sessionId);
    assert.equal(second.run.runId, first.run.runId);
    assert.equal(second.context.contextDigestSha256, first.context.contextDigestSha256);
    assert.deepEqual(
      second.sources.map((source) => source.sourceDigestSha256).sort(),
      first.sources.map((source) => source.sourceDigestSha256).sort(),
    );
    assert.equal(advisoryDigest({ b: 2, a: 1 }), advisoryDigest({ a: 1, b: 2 }));
    const counts = await fixture.database.query<{
      sessions: number;
      runs: number;
      contributions: number;
      usage: number;
    }>(`SELECT
      (SELECT count(*)::int FROM owner_strategy_sessions) AS sessions,
      (SELECT count(*)::int FROM owner_strategy_runs) AS runs,
      (SELECT count(*)::int FROM owner_strategy_contributions) AS contributions,
      (SELECT count(*)::int FROM provider_usage_records) AS usage`);
    assert.deepEqual(counts.rows[0], { sessions: 1, runs: 1, contributions: 0, usage: 0 });
  } finally {
    await fixture.database.close();
  }
});

test("Phase 2 records unavailable or stale Meta evidence without mock substitution or fabrication", async () => {
  const unavailable = await prepareFixture({ includeReal: false });
  try {
    const result = await new OwnerStrategyContextService(unavailable.database, () => NOW).prepare({
      requestId: randomUUID(),
      conversationId: unavailable.conversationId,
      requestMessageId: unavailable.requestMessageId,
      ownerQuestion: unavailable.ownerQuestion,
    });
    assert.deepEqual(result.context.metaEvidence, {
      used: false,
      snapshotId: null,
      dateRange: null,
      freshness: "UNAVAILABLE",
      evidenceKind: "UNAVAILABLE",
    });
    assert.equal(result.context.metaPayload, null);
    assert.equal(result.session.metaSnapshotId, null);
  } finally {
    await unavailable.database.close();
  }

  const stale = await prepareFixture({ exactRange: false, stale: true });
  try {
    const result = await new OwnerStrategyContextService(stale.database, () => NOW).prepare({
      requestId: randomUUID(),
      conversationId: stale.conversationId,
      requestMessageId: stale.requestMessageId,
      ownerQuestion: stale.ownerQuestion,
    });
    assert.equal(result.context.metaEvidence.used, true);
    assert.equal(result.context.metaEvidence.evidenceKind, "REAL");
    assert.equal(result.context.metaEvidence.freshness, "STALE");
    assert.equal(result.session.metadata.metaRangeMatch, "FALLBACK_NEWEST_REAL");
    assert.deepEqual(result.session.metadata.requestedMetaRange, stale.exactRange);
    assert.deepEqual(result.session.metadata.actualMetaRange, stale.realSnapshot.dateRange);
  } finally {
    await stale.database.close();
  }
});

test("Phase 2 Orchestrator persists context only and creates no Campaign, Task, Approval, employee run, or provider usage", async () => {
  const fixture = await prepareFixture({ pendingApproval: true });
  try {
    const before = await countBusinessRows(fixture.database);
    const requestId = randomUUID();
    const conversationId = randomUUID();
    const orchestrator = new AiTeamOrchestratorService(fixture.database, null, () => NOW);
    const result = await orchestrator.ask({
      requestId,
      conversationId,
      message: "我想知道10月份我应该如何推广 Business System？",
      uiLanguage: "zh",
    });
    const duplicate = await orchestrator.ask({
      requestId,
      conversationId,
      message: "我想知道10月份我应该如何推广 Business System？",
      uiLanguage: "zh",
    });
    const after = await countBusinessRows(fixture.database);

    assert.equal(result.decision.userIntent, "OWNER_ADVISORY_QUERY");
    assert.equal(result.decision.nextAction, "ADVISORY_CONTEXT_READY");
    assert.equal(result.decision.campaignId, null);
    assert.equal(result.decision.createdTaskId, null);
    assert.equal(result.decision.resolvedAgent, null);
    assert.equal(result.execution, null);
    assert.equal(result.decision.modelUsage, null);
    assert.equal(result.decision.metadata.orchestratorModelCalled, false);
    assert.equal(duplicate.duplicate, true);
    assert.deepEqual(after, before);
    const advisoryState = await fixture.database.query<{
      sessions: number;
      runs: number;
      contributions: number;
      agentRuns: number;
      usage: number;
    }>(`SELECT
      (SELECT count(*)::int FROM owner_strategy_sessions) AS sessions,
      (SELECT count(*)::int FROM owner_strategy_runs) AS runs,
      (SELECT count(*)::int FROM owner_strategy_contributions) AS contributions,
      (SELECT count(*)::int FROM agent_runs) AS "agentRuns",
      (SELECT count(*)::int FROM provider_usage_records) AS usage`);
    assert.deepEqual(advisoryState.rows[0], {
      sessions: 1,
      runs: 1,
      contributions: 0,
      agentRuns: 1,
      usage: 0,
    });
  } finally {
    await fixture.database.close();
  }
});

test("Phase 2 preserves existing workflow action routing and pins the prepared Company Brain version", async () => {
  const fixture = await prepareFixture();
  try {
    const requestId = randomUUID();
    const prepared = await new OwnerStrategyContextService(fixture.database, () => NOW).prepare({
      requestId,
      conversationId: fixture.conversationId,
      requestMessageId: fixture.requestMessageId,
      ownerQuestion: fixture.ownerQuestion,
    });
    const runtime = new CompanyBrainRuntimeService(fixture.database, { now: () => "2026-09-23T05:00:00.000Z" });
    const next = await runtime.createDraft(fixture.base.companyBrainId, companyBrainContent("Later"));
    await runtime.activate(fixture.base.companyBrainId, next.versionNumber);
    const stored = await fixture.database.query<{
      companyBrainVersionId: string;
      companyBrainVersionNumber: number;
    }>(`SELECT company_brain_version_id AS "companyBrainVersionId",
      company_brain_version_number AS "companyBrainVersionNumber"
      FROM owner_strategy_sessions WHERE request_id=$1`, [requestId]);
    assert.deepEqual(stored.rows[0], {
      companyBrainVersionId: prepared.session.companyBrainVersionId,
      companyBrainVersionNumber: prepared.session.companyBrainVersionNumber,
    });

    const workflowBefore = await countBusinessRows(fixture.database);
    const action = await new AiTeamOrchestratorService(fixture.database, null, () => NOW).ask({
      message: "我要推广下个月的 Business System",
      uiLanguage: "zh",
    });
    const workflowAfter = await countBusinessRows(fixture.database);
    assert.equal(action.decision.userIntent, "MARKETING_CAMPAIGN");
    assert.equal(action.decision.nextAction, "RUN_AGENT");
    assert.equal(workflowAfter.campaigns, workflowBefore.campaigns + 1);
    assert.equal(workflowAfter.tasks, workflowBefore.tasks + 1);
    assert.equal(workflowAfter.approvals, workflowBefore.approvals);
  } finally {
    await fixture.database.close();
  }
});
