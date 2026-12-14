import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { AgentPackageLoadError, AgentPackageLoader } from "../../core/agent-packages/agent-package-loader.js";
import type { LoadedAgentPackageV1 } from "../../core/agent-packages/agent-package.schema.js";
import { MarketingManagerRuntimeAdapter } from "../../core/agent-runtime/adapters/marketing-manager-runtime.adapter.js";
import { loadModelProviderConfig } from "../../core/agent-runtime/model-provider.config.js";
import { ControlledTestProviderAdapter } from "../../core/agent-runtime/providers/controlled-test-provider.adapter.js";
import { assertAgentActionAllowed, RoleBoundaryError } from "../../core/agent-runtime/role-policy.js";
import { assertNoSecrets, SecretExposureError } from "../../core/agent-runtime/secret-guard.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import { ContextBuilderV1 } from "../../core/context-builder/services/context-builder.service.js";
import { rollbackDevelopmentMigrations } from "../../database/dev/migration-runner.js";
import { createBaseWorkflow, createTestDatabase, TEST_NOW } from "../helpers/workflow-test-context.js";
import { campaignBrief, companyBrainContent } from "../fixtures/phase-04.js";

const projectRoot = fileURLToPath(new URL("../../", import.meta.url));
const controlledPackagePath = "tests/fixtures/agent-packages/controlled-marketing";
const runtimePackagePath = "agents/marketing-manager";

async function activeWorkflow(label = "One") {
  const database = await createTestDatabase();
  const base = await createBaseWorkflow(database);
  const brains = new CompanyBrainRuntimeService(database, { now: () => TEST_NOW });
  const draft = await brains.createDraft(base.companyBrainId, companyBrainContent(label));
  await brains.activate(base.companyBrainId, draft.versionNumber);
  return { database, base, brains };
}

function runtimeAdapter(
  database: Awaited<ReturnType<typeof createTestDatabase>>,
  provider: ControlledTestProviderAdapter,
) {
  return new MarketingManagerRuntimeAdapter(
    database,
    new AgentPackageLoader(projectRoot),
    runtimePackagePath,
    provider,
  );
}

test("Company Brain draft validates and receives the next version", async () => {
  const database = await createTestDatabase();
  try {
    const base = await createBaseWorkflow(database);
    const draft = await new CompanyBrainRuntimeService(database, { now: () => TEST_NOW })
      .createDraft(base.companyBrainId, companyBrainContent());
    assert.equal(draft.status, "DRAFT");
    assert.equal(draft.versionNumber, 1);
  } finally { await database.close(); }
});

test("Company Brain activation exposes exactly one active version", async () => {
  const context = await activeWorkflow();
  try {
    const active = await context.brains.getActive(context.base.companyBrainId);
    const count = await context.database.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM company_brain_versions WHERE company_brain_id = $1 AND status = 'ACTIVE'",
      [context.base.companyBrainId],
    );
    assert.equal(active.versionNumber, 1);
    assert.equal(count.rows[0]?.count, 1);
  } finally { await context.database.close(); }
});

test("activating a new Brain version archives but does not mutate the previous snapshot", async () => {
  const context = await activeWorkflow("One");
  try {
    const before = await context.brains.getHistorical(context.base.companyBrainId, 1);
    const draft = await context.brains.createDraft(context.base.companyBrainId, companyBrainContent("Two"));
    await context.brains.activate(context.base.companyBrainId, draft.versionNumber);
    const after = await context.brains.getHistorical(context.base.companyBrainId, 1);
    assert.equal(after.status, "ARCHIVED");
    assert.equal(after.checksumSha256, before.checksumSha256);
    assert.deepEqual(after.content, before.content);
    await assert.rejects(() => context.database.query(
      "UPDATE company_brain_versions SET content = '{}'::jsonb WHERE id = $1",
      [before.id],
    ));
  } finally { await context.database.close(); }
});

test("database rejects a second active Brain version", async () => {
  const context = await activeWorkflow();
  try {
    const second = await context.brains.createDraft(context.base.companyBrainId, companyBrainContent("Two"));
    await assert.rejects(() => context.database.query(
      "UPDATE company_brain_versions SET status = 'ACTIVE', activated_at = $1 WHERE id = $2",
      [TEST_NOW, second.id],
    ));
  } finally { await context.database.close(); }
});

test("Phase 04 down migration removes additive runtime tables cleanly", async () => {
  const database = await createTestDatabase();
  try {
    const rolledBack = await rollbackDevelopmentMigrations(database);
    assert.equal(rolledBack.includes("0003_phase_04_runtime_foundation"), true);
    const table = await database.query<{ tableName: string | null }>(
      "SELECT to_regclass('public.agent_run_context_traces')::text AS \"tableName\"",
    );
    assert.equal(table.rows[0]?.tableName, null);
  } finally { await database.close(); }
});

test("Package Loader reads every required slot from a ready package", async () => {
  const loaded = await new AgentPackageLoader(projectRoot).load(controlledPackagePath);
  assert.equal(loaded.readyForRuntime, true);
  assert.equal(Object.values(loaded.slots).every((files) => files.length > 0), true);
});

test("production Marketing package is ready from the approved stable master", async () => {
  const loaded = await new AgentPackageLoader(projectRoot).load("agents/marketing-manager");
  assert.equal(loaded.readyForRuntime, true);
  assert.equal(loaded.manifest.implementationStatus, "READY");
  assert.equal(loaded.manifest.source?.masterName, "AI-Marketing-Manager-Master-Template-v1.0");
});

test("Package Loader reports a missing package instead of inventing content", async () => {
  await assert.rejects(
    () => new AgentPackageLoader(projectRoot).load("agents/missing-agent"),
    AgentPackageLoadError,
  );
});

test("Package Loader rejects machine paths and traversal", async () => {
  const machinePath = ["C:", "private", "agent"].join("\\");
  await assert.rejects(() => new AgentPackageLoader(projectRoot).load(machinePath));
  await assert.rejects(() => new AgentPackageLoader(projectRoot).load("../private-agent"));
});

test("Context Builder sends only the minimum named context sections", async () => {
  const context = await activeWorkflow();
  let captured: unknown;
  try {
    const provider = new ControlledTestProviderAdapter((request) => {
      captured = request.context;
      return campaignBrief();
    });
    await context.base.engine.runAgentTask(context.base.marketingTaskId, runtimeAdapter(context.database, provider));
    assert.deepEqual(Object.keys(captured as object).sort(), [
      "agentId", "agentPackage", "approvedUpstreamOutputs", "campaign",
      "companyBrain", "deployment", "revision", "schemaVersion", "task",
    ]);
    assert.deepEqual((captured as { approvedUpstreamOutputs: unknown[] }).approvedUpstreamOutputs, []);
  } finally { await context.database.close(); }
});

test("valid controlled runtime output reaches pending Human Approval without Handoff", async () => {
  const context = await activeWorkflow();
  try {
    const execution = await context.base.engine.runAgentTask(
      context.base.marketingTaskId,
      runtimeAdapter(context.database, new ControlledTestProviderAdapter(() => campaignBrief())),
    );
    const state = await context.database.query<{ taskStatus: string; approvalStatus: string; handoffs: number }>(
      `SELECT t.status AS "taskStatus", a.status AS "approvalStatus",
        (SELECT count(*)::int FROM handoffs WHERE campaign_id = t.campaign_id) AS handoffs
       FROM tasks t JOIN approvals a ON a.id = $2 WHERE t.id = $1`,
      [context.base.marketingTaskId, execution.approvalId],
    );
    assert.deepEqual(state.rows[0], { taskStatus: "AWAITING_APPROVAL", approvalStatus: "PENDING", handoffs: 0 });
  } finally { await context.database.close(); }
});

test("run trace records Agent, package, Brain, Campaign, Task, provider, and model references", async () => {
  const context = await activeWorkflow();
  try {
    const execution = await context.base.engine.runAgentTask(
      context.base.marketingTaskId,
      runtimeAdapter(context.database, new ControlledTestProviderAdapter(() => campaignBrief())),
    );
    const trace = await context.database.query<{
      agentId: string; packageVersion: string; brainVersion: number;
      campaignId: string; taskId: string; providerKey: string; modelKey: string;
    }>(`SELECT agent_id AS "agentId", agent_package_version AS "packageVersion",
      company_brain_version_number AS "brainVersion", campaign_id AS "campaignId",
      task_id AS "taskId", provider_key AS "providerKey", model_key AS "modelKey"
      FROM agent_run_context_traces WHERE agent_run_id = $1`, [execution.runId]);
    assert.deepEqual(trace.rows[0], {
      agentId: "marketing-manager", packageVersion: "1.0.0", brainVersion: 1,
      campaignId: context.base.campaign.campaignId, taskId: context.base.marketingTaskId,
      providerKey: "controlled-test", modelKey: "deterministic-fixture",
    });
  } finally { await context.database.close(); }
});

test("schema-invalid runtime output fails safely and remains recoverable", async () => {
  const context = await activeWorkflow();
  try {
    await assert.rejects(() => context.base.engine.runAgentTask(
      context.base.marketingTaskId,
      runtimeAdapter(context.database, new ControlledTestProviderAdapter(() => ({ contractVersion: "1.0.0" }))),
    ));
    const result = await context.database.query<{ taskStatus: string; runStatus: string; outputs: number; approvals: number }>(
      `SELECT t.status AS "taskStatus", r.status AS "runStatus",
        (SELECT count(*)::int FROM agent_outputs WHERE task_id = t.id) AS outputs,
        (SELECT count(*)::int FROM approvals WHERE campaign_id = t.campaign_id) AS approvals
       FROM tasks t JOIN agent_runs r ON r.task_id = t.id WHERE t.id = $1`,
      [context.base.marketingTaskId],
    );
    assert.deepEqual(result.rows[0], { taskStatus: "BLOCKED", runStatus: "FAILED", outputs: 0, approvals: 0 });
    const failureEvent = await context.database.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM activity_events WHERE aggregate_id = $1 AND event_type = 'AGENT_RUN_FAILED'",
      [context.base.campaign.campaignId],
    );
    assert.equal(failureEvent.rows[0]?.count, 1);
  } finally { await context.database.close(); }
});

test("rejected brief revision receives prior output and human feedback", async () => {
  const context = await activeWorkflow();
  let calls = 0;
  let revisionContext: { revision: unknown } | undefined;
  try {
    const provider = new ControlledTestProviderAdapter((request) => {
      calls += 1;
      if (calls === 2) revisionContext = request.context;
      return campaignBrief(String(calls));
    });
    const adapter = runtimeAdapter(context.database, provider);
    const first = await context.base.engine.runAgentTask(context.base.marketingTaskId, adapter);
    await context.base.engine.decideApproval(first.approvalId, "REQUEST_REVISION", "human-reviewer", "Clarify the key message.");
    await context.base.engine.runAgentTask(context.base.marketingTaskId, adapter);
    const revision = revisionContext?.revision as {
      previousOutput: { id: string }; humanFeedback: { approvalId: string; note: string };
    };
    assert.equal(revision.previousOutput.id, first.outputId);
    assert.deepEqual(revision.humanFeedback, { approvalId: first.approvalId, note: "Clarify the key message." });
  } finally { await context.database.close(); }
});

test("revision loop retains output v1/v2 and increments Agent Run attempts", async () => {
  const context = await activeWorkflow();
  let calls = 0;
  try {
    const adapter = runtimeAdapter(context.database, new ControlledTestProviderAdapter(() => campaignBrief(String(++calls))));
    const first = await context.base.engine.runAgentTask(context.base.marketingTaskId, adapter);
    await context.base.engine.decideApproval(first.approvalId, "REQUEST_REVISION", "human-reviewer", "Revise.");
    await context.base.engine.runAgentTask(context.base.marketingTaskId, adapter);
    const outputs = await context.database.query<{ keyMessage: string }>(
      `SELECT payload->>'core_message' AS "keyMessage" FROM agent_outputs
       WHERE task_id = $1 ORDER BY created_at, id`, [context.base.marketingTaskId],
    );
    const attempts = await context.database.query<{ attempt: number }>(
      "SELECT attempt FROM agent_runs WHERE task_id = $1 ORDER BY attempt", [context.base.marketingTaskId],
    );
    assert.deepEqual(new Set(outputs.rows.map((row) => row.keyMessage)), new Set(["Controlled key message 1", "Controlled key message 2"]));
    assert.deepEqual(attempts.rows.map((row) => row.attempt), [1, 2]);
  } finally { await context.database.close(); }
});

test("Run A keeps Brain v1 while Run B uses newly activated Brain v2", async () => {
  const context = await activeWorkflow("One");
  try {
    const adapter = runtimeAdapter(context.database, new ControlledTestProviderAdapter(() => campaignBrief()));
    const first = await context.base.engine.runAgentTask(context.base.marketingTaskId, adapter);
    await context.base.engine.decideApproval(first.approvalId, "REQUEST_REVISION", "human-reviewer", "Use updated knowledge.");
    const secondDraft = await context.brains.createDraft(context.base.companyBrainId, companyBrainContent("Two"));
    await context.brains.activate(context.base.companyBrainId, secondDraft.versionNumber);
    await context.base.engine.runAgentTask(context.base.marketingTaskId, adapter);
    const traces = await context.database.query<{ attempt: number; brainVersion: number }>(
      `SELECT r.attempt, t.company_brain_version_number AS "brainVersion"
       FROM agent_runs r JOIN agent_run_context_traces t ON t.agent_run_id = r.id
       WHERE r.task_id = $1 ORDER BY r.attempt`, [context.base.marketingTaskId],
    );
    assert.deepEqual(traces.rows, [{ attempt: 1, brainVersion: 1 }, { attempt: 2, brainVersion: 2 }]);
  } finally { await context.database.close(); }
});

test("Context Builder includes only approved upstream output for a downstream task", async () => {
  const context = await activeWorkflow();
  try {
    const packageLoader = new AgentPackageLoader(projectRoot);
    const marketingPackage = await packageLoader.load(controlledPackagePath);
    const first = await context.base.engine.runAgentTask(
      context.base.marketingTaskId,
      runtimeAdapter(context.database, new ControlledTestProviderAdapter(() => campaignBrief())),
    );
    const decision = await context.base.engine.decideApproval(first.approvalId, "APPROVED", "human-reviewer");
    assert.ok(decision.nextTaskId);
    const runId = randomUUID();
    await context.database.query(
      `INSERT INTO agent_runs (id, schema_version, agent_id, campaign_id, task_id, status,
        attempt, idempotency_key, input, started_at, metadata, created_at)
       VALUES ($1,'1.0.0','brand-ambassador',$2,$3,'RUNNING',1,$4,'{}'::jsonb,$5,'{}'::jsonb,$5)`,
      [runId, context.base.campaign.campaignId, decision.nextTaskId, `test:${runId}`, TEST_NOW],
    );
    const brandPackage: LoadedAgentPackageV1 = {
      ...marketingPackage,
      manifest: { ...marketingPackage.manifest, agentId: "brand-ambassador", displayName: "Controlled Brand Test Agent" },
    };
    const built = await new ContextBuilderV1(context.database, () => TEST_NOW).build({
      agentRunId: runId, taskId: decision.nextTaskId, agentPackage: brandPackage,
      providerKey: "controlled-test", modelKey: "deterministic-fixture",
      controlledTestFixture: true,
    });
    assert.deepEqual(built.approvedUpstreamOutputs.map((output) => output.id), [first.outputId]);
  } finally { await context.database.close(); }
});

test("Company Brain and output credential guards reject secret material", async () => {
  const credential = ["secret", "value", "for", "test"].join("-");
  const context = await createTestDatabase();
  try {
    const base = await createBaseWorkflow(context);
    const unsafe = companyBrainContent();
    unsafe.pendingInformation = [credential];
    await assert.rejects(
      () => new CompanyBrainRuntimeService(context, { sensitiveValues: [credential] }).createDraft(base.companyBrainId, unsafe),
      SecretExposureError,
    );
    assert.throws(() => assertNoSecrets({ output: credential }, "test output", [credential]), SecretExposureError);
  } finally { await context.close(); }
});

test("provider and model selection comes only from centralized environment configuration", () => {
  assert.deepEqual(loadModelProviderConfig({ AI_MODEL_PROVIDER: "example-provider", AI_MODEL_NAME: "example-model" }), {
    providerKey: "example-provider", modelKey: "example-model",
  });
  assert.throws(() => loadModelProviderConfig({}));
});

test("Marketing Manager role boundary rejects production, launch, and Sales actions", () => {
  assert.throws(() => assertAgentActionAllowed("marketing-manager", "final-creative-production"), RoleBoundaryError);
  assert.throws(() => assertAgentActionAllowed("marketing-manager", "meta-ads-launch"), RoleBoundaryError);
  assert.throws(() => assertAgentActionAllowed("marketing-manager", "sales-follow-up"), RoleBoundaryError);
});

test("context trace stores references and digest, not raw Brain, prompt, output, or secret columns", async () => {
  const database = await createTestDatabase();
  try {
    const columns = await database.query<{ columnName: string }>(
      `SELECT column_name AS "columnName" FROM information_schema.columns
       WHERE table_name = 'agent_run_context_traces' ORDER BY ordinal_position`,
    );
    const names = new Set(columns.rows.map((row) => row.columnName));
    for (const forbidden of ["company_brain_content", "context", "prompt", "output", "api_key", "credential"]) {
      assert.equal(names.has(forbidden), false);
    }
    assert.equal(names.has("context_digest_sha256"), true);
  } finally { await database.close(); }
});
