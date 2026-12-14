import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { OwnerSalesReadService } from "../../apps/dashboard/owner-sales-read.service.js";
import { applyDevelopmentMigrations, applyPortableSeed } from "../../database/dev/migration-runner.js";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import {
  NEXREP_FAST_TRACK_SALES_WORKFLOW_FIXTURE,
  SalesWorkflowConfigurationError,
  SalesWorkflowConfigurationService,
} from "../../integrations/sales-consultant/sales-workflow-configuration.js";
import { SalesStudentLocalRealProviderRuntime } from "../../integrations/sales-consultant/student-local-real-provider-runtime.js";
import type { SalesProviderBoundary } from "../../integrations/sales-consultant/real-provider-contract.js";
import type { PortableCompanyBrainPackageV1, PortableJsonValue } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";

type MutablePackage = PortableCompanyBrainPackageV1 & Record<string, unknown>;

function upsert(value: MutablePackage, moduleId: string, questionId: string, answer: PortableJsonValue, knowledgeType: "long_term" | "operating" = "long_term") {
  const module = value.modules.find((candidate) => candidate.moduleId === moduleId);
  assert.ok(module);
  const row = { questionId, question: `Synthetic ${moduleId}.${questionId}`, tier: "core" as const, required: true,
    knowledgeType, originalLanguage: "en", originalAnswer: answer, structuredAnswer: answer, verification: "HUMAN_ANSWER" as const };
  const existing = module.answers.find((candidate) => candidate.questionId === questionId);
  if (existing) Object.assign(existing, row); else module.answers.push(row);
}

// Same Sales preparation as the reconfiguration contract test.
function prepareSales(value: PortableCompanyBrainPackageV1) {
  const mutable = value as MutablePackage;
  upsert(mutable, "sales", "qualified_lead", "Preferred date captured");
  upsert(mutable, "sales", "unqualified_lead", "Requested course remains unclear");
  upsert(mutable, "emp_sales", "s_qualification", ["Course need captured", "Preferred date captured"]);
  upsert(mutable, "emp_sales", "s_handoff", "Human takeover is required for payment, discount, complaint and owner-only decisions.");
  upsert(mutable, "emp_sales", "s_followup", { enabled: true, intervals_minutes: [1440], max_attempts: 1,
    stop_lead_stages: ["CONVERTED", "CLOSED_LOST"], reset_attempts_on_customer_message: true });
  upsert(mutable, "emp_ads", "a_conversion_event", "Register for the selected course date");
  upsert(mutable, "pricing", "promotion", "Synthetic owner-confirmed promotion", "operating");
}

const noNetworkBoundary: SalesProviderBoundary = {
  providerKey: "zero-network",
  modelKey: "zero-network",
  generator: { id: "ZERO_NETWORK", generate: async () => { throw new Error("PROVIDER_CALL_FORBIDDEN"); } },
  semanticSafetyClassifier: { id: "ZERO_NETWORK", assess: async () => { throw new Error("PROVIDER_CALL_FORBIDDEN"); } },
  beginTurn: () => undefined,
  completeTurn: () => ({ provider: "zero-network", model: "zero-network", callCount: 0, usage: [] }),
};

async function activateCustom(service: SalesWorkflowConfigurationService, companyId: string, name: string) {
  const draft = await service.createDraft({ companyId, name, naturalLanguageIntent: NEXREP_FAST_TRACK_SALES_WORKFLOW_FIXTURE.naturalLanguageIntent, actorId: "test-owner" });
  await service.preview(companyId, draft.workflowId);
  await service.approve({ companyId, workflowId: draft.workflowId, reviewerId: "test-owner", note: "Synthetic approval" });
  await service.activate({ companyId, workflowId: draft.workflowId, actorId: "test-owner" });
  return draft;
}

test("after a Company Brain change, an ACTIVE custom workflow falls back to the new brain's default flow instead of failing", async () => {
  const database = await PGliteDatabase.memory();
  try {
    await applyDevelopmentMigrations(database);
    await applyPortableSeed(database);
    const companyId = randomUUID();
    await activateSyntheticPortableCompanyBrain(database, companyId, { preparePackage: prepareSales, revision: "1" });
    const service = new SalesWorkflowConfigurationService(database);
    const custom = await activateCustom(service, companyId, "Custom on brain v1");
    const before = await service.resolve(companyId);
    assert.equal(before.source, "CUSTOM");
    assert.equal(before.fallback, undefined);

    // The Owner re-imports (new packageId and brainRevision) and activates the new brain.
    await activateSyntheticPortableCompanyBrain(database, companyId, { preparePackage: prepareSales, revision: "2",
      businessName: "Synthetic Runtime Company Renamed", now: "2026-09-16T00:00:00.000Z" });
    const rowsBefore = (await database.query<{ status: string }>("SELECT status FROM sales_workflow_versions WHERE company_id=$1", [companyId])).rows;

    const after = await service.resolve(companyId);
    assert.equal(after.source, "COMPANY_BRAIN_DEFAULT", "no WORKFLOW_ACTIVE_BRAIN_BINDING_STALE");
    assert.notEqual(after.sourceCompanyBrainVersionId, before.sourceCompanyBrainVersionId, "bound to the new brain");
    assert.deepEqual(after.fallback, { reason: "COMPANY_BRAIN_CHANGED", workflowId: custom.workflowId, version: custom.version, name: "Custom on brain v1" });
    const workspace = await service.workspace(companyId);
    assert.deepEqual(workspace.active.fallback, after.fallback);
    // Read only: the old custom row is kept as it was, for the Owner to rebuild or reset.
    assert.deepEqual((await database.query<{ status: string }>("SELECT status FROM sales_workflow_versions WHERE company_id=$1", [companyId])).rows, rowsBefore);

    // Sales runtime and the Owner overview keep working and say which flow is used.
    const runtime = await SalesStudentLocalRealProviderRuntime.create({ database, companyId, provider: noNetworkBoundary });
    assert.equal(runtime.workflowSelection.source, "COMPANY_BRAIN_DEFAULT");
    const status = await new OwnerSalesReadService(database).status() as { workflow: string; workflowFallback: unknown; workflowBlocker: string | null };
    assert.equal(status.workflow, "COMPANY_BRAIN_DEFAULT");
    assert.deepEqual(status.workflowFallback, after.fallback);
    assert.equal(status.workflowBlocker, null);

    // Restoring the old custom workflow is still refused (it was validated on the old facts).
    await assert.rejects(() => service.prepareRestore({ companyId, workflowId: custom.workflowId, actorId: "test-owner" }),
      (error: unknown) => error instanceof SalesWorkflowConfigurationError && error.code === "WORKFLOW_RESTORE_BRAIN_BINDING_STALE");
    // A custom workflow built on the new brain is used again, with no fallback notice.
    const rebuilt = await activateCustom(service, companyId, "Custom on brain v2");
    const again = await service.resolve(companyId);
    assert.equal(again.source, "CUSTOM");
    assert.equal(again.workflowId, rebuilt.workflowId);
    assert.equal(again.fallback, undefined);
  } finally { await database.close(); }
});
