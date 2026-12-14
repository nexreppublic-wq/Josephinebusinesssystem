import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createStudentCleanExport, treeDigest, validateExistingExport } from "../../template/student-master-system/export.mjs";

test("Student Clean Export stops when the internal leak-signature dictionary is unavailable", async () => {
  const root = await mkdtemp(join(tmpdir(), "student-clean-export-no-private-rules-"));
  try {
    await mkdir(join(root, "template/student-master-system"), { recursive: true });
    await writeFile(join(root, "template/student-master-system/packaging-boundary.v1.json"), "{}\n", "utf8");
    await assert.rejects(createStudentCleanExport(join(root, "student-clean-export-output"), root),
      /STUDENT_EXPORT_PRIVATE_LEAK_SIGNATURES_REQUIRED/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Student Clean Export is deterministic and proves zero business-data leakage", async () => {
  const root = await mkdtemp(join(tmpdir(), "student-clean-export-test-"));
  const first = join(root, "student-clean-export-a");
  const second = join(root, "student-clean-export-b");
  try {
    const a = await createStudentCleanExport(first);
    const b = await createStudentCleanExport(second);
    assert.equal(a.manifest.contentFingerprint, b.manifest.contentFingerprint);
    assert.equal(await treeDigest(first), await treeDigest(second));
    await assert.rejects(createStudentCleanExport(join(root, "student-clean-export-reexport"), first),
      /STUDENT_EXPORT_PRIVATE_LEAK_SIGNATURES_REQUIRED/);
    const validation = await validateExistingExport(first);
    assert.equal(validation.status, "PASS");
    assert.equal(validation.businessDataLeakageStatus, "PASS");
    assert.deepEqual(validation.businessDataFindings, []);
    assert.deepEqual(validation.pathFindings, []);
    assert.deepEqual(validation.firstRunFindings, []);
    assert.equal(validation.manifestStatus, "PASS");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Student production seed and defaults remain empty and disconnected", async () => {
  const root = await mkdtemp(join(tmpdir(), "student-clean-export-defaults-test-"));
  const output = join(root, "student-clean-export-defaults");
  try {
    await createStudentCleanExport(output);
    const project = JSON.parse(await readFile(join(output, "config/project.config.json"), "utf8"));
    const registry = JSON.parse(await readFile(join(output, "config/agent-registry.json"), "utf8"));
    const seed = await readFile(join(output, "database/seed/0001_agent_registry.sql"), "utf8");
    assert.equal(project.companyBrainStatus, "NOT_CONFIGURED");
    assert.equal(project.modelApiStatus, "NOT_CONNECTED");
    assert.equal(project.metaReadStatus, "NOT_CONNECTED");
    assert.equal(project.metaWriteStatus, "NOT_CONNECTED");
    assert.equal(project.metaCreateStatus, "NOT_CONNECTED");
    assert.equal(project.metaLaunchStatus, "NOT_CONNECTED");
    assert.equal(project.wabaStatus, "NOT_CONNECTED");
    assert.equal(project.salesConsultantStatus, "INSTALLED_NOT_CONFIGURED");
    assert.equal(project.crmStatus, "EMPTY");
    assert.equal(project.productionSalesChannelStatus, "INSTALLED_NOT_CONFIGURED");
    assert.equal(project.dashboardVersion, "1.0.0-next-license.1");
    assert.equal(project.buildStatus, "STUDENT_MASTER_V1_NEXT_LICENSE_CANDIDATE");
    const ads = registry.agents.find((agent: { agentId: string }) => agent.agentId === "ads-specialist");
    assert.equal(ads?.packageVersion, "1.0.0");
    assert.equal(ads?.status, "LIVE");
    assert.deepEqual(
      registry.agents.filter((agent: { agentId: string; status: string }) => agent.status === "LIVE").map((agent: { agentId: string }) => agent.agentId),
      ["marketing-manager", "brand-ambassador", "ads-specialist", "sales-consultant"],
    );
    const sales = registry.agents.find((agent: { agentId: string }) => agent.agentId === "sales-consultant");
    assert.equal(sales?.packageVersion, "0.3.4");
    assert.equal(sales?.status, "LIVE");
    assert.doesNotMatch(seed, /INSERT\s+INTO\s+(company_brains|campaigns|meta_performance_snapshots)/i);
    assert.doesNotMatch(seed, /sales_workflows|NexRep Fast-track/i);
    for (const path of [
      "core/collaboration/individual-agent-discussion.service.ts",
      "core/provider-connection/openai-provider-connection.service.ts",
      "core/company-brain/active-company-brain-resolver.ts",
      "core/working-preferences/agent-working-preference.service.ts",
      "apps/dashboard/owner-sales-read.service.ts",
      "database/migrations/0032_four_employee_student_readiness_v1.up.sql",
      "SETUP.mjs",
      "START.mjs",
    ]) await readFile(join(output, path), "utf8");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
