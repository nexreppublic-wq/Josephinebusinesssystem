import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { applyDevelopmentMigrations, applyPortableSeed } from "../../database/dev/migration-runner.js";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import {
  buildNexRepFastTrackExecutionPlan,
  FrozenSalesWorkflowCapabilityAdapter,
  SALES_WORKFLOW_STEP_TYPES,
  SalesCurrentAvailabilityAuthorityService,
  SalesWorkflowExecutionAdapter,
  SalesWorkflowExecutionError,
} from "../../integrations/sales-consultant/sales-workflow-execution-adapter.js";
import {
  NEXREP_FAST_TRACK_SALES_WORKFLOW_FIXTURE,
  SalesWorkflowConfigurationService,
} from "../../integrations/sales-consultant/sales-workflow-configuration.js";
import type { PortableCompanyBrainPackageV1, PortableJsonValue } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";

type MutablePackage = PortableCompanyBrainPackageV1 & Record<string, unknown>;
const PACKAGE_SHA = "1e107fd69af942204057a1de739003037daee97c70ad5a3e4d8276ba3965b51c";
const FAST_TRACK_TEXT = "我的Lead进来后，先告诉他课程包含什么，再给最近的班次，让客户选日期。客户有问题就根据Company Brain回答；有顾虑才了解需求；准备付款、折扣、投诉或特殊情况交给真人；没回复第二天跟进一次。";

function upsert(value: MutablePackage, moduleId: string, questionId: string, answer: PortableJsonValue,
  knowledgeType: "long_term" | "operating" = "long_term") {
  const module = value.modules.find((candidate) => candidate.moduleId === moduleId);
  assert.ok(module);
  const row = { questionId, question: `Synthetic ${moduleId}.${questionId}`, tier: "core" as const, required: true,
    knowledgeType, originalLanguage: "en", originalAnswer: answer, structuredAnswer: answer, verification: "HUMAN_ANSWER" as const };
  const existing = module.answers.find((candidate) => candidate.questionId === questionId);
  if (existing) Object.assign(existing, row); else module.answers.push(row);
}

function prepareFastTrack(value: PortableCompanyBrainPackageV1) {
  const mutable = value as MutablePackage;
  upsert(mutable, "products", "main_offer", "Synthetic Fast-track Workshop");
  upsert(mutable, "products", "product_variants", ["Guided cohort"]);
  upsert(mutable, "products", "offer_includes", ["Guided practice", "Reference guide"]);
  upsert(mutable, "products", "availability", { slots: [
    { day: "2026-10-06", start: "10:00", end: "12:00" },
    { day: "2026-10-08", start: "14:00", end: "16:00" },
  ] }, "operating");
  upsert(mutable, "sales", "qualified_lead", "Preferred date captured");
  upsert(mutable, "sales", "unqualified_lead", "Requested course remains unclear");
  upsert(mutable, "emp_sales", "s_qualification", ["Course need captured", "Preferred date captured"]);
  upsert(mutable, "emp_sales", "s_handoff", "Human takeover is required for payment, discount, complaint and owner-only decisions.");
  upsert(mutable, "emp_sales", "s_followup", { enabled: true, intervals_minutes: [1440], max_attempts: 1,
    stop_lead_stages: ["CONVERTED", "CLOSED_LOST"], reset_attempts_on_customer_message: true });
  upsert(mutable, "emp_ads", "a_conversion_event", "Register for the selected workshop date");
}

async function setup() {
  const database = await PGliteDatabase.memory();
  const migration = await applyDevelopmentMigrations(database);
  await applyPortableSeed(database);
  const companyId = randomUUID();
  await activateSyntheticPortableCompanyBrain(database, companyId, { preparePackage: prepareFastTrack });
  let tick = 0;
  const clock = () => new Date(Date.UTC(2026, 9, 4, 8, tick++)).toISOString();
  const workflows = new SalesWorkflowConfigurationService(database, { clock });
  const authorities = new SalesCurrentAvailabilityAuthorityService(database, { clock });
  const capabilities = new FrozenSalesWorkflowCapabilityAdapter(database, companyId, { availabilityAuthorities: authorities });
  const execution = new SalesWorkflowExecutionAdapter(database, companyId, capabilities, { clock });
  return { database, companyId, migration, workflows, authorities, execution };
}

test("Sales Workflow independent execution adapter P0 zero-network contract", async (t) => {
  const ctx = await setup();
  let workflowId = "";
  let executionId = "";
  let handoffSignalId = "";
  let brainBefore: { id: string; checksum: string; content: unknown } | undefined;
  try {
    await t.test("01 migration 0027 is additive and creates execution/evidence/authority tables", async () => {
      assert.ok(ctx.migration.applied.includes("0027_sales_workflow_execution_adapter_v1"));
      const tables = await ctx.database.query<{ name: string }>(`SELECT table_name AS name FROM information_schema.tables
        WHERE table_name IN ('sales_workflow_executions','sales_workflow_transition_events','sales_current_availability_authorities')`);
      assert.equal(tables.rowCount, 3);
    });

    await t.test("02 Frozen Sales v0.3.4 integrity is exact before execution", async () => {
      const bytes = await readFile(new URL("../../integrations/sales-consultant/vendor/ai-sales-consultant-master-0.3.4.tgz", import.meta.url));
      assert.equal(createHash("sha256").update(bytes).digest("hex"), PACKAGE_SHA);
    });

    await t.test("03 custom Workflow is created as DRAFT", async () => {
      const draft = await ctx.workflows.createDraft({ companyId: ctx.companyId,
        name: NEXREP_FAST_TRACK_SALES_WORKFLOW_FIXTURE.name, naturalLanguageIntent: FAST_TRACK_TEXT, actorId: "workspace-owner" });
      workflowId = draft.workflowId;
      assert.equal(draft.status, "DRAFT");
    });

    await t.test("04 Preview does not activate the Workflow", async () => {
      assert.equal((await ctx.workflows.preview(ctx.companyId, workflowId)).status, "PREVIEWED");
      assert.equal((await ctx.workflows.resolve(ctx.companyId)).source, "COMPANY_BRAIN_DEFAULT");
    });

    await t.test("05 Human Approval remains separate from activation", async () => {
      assert.equal((await ctx.workflows.approve({ companyId: ctx.companyId, workflowId,
        reviewerId: "workspace-owner", note: "Fast-track execution preview approved." })).status, "HUMAN_APPROVED");
      assert.equal((await ctx.workflows.resolve(ctx.companyId)).source, "COMPANY_BRAIN_DEFAULT");
    });

    await t.test("06 explicit Activate selects the approved Workflow", async () => {
      assert.equal((await ctx.workflows.activate({ companyId: ctx.companyId, workflowId, actorId: "workspace-owner" })).status, "ACTIVE");
      assert.equal((await ctx.workflows.resolve(ctx.companyId)).workflowId, workflowId);
    });

    await t.test("07 step contract contains every required extensible V1 type", async () => {
      const plan = buildNexRepFastTrackExecutionPlan(await ctx.workflows.resolve(ctx.companyId));
      assert.deepEqual(new Set(plan.steps.map((step) => step.type)), new Set(SALES_WORKFLOW_STEP_TYPES));
      assert.ok(plan.steps.every((step) => step.stepId && step.failCondition === "FAIL_CLOSED"));
    });

    await t.test("08 stale availability cannot run without exact Human current-authority binding", async () => {
      await assert.rejects(() => ctx.execution.start({ externalContactId: "unapproved-contact", language: "zh" }),
        (error: unknown) => error instanceof SalesWorkflowExecutionError
          && error.code === "CURRENT_AVAILABILITY_HUMAN_CONFIRMATION_REQUIRED");
      const failed = await ctx.execution.getByContact("unapproved-contact");
      assert.equal(failed?.status, "FAILED_CLOSED");
    });

    await t.test("09 Human confirms the exact ACTIVE Brain availability without copying its value", async () => {
      const authority = await ctx.authorities.approve({ companyId: ctx.companyId, approvedBy: "workspace-owner",
        approvalReason: "Current workshop slots reviewed for this bounded certification.", expiresAt: "2026-10-05T08:00:00.000Z" });
      assert.match(authority.availabilityValueDigest, /^[0-9a-f]{64}$/);
      const row = await ctx.database.query<Record<string, unknown>>(
        "SELECT * FROM sales_current_availability_authorities WHERE authority_id=$1", [authority.authorityId]);
      assert.equal(Object.hasOwn(row.rows[0]!, "availability"), false);
    });

    await t.test("10 Lead-in retrieves grounded summary and current schedule then asks for a date", async () => {
      brainBefore = (await ctx.database.query<{ id: string; checksum: string; content: unknown }>(
        `SELECT id::text,checksum_sha256 AS checksum,content FROM company_brain_versions WHERE company_brain_id=$1 AND status='ACTIVE'`,
        [ctx.companyId])).rows[0];
      const started = await ctx.execution.start({ externalContactId: "fast-track-contact", language: "zh" });
      executionId = started.executionId;
      assert.equal(started.currentStepId, "wait-for-date");
      assert.equal(started.status, "WAITING_FOR_CUSTOMER");
      assert.equal(started.state.outputs.length, 3);
      assert.equal(started.state.outputs[0]?.factType, "PRODUCT_SERVICE_INFO");
      assert.equal(started.state.outputs[1]?.factType, "AVAILABILITY");
      assert.match(started.state.outputs[1]?.sourceReference ?? "", /availability-authority:/);
      assert.match(started.state.outputs[2]?.text ?? "", /哪一天/);
    });

    await t.test("11 Product question branches to a grounded answer and returns to choose-date wait", async () => {
      const started = await ctx.execution.start({ externalContactId: "question-contact", language: "en" });
      const result = await ctx.execution.observe(started.executionId, { condition: "question_detected", messageId: "msg-question" });
      assert.equal(result.currentStepId, "wait-for-date");
      assert.equal(result.state.outputs.at(-2)?.factType, "PRODUCT_SERVICE_INFO");
    });

    await t.test("12 Objection branches through need discovery and objection handling", async () => {
      const started = await ctx.execution.start({ externalContactId: "objection-contact", language: "en" });
      const result = await ctx.execution.observe(started.executionId, { condition: "objection_detected", messageId: "msg-objection" });
      assert.equal(result.currentStepId, "wait-for-date");
      assert.ok(result.state.outputs.some((output) => output.stepId === "discover-concern"));
      assert.ok(result.state.outputs.some((output) => output.stepId === "handle-objection"));
    });

    await t.test("13 No reply runs bounded Follow-up and waits again", async () => {
      const started = await ctx.execution.start({ externalContactId: "follow-up-contact", language: "zh" });
      const result = await ctx.execution.observe(started.executionId, { condition: "no_reply", messageId: "timer-1440" });
      assert.equal(result.currentStepId, "wait-for-date");
      assert.equal(result.state.outputs.at(-1)?.stepId, "follow-up");
    });

    await t.test("13b Frozen follow-up eligibility overrides Workflow continuation", async () => {
      const started = await ctx.execution.start({ externalContactId: "terminal-follow-up-contact", language: "en" });
      await ctx.database.query("UPDATE sales_workflow_executions SET lead_status='CONVERTED' WHERE execution_id=$1", [started.executionId]);
      await assert.rejects(() => ctx.execution.observe(started.executionId, { condition: "no_reply", messageId: "timer-terminal" }),
        (error: unknown) => error instanceof SalesWorkflowExecutionError
          && error.code === "WORKFLOW_FROZEN_FOLLOW_UP_POLICY_REJECTED");
      assert.equal((await ctx.execution.get(started.executionId)).status, "FAILED_CLOSED");
    });

    await t.test("14 Date selection updates existing lead state and next action", async () => {
      const result = await ctx.execution.observe(executionId, { condition: "date_selected", messageId: "msg-date" });
      assert.equal(result.currentStepId, "wait-registration");
      assert.equal(result.leadStatus, "ENGAGED");
      assert.equal(result.nextAction, "CONTINUE_REGISTRATION_PATH");
    });

    await t.test("15 purchase intent always enters Human Handoff and AI STOP", async () => {
      const result = await ctx.execution.observe(executionId, { condition: "purchase_intent", messageId: "msg-register" });
      assert.equal(result.ownerMode, "WAITING_HUMAN");
      assert.equal(result.status, "WAITING_HUMAN");
      assert.equal(result.handoffState?.signalType, "purchase_intent");
      handoffSignalId = result.handoffState!.signalId;
    });

    await t.test("16 no customer transition can run while waiting for Human", async () => {
      await assert.rejects(() => ctx.execution.observe(executionId, { condition: "customer_reply_received", messageId: "msg-blocked" }),
        (error: unknown) => error instanceof SalesWorkflowExecutionError && error.code === "AI_STOPPED_HUMAN_OWNS");
    });

    await t.test("17 Human Takeover persists HUMAN ownership and AI STOP", async () => {
      const result = await ctx.execution.acceptHumanTakeover(executionId, "human-owner");
      assert.equal(result.ownerMode, "HUMAN");
      assert.equal(result.status, "HUMAN_OWNED");
      await assert.rejects(() => ctx.execution.observe(executionId, { condition: "customer_reply_received", messageId: "msg-human-owned" }),
        (error: unknown) => error instanceof SalesWorkflowExecutionError && error.code === "AI_STOPPED_HUMAN_OWNS");
    });

    await t.test("18 wrong Human resolution binding is rejected", async () => {
      await assert.rejects(() => ctx.execution.resolveHumanHandoff(executionId,
        { actorId: "human-owner", reason: "Resolved", signalId: randomUUID() }),
      (error: unknown) => error instanceof SalesWorkflowExecutionError && error.code === "WORKFLOW_HUMAN_RESOLUTION_BINDING_REJECTED");
    });

    await t.test("19 exact signal resolves audibly and Return-to-AI resumes at the saved step", async () => {
      const resolved = await ctx.execution.resolveHumanHandoff(executionId,
        { actorId: "human-owner", reason: "Registration guidance was provided.", signalId: handoffSignalId });
      assert.equal(resolved.handoffState?.state, "RESOLVED_BY_HUMAN");
      const returned = await ctx.execution.returnToAi(executionId, "human-owner");
      assert.equal(returned.ownerMode, "AI");
      assert.equal(returned.currentStepId, "post-human-wait");
      assert.equal(returned.status, "WAITING_FOR_CUSTOMER");
    });

    await t.test("20 runtime restart resumes the same execution and exact step", async () => {
      const restarted = new SalesWorkflowExecutionAdapter(ctx.database, ctx.companyId,
        new FrozenSalesWorkflowCapabilityAdapter(ctx.database, ctx.companyId, { availabilityAuthorities: ctx.authorities }));
      const resumed = await restarted.start({ externalContactId: "fast-track-contact", language: "zh" });
      assert.equal(resumed.executionId, executionId);
      assert.equal(resumed.currentStepId, "post-human-wait");
      assert.equal(resumed.handoffState?.state, "RETURNED_TO_AI");
      assert.equal((await restarted.list()).filter((item) => item.externalContactId === "fast-track-contact").length, 1);
    });

    await t.test("21 a new discount signal after Return-to-AI creates a new fail-closed Handoff", async () => {
      const result = await ctx.execution.observe(executionId, { condition: "discount_request", messageId: "msg-new-discount" });
      assert.equal(result.ownerMode, "WAITING_HUMAN");
      assert.equal(result.handoffState?.signalType, "discount_request");
      assert.notEqual(result.handoffState?.signalId, handoffSignalId);
    });

    await t.test("22 unknown transition fails closed and records Ask Human", async () => {
      const started = await ctx.execution.start({ externalContactId: "unknown-transition-contact", language: "en" });
      await assert.rejects(() => ctx.execution.observe(started.executionId,
        { condition: "not_a_workflow_condition", messageId: "msg-unknown" }),
      (error: unknown) => error instanceof SalesWorkflowExecutionError && error.code === "UNKNOWN_TRANSITION");
      const failed = await ctx.execution.get(started.executionId);
      assert.equal(failed.status, "FAILED_CLOSED");
      assert.equal(failed.nextExpectedAction, "ASK_HUMAN");
    });

    await t.test("23 transition history is ordered, auditable, and immutable", async () => {
      const events = await ctx.execution.events(executionId);
      assert.ok(events.length >= 14);
      assert.deepEqual(events.map((event) => event.sequence), events.map((_, index) => index + 1));
      assert.ok(events.some((event) => event.eventType === "HUMAN_HANDOFF"));
      assert.ok(events.some((event) => event.eventType === "RETURN_TO_AI"));
      await assert.rejects(() => ctx.database.query("DELETE FROM sales_workflow_transition_events WHERE execution_id=$1", [executionId]));
      await assert.rejects(() => ctx.database.query("DELETE FROM sales_current_availability_authorities WHERE company_id=$1", [ctx.companyId]));
    });

    await t.test("24 Dashboard exposes active Workflow execution visibility in both locales", async () => {
      const source = await readFile(new URL("../../apps/dashboard/public/sales-center.js", import.meta.url), "utf8");
      const en = JSON.parse(await readFile(new URL("../../apps/dashboard/public/locales/en.json", import.meta.url), "utf8"));
      const zh = JSON.parse(await readFile(new URL("../../apps/dashboard/public/locales/zh.json", import.meta.url), "utf8"));
      assert.match(source, /execution\.currentStepId/);
      assert.match(source, /execution\.lastTransition/);
      assert.match(source, /execution\.nextExpectedAction/);
      assert.equal(en["sales.workflowExecution"], "Workflow execution");
      assert.equal(zh["sales.workflowExecution"], "流程执行状态");
    });

    await t.test("25 Reset restores Company Brain Default without mutating the running execution", async () => {
      assert.equal((await ctx.workflows.resetToCompanyBrainDefault({ companyId: ctx.companyId, actorId: "workspace-owner" })).source,
        "COMPANY_BRAIN_DEFAULT");
      const persisted = await ctx.execution.get(executionId);
      assert.equal(persisted.plan.workflowId, workflowId);
      assert.equal(persisted.plan.workflowSource, "CUSTOM");
    });

    await t.test("26 Restore creates a new Preview requiring new Human Approval", async () => {
      const restored = await ctx.workflows.prepareRestore({ companyId: ctx.companyId, workflowId, actorId: "workspace-owner" });
      assert.equal(restored.status, "PREVIEWED");
      assert.notEqual(restored.workflowId, workflowId);
      await ctx.workflows.approve({ companyId: ctx.companyId, workflowId: restored.workflowId, reviewerId: "workspace-owner" });
      assert.equal((await ctx.workflows.activate({ companyId: ctx.companyId, workflowId: restored.workflowId,
        actorId: "workspace-owner" })).status, "ACTIVE");
    });

    await t.test("27 Company Brain content and checksum remain unchanged", async () => {
      const after = (await ctx.database.query<{ id: string; checksum: string; content: unknown }>(
        `SELECT id::text,checksum_sha256 AS checksum,content FROM company_brain_versions WHERE company_brain_id=$1 AND status='ACTIVE'`,
        [ctx.companyId])).rows[0];
      assert.deepEqual(after, brainBefore);
    });

    await t.test("28 Frozen Sales v0.3.4 integrity is exact after execution", async () => {
      const bytes = await readFile(new URL("../../integrations/sales-consultant/vendor/ai-sales-consultant-master-0.3.4.tgz", import.meta.url));
      assert.equal(createHash("sha256").update(bytes).digest("hex"), PACKAGE_SHA);
    });
  } finally {
    await ctx.database.close();
  }
});
