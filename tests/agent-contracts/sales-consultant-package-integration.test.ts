import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { access, cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";
import test from "node:test";

import { AgentPackageLoader } from "../../core/agent-packages/agent-package-loader.js";
import { FakeMarketingAgent } from "../../core/agent-runtime/adapters/fake-marketing-agent.js";
import { SqlHandoffService } from "../../core/handoffs/services/sql-handoff.service.js";
import { SalesDashboardAdapter } from "../../integrations/sales-consultant/dashboard-adapter.js";
import { SalesGovernanceAdapter } from "../../integrations/sales-consultant/governance-adapter.js";
import { SALES_PREVIEW_COMPANY_ID } from "../../integrations/sales-consultant/local-preview-runtime.js";
import { SqlSalesRuntimePersistence } from "../../integrations/sales-consultant/persistence-adapter.js";
import { SalesStudentRuntimeAdapter } from "../../integrations/sales-consultant/student-runtime-adapter.js";
import { SalesUsageAdapter } from "../../integrations/sales-consultant/usage-adapter.js";
import { createBaseWorkflow, createTestDatabase, TEST_NOW } from "../helpers/workflow-test-context.js";

const root = resolve(import.meta.dirname, "../..");
const execFileAsync = promisify(execFile);
const salesPackagePath = "agents/sales-consultant";
const frozenSalesSourcePath = "system-instructions/master-release-candidate-v0.3.1.md";
const frozenSalesSourceSha256 = "107101af2a8d20a44759d6261c848b672b7786be9c423da8c67caa1962e4abfb";

async function isolatedSalesPackage(): Promise<{ root: string; packageRoot: string; cleanup: () => Promise<void> }> {
  const temporaryRoot = await mkdtemp(join(tmpdir(), "sales-package-provenance-"));
  const packageRoot = resolve(temporaryRoot, salesPackagePath);
  await mkdir(resolve(temporaryRoot, "agents"), { recursive: true });
  await cp(resolve(root, salesPackagePath), packageRoot, { recursive: true });
  return { root: temporaryRoot, packageRoot, cleanup: () => rm(temporaryRoot, { recursive: true, force: true }) };
}

test("Sales protected package sources are canonical LF and provenance remains byte-exact", async () => {
  const hasGitMetadata = await access(resolve(root, ".git"))
    .then(() => true)
    .catch(() => false);
  const provenance = JSON.parse(await readFile(
    resolve(root, salesPackagePath, "provenance/source-file-map.v1.json"),
    "utf8",
  )) as { sourceFiles: Array<{ targetPath: string }> };
  const composition = JSON.parse(await readFile(
    resolve(root, salesPackagePath, "system-instructions/instruction-composition.v1.json"),
    "utf8",
  )) as { includedFiles: Array<{ path: string }> };
  const protectedPaths = [...new Set([
    ...provenance.sourceFiles.map((source) => source.targetPath),
    ...composition.includedFiles.map((source) => source.path),
  ])].sort();

  for (const path of protectedPaths) {
    const repositoryPath = `${salesPackagePath}/${path}`;
    const bytes = await readFile(resolve(root, repositoryPath));
    assert.equal(bytes.includes(Buffer.from("\r\n")), false, `${repositoryPath} must use canonical LF bytes`);
    if (hasGitMetadata) {
      const { stdout } = await execFileAsync("git", ["check-attr", "text", "eol", "--", repositoryPath], { cwd: root });
      assert.match(stdout, new RegExp(`${repositoryPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: text: set`));
      assert.match(stdout, new RegExp(`${repositoryPath.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}: eol: lf`));
    }
  }

  const frozenBytes = await readFile(resolve(root, salesPackagePath, frozenSalesSourcePath));
  assert.equal(createHash("sha256").update(frozenBytes).digest("hex"), frozenSalesSourceSha256);
  const loaded = await new AgentPackageLoader(root).load(salesPackagePath);
  assert.equal(loaded.readyForRuntime, true);
  assert.deepEqual(loaded.readinessIssues, []);
});

test("Sales provenance rejects CRLF bytes, semantic drift, and expected-checksum drift", async (t) => {
  await t.test("semantically identical CRLF representation is rejected", async () => {
    const isolated = await isolatedSalesPackage();
    try {
      const sourcePath = resolve(isolated.packageRoot, frozenSalesSourcePath);
      const canonical = await readFile(sourcePath, "utf8");
      assert.equal(canonical.includes("\r\n"), false);
      const crlf = canonical.replaceAll("\n", "\r\n");
      assert.equal(crlf.replaceAll("\r\n", "\n"), canonical);
      await writeFile(sourcePath, crlf, "utf8");
      await assert.rejects(
        () => new AgentPackageLoader(isolated.root).load(salesPackagePath),
        /Migrated source checksum mismatch/,
      );
    } finally { await isolated.cleanup(); }
  });

  await t.test("semantic source change is rejected", async () => {
    const isolated = await isolatedSalesPackage();
    try {
      const sourcePath = resolve(isolated.packageRoot, frozenSalesSourcePath);
      const canonical = await readFile(sourcePath, "utf8");
      await writeFile(sourcePath, `${canonical}\nUnauthorized semantic change.\n`, "utf8");
      await assert.rejects(
        () => new AgentPackageLoader(isolated.root).load(salesPackagePath),
        /Migrated source checksum mismatch/,
      );
    } finally { await isolated.cleanup(); }
  });

  await t.test("provenance expected-checksum change is rejected", async () => {
    const isolated = await isolatedSalesPackage();
    try {
      const provenancePath = resolve(isolated.packageRoot, "provenance/source-file-map.v1.json");
      const provenance = JSON.parse(await readFile(provenancePath, "utf8")) as {
        sourceFiles: Array<{ targetPath: string; sha256: string }>;
      };
      const frozen = provenance.sourceFiles.find((source) => source.targetPath === frozenSalesSourcePath);
      assert.ok(frozen);
      frozen.sha256 = "0".repeat(64);
      await writeFile(provenancePath, JSON.stringify(provenance, null, 2), "utf8");
      await assert.rejects(
        () => new AgentPackageLoader(isolated.root).load(salesPackagePath),
        /Provenance aggregate checksum mismatch/,
      );
    } finally { await isolated.cleanup(); }
  });
});

test("approved Sales v0.3.4 dependency is installed while v0.3.1/v0.3.2/v0.3.3 provenance remains valid", async () => {
  const current = JSON.parse(await readFile(resolve(root,
    "integrations/sales-consultant/release-candidate.v0.3.4.runtime-rehydration.integrity.json"), "utf8"));
  const currentArtifact = await readFile(resolve(root, current.candidateArtifact.path));
  assert.equal(createHash("sha256").update(currentArtifact).digest("hex"),
    "1e107fd69af942204057a1de739003037daee97c70ad5a3e4d8276ba3965b51c");
  const integrity = JSON.parse(await readFile(resolve(root, "integrations/sales-consultant/release-candidate.v0.3.3.integrity.json"), "utf8"));
  const artifact = await readFile(resolve(root, "integrations/sales-consultant", integrity.artifact));
  assert.equal(createHash("sha256").update(artifact).digest("hex"), current.parentArtifact.sha256);
  const installed = JSON.parse(await readFile(resolve(root, "node_modules/ai-sales-consultant-master/package.json"), "utf8"));
  assert.equal(installed.version, "0.3.4");
  for (const previous of integrity.previousReleaseCandidates) {
    const historical = await readFile(resolve(root, "integrations/sales-consultant", previous.artifact));
    assert.equal(createHash("sha256").update(historical).digest("hex"), previous.sha256, previous.artifact);
    assert.equal(previous.changed, false);
  }
  const registry = JSON.parse(await readFile(resolve(root, "config/agent-registry.json"), "utf8"));
  const sales = registry.agents.find((entry: { agentId: string }) => entry.agentId === "sales-consultant");
  assert.deepEqual({ version: sales.packageVersion, status: sales.status }, { version: "0.3.4", status: "LIVE" });
  const loaded = await new AgentPackageLoader(root).load("agents/sales-consultant");
  assert.equal(loaded.readyForRuntime, true);
  assert.equal(loaded.manifest.packageVersion, "0.3.1");
  assert.equal(loaded.manifest.source?.status, "RELEASE_CANDIDATE_WAITING_HUMAN_FINAL_REVIEW");
  assert.deepEqual(loaded.readinessIssues, []);
});

test("Sales adapter uses documented package exports and preserves disconnected channel truth", async () => {
  await Promise.all([
    import("ai-sales-consultant-master"),
    import("ai-sales-consultant-master/mock-runtime"),
    import("ai-sales-consultant-master/notification"),
    import("ai-sales-consultant-master/presentation"),
    import("ai-sales-consultant-master/test-provider"),
  ]);
  const source = await readFile(resolve(root, "integrations/sales-consultant/local-preview-runtime.ts"), "utf8");
  assert.doesNotMatch(source, /ai-sales-consultant-master\/(?:dist|integration-runtime|response-runtime|handoff-runtime|intent-runtime)\//);
  const status = new SalesDashboardAdapter().getStatus();
  assert.deepEqual({ local: status.localPreview, mock: status.mockWhatsApp, waba: status.waba, crm: status.crm }, {
    local: "AVAILABLE", mock: "TEST_ONLY", waba: "NOT_CONNECTED_NOT_IMPLEMENTED", crm: "NOT_CONNECTED_NOT_IMPLEMENTED",
  });
});

test("clean first run reports installed Sales with unmet requirements and no fake LIVE runtime", async () => {
  const database = await createTestDatabase();
  try {
    const readiness = await new SalesStudentRuntimeAdapter(database, {}).readiness();
    assert.equal(readiness.package, "INSTALLED");
    assert.equal(readiness.registry, "LIVE");
    assert.equal(readiness.runtime, "NOT_CONFIGURED");
    assert.equal(readiness.readiness, "WAITING_FOR_REQUIREMENTS");
    assert.equal(readiness.companyBrain, "WAITING_FOR_IMPORT");
    assert.equal(readiness.provider, "NOT_CONNECTED");
    assert.equal(readiness.channels.waba, "NOT_CONNECTED_NOT_IMPLEMENTED");
    assert.equal(readiness.channels.crm, "NOT_CONNECTED_NOT_IMPLEMENTED");
    assert.equal(readiness.channels.production, "NOT_IMPLEMENTED");
  } finally { await database.close(); }
});

test("Local Preview persists follow-up and Human Takeover state without production I/O", async () => {
  const database = await createTestDatabase();
  try {
    const persistence = new SqlSalesRuntimePersistence(database);
    const adapter = new SalesDashboardAdapter(persistence);
    for (let index = 0; index < 5; index += 1) await adapter.runDemo(index === 0 ? "START_B" : "NEXT_B");
    const row = (await persistence.list(SALES_PREVIEW_COMPANY_ID))[0]!;
    assert.ok((row.snapshot as any).follow_ups.some((item: any) => item.status === "CANCELLED"));
    await adapter.runDemo("RESET");
    for (let index = 0; index < 6; index += 1) await adapter.runDemo(index === 0 ? "START_A" : "NEXT_A");
    const lead = (await adapter.listLeads())[0]!;
    const waiting = await persistence.get(SALES_PREVIEW_COMPANY_ID, lead.conversation_id);
    assert.equal(waiting?.ownerMode, "WAITING_HUMAN");
    await adapter.takeover(lead.conversation_id, lead.revision);
    const owned = await persistence.get(SALES_PREVIEW_COMPANY_ID, lead.conversation_id);
    assert.equal(owned?.ownerMode, "HUMAN");
  } finally { await database.close(); }
});

test("Student approval-gated handoff and centralized Sales Usage ledger integrate without provider calls", async () => {
  const database = await createTestDatabase();
  try {
    const base = await createBaseWorkflow(database);
    const execution = await base.engine.runAgentTask(base.marketingTaskId, new FakeMarketingAgent());
    await base.engine.decideApproval(execution.approvalId, "APPROVED", "human-reviewer");
    const output = (await database.query<{ id: string; stageId: string; taskId: string }>(
      `SELECT o.id, t.campaign_stage_id AS "stageId", t.id AS "taskId"
       FROM approvals a JOIN agent_outputs o ON o.id=a.subject_id JOIN tasks t ON t.id=o.task_id WHERE a.id=$1`,
      [execution.approvalId],
    )).rows[0]!;
    const handoffId = randomUUID();
    await new SqlHandoffService(database).create({
      schemaVersion: "1.0.0", id: handoffId, campaignId: base.campaign.campaignId,
      campaignStageId: output.stageId, taskId: output.taskId,
      fromAgentId: "marketing-manager", toAgentId: "sales-consultant",
      sourceAgentOutputId: output.id, approvalId: execution.approvalId,
      contract: { name: "sales-intake", version: "1.0.0" }, payload: { compatibilityOnly: true },
      status: "PENDING", acceptedAt: null, completedAt: null, metadata: {}, createdAt: TEST_NOW,
    });
    assert.equal((await new SalesGovernanceAdapter(database).authorizeInboundHandoff(handoffId)).authorized, true);

    const usage = new SalesUsageAdapter(database);
    await usage.record({ schemaVersion: "1.0.0", callKey: "sales:test:usage", timestamp: TEST_NOW,
      agentKey: "sales-consultant", provider: "controlled-test", model: "fixture", inputTokens: 10,
      cachedInputTokens: 0, outputTokens: 5, totalTokens: 15, estimatedCostUsd: 0.001,
      actualCostUsd: null, billingCurrency: "USD", usageCategory: "preview", purpose: "sales-adapter-test",
      taskId: null, campaignId: null, outcome: "success", providerResponseId: null,
      origin: "runtime", source: "sales-student-adapter-test" });
    const summary = await usage.summary(new Date(TEST_NOW));
    assert.deepEqual(summary.sales, { agentId: "sales-consultant", totalTokens: 15, costUsd: 0.001 });
  } finally { await database.close(); }
});
