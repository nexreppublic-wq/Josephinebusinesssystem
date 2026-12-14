import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { DashboardBusinessIdentityService } from "../../apps/dashboard/dashboard-business-identity.service.js";
import { DashboardDataService } from "../../apps/dashboard/dashboard-data.service.js";
import { OwnerSalesReadService } from "../../apps/dashboard/owner-sales-read.service.js";
import { SalesHttpController } from "../../apps/dashboard/sales-http.js";
import { resolveAuthoritativeActiveCompanyBrain } from "../../core/company-brain/active-company-brain-resolver.js";
import { PortableCompanyBrainRoleProjectionService } from "../../core/company-brain/projection/portable-company-brain-role-projection.service.js";
import { PortableCompanyBrainRestoreService } from "../../core/company-brain/restore/portable-company-brain-restore.service.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import type { AuthorizedCompanyBrainReviewer, CompanyBrainReviewerAuthorizationPort } from "../../core/company-brain/review/portable-company-brain-reviewer-authorization.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";
import { companyBrainContent } from "../fixtures/phase-04.js";
import { createBaseWorkflow, createTestDatabase } from "../helpers/workflow-test-context.js";
import type { PortableCompanyBrainPackageV1 } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";

class OwnerAuthorization implements CompanyBrainReviewerAuthorizationPort {
  constructor(readonly workspaceId: string) {}
  async authorize(value: unknown): Promise<AuthorizedCompanyBrainReviewer | null> {
    return value === "portable-test-owner"
      ? { workspaceId: this.workspaceId, reviewerId: "portable-test-owner", authority: "WORKSPACE_OWNER" }
      : null;
  }
}

function makeSalesWorkflowReady(value: PortableCompanyBrainPackageV1) {
  const followUp = value.modules.find((module) => module.moduleId === "emp_sales")?.answers
    .find((answer) => answer.questionId === "s_followup");
  assert.ok(followUp);
  const policy = {
    enabled: true,
    intervals_minutes: [1_440],
    max_attempts: 1,
    stop_lead_stages: ["CONVERTED", "CLOSED_LOST"],
    reset_attempts_on_customer_message: true,
  };
  followUp.originalAnswer = policy;
  followUp.structuredAnswer = policy;
}

async function assertSalesAndEmployeesUseVersion(database: Awaited<ReturnType<typeof createTestDatabase>>, versionId: string) {
  const authoritative = await resolveAuthoritativeActiveCompanyBrain(database);
  assert.equal(authoritative?.versionId, versionId);
  assert.equal(authoritative?.source, "PORTABLE_WORKSPACE_ACTIVATION");

  const status = await new OwnerSalesReadService(database).status();
  assert.equal(status.companyBrain, "ACTIVE");
  assert.equal(status.companyBrainVersionId, versionId);
  assert.equal(status.channel, "NOT_CONNECTED");
  assert.equal(status.whatsapp, "NOT_CONNECTED");
  assert.equal(status.crm, "EMPTY");
  assert.equal(status.humanHandoff, "WAITING_FOR_CHANNEL");

  const workflow = await new SalesHttpController(database).workflowWorkspace();
  assert.equal(workflow.companyBrain, "ACTIVE");
  assert.equal(workflow.companyBrainVersionId, versionId);
  if (workflow.active) {
    assert.equal(workflow.active.sourceCompanyBrainVersionId, versionId);
    assert.equal(workflow.active.source, "COMPANY_BRAIN_DEFAULT");
  } else {
    assert.equal(workflow.readiness, "NOT_CONFIGURED");
  }

  const companyBrain = await new DashboardDataService(database).companyBrain();
  assert.equal(companyBrain?.versionId, versionId);
  assert.equal((await new DashboardBusinessIdentityService(database).get()).activeBrainVersionId, versionId);

  const projections = await new PortableCompanyBrainRoleProjectionService(database).project(authoritative!.companyId);
  for (const role of ["marketing", "brand", "ads", "sales"] as const) {
    assert.equal(projections[role].binding.activeBrainVersionId, versionId);
    assert.equal(projections[role].binding.companyId, authoritative!.companyId);
  }
}

test("Sales Center resolves the workspace-authoritative Portable Brain after a legacy fixture is archived", async () => {
  const database = await createTestDatabase();
  try {
    const owner = await createBaseWorkflow(database);
    const legacyRuntime = new CompanyBrainRuntimeService(database, { now: () => "2026-10-07T00:00:00.000Z" });
    const legacyDraft = await legacyRuntime.createDraft(owner.companyBrainId, companyBrainContent("Legacy fixture"));
    await legacyRuntime.activate(owner.companyBrainId, legacyDraft.versionNumber);

    const first = await activateSyntheticPortableCompanyBrain(database, owner.companyBrainId, {
      revision: "1",
      now: "2026-10-05T00:00:00.000Z",
      businessName: "Synthetic AI Studio",
      preparePackage: makeSalesWorkflowReady,
    });
    await assertSalesAndEmployeesUseVersion(database, first.draft.companyBrainVersionId);
    assert.equal((await database.query<{ status: string }>(
      "SELECT status FROM company_brain_versions WHERE id=$1", [legacyDraft.id],
    )).rows[0]?.status, "ARCHIVED");

    const second = await activateSyntheticPortableCompanyBrain(database, owner.companyBrainId, {
      revision: "2",
      now: "2026-10-05T01:00:00.000Z",
      businessName: "Synthetic AI Studio Updated",
      preparePackage: makeSalesWorkflowReady,
    });
    await assertSalesAndEmployeesUseVersion(database, second.draft.companyBrainVersionId);

    const workspaceId = (await database.query<{ id: string }>(
      "SELECT id::text FROM meta_workspaces WHERE deployment_default=true",
    )).rows[0]!.id;
    const restores = new PortableCompanyBrainRestoreService(database, new OwnerAuthorization(workspaceId), {
      now: () => "2026-10-05T02:00:00.000Z",
    });
    const target = await restores.openReview(first.draft.companyBrainVersionId, "portable-test-owner");
    await restores.recordDecision({
      restoreTargetId: target.id,
      expectedSourceBrainDigest: target.sourceBrainDigest,
      decision: "APPROVED",
    }, "portable-test-owner");
    await restores.activate(target.id, "portable-test-owner");

    // New read-service instances model refresh and logout/login: no process-local
    // Brain pointer is retained, and the restored authoritative version persists.
    await assertSalesAndEmployeesUseVersion(database, first.draft.companyBrainVersionId);
    await assertSalesAndEmployeesUseVersion(database, first.draft.companyBrainVersionId);
  } finally {
    await database.close();
  }
});

test("Sales UI never translates an active-Brain workflow read error into a Brain-not-active instruction", async () => {
  const source = await readFile(new URL("../../apps/dashboard/public/sales-center.js", import.meta.url), "utf8");
  assert.match(source, /status\.companyBrain !== "ACTIVE"/);
  assert.match(source, /sales\.workflowStateUnavailable/);
  assert.match(source, /workflowDisplay \|\| status\.salesWorkflow \|\| status\.workflow/);
});

test("an ACTIVE Brain with an incomplete Sales projection reports workflow NOT_CONFIGURED without claiming the Brain is disabled", async () => {
  const database = await createTestDatabase();
  try {
    const owner = await createBaseWorkflow(database);
    await activateSyntheticPortableCompanyBrain(database, owner.companyBrainId, {
      revision: "sales-gap",
      businessName: "Synthetic AI Studio",
      preparePackage: (value) => {
        const sales = value.modules.find((module) => module.moduleId === "emp_sales");
        if (sales) sales.answers = sales.answers.filter((answer) => answer.questionId !== "s_followup");
      },
    });
    const status = await new OwnerSalesReadService(database).status();
    assert.equal(status.companyBrain, "ACTIVE");
    assert.equal(status.salesWorkflow, "NOT_CONFIGURED");
    assert.equal(status.channel, "NOT_CONNECTED");
    const workspace = await new SalesHttpController(database).workflowWorkspace();
    assert.equal(workspace.companyBrain, "ACTIVE");
    assert.equal(workspace.readiness, "NOT_CONFIGURED");
    assert.equal(workspace.active, null);
  } finally {
    await database.close();
  }
});
