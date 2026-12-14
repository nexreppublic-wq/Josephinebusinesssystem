import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { applyDevelopmentMigrations, applyPortableSeed } from "../../database/dev/migration-runner.js";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import { EmployeeRuntimeProjectionBindingGate } from "../../core/company-brain/binding/employee-runtime-projection-binding-gate.js";
import {
  applyResolvedSalesWorkflowToRuntimeDocument,
  MANDATORY_HANDOFF_SIGNALS,
  NEXREP_FAST_TRACK_SALES_WORKFLOW_FIXTURE,
  SalesWorkflowConfigurationError,
  SalesWorkflowConfigurationService,
} from "../../integrations/sales-consultant/sales-workflow-configuration.js";
import { SalesStudentLocalRealProviderRuntime } from "../../integrations/sales-consultant/student-local-real-provider-runtime.js";
import { buildSalesCoreRuntimeDocument } from "../../integrations/sales-consultant/sales-projection-compatibility-bridge.js";
import type { SalesProviderBoundary } from "../../integrations/sales-consultant/real-provider-contract.js";
import type { PortableCompanyBrainPackageV1, PortableJsonValue } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";

type MutablePackage = PortableCompanyBrainPackageV1 & Record<string, unknown>;
const FAST_TRACK_TEXT = "我的Lead进来后，先告诉他课程包含什么，再给最近的班次，让客户选日期。客户有问题就根据Company Brain回答；有顾虑才了解需求；准备付款、折扣、投诉或特殊情况交给真人；没回复第二天跟进一次。";
const PACKAGE_SHA = "1e107fd69af942204057a1de739003037daee97c70ad5a3e4d8276ba3965b51c";

function upsert(value: MutablePackage, moduleId: string, questionId: string, answer: PortableJsonValue, knowledgeType: "long_term" | "operating" = "long_term") {
  const module = value.modules.find((candidate) => candidate.moduleId === moduleId);
  assert.ok(module);
  const row = { questionId, question: `Synthetic ${moduleId}.${questionId}`, tier: "core" as const, required: true,
    knowledgeType, originalLanguage: "en", originalAnswer: answer, structuredAnswer: answer, verification: "HUMAN_ANSWER" as const };
  const existing = module.answers.find((candidate) => candidate.questionId === questionId);
  if (existing) Object.assign(existing, row); else module.answers.push(row);
}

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

async function context() {
  const database = await PGliteDatabase.memory();
  const migration = await applyDevelopmentMigrations(database);
  await applyPortableSeed(database);
  const companyId = randomUUID();
  await activateSyntheticPortableCompanyBrain(database, companyId, { preparePackage: prepareSales });
  return { database, companyId, migration, service: new SalesWorkflowConfigurationService(database, {
    clock: (() => { let tick = 0; return () => new Date(Date.UTC(2026, 9, 4, 8, tick++)).toISOString(); })(),
  }) };
}

const noNetworkBoundary: SalesProviderBoundary = {
  providerKey: "zero-network",
  modelKey: "zero-network",
  generator: { id: "ZERO_NETWORK", generate: async () => { throw new Error("PROVIDER_CALL_FORBIDDEN"); } },
  semanticSafetyClassifier: { id: "ZERO_NETWORK", assess: async () => { throw new Error("PROVIDER_CALL_FORBIDDEN"); } },
  beginTurn: () => undefined,
  completeTurn: () => ({ provider: "zero-network", model: "zero-network", callCount: 0, usage: [] }),
};

test("Sales Workflow Reconfiguration P0 zero-network contract", async (t) => {
  const ctx = await context();
  try {
    let draftId = "";

    await t.test("0026 is additive and applies after the existing migration chain", async () => {
      assert.ok(ctx.migration.applied.includes("0026_sales_workflow_configuration_v1"));
      const tables = await ctx.database.query<{ name: string }>(
        `SELECT table_name AS name FROM information_schema.tables
         WHERE table_name IN ('sales_workflow_versions','sales_workflow_approval_events','sales_workflow_activation_events')`,
      );
      assert.equal(tables.rowCount, 3);
    });

    await t.test("no custom workflow resolves to Company Brain Default", async () => {
      const resolved = await ctx.service.resolve(ctx.companyId);
      assert.equal(resolved.source, "COMPANY_BRAIN_DEFAULT");
      assert.equal(resolved.definition.conversionAction.source, "COMPANY_BRAIN");
    });

    await t.test("natural-language builder creates a DRAFT without JSON input", async () => {
      const draft = await ctx.service.createDraft({ companyId: ctx.companyId,
        name: NEXREP_FAST_TRACK_SALES_WORKFLOW_FIXTURE.name, naturalLanguageIntent: FAST_TRACK_TEXT, actorId: "test-owner" });
      draftId = draft.workflowId;
      assert.equal(draft.status, "DRAFT");
      assert.equal(draft.definition.steps[0]?.action, "SEND_COMPANY_BRAIN_PRODUCT_SUMMARY");
      await assert.rejects(() => ctx.service.createDraft({ companyId: ctx.companyId, name: "JSON",
        naturalLanguageIntent: '{"steps":[]}', actorId: "test-owner" }),
      (error: unknown) => error instanceof SalesWorkflowConfigurationError && error.code === "INTERNAL_JSON_NOT_ACCEPTED");
    });

    await t.test("DRAFT does not affect Runtime resolution", async () => {
      assert.equal((await ctx.service.resolve(ctx.companyId)).source, "COMPANY_BRAIN_DEFAULT");
    });

    await t.test("Preview records lifecycle but does not affect Runtime", async () => {
      assert.equal((await ctx.service.preview(ctx.companyId, draftId)).status, "PREVIEWED");
      assert.equal((await ctx.service.resolve(ctx.companyId)).source, "COMPANY_BRAIN_DEFAULT");
    });

    await t.test("Human Approval is explicit and still does not activate", async () => {
      const approved = await ctx.service.approve({ companyId: ctx.companyId, workflowId: draftId,
        reviewerId: "test-owner", note: "Exact preview approved" });
      assert.equal(approved.status, "HUMAN_APPROVED");
      assert.equal((await ctx.service.resolve(ctx.companyId)).source, "COMPANY_BRAIN_DEFAULT");
    });

    await t.test("ACTIVE custom workflow is resolved and injected through the adapter boundary", async () => {
      assert.equal((await ctx.service.activate({ companyId: ctx.companyId, workflowId: draftId, actorId: "test-owner" })).status, "ACTIVE");
      const resolved = await ctx.service.resolve(ctx.companyId);
      assert.equal(resolved.source, "CUSTOM");
      assert.equal(resolved.workflowId, draftId);
      const runtime = await SalesStudentLocalRealProviderRuntime.create({ database: ctx.database,
        companyId: ctx.companyId, provider: noNetworkBoundary });
      assert.equal(runtime.workflowSelection.source, "CUSTOM");
      assert.equal(runtime.workflowSelection.workflowId, draftId);
      const binding = await new EmployeeRuntimeProjectionBindingGate(ctx.database).bind("sales-consultant", ctx.companyId);
      const original = buildSalesCoreRuntimeDocument(binding).document;
      const projected = applyResolvedSalesWorkflowToRuntimeDocument(original, resolved);
      assert.deepEqual((projected.facts.find((fact) => fact.fact_type === "SALES_PROCESS")?.value as any).steps,
        [...resolved.definition.steps.map((step) => step.label),
          ...resolved.definition.branches.map((branch) => `${branch.label}: ${branch.actions.join(" -> ")}`)]);
      for (const fact of original.facts.filter((candidate) => candidate.fact_type !== "SALES_PROCESS")) {
        assert.deepEqual(projected.facts.find((candidate) => candidate.fact_type === fact.fact_type), fact);
      }
    });

    await t.test("Custom workflow preserves pricing, promotion and conversion facts", async () => {
      const before = await ctx.database.query<{ content: unknown; checksum: string }>(
        `SELECT content,checksum_sha256 AS checksum FROM company_brain_versions WHERE company_brain_id=$1 AND status='ACTIVE'`, [ctx.companyId]);
      await assert.rejects(() => ctx.service.createDraft({ companyId: ctx.companyId, name: "Unsafe",
        naturalLanguageIntent: "Change price to RM1 and set promotion to free", actorId: "test-owner" }),
      (error: unknown) => error instanceof SalesWorkflowConfigurationError && error.code === "BUSINESS_FACT_OVERRIDE_FORBIDDEN");
      const after = await ctx.database.query<{ content: unknown; checksum: string }>(
        `SELECT content,checksum_sha256 AS checksum FROM company_brain_versions WHERE company_brain_id=$1 AND status='ACTIVE'`, [ctx.companyId]);
      assert.deepEqual(after.rows[0], before.rows[0]);
    });

    await t.test("mandatory Human Handoff and AI STOP boundaries cannot be removed", async () => {
      const active = await ctx.service.resolve(ctx.companyId);
      assert.deepEqual(active.definition.handoff.mandatorySignals, [...MANDATORY_HANDOFF_SIGNALS]);
      assert.equal(active.definition.handoff.aiStopRequired, true);
      assert.equal(active.definition.handoff.humanTakeoverRequired, true);
      assert.ok(active.definition.branches.some((branch) => branch.when === "MANDATORY_HUMAN_SIGNAL"
        && branch.actions.includes("HUMAN_HANDOFF")));
    });

    await t.test("NexRep Fast-track remains a fixture rather than the default", async () => {
      const active = await ctx.service.resolve(ctx.companyId);
      assert.equal(NEXREP_FAST_TRACK_SALES_WORKFLOW_FIXTURE.fixtureOnly, true);
      assert.equal(active.definition.steps.some((step) => step.action === "ASK_CUSTOMER_TO_CHOOSE_DATE"), true);
      const other = await PGliteDatabase.memory();
      try {
        await applyDevelopmentMigrations(other); await applyPortableSeed(other);
        const otherCompanyId = randomUUID();
        await activateSyntheticPortableCompanyBrain(other, otherCompanyId, { preparePackage: prepareSales });
        const otherResolved = await new SalesWorkflowConfigurationService(other).resolve(otherCompanyId);
        assert.equal(otherResolved.source, "COMPANY_BRAIN_DEFAULT");
        assert.equal(otherResolved.definition.steps.some((step) => step.action === "ASK_CUSTOMER_TO_CHOOSE_DATE"), false);
      } finally { await other.close(); }
    });

    await t.test("Reset restores default without deleting workflow or approval history", async () => {
      const reset = await ctx.service.resetToCompanyBrainDefault({ companyId: ctx.companyId, actorId: "test-owner" });
      assert.equal(reset.source, "COMPANY_BRAIN_DEFAULT");
      const history = await ctx.service.list(ctx.companyId);
      const original = history.find((item) => item.workflowId === draftId);
      assert.equal(original?.status, "SUPERSEDED");
      assert.ok(original?.approvedAt);
      const approvals = await ctx.database.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM sales_workflow_approval_events WHERE workflow_id=$1", [draftId]);
      assert.equal(approvals.rows[0]?.count, 1);
    });

    await t.test("restore creates a new PREVIEWED version and requires new Human Approval", async () => {
      const restored = await ctx.service.prepareRestore({ companyId: ctx.companyId, workflowId: draftId, actorId: "test-owner" });
      assert.equal(restored.status, "PREVIEWED");
      assert.notEqual(restored.workflowId, draftId);
      await assert.rejects(() => ctx.service.activate({ companyId: ctx.companyId, workflowId: restored.workflowId, actorId: "test-owner" }),
        (error: unknown) => error instanceof SalesWorkflowConfigurationError && error.code === "WORKFLOW_ACTIVATION_TRANSITION_INVALID");
      await ctx.service.approve({ companyId: ctx.companyId, workflowId: restored.workflowId, reviewerId: "test-owner" });
      const activated = await ctx.service.activate({ companyId: ctx.companyId, workflowId: restored.workflowId, actorId: "test-owner" });
      assert.equal(activated.status, "ACTIVE");
      assert.equal(activated.version, 2);
    });

    await t.test("malformed ACTIVE configuration fails closed instead of falling back", async () => {
      const active = await ctx.service.resolve(ctx.companyId);
      await ctx.database.query(`UPDATE sales_workflow_versions SET definition=$3::jsonb
        WHERE company_id=$1 AND workflow_id=$2`, [ctx.companyId, active.workflowId, JSON.stringify({ malformed: true })]);
      await assert.rejects(() => ctx.service.resolve(ctx.companyId));
    });

    await t.test("approval and activation audit events are immutable", async () => {
      await assert.rejects(() => ctx.database.query("DELETE FROM sales_workflow_approval_events"));
      await assert.rejects(() => ctx.database.query("DELETE FROM sales_workflow_activation_events"));
    });

    await t.test("Dashboard workflow editor is natural-language only", async () => {
      const source = await readFile(new URL("../../apps/dashboard/public/sales-center.js", import.meta.url), "utf8");
      const locale = await readFile(new URL("../../apps/dashboard/public/locales/en.json", import.meta.url), "utf8");
      assert.match(source, /name="description"/);
      assert.match(locale, /Do not enter JSON/);
      assert.doesNotMatch(source, /data-workflow-json|contenteditable[^>]*json/i);
    });

    await t.test("Frozen Sales v0.3.4 package integrity is unchanged", async () => {
      const bytes = await readFile(new URL("../../integrations/sales-consultant/vendor/ai-sales-consultant-master-0.3.4.tgz", import.meta.url));
      assert.equal(createHash("sha256").update(bytes).digest("hex"), PACKAGE_SHA);
    });
  } finally {
    await ctx.database.close();
  }
});
