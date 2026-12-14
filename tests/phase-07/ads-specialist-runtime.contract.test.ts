import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { AgentPackageLoader } from "../../core/agent-packages/agent-package-loader.js";
import { AdsSpecialistRuntimeAdapter } from "../../core/agent-runtime/adapters/ads-specialist-runtime.adapter.js";
import { FakeBrandAgent } from "../../core/agent-runtime/adapters/fake-brand-agent.js";
import { FakeMarketingAgent } from "../../core/agent-runtime/adapters/fake-marketing-agent.js";
import type { ModelProviderRequest } from "../../core/agent-runtime/providers/model-provider.adapter.js";
import { ControlledTestProviderAdapter } from "../../core/agent-runtime/providers/controlled-test-provider.adapter.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import { ApprovalGateError } from "../../core/workflow-engine/errors.js";
import { companyBrainContent } from "../fixtures/phase-04.js";
import { createBaseWorkflow, createTestDatabase } from "../helpers/workflow-test-context.js";

const projectRoot = fileURLToPath(new URL("../../", import.meta.url));

function adsOutput(request: ModelProviderRequest) {
  const brief = request.context.approvedUpstreamOutputs.find((item) => item.outputType === "campaign-brief");
  const creative = request.context.approvedUpstreamOutputs.find((item) => item.outputType === "creative-package");
  assert.ok(brief);
  assert.ok(creative);
  const recommendation = { recommendation: "Prepare the approved setup.", rationale: "Uses approved evidence only.", requiresHumanDecision: true };
  return {
    contractVersion: "1.0.0",
    sourceChecks: { companyBrain: "checked", approvedCampaignBrief: "checked", approvedCampaignBriefOutputId: brief.id, approvedCreativePackage: "checked", approvedCreativePackageOutputId: creative.id, agentPackageVersion: "1.0.0" },
    adsSetup: { campaignObjective: request.context.campaign.objective, proposedStructure: ["One campaign", "One initial ad set"], destinationRecommendation: recommendation, trackingAndMeasurementPlan: ["Verify tracking before launch"], namingConvention: "Campaign | Audience | Creative" },
    audienceAndTargeting: { approvedAudienceTranslation: "Translate the approved audience without expanding strategy.", segments: [recommendation], exclusions: [], strategicChangesEscalated: true },
    budget: { currency: request.context.deployment?.adsCurrency ?? "USD", recommendedDailyMinimum: 10, recommendedDailyMaximum: 20, durationDays: 7, allocationRationale: "A bounded learning recommendation.", spendAuthorized: false },
    placements: { recommendations: [recommendation], finalSelectionRequiresHumanApproval: true },
    biddingAndOptimization: { deliveryObjective: "Approved KPI", biddingRecommendation: recommendation, optimizationLogic: ["Review evidence before changes"], automaticChangesAuthorized: false },
    launchPreparation: { readiness: "READY_FOR_HUMAN_REVIEW", checklist: [{ item: "Approved inputs", status: "READY", note: "Both required outputs were approved.", fieldKey:null, reasonCode:null, evidenceReference:null }], metaWrite: "NOT_EXECUTED", realAdsCreated: false, realBudgetSpent: false },
    monitoringAndKpi: { approvedBusinessKpiPreserved: true, primaryKpi: "Approved KPI", diagnosticMetrics: ["Delivery", "Click-through rate"], reportingCadence: "Daily after launch", measurementLimitations: ["No live platform evidence in this preparation run."] },
    optimizationRecommendations: [recommendation],
    capabilityBoundary: { dashboardAgentRuntime: "LIVE", metaRead: "PENDING_RUNTIME_CONFIGURATION", metaWrite: "NOT_ENABLED", metaLaunch: "NOT_ENABLED" },
    approvalGate: { type: "HUMAN_ADS_LAUNCH_APPROVAL", status: "REQUIRED", stopBeforeExecution: true },
  };
}

async function approvedAdsTask() {
  const database = await createTestDatabase();
  await database.query("UPDATE agent_registry SET status='LIVE', package_version='1.0.0' WHERE agent_id='ads-specialist'");
  const base = await createBaseWorkflow(database);
  const brain = new CompanyBrainRuntimeService(database);
  const draft = await brain.createDraft(base.companyBrainId, companyBrainContent("Ads"));
  await brain.activate(base.companyBrainId, draft.versionNumber);
  const marketing = await base.engine.runAgentTask(base.marketingTaskId, new FakeMarketingAgent());
  const marketingDecision = await base.engine.decideApproval(marketing.approvalId, "APPROVED", "human-reviewer");
  assert.ok(marketingDecision.nextTaskId);
  const brand = await base.engine.runAgentTask(marketingDecision.nextTaskId, new FakeBrandAgent());
  const brandDecision = await base.engine.decideApproval(brand.approvalId, "APPROVED", "human-reviewer");
  assert.ok(brandDecision.handoffId);
  assert.ok(brandDecision.nextTaskId);
  return { database, ...base, marketing, brand, adsTaskId: brandDecision.nextTaskId };
}

test("Ads Task is not created before Human Creative Approval", async () => {
  const database = await createTestDatabase();
  try {
    await database.query("UPDATE agent_registry SET status='LIVE', package_version='1.0.0' WHERE agent_id='ads-specialist'");
    const base = await createBaseWorkflow(database);
    const marketing = await base.engine.runAgentTask(base.marketingTaskId, new FakeMarketingAgent());
    const marketingDecision = await base.engine.decideApproval(marketing.approvalId, "APPROVED", "human-reviewer");
    assert.ok(marketingDecision.nextTaskId);
    await base.engine.runAgentTask(marketingDecision.nextTaskId, new FakeBrandAgent());
    const count = await database.query<{ count: number }>("SELECT count(*)::int AS count FROM tasks WHERE assigned_agent_id='ads-specialist'");
    assert.equal(count.rows[0]?.count, 0);
  } finally { await database.close(); }
});

test("Controlled Ads Runtime persists output and trace then stops at pending Ads Launch Approval", async () => {
  const context = await approvedAdsTask();
  try {
    const adapter = new AdsSpecialistRuntimeAdapter(context.database, new AgentPackageLoader(projectRoot), "agents/ads-specialist", new ControlledTestProviderAdapter(adsOutput));
    const execution = await context.engine.runAgentTask(context.adsTaskId, adapter);
    const record = await context.database.query<{ taskStatus: string; runStatus: string; approvalStatus: string; upstream: string[]; packageVersion: string; output: unknown }>(
      `SELECT t.status AS "taskStatus", r.status AS "runStatus", a.status AS "approvalStatus",
        x.upstream_output_ids AS upstream, x.agent_package_version AS "packageVersion", o.payload AS output
       FROM tasks t JOIN agent_outputs o ON o.task_id=t.id JOIN agent_runs r ON r.id=o.agent_run_id
       JOIN approvals a ON a.subject_id=o.id JOIN agent_run_context_traces x ON x.agent_run_id=r.id WHERE o.id=$1`, [execution.outputId]);
    const row = record.rows[0];
    assert.equal(row?.taskStatus, "AWAITING_APPROVAL");
    assert.equal(row?.runStatus, "SUCCEEDED");
    assert.equal(row?.approvalStatus, "PENDING");
    assert.equal(row?.packageVersion, "1.0.0");
    assert.deepEqual(new Set(row?.upstream), new Set([context.marketing.outputId, context.brand.outputId]));
    const output = row?.output as ReturnType<typeof adsOutput>;
    assert.equal(output.launchPreparation.metaWrite, "NOT_EXECUTED");
    assert.equal(output.launchPreparation.realAdsCreated, false);
    assert.equal(output.launchPreparation.realBudgetSpent, false);
    assert.equal(output.approvalGate.stopBeforeExecution, true);
    const downstream = await context.database.query<{ handoffs: number; salesTasks: number }>(
      `SELECT (SELECT count(*)::int FROM handoffs WHERE campaign_id=$1 AND from_agent_id='ads-specialist') AS handoffs,
        (SELECT count(*)::int FROM tasks WHERE campaign_id=$1 AND assigned_agent_id='sales-consultant') AS "salesTasks"`, [context.campaign.campaignId]);
    assert.deepEqual(downstream.rows[0], { handoffs: 0, salesTasks: 0 });
    await assert.rejects(() => context.engine.assertAdsLaunchAllowed(context.campaign.campaignId), ApprovalGateError);
  } finally { await context.database.close(); }
});

test("Malformed Ads output fails safely, creates no approval, and supports Human-authorized retry", async () => {
  const context = await approvedAdsTask();
  try {
    const invalid = new AdsSpecialistRuntimeAdapter(context.database, new AgentPackageLoader(projectRoot), "agents/ads-specialist", new ControlledTestProviderAdapter(() => ({ invalid: true })));
    await assert.rejects(() => context.engine.runAgentTask(context.adsTaskId, invalid));
    const failed = await context.database.query<{ taskStatus: string; runStatus: string; approvals: number }>(
      `SELECT t.status AS "taskStatus", r.status AS "runStatus",
        (SELECT count(*)::int FROM approvals a JOIN agent_outputs o ON o.id=a.subject_id WHERE o.task_id=t.id) AS approvals
       FROM tasks t JOIN agent_runs r ON r.task_id=t.id WHERE t.id=$1 ORDER BY r.attempt DESC LIMIT 1`, [context.adsTaskId]);
    assert.deepEqual(failed.rows[0], { taskStatus: "BLOCKED", runStatus: "FAILED", approvals: 0 });
    await context.engine.resumeBlockedTask(context.adsTaskId, "human-reviewer");
    const retry = new AdsSpecialistRuntimeAdapter(context.database, new AgentPackageLoader(projectRoot), "agents/ads-specialist", new ControlledTestProviderAdapter(adsOutput));
    const execution = await context.engine.runAgentTask(context.adsTaskId, retry);
    const attempts = await context.database.query<{ attempt: number; status: string }>("SELECT attempt, status FROM agent_runs WHERE task_id=$1 ORDER BY attempt", [context.adsTaskId]);
    assert.deepEqual(attempts.rows, [{ attempt: 1, status: "FAILED" }, { attempt: 2, status: "SUCCEEDED" }]);
    assert.ok(execution.approvalId);
  } finally { await context.database.close(); }
});

test("Human Ads Approval cannot bypass the disabled Meta Launch capability", async () => {
  const context = await approvedAdsTask();
  try {
    const adapter = new AdsSpecialistRuntimeAdapter(context.database, new AgentPackageLoader(projectRoot), "agents/ads-specialist", new ControlledTestProviderAdapter(adsOutput));
    const execution = await context.engine.runAgentTask(context.adsTaskId, adapter);
    const decision = await context.engine.decideApproval(execution.approvalId, "APPROVED", "human-reviewer");
    assert.equal(decision.handoffId, null);
    assert.equal(decision.nextTaskId, null);
    await assert.rejects(() => context.engine.assertAdsLaunchAllowed(context.campaign.campaignId), /Meta Launch runtime is not enabled/);
    const event = await context.database.query<{ reason: string }>(
      `SELECT payload->>'reason' AS reason FROM activity_events WHERE aggregate_id=$1 AND event_type='WORKFLOW_PAUSED' ORDER BY occurred_at DESC, id DESC LIMIT 1`,
      [context.campaign.campaignId],
    );
    assert.equal(event.rows[0]?.reason, "META_EXECUTION_NOT_ENABLED_AFTER_HUMAN_APPROVAL");
    const downstream = await context.database.query<{ count: number }>("SELECT count(*)::int AS count FROM handoffs WHERE campaign_id=$1 AND from_agent_id='ads-specialist'", [context.campaign.campaignId]);
    assert.equal(downstream.rows[0]?.count, 0);
  } finally { await context.database.close(); }
});

test("Secret-like provider output is rejected before output or approval persistence", async () => {
  const context = await approvedAdsTask();
  const marker = "secret-test-value-123456789";
  try {
    const adapter = new AdsSpecialistRuntimeAdapter(context.database, new AgentPackageLoader(projectRoot, [marker]), "agents/ads-specialist", new ControlledTestProviderAdapter((request) => ({ ...adsOutput(request), adsSetup: { ...adsOutput(request).adsSetup, campaignObjective: marker } })), [marker]);
    await assert.rejects(() => context.engine.runAgentTask(context.adsTaskId, adapter));
    const persisted = await context.database.query<{ outputs: number; approvals: number; marker: number }>(
      `SELECT (SELECT count(*)::int FROM agent_outputs WHERE task_id=$1) AS outputs,
        (SELECT count(*)::int FROM approvals a JOIN agent_outputs o ON o.id=a.subject_id WHERE o.task_id=$1) AS approvals,
        (SELECT count(*)::int FROM agent_runs WHERE task_id=$1 AND metadata::text LIKE $2) AS marker`, [context.adsTaskId, `%${marker}%`]);
    assert.deepEqual(persisted.rows[0], { outputs: 0, approvals: 0, marker: 0 });
  } finally { await context.database.close(); }
});
