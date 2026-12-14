// Student v2.3.3 port of the Owner FIX6 formal workflow retry test
// (tests/collaboration/owner-formal-workflow-task-retry.test.ts), extended per
// the Owner decision of 2026-11-06: the retry is bound to the Campaign and Task
// (no AI Team conversation), only the Task's own employee may re-run it, and a
// pre-HTTP TASK_LIMIT_EXCEEDED block is also retryable once.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createDashboardServer } from "../../apps/dashboard/server.js";
import type { AgentAdapter } from "../../core/agent-runtime/adapters/agent-adapter.js";
import { FakeAdsAgent } from "../../core/agent-runtime/adapters/fake-ads-agent.js";
import { FakeBrandAgent } from "../../core/agent-runtime/adapters/fake-brand-agent.js";
import { FakeMarketingAgent } from "../../core/agent-runtime/adapters/fake-marketing-agent.js";
import { OpenAIProviderError } from "../../core/agent-runtime/providers/openai-responses-provider.adapter.js";
import { enrichFormalWorkflowFailure } from "../../core/collaboration/formal-workflow-failure.js";
import {
  exactSameOriginFormalRetry,
  FormalWorkflowRetryConfirmationPhrase,
  FormalWorkflowRetryCsrfStore,
  FormalWorkflowTaskRetryError,
  FormalWorkflowTaskRetryService,
} from "../../core/collaboration/formal-workflow-task-retry.service.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import { StudentCloudConfigurationContract } from "../../core/deployment-config/student-cloud-contract.js";
import type { OrchestratedAgentExecutor } from "../../core/orchestrator/services/configured-agent-executor.js";
import { CloudUpgradeCoordinator } from "../../core/student-update/cloud-coordination.js";
import { campaignBrief, companyBrainContent } from "../fixtures/phase-04.js";
import { createBaseWorkflow, createTestDatabase, TEST_NOW } from "../helpers/workflow-test-context.js";

type AgentId = "marketing-manager" | "brand-ambassador" | "ads-specialist";

function invalidMarketingAdapter(): AgentAdapter {
  const base = new FakeMarketingAgent();
  return {
    agentId: "marketing-manager",
    safeFailureEvidence: () => ({ httpAttempted: true, providerHttpStatus: 200, providerModel: "gpt-6-luna" }),
    async run(context) {
      const result = await base.run(context);
      return { ...result, payload: { ...campaignBrief("retry-gate"), channels: [] } };
    },
  };
}

// Same shape the Agent Runtime throws when the token/cost preflight stops the
// request before any HTTP call (core/agent-runtime/runtime.ts).
function taskLimitAdapter(agentId: AgentId, httpAttempted = false): AgentAdapter {
  return {
    agentId,
    async run() {
      throw enrichFormalWorkflowFailure(new OpenAIProviderError("TASK_LIMIT_EXCEEDED"), {
        providerErrorCode: "TASK_LIMIT_EXCEEDED", httpAttempted, providerHttpStatus: null, providerModel: "gpt-6-luna",
      });
    },
  };
}

function fakeAgent(agentId: AgentId): AgentAdapter {
  return agentId === "marketing-manager" ? new FakeMarketingAgent()
    : agentId === "brand-ambassador" ? new FakeBrandAgent() : new FakeAdsAgent();
}

async function blockedFixture(agentId: AgentId = "marketing-manager", block: (agentId: AgentId) => AgentAdapter = () => invalidMarketingAdapter()) {
  const database = await createTestDatabase();
  const base = await createBaseWorkflow(database);
  let taskId = base.marketingTaskId;
  for (const upstream of ["marketing-manager", "brand-ambassador"] as const) {
    if (upstream === agentId) break;
    const done = await base.engine.runAgentTask(taskId, fakeAgent(upstream));
    taskId = (await base.engine.decideApproval(done.approvalId, "APPROVED", "owner-test")).nextTaskId!;
  }
  await assert.rejects(() => base.engine.runAgentTask(taskId, block(agentId)));
  const workspaceId = randomUUID();
  const resolveWorkspace = async () => ({ workspaceId, companyId: base.companyBrainId });
  return { database, base, taskId, workspaceId, resolveWorkspace };
}

function successExecutor(fixture: Awaited<ReturnType<typeof blockedFixture>>, expectedAgent: AgentId = "marketing-manager", onCall = () => undefined): OrchestratedAgentExecutor {
  return {
    async execute(agentId, taskId) {
      onCall();
      assert.equal(agentId, expectedAgent);
      const result = await fixture.base.engine.runAgentTask(taskId, fakeAgent(expectedAgent));
      return { ...result, providerKey: "stub", modelKey: "gpt-6-luna",
        usage: { responseId: null, model: "gpt-6-luna", serviceTier: null, inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, totalTokens: 0 },
        estimatedCostUsd: 0 };
    },
  };
}

async function counts(database: Awaited<ReturnType<typeof createTestDatabase>>) {
  return (await database.query<{ campaigns: number; tasks: number; approvals: number; handoffs: number; runs: number }>(
    `SELECT (SELECT count(*)::int FROM campaigns) campaigns,(SELECT count(*)::int FROM tasks) tasks,
     (SELECT count(*)::int FROM approvals) approvals,(SELECT count(*)::int FROM handoffs) handoffs,
     (SELECT count(*)::int FROM agent_runs) runs`,
  )).rows[0]!;
}

test("retry CSRF is exact-binding, single-use and exact HTTPS same-origin", () => {
  const binding = { taskId: randomUUID(), campaignId: randomUUID(), workspaceId: randomUUID() };
  let now = 1_000;
  const store = new FormalWorkflowRetryCsrfStore(() => now, () => "a".repeat(64));
  const issued = store.issue(binding);
  assert.equal(store.consume(issued.token, issued.token, { ...binding, campaignId: randomUUID() }), false);
  assert.equal(store.consume(issued.token, issued.token, binding), false);
  const second = store.issue(binding);
  assert.equal(store.consume(second.token, second.token, binding), true);
  assert.equal(store.consume(second.token, second.token, binding), false);
  const expired = store.issue(binding); now += 300_001;
  assert.equal(store.consume(expired.token, expired.token, binding), false);
  // A Dashboard-created Brain has no portable workspace; the binding stays exact.
  const legacy = { ...binding, workspaceId: null };
  const legacyToken = store.issue(legacy);
  assert.equal(store.consume(legacyToken.token, legacyToken.token, { ...legacy, workspaceId: randomUUID() }), false);
  const legacyAgain = store.issue(legacy);
  assert.equal(store.consume(legacyAgain.token, legacyAgain.token, legacy), true);
  assert.throws(() => store.issue({ ...binding, conversationId: randomUUID() }));
  assert.equal(exactSameOriginFormalRetry({ origin: "https://owner.example", host: "owner.example", secFetchSite: "same-origin" }), true);
  assert.equal(exactSameOriginFormalRetry({ origin: "https://evil.example", host: "owner.example", secFetchSite: "same-origin" }), false);
  assert.equal(exactSameOriginFormalRetry({ origin: "https://owner.example", host: "owner.example", secFetchSite: "cross-site" }), false);
  assert.equal(exactSameOriginFormalRetry({ origin: null, host: "owner.example", secFetchSite: "same-origin" }), false);
});

test("explicit retry reuses the exact blocked Task once, without a conversation, and stops at Human Approval", async () => {
  const fixture = await blockedFixture();
  try {
    let calls = 0;
    const service = new FormalWorkflowTaskRetryService(
      fixture.database, successExecutor(fixture, "marketing-manager", () => { calls++; }), () => TEST_NOW, fixture.resolveWorkspace,
    );
    assert.equal((await fixture.database.query<{ count: number }>("SELECT count(*)::int count FROM conversations")).rows[0]?.count, 0);
    const control = await service.inspect(fixture.taskId);
    assert.deepEqual(control.binding, {
      taskId: fixture.taskId,
      campaignId: fixture.base.campaign.campaignId,
      workspaceId: fixture.workspaceId,
    });
    assert.equal(control.priorFailure.code, "WORKFLOW_OUTPUT_SCHEMA_VALIDATION_FAILED");
    const requestId = randomUUID();
    const before = await counts(fixture.database);
    const result = await service.retry({ ...control.binding, requestId, confirmationPhrase: FormalWorkflowRetryConfirmationPhrase }, "owner-test");
    const after = await counts(fixture.database);
    assert.equal(calls, 1);
    assert.equal(result.duplicate, false);
    assert.deepEqual({ campaigns: after.campaigns, tasks: after.tasks, handoffs: after.handoffs },
      { campaigns: before.campaigns, tasks: before.tasks, handoffs: before.handoffs });
    assert.equal(after.approvals, before.approvals + 1);
    assert.equal(after.runs, before.runs + 1);
    assert.deepEqual((await fixture.database.query(
      "SELECT t.status AS task,s.status AS stage,a.status AS approval FROM tasks t JOIN campaign_stages s ON s.id=t.campaign_stage_id JOIN approvals a ON a.id=$2 WHERE t.id=$1",
      [fixture.taskId, result.approvalId],
    )).rows[0], { task: "AWAITING_APPROVAL", stage: "AWAITING_APPROVAL", approval: "PENDING" });

    const replay = await new FormalWorkflowTaskRetryService(
      fixture.database, successExecutor(fixture, "marketing-manager", () => { calls++; }), () => TEST_NOW, fixture.resolveWorkspace,
    ).retry({ ...control.binding, requestId, confirmationPhrase: FormalWorkflowRetryConfirmationPhrase }, "owner-test");
    assert.equal(replay.duplicate, true);
    assert.equal(calls, 1);
    await assert.rejects(
      () => service.retry({ ...control.binding, requestId: randomUUID(), confirmationPhrase: FormalWorkflowRetryConfirmationPhrase }, "owner-test"),
      (error: unknown) => error instanceof FormalWorkflowTaskRetryError && error.code === "FORMAL_TASK_RETRY_ALREADY_CONSUMED",
    );
    assert.equal(calls, 1);
  } finally { await fixture.database.close(); }
});

for (const agentId of ["brand-ambassador", "ads-specialist"] as const) {
  test(`${agentId} TASK_LIMIT block before HTTP is retried once by the same employee and stops at Human Approval`, async () => {
    const fixture = await blockedFixture(agentId, (id) => taskLimitAdapter(id));
    try {
      let calls = 0;
      const persisted = (await fixture.database.query<{ failure: any }>(
        "SELECT error->'details'->'formalWorkflowFailure' AS failure FROM agent_runs WHERE task_id=$1 AND status='FAILED'", [fixture.taskId],
      )).rows[0]?.failure;
      assert.deepEqual({ stage: persisted?.stage, code: persisted?.code, httpAttempted: persisted?.httpAttempted },
        { stage: "PROVIDER_REQUEST", code: "TASK_LIMIT_EXCEEDED", httpAttempted: false });
      const service = new FormalWorkflowTaskRetryService(
        fixture.database, successExecutor(fixture, agentId, () => { calls++; }), () => TEST_NOW, fixture.resolveWorkspace,
      );
      const control = await service.inspect(fixture.taskId);
      assert.equal(control.priorFailure.code, "TASK_LIMIT_EXCEEDED");
      const before = await counts(fixture.database);
      const result = await service.retry({ ...control.binding, requestId: randomUUID(), confirmationPhrase: FormalWorkflowRetryConfirmationPhrase }, "owner-test");
      const after = await counts(fixture.database);
      assert.equal(calls, 1);
      assert.equal(after.tasks, before.tasks);
      assert.equal(after.approvals, before.approvals + 1);
      assert.deepEqual((await fixture.database.query(
        "SELECT t.status AS task,t.assigned_agent_id AS agent,a.status AS approval FROM tasks t JOIN approvals a ON a.id=$2 WHERE t.id=$1",
        [fixture.taskId, result.approvalId],
      )).rows[0], { task: "AWAITING_APPROVAL", agent: agentId, approval: "PENDING" });
      await assert.rejects(
        () => service.retry({ ...control.binding, requestId: randomUUID(), confirmationPhrase: FormalWorkflowRetryConfirmationPhrase }, "owner-test"),
        (error: unknown) => error instanceof FormalWorkflowTaskRetryError && error.code === "FORMAL_TASK_RETRY_ALREADY_CONSUMED",
      );
      assert.equal(calls, 1);
    } finally { await fixture.database.close(); }
  });
}

test("TASK_LIMIT recorded with the pre-port PROVIDER_CONFIGURATION stage is retryable; one that reached HTTP is not", async () => {
  const legacy = await blockedFixture("brand-ambassador", (id) => taskLimitAdapter(id));
  try {
    await legacy.database.query(
      `UPDATE agent_runs SET error=jsonb_set(error,'{details,formalWorkflowFailure,stage}','"PROVIDER_CONFIGURATION"'::jsonb) WHERE task_id=$1 AND status='FAILED'`,
      [legacy.taskId],
    );
    const control = await new FormalWorkflowTaskRetryService(legacy.database, null, () => TEST_NOW, legacy.resolveWorkspace).inspect(legacy.taskId);
    assert.equal(control.priorFailure.stage, "PROVIDER_CONFIGURATION");
  } finally { await legacy.database.close(); }

  const attempted = await blockedFixture("brand-ambassador", (id) => taskLimitAdapter(id, true));
  try {
    await assert.rejects(
      () => new FormalWorkflowTaskRetryService(attempted.database, null, () => TEST_NOW, attempted.resolveWorkspace).inspect(attempted.taskId),
      (error: unknown) => error instanceof FormalWorkflowTaskRetryError && error.code === "FORMAL_TASK_RETRY_FAILURE_NOT_ALLOWED",
    );
  } finally { await attempted.database.close(); }
});

test("exact workspace, Campaign, Task and confirmation bindings fail closed before execution", async () => {
  const fixture = await blockedFixture();
  try {
    let calls = 0;
    const service = new FormalWorkflowTaskRetryService(
      fixture.database, successExecutor(fixture, "marketing-manager", () => { calls++; }), () => TEST_NOW, fixture.resolveWorkspace,
    );
    const control = await service.inspect(fixture.taskId);
    const requestId = randomUUID();
    for (const altered of [
      { ...control.binding, campaignId: randomUUID() },
      { ...control.binding, workspaceId: randomUUID() },
      { ...control.binding, workspaceId: null },
    ]) {
      await assert.rejects(
        () => service.retry({ ...altered, requestId, confirmationPhrase: FormalWorkflowRetryConfirmationPhrase }, "owner-test"),
        FormalWorkflowTaskRetryError,
      );
    }
    await assert.rejects(
      () => service.retry({ ...control.binding, taskId: randomUUID(), requestId, confirmationPhrase: FormalWorkflowRetryConfirmationPhrase }, "owner-test"),
      FormalWorkflowTaskRetryError,
    );
    await assert.rejects(
      () => service.retry({ ...control.binding, requestId, confirmationPhrase: "CONFIRM" }, "owner-test"),
    );
    await assert.rejects(
      () => service.retry({ ...control.binding, conversationId: randomUUID(), requestId, confirmationPhrase: FormalWorkflowRetryConfirmationPhrase }, "owner-test"),
    );
    assert.equal(calls, 0);
    assert.equal((await fixture.database.query<{ status: string }>("SELECT status FROM tasks WHERE id=$1", [fixture.taskId])).rows[0]?.status, "BLOCKED");
  } finally { await fixture.database.close(); }
});

test("Owner HTTP retry requires authentication, exact Origin, CSRF and fixed confirmation", async () => {
  const fixture = await blockedFixture("brand-ambassador", (id) => taskLimitAdapter(id));
  // The server uses the real active-Brain resolver, so the Dashboard-created Brain needs an ACTIVE version.
  const brain = new CompanyBrainRuntimeService(fixture.database);
  const draft = await brain.createDraft(fixture.base.companyBrainId, companyBrainContent("DEVELOPMENT TEST DATA: formal retry"));
  await brain.activate(fixture.base.companyBrainId, draft.versionNumber);
  let calls = 0;
  const executor = successExecutor(fixture, "brand-ambassador", () => { calls++; });
  let owner = false;
  const cloudConfiguration = new StudentCloudConfigurationContract(fixture.database, new CloudUpgradeCoordinator({ assertReady() {} }));
  const server = createDashboardServer(fixture.database, undefined, {
    productionMode: true, ownerAuthorized: () => owner, cloudConfiguration, agentExecutor: executor,
  });
  try {
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); if (!address || typeof address === "string") throw new Error("TEST_SERVER_BIND_FAILED");
    const base = `http://127.0.0.1:${address.port}`;
    assert.notEqual((await fetch(`${base}/api/tasks/${fixture.taskId}`)).status, 200);
    owner = true;
    const viewResponse = await fetch(`${base}/api/tasks/${fixture.taskId}`);
    assert.equal(viewResponse.status, 200);
    const view = await viewResponse.json() as { formalWorkflowRetry: any };
    assert.equal(view.formalWorkflowRetry?.eligible, true);
    // The test Brain is Dashboard-created, so the default resolver binds a null workspace.
    assert.deepEqual(view.formalWorkflowRetry.binding, { taskId: fixture.taskId, campaignId: fixture.base.campaign.campaignId, workspaceId: null });
    assert.match(view.formalWorkflowRetry.csrfToken, /^[a-f0-9]{64}$/);
    const control = view.formalWorkflowRetry, requestId = randomUUID();
    const body = JSON.stringify({ ...control.binding, requestId, confirmationPhrase: control.confirmationPhrase, csrfToken: control.csrfToken });
    const sameOrigin = { origin: `https://127.0.0.1:${address.port}`, "sec-fetch-site": "same-origin" };
    owner = false;
    const unauthenticated = await fetch(`${base}/api/tasks/${fixture.taskId}/retry`, {
      method: "POST", headers: { "content-type": "application/json", "x-nexrep-csrf": control.csrfToken, ...sameOrigin }, body,
    });
    assert.notEqual(unauthenticated.status, 200);
    owner = true;
    const missingOrigin = await fetch(`${base}/api/tasks/${fixture.taskId}/retry`, {
      method: "POST", headers: { "content-type": "application/json", "x-nexrep-csrf": control.csrfToken }, body,
    });
    assert.equal(missingOrigin.status, 403);
    assert.equal((await missingOrigin.json() as { code: string }).code, "FORMAL_TASK_RETRY_ORIGIN_REJECTED");
    const missingHeader = await fetch(`${base}/api/tasks/${fixture.taskId}/retry`, {
      method: "POST", headers: { "content-type": "application/json", ...sameOrigin }, body,
    });
    assert.equal(missingHeader.status, 403);
    assert.equal((await missingHeader.json() as { code: string }).code, "FORMAL_TASK_RETRY_CSRF_REJECTED");
    assert.equal(calls, 0);
    // The rejected attempt consumed that token; a fresh view issues a new one.
    const fresh = (await (await fetch(`${base}/api/tasks/${fixture.taskId}`)).json() as { formalWorkflowRetry: any }).formalWorkflowRetry;
    const executed = await fetch(`${base}/api/tasks/${fixture.taskId}/retry`, {
      method: "POST", headers: { "content-type": "application/json", "x-nexrep-csrf": fresh.csrfToken, ...sameOrigin },
      body: JSON.stringify({ ...fresh.binding, requestId, confirmationPhrase: fresh.confirmationPhrase, csrfToken: fresh.csrfToken }),
    });
    assert.equal(executed.status, 200);
    assert.ok((await executed.json() as { approvalId?: string }).approvalId);
    assert.equal(calls, 1);
    const after = await (await fetch(`${base}/api/tasks/${fixture.taskId}`)).json() as { status: string; formalWorkflowRetry: unknown };
    assert.equal(after.status, "AWAITING_APPROVAL");
    assert.equal(after.formalWorkflowRetry, null);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await fixture.database.close();
  }
});

test("duplicate click while the first request is running never starts a second Provider call", async () => {
  const fixture = await blockedFixture();
  try {
    let calls = 0;
    let release!: () => void;
    let started!: () => void;
    const startedPromise = new Promise<void>(resolve => { started = resolve; });
    const wait = new Promise<void>(resolve => { release = resolve; });
    const delegate = successExecutor(fixture);
    const executor: OrchestratedAgentExecutor = { async execute(agentId, taskId) {
      calls++; started(); await wait; return delegate.execute(agentId, taskId);
    } };
    const service = new FormalWorkflowTaskRetryService(fixture.database, executor, () => TEST_NOW, fixture.resolveWorkspace);
    const control = await service.inspect(fixture.taskId);
    const input = { ...control.binding, requestId: randomUUID(), confirmationPhrase: FormalWorkflowRetryConfirmationPhrase };
    const first = service.retry(input, "owner-test");
    await startedPromise;
    await assert.rejects(() => service.retry(input, "owner-test"),
      (error: unknown) => error instanceof FormalWorkflowTaskRetryError && error.code === "FORMAL_TASK_RETRY_IN_PROGRESS");
    assert.equal(calls, 1);
    release(); await first;
    assert.equal(calls, 1);
  } finally { await fixture.database.close(); }
});

test("legacy unknown diagnostic and a second failure remain fail-closed with fixed evidence", async () => {
  const unknown = await createTestDatabase();
  try {
    const base = await createBaseWorkflow(unknown);
    const workspaceId = randomUUID();
    await unknown.query("UPDATE tasks SET status='BLOCKED' WHERE id=$1", [base.marketingTaskId]);
    await unknown.query("UPDATE campaign_stages SET status='BLOCKED' WHERE id=(SELECT campaign_stage_id FROM tasks WHERE id=$1)", [base.marketingTaskId]);
    await assert.rejects(
      () => new FormalWorkflowTaskRetryService(unknown, null, () => TEST_NOW, async () => ({ workspaceId, companyId: base.companyBrainId })).inspect(base.marketingTaskId),
      (error: unknown) => error instanceof FormalWorkflowTaskRetryError && error.code === "PRIOR_FAILURE_DIAGNOSTIC_UNAVAILABLE",
    );
  } finally { await unknown.close(); }

  const fixture = await blockedFixture();
  try {
    let calls = 0;
    const executor: OrchestratedAgentExecutor = { async execute(_agentId, taskId) { calls++; await fixture.base.engine.runAgentTask(taskId, invalidMarketingAdapter()); throw new Error("UNREACHABLE"); } };
    const service = new FormalWorkflowTaskRetryService(fixture.database, executor, () => TEST_NOW, fixture.resolveWorkspace);
    const control = await service.inspect(fixture.taskId);
    await assert.rejects(
      () => service.retry({ ...control.binding, requestId: randomUUID(), confirmationPhrase: FormalWorkflowRetryConfirmationPhrase }, "owner-test"),
      (error: unknown) => error instanceof FormalWorkflowTaskRetryError && error.code === "WORKFLOW_OUTPUT_SCHEMA_VALIDATION_FAILED",
    );
    assert.equal(calls, 1);
    const marker = (await fixture.database.query<{ marker: any }>("SELECT metadata->'formalWorkflowHumanRetry' AS marker FROM tasks WHERE id=$1", [fixture.taskId])).rows[0]?.marker;
    assert.deepEqual({ state: marker?.state, failureStage: marker?.failureStage, failureCode: marker?.failureCode, validationFieldPath: marker?.validationFieldPath },
      { state: "FAILED", failureStage: "OUTPUT_SCHEMA_VALIDATION", failureCode: "WORKFLOW_OUTPUT_SCHEMA_VALIDATION_FAILED", validationFieldPath: "channels" });
    await assert.rejects(
      () => service.inspect(fixture.taskId),
      (error: unknown) => error instanceof FormalWorkflowTaskRetryError && error.code === "FORMAL_TASK_RETRY_ALREADY_CONSUMED",
    );
  } finally { await fixture.database.close(); }
});

test("task page offers the retry only from the server control and sends the CSRF header", async () => {
  const source = await readFile(new URL("../../apps/dashboard/public/task-detail.js", import.meta.url), "utf8");
  assert.match(source, /d\.formalWorkflowRetry\?\.eligible\?/);
  assert.match(source, /data-retry-formal-task/);
  assert.match(source, /'x-nexrep-csrf':control\.csrfToken/);
  assert.match(source, /confirm\(taskText\('retryConfirm',ctx\.language\)\)/);
  const { taskDetailMarkup } = await import("../../apps/dashboard/public/task-detail.js");
  const ctx = { language: "zh", t: (value: string) => value, taskDisplayName: (value: any) => value.title, employeeName: (value: string) => value, fmtDate: (value: string) => value, pill: (value: string) => value };
  const task = { id: randomUUID(), title: "Blocked", status: "BLOCKED", assignedAgentId: "brand-ambassador", blockers: [], upstream: [], canRun: false };
  assert.doesNotMatch(taskDetailMarkup({ ...task, formalWorkflowRetry: null }, ctx), /data-retry-formal-task/);
  const offered = taskDetailMarkup({ ...task, formalWorkflowRetry: { eligible: true } }, ctx);
  assert.match(offered, /data-retry-formal-task/);
  assert.match(offered, /重试此任务/);
});
