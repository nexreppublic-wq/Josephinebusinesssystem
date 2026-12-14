import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import type { AgentAdapter } from "../../core/agent-runtime/adapters/agent-adapter.js";
import { FakeBrandAgent } from "../../core/agent-runtime/adapters/fake-brand-agent.js";
import { FakeMarketingAgent } from "../../core/agent-runtime/adapters/fake-marketing-agent.js";
import {
  assertAgentActionAllowed,
  RoleBoundaryError,
} from "../../core/agent-runtime/role-policy.js";
import { SqlApprovalService } from "../../core/approvals/services/sql-approval.service.js";
import { SqlHandoffService } from "../../core/handoffs/services/sql-handoff.service.js";
import { SqlTaskService } from "../../core/tasks/services/sql-task.service.js";
import {
  ApprovalGateError,
  DuplicateWorkflowActionError,
  InvalidStateTransitionError,
  WorkflowAuthorizationError,
  WorkflowNotFoundError,
} from "../../core/workflow-engine/errors.js";
import { assertTaskTransition } from "../../core/workflow-engine/state-machine.js";
import { CampaignStageV1Schema } from "../../schemas/campaign/v1/campaign-stage.schema.js";
import { HandoffV1Schema } from "../../schemas/handoff/v1/handoff.schema.js";
import { TaskV1Schema } from "../../schemas/task/v1/task.schema.js";
import { createBaseWorkflow, createTestDatabase, TEST_NOW } from "../helpers/workflow-test-context.js";

async function pendingMarketingWorkflow() {
  const database = await createTestDatabase();
  const base = await createBaseWorkflow(database);
  const execution = await base.engine.runAgentTask(
    base.marketingTaskId,
    new FakeMarketingAgent(),
  );
  return { database, ...base, execution };
}

test("duplicate approval for the same Agent Output is rejected", async () => {
  const context = await pendingMarketingWorkflow();
  try {
    await assert.rejects(
      () =>
        new SqlApprovalService(context.database).request({
          schemaVersion: "1.0.0",
          id: randomUUID(),
          campaignId: context.campaign.campaignId,
          subject: { type: "AGENT_OUTPUT", id: context.execution.outputId },
          status: "PENDING",
          requestedBy: { type: "SYSTEM" },
          requestedAt: TEST_NOW,
          decidedBy: null,
          decidedAt: null,
          decisionNote: null,
          evidence: {},
        }),
      DuplicateWorkflowActionError,
    );
  } finally {
    await context.database.close();
  }
});

test("invalid Task state transition is rejected", () => {
  assert.throws(
    () => assertTaskTransition("READY", "COMPLETED"),
    InvalidStateTransitionError,
  );
});

test("Handoff before Approval is rejected", async () => {
  const context = await pendingMarketingWorkflow();
  try {
    await assert.rejects(
      () =>
        new SqlHandoffService(context.database).create(
          HandoffV1Schema.parse({
            schemaVersion: "1.0.0",
            id: randomUUID(),
            campaignId: context.campaign.campaignId,
            campaignStageId: context.campaign.stageIds.MARKETING,
            taskId: context.marketingTaskId,
            fromAgentId: "marketing-manager",
            toAgentId: "brand-ambassador",
            sourceAgentOutputId: context.execution.outputId,
            approvalId: context.execution.approvalId,
            contract: { name: "campaign-brief-to-creative-package", version: "1.0.0" },
            payload: {},
            status: "PENDING",
            acceptedAt: null,
            completedAt: null,
            metadata: {},
            createdAt: TEST_NOW,
          }),
        ),
      ApprovalGateError,
    );
  } finally {
    await context.database.close();
  }
});

test("wrong Agent ownership is rejected", async () => {
  const database = await createTestDatabase();
  try {
    const context = await createBaseWorkflow(database);
    await assert.rejects(
      () => context.engine.runAgentTask(context.marketingTaskId, new FakeBrandAgent()),
      WorkflowAuthorizationError,
    );
  } finally {
    await database.close();
  }
});

test("missing Campaign is rejected", async () => {
  const database = await createTestDatabase();
  try {
    const context = await createBaseWorkflow(database);
    await assert.rejects(
      () => context.engine.createMarketingTask(randomUUID()),
      WorkflowNotFoundError,
    );
  } finally {
    await database.close();
  }
});

test("missing Task is rejected", async () => {
  const database = await createTestDatabase();
  try {
    const context = await createBaseWorkflow(database);
    await assert.rejects(
      () => context.engine.runAgentTask(randomUUID(), new FakeMarketingAgent()),
      WorkflowNotFoundError,
    );
  } finally {
    await database.close();
  }
});

test("schema-invalid Agent Output fails safely and can resume", async () => {
  const database = await createTestDatabase();
  const invalidAdapter: AgentAdapter = {
    agentId: "marketing-manager",
    async run() {
      return {
        outputType: "campaign-brief",
        payload: { contractVersion: "1.0.0" },
        summary: "Invalid on purpose.",
      };
    },
  };

  try {
    const context = await createBaseWorkflow(database);
    await assert.rejects(() =>
      context.engine.runAgentTask(context.marketingTaskId, invalidAdapter),
    );

    const taskAfterFailure = await database.query<{ status: string }>(
      "SELECT status FROM tasks WHERE id = $1",
      [context.marketingTaskId],
    );
    const runAfterFailure = await database.query<{ status: string }>(
      "SELECT status FROM agent_runs WHERE task_id = $1",
      [context.marketingTaskId],
    );
    const partialWrites = await database.query<{ outputs: number; approvals: number }>(
      `SELECT
        (SELECT count(*)::int FROM agent_outputs WHERE task_id = $1) AS outputs,
        (SELECT count(*)::int FROM approvals WHERE campaign_id = $2) AS approvals`,
      [context.marketingTaskId, context.campaign.campaignId],
    );
    assert.equal(taskAfterFailure.rows[0]?.status, "BLOCKED");
    assert.equal(runAfterFailure.rows[0]?.status, "FAILED");
    assert.deepEqual(partialWrites.rows[0], { outputs: 0, approvals: 0 });

    await context.engine.resumeBlockedTask(context.marketingTaskId, "human-reviewer");
    const recovered = await context.engine.runAgentTask(
      context.marketingTaskId,
      new FakeMarketingAgent(),
    );
    assert.ok(recovered.approvalId);
  } finally {
    await database.close();
  }
});

test("Request Revision records revision history and readies the same Task for explicit rerun", async () => {
  const context = await pendingMarketingWorkflow();
  try {
    await context.engine.decideApproval(
      context.execution.approvalId,
      "REQUEST_REVISION",
      "human-reviewer",
      "Revision required.",
    );
    const states = await context.database.query<{ taskStatus: string; stageStatus: string }>(
      `SELECT tasks.status AS "taskStatus", campaign_stages.status AS "stageStatus"
       FROM tasks
       JOIN campaign_stages ON campaign_stages.id = tasks.campaign_stage_id
       WHERE tasks.id = $1`,
      [context.marketingTaskId],
    );
    assert.deepEqual(states.rows[0], {
      taskStatus: "READY",
      stageStatus: "READY",
    });

    const eventResult = await context.database.query<{ eventType: string }>(
      `SELECT event_type AS "eventType"
       FROM activity_events WHERE aggregate_id = $1`,
      [context.campaign.campaignId],
    );
    const eventTypes = new Set(eventResult.rows.map((event) => event.eventType));
    assert.equal(eventTypes.has("APPROVAL_REJECTED"), false);
    assert.equal(eventTypes.has("REVISION_REQUESTED"), true);
    assert.equal(eventTypes.has("WORKFLOW_RESUMED"), false);

    const rerun = await context.engine.runAgentTask(
      context.marketingTaskId,
      new FakeMarketingAgent(),
    );
    assert.notEqual(rerun.approvalId, context.execution.approvalId);
  } finally {
    await context.database.close();
  }
});

test("a disabled Agent is rejected before its adapter can execute", async () => {
  const database = await createTestDatabase();
  const salesAdapter: AgentAdapter = {
    agentId: "sales-consultant",
    async run() {
      throw new Error("Sales adapter must never execute.");
    },
  };

  try {
    const context = await createBaseWorkflow(database);
    await database.query("UPDATE agent_registry SET status='DISABLED' WHERE agent_id='sales-consultant'");
    const salesStageId = randomUUID();
    const salesTaskId = randomUUID();

    await database.transaction(async (transaction) => {
      await transaction.query(
        `INSERT INTO campaign_stages (
          id, schema_version, campaign_id, stage_key, name, kind, position, status,
          assigned_agent_id, requires_approval, metadata, created_at, updated_at
        ) VALUES (
          $1, '1.0.0', $2, 'sales', 'Sales', 'SALES', 99, 'NOT_AVAILABLE',
          'sales-consultant', false, '{}'::jsonb, $3, $3
        )`,
        [salesStageId, context.campaign.campaignId, TEST_NOW],
      );
      await new SqlTaskService(transaction).create(
        TaskV1Schema.parse({
          schemaVersion: "1.0.0",
          id: salesTaskId,
          campaignId: context.campaign.campaignId,
          campaignStageId: salesStageId,
          assignedAgentId: "sales-consultant",
          title: "Compatibility placeholder",
          description: null,
          status: "READY",
          priority: "NORMAL",
          input: {},
          dueAt: null,
          completedAt: null,
          metadata: {},
          createdAt: TEST_NOW,
          updatedAt: TEST_NOW,
        }),
      );
    });

    await assert.rejects(
      () => context.engine.runAgentTask(salesTaskId, salesAdapter),
      (error: unknown) =>
        error instanceof WorkflowAuthorizationError &&
        /DISABLED/.test(error.message),
    );
  } finally {
    await database.close();
  }
});

test("duplicate Handoff is rejected by service and database idempotency guard", async () => {
  const context = await pendingMarketingWorkflow();
  try {
    const decision = await context.engine.decideApproval(
      context.execution.approvalId,
      "APPROVED",
      "human-reviewer",
    );
    assert.ok(decision.handoffId);

    await assert.rejects(
      () =>
        new SqlHandoffService(context.database).create({
          schemaVersion: "1.0.0",
          id: randomUUID(),
          campaignId: context.campaign.campaignId,
          campaignStageId: context.campaign.stageIds.MARKETING,
          taskId: context.marketingTaskId,
          fromAgentId: "marketing-manager",
          toAgentId: "brand-ambassador",
          sourceAgentOutputId: context.execution.outputId,
          approvalId: context.execution.approvalId,
          contract: { name: "campaign-brief-to-creative-package", version: "1.0.0" },
          payload: {},
          status: "ACCEPTED",
          acceptedAt: TEST_NOW,
          completedAt: null,
          metadata: {},
          createdAt: TEST_NOW,
        }),
      DuplicateWorkflowActionError,
    );
  } finally {
    await context.database.close();
  }
});

test("Approval for an output from the wrong Campaign is rejected", async () => {
  const context = await pendingMarketingWorkflow();
  try {
    const second = await context.engine.createCampaign({
      companyBrainId: context.companyBrainId,
      name: "Second Example Campaign",
      objective: "Provide a different campaign boundary.",
    });
    await context.database.query("UPDATE approvals SET campaign_id = $1 WHERE id = $2", [
      second.campaignId,
      context.execution.approvalId,
    ]);

    await assert.rejects(
      () =>
        context.engine.decideApproval(
          context.execution.approvalId,
          "APPROVED",
          "human-reviewer",
        ),
      ApprovalGateError,
    );
  } finally {
    await context.database.close();
  }
});

test("Task cannot be completed by an unauthorized Agent", async () => {
  const context = await pendingMarketingWorkflow();
  try {
    await context.database.query(
      `UPDATE approvals
       SET status = 'APPROVED', decided_by = '{"type":"HUMAN","id":"reviewer"}'::jsonb,
           decided_at = $1
       WHERE id = $2`,
      [TEST_NOW, context.execution.approvalId],
    );
    await assert.rejects(
      () =>
        new SqlTaskService(context.database).completeAfterApproval(
          context.marketingTaskId,
          "brand-ambassador",
          context.execution.approvalId,
          TEST_NOW,
        ),
      WorkflowAuthorizationError,
    );
    const task = await context.database.query<{ status: string }>(
      "SELECT status FROM tasks WHERE id = $1",
      [context.marketingTaskId],
    );
    assert.equal(task.rows[0]?.status, "AWAITING_APPROVAL");
  } finally {
    await context.database.close();
  }
});

test("failed Approval transaction leaves no partial Handoff or state change", async () => {
  const context = await pendingMarketingWorkflow();
  try {
    await context.database.transaction(async (transaction) => {
      const stage = CampaignStageV1Schema.parse({
        schemaVersion: "1.0.0",
        id: context.campaign.stageIds.BRAND,
        campaignId: context.campaign.campaignId,
        stageKey: "creative-package",
        name: "Creative Package",
        kind: "WORK",
        position: 1,
        status: "READY",
        assignedAgentId: "brand-ambassador",
        requiresApproval: true,
        startedAt: null,
        completedAt: null,
        metadata: {},
        createdAt: TEST_NOW,
        updatedAt: TEST_NOW,
      });
      await transaction.query(
        "UPDATE campaign_stages SET status = 'READY' WHERE id = $1",
        [stage.id],
      );
      await new SqlTaskService(transaction).create({
        schemaVersion: "1.0.0",
        id: randomUUID(),
        campaignId: context.campaign.campaignId,
        campaignStageId: stage.id,
        assignedAgentId: "brand-ambassador",
        title: "Pre-existing conflicting task",
        description: null,
        status: "READY",
        priority: "NORMAL",
        input: {},
        dueAt: null,
        completedAt: null,
        metadata: {},
        createdAt: TEST_NOW,
        updatedAt: TEST_NOW,
      });
    });

    await assert.rejects(
      () =>
        context.engine.decideApproval(
          context.execution.approvalId,
          "APPROVED",
          "human-reviewer",
        ),
      DuplicateWorkflowActionError,
    );

    const approval = await context.database.query<{ status: string }>(
      "SELECT status FROM approvals WHERE id = $1",
      [context.execution.approvalId],
    );
    const marketingTask = await context.database.query<{ status: string }>(
      "SELECT status FROM tasks WHERE id = $1",
      [context.marketingTaskId],
    );
    const marketingStage = await context.database.query<{ status: string }>(
      "SELECT status FROM campaign_stages WHERE id = $1",
      [context.campaign.stageIds.MARKETING],
    );
    const handoffs = await context.database.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM handoffs WHERE campaign_id = $1",
      [context.campaign.campaignId],
    );

    assert.equal(approval.rows[0]?.status, "PENDING");
    assert.equal(marketingTask.rows[0]?.status, "AWAITING_APPROVAL");
    assert.equal(marketingStage.rows[0]?.status, "AWAITING_APPROVAL");
    assert.equal(handoffs.rows[0]?.count, 0);
  } finally {
    await context.database.close();
  }
});

test("approving twice creates only one Handoff and one next Task", async () => {
  const context = await pendingMarketingWorkflow();
  try {
    await context.engine.decideApproval(
      context.execution.approvalId,
      "APPROVED",
      "human-reviewer",
    );
    await assert.rejects(
      () =>
        context.engine.decideApproval(
          context.execution.approvalId,
          "APPROVED",
          "human-reviewer",
        ),
      DuplicateWorkflowActionError,
    );

    const counts = await context.database.query<{ handoffs: number; brandTasks: number }>(
      `SELECT
        (SELECT count(*)::int FROM handoffs WHERE campaign_id = $1) AS handoffs,
        (
          SELECT count(*)::int
          FROM tasks
          JOIN campaign_stages ON campaign_stages.id = tasks.campaign_stage_id
          WHERE campaign_stages.campaign_id = $1
            AND campaign_stages.stage_key = 'creative-package'
        ) AS "brandTasks"`,
      [context.campaign.campaignId],
    );
    assert.deepEqual(counts.rows[0], { handoffs: 1, brandTasks: 1 });
  } finally {
    await context.database.close();
  }
});

test("Role Policy allows owned actions and rejects forbidden actions", () => {
  assert.doesNotThrow(() =>
    assertAgentActionAllowed("marketing-manager", "campaign-brief"),
  );
  assert.doesNotThrow(() =>
    assertAgentActionAllowed("brand-ambassador", "creative-package"),
  );
  assert.doesNotThrow(() => assertAgentActionAllowed("ads-specialist", "ads-setup"));

  assert.throws(
    () => assertAgentActionAllowed("marketing-manager", "final-creative-production"),
    RoleBoundaryError,
  );
  assert.throws(
    () => assertAgentActionAllowed("brand-ambassador", "ads-budget-targeting-decision"),
    RoleBoundaryError,
  );
  assert.throws(
    () => assertAgentActionAllowed("ads-specialist", "sales-follow-up"),
    RoleBoundaryError,
  );
});
