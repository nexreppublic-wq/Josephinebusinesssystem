import assert from "node:assert/strict";
import test from "node:test";

import { FakeBrandAgent } from "../../core/agent-runtime/adapters/fake-brand-agent.js";
import { FakeAdsAgent } from "../../core/agent-runtime/adapters/fake-ads-agent.js";
import { FakeMarketingAgent } from "../../core/agent-runtime/adapters/fake-marketing-agent.js";
import { WorkflowEngineV1 } from "../../core/workflow-engine/workflow-engine.js";
import { createBaseWorkflow, createTestDatabase, TEST_NOW } from "../helpers/workflow-test-context.js";

test("Campaign -> Marketing -> Brand -> Ads stops at Human Ads Launch Approval", async () => {
  const database = await createTestDatabase();

  try {
    const { campaign, marketingTaskId, engine } = await createBaseWorkflow(database);
    await database.query("UPDATE agent_registry SET status='LIVE', package_version='1.0.0' WHERE agent_id='ads-specialist'");
    const marketing = await engine.runAgentTask(marketingTaskId, new FakeMarketingAgent());

    const brandBeforeApproval = await database.query<{ count: number }>(
      `SELECT count(*)::int AS count
       FROM tasks JOIN campaign_stages ON campaign_stages.id = tasks.campaign_stage_id
       WHERE campaign_stages.campaign_id = $1 AND campaign_stages.stage_key = 'creative-package'`,
      [campaign.campaignId],
    );
    assert.equal(brandBeforeApproval.rows[0]?.count, 0);

    const resumedEngine = new WorkflowEngineV1(database, { now: () => TEST_NOW });
    const marketingDecision = await resumedEngine.decideApproval(
      marketing.approvalId,
      "APPROVED",
      "human-reviewer",
    );
    assert.ok(marketingDecision.handoffId);
    assert.ok(marketingDecision.nextTaskId);

    const brand = await resumedEngine.runAgentTask(
      marketingDecision.nextTaskId,
      new FakeBrandAgent(),
    );
    const adsBeforeApproval = await database.query<{ count: number }>(
      `SELECT count(*)::int AS count
       FROM tasks JOIN campaign_stages ON campaign_stages.id = tasks.campaign_stage_id
       WHERE campaign_stages.campaign_id = $1 AND campaign_stages.stage_key = 'ads-setup'`,
      [campaign.campaignId],
    );
    assert.equal(adsBeforeApproval.rows[0]?.count, 0);

    const brandDecision = await resumedEngine.decideApproval(
      brand.approvalId,
      "APPROVED",
      "human-reviewer",
    );
    assert.ok(brandDecision.handoffId);
    assert.ok(brandDecision.nextTaskId);

    const ads = await resumedEngine.runAgentTask(brandDecision.nextTaskId, new FakeAdsAgent());
    await assert.rejects(() => resumedEngine.assertAdsLaunchAllowed(campaign.campaignId));
    const adsApproval = await database.query<{ status: string }>("SELECT status FROM approvals WHERE id=$1", [ads.approvalId]);
    assert.equal(adsApproval.rows[0]?.status, "PENDING");

    const counts: Record<string, number> = {};
    for (const table of [
      "campaigns",
      "campaign_stages",
      "tasks",
      "agent_runs",
      "agent_outputs",
      "approvals",
      "handoffs",
      "activity_events",
      "agent_registry",
    ]) {
      const result = await database.query<{ count: number }>(
        `SELECT count(*)::int AS count FROM ${table}`,
      );
      counts[table] = result.rows[0]?.count ?? 0;
    }

    assert.deepEqual(
      {
        campaigns: counts.campaigns,
        campaignStages: counts.campaign_stages,
        tasks: counts.tasks,
        agentRuns: counts.agent_runs,
        agentOutputs: counts.agent_outputs,
        approvals: counts.approvals,
        handoffs: counts.handoffs,
        agentRegistry: counts.agent_registry,
      },
      {
        campaigns: 1,
        campaignStages: 3,
        tasks: 3,
        agentRuns: 3,
        agentOutputs: 3,
        approvals: 3,
        handoffs: 2,
        agentRegistry: 4,
      },
    );
    assert.ok((counts.activity_events ?? 0) >= 26);

    const eventResult = await database.query<{ eventType: string }>(
      `SELECT event_type AS "eventType"
       FROM activity_events WHERE aggregate_id = $1`,
      [campaign.campaignId],
    );
    const eventTypes = new Set(eventResult.rows.map((row) => row.eventType));
    for (const eventType of [
      "CAMPAIGN_CREATED",
      "TASK_CREATED",
      "AGENT_STARTED",
      "AGENT_OUTPUT_CREATED",
      "APPROVAL_REQUESTED",
      "APPROVAL_APPROVED",
      "HANDOFF_CREATED",
      "HANDOFF_RECEIVED",
      "NEXT_TASK_CREATED",
      "WORKFLOW_BLOCKED",
      "WORKFLOW_RESUMED",
    ]) {
      assert.equal(eventTypes.has(eventType), true, `Expected activity ${eventType}.`);
    }
  } finally {
    await database.close();
  }
});
