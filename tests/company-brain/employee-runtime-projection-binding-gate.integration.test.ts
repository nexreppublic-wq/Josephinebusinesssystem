import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { AgentPackageLoader } from "../../core/agent-packages/agent-package-loader.js";
import { PortableCompanyBrainActivationService } from "../../core/company-brain/activation/portable-company-brain-activation.service.js";
import {
  EmployeeRuntimeProjectionBindingError,
  EmployeeRuntimeProjectionBindingGate,
} from "../../core/company-brain/binding/employee-runtime-projection-binding-gate.js";
import { PortableCompanyBrainImportService } from "../../core/company-brain/import/portable-company-brain-import.service.js";
import { PortableCompanyBrainRoleProjectionService, type PortableCompanyBrainRoleProjection } from "../../core/company-brain/projection/portable-company-brain-role-projection.service.js";
import { PortableCompanyBrainReviewService } from "../../core/company-brain/review/portable-company-brain-review.service.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import { ContextBuilderV1 } from "../../core/context-builder/services/context-builder.service.js";
import type { AuthorizedCompanyBrainReviewer, CompanyBrainReviewerAuthorizationPort } from "../../core/company-brain/review/portable-company-brain-reviewer-authorization.js";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import { SalesStudentRuntimeAdapter } from "../../integrations/sales-consultant/student-runtime-adapter.js";
import { applyDevelopmentMigrations, applyPortableSeed } from "../../database/dev/migration-runner.js";
import { canonicalizeJson, digestPortableCompanyBrainPackage } from "../../schemas/company-brain/portable/v1/canonical-json.js";
import type { PortableCompanyBrainPackageV1, PortableJsonValue } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { createSyntheticCompanyBrainFixture } from "../fixtures/portable-company-brain/v1/synthetic-company-brain-package.js";
import { createBaseWorkflow } from "../helpers/workflow-test-context.js";
import { companyBrainContent } from "../fixtures/phase-04.js";

const syntheticFixture = createSyntheticCompanyBrainFixture();
const NOW = "2026-10-01T14:00:00.000Z";
type MutablePackage = PortableCompanyBrainPackageV1 & Record<string, unknown>;

class OwnerAuthorization implements CompanyBrainReviewerAuthorizationPort {
  constructor(readonly workspaceId: string) {}
  async authorize(value: unknown): Promise<AuthorizedCompanyBrainReviewer | null> {
    return value === "owner" ? { workspaceId: this.workspaceId, reviewerId: "student-owner", authority: "WORKSPACE_OWNER" } : null;
  }
}

async function context() {
  const database = await PGliteDatabase.memory();
  await applyDevelopmentMigrations(database);
  await applyPortableSeed(database);
  const workspaceId = (await database.query<{ id: string }>("SELECT id FROM meta_workspaces WHERE deployment_default=true")).rows[0]!.id;
  const authorization = new OwnerAuthorization(workspaceId);
  return {
    database,
    imports: new PortableCompanyBrainImportService(database, { now: () => NOW }),
    reviews: new PortableCompanyBrainReviewService(database, authorization, { now: () => NOW }),
    activations: new PortableCompanyBrainActivationService(database, authorization, { now: () => NOW }),
    projections: new PortableCompanyBrainRoleProjectionService(database),
    gate: new EmployeeRuntimeProjectionBindingGate(database),
  };
}

function setAnswer(value: MutablePackage, moduleId: string, questionId: string, answer: PortableJsonValue, knowledgeType: "long_term" | "operating" = "long_term") {
  const module = value.modules.find((candidate) => candidate.moduleId === moduleId);
  assert.ok(module);
  const row = { questionId, question: `Synthetic ${moduleId}.${questionId}`, tier: "core" as const, required: true,
    knowledgeType, originalLanguage: "en", originalAnswer: answer, structuredAnswer: answer, verification: "HUMAN_ANSWER" as const };
  const existing = module.answers.find((candidate) => candidate.questionId === questionId);
  if (existing) Object.assign(existing, row); else module.answers.push(row);
}

function packageFor(revision = "1", packageId = syntheticFixture.packageId, companyId = syntheticFixture.companyId): MutablePackage {
  const value = structuredClone(syntheticFixture) as MutablePackage;
  value.brainRevision = revision;
  value.packageId = packageId;
  value.companyId = companyId;
  setAnswer(value, "foundation", "business_intro", "A generic student learning studio.");
  setAnswer(value, "foundation", "industry", "Professional education");
  setAnswer(value, "pricing", "promotion", "Reviewable seasonal learning credit", "operating");
  setAnswer(value, "brand", "brand_values", ["Clear", "Helpful"]);
  setAnswer(value, "permissions", "ask_human", value.permissions!.askHuman);
  setAnswer(value, "permissions", "human_approval", value.permissions!.humanApproval);
  setAnswer(value, "permissions", "private_info", "Credentials and customer data are restricted policy classes.");
  setAnswer(value, "emp_sales", "s_followup", {
    enabled: true, intervals_minutes: [1440], max_attempts: 1,
    stop_lead_stages: ["HUMAN_TAKEOVER"], reset_attempts_on_customer_message: true,
  }, "operating");
  value.integrity.digest = digestPortableCompanyBrainPackage(value);
  return value;
}

async function activate(ctx: Awaited<ReturnType<typeof context>>, value = packageFor()) {
  const draft = await ctx.imports.stage(value);
  const review = await ctx.reviews.openReview(draft.companyBrainVersionId, "owner");
  await ctx.reviews.recordDecision({ reviewTargetId: review.id, expectedDraftDigest: review.draftDigest, decision: "APPROVED" }, "owner");
  await ctx.activations.activate({ reviewTargetId: review.id, companyId: review.companyId, packageId: review.packageId,
    packageDigest: review.packageDigest, companyBrainVersionId: review.companyBrainVersionId,
    draftDigest: review.draftDigest, findingsDigest: review.findingsDigest }, "owner");
  return { draft, review };
}

function redigest(projection: PortableCompanyBrainRoleProjection): PortableCompanyBrainRoleProjection {
  const { projectionDigest: _old, ...covered } = projection;
  projection.projectionDigest = createHash("sha256").update(canonicalizeJson(covered as unknown as PortableJsonValue), "utf8").digest("hex");
  return projection;
}

async function rejects(promise: Promise<unknown>, code: EmployeeRuntimeProjectionBindingError["code"]) {
  await assert.rejects(promise, (error: unknown) => error instanceof EmployeeRuntimeProjectionBindingError && error.code === code);
}

test("four Employees bind only their exact current Role Projection; only Sales receives Frozen Sales Facts", async () => {
  const ctx = await context();
  try {
    const active = await activate(ctx);
    const matrix = [
      ["marketing-manager", "marketing"], ["brand-ambassador", "brand"],
      ["ads-specialist", "ads"], ["sales-consultant", "sales"],
    ] as const;
    for (const [agentId, role] of matrix) {
      const binding = await ctx.gate.bind(agentId, active.draft.companyBrainId);
      assert.equal(binding.agentId, agentId);
      assert.equal(binding.role, role);
      assert.equal(binding.projection.role, role);
      assert.equal(binding.companyBrain.activeBrainVersionId, active.draft.companyBrainVersionId);
      assert.equal("content" in binding.companyBrain, false);
      assert.equal(role === "sales", binding.projection.salesFacts !== undefined);
    }
    const salesAdapterBinding = await new SalesStudentRuntimeAdapter(ctx.database, {}).bindCompanyBrain(active.draft.companyBrainId);
    assert.equal(salesAdapterBinding.role, "sales");
    assert.ok(salesAdapterBinding.projection.salesFacts);
  } finally { await ctx.database.close(); }
});

test("no ACTIVE, DRAFT-only, and ARCHIVED-only Company Brain all fail closed", async () => {
  const ctx = await context();
  try {
    await rejects(ctx.gate.bind("marketing-manager", syntheticFixture.companyId), "WAITING_FOR_ACTIVE_BRAIN");
    const draft = await ctx.imports.stage(packageFor());
    await rejects(ctx.gate.bind("marketing-manager", draft.companyBrainId), "WAITING_FOR_ACTIVE_BRAIN");
    await ctx.database.query("UPDATE company_brain_versions SET status='ARCHIVED',archived_at=$2 WHERE id=$1", [draft.companyBrainVersionId, NOW]);
    await rejects(ctx.gate.bind("marketing-manager", draft.companyBrainId), "WAITING_FOR_ACTIVE_BRAIN");
  } finally { await ctx.database.close(); }
});

test("wrong ACTIVE version, ACTIVE digest, Projection digest, and Role are blocked", async () => {
  const ctx = await context();
  try {
    const active = await activate(ctx);
    const current = await ctx.projections.project(active.draft.companyBrainId);
    const wrongVersion = structuredClone(current.marketing);
    wrongVersion.binding.activeBrainVersionId = randomUUID();
    await rejects(ctx.gate.bind("marketing-manager", active.draft.companyBrainId, wrongVersion), "ACTIVE_BINDING_MISMATCH");
    const wrongDigest = structuredClone(current.marketing);
    wrongDigest.binding.activeBrainDigest = "0".repeat(64);
    await rejects(ctx.gate.bind("marketing-manager", active.draft.companyBrainId, wrongDigest), "ACTIVE_BINDING_MISMATCH");
    const badProjectionDigest = structuredClone(current.marketing);
    badProjectionDigest.projectionDigest = "0".repeat(64);
    await rejects(ctx.gate.bind("marketing-manager", active.draft.companyBrainId, badProjectionDigest), "PROJECTION_DIGEST_MISMATCH");
    await rejects(ctx.gate.bind("marketing-manager", active.draft.companyBrainId, current.brand), "ROLE_MISMATCH");
  } finally { await ctx.database.close(); }
});

test("cross-role knowledge and restricted raw values are rejected even with recomputed digest", async () => {
  const ctx = await context();
  try {
    const active = await activate(ctx);
    const current = await ctx.projections.project(active.draft.companyBrainId);
    const leaked = structuredClone(current.marketing);
    leaked.knowledge.push(structuredClone(current.sales.knowledge.find((item) => item.source.sourceRef === "sales.sales_steps")!));
    redigest(leaked);
    await rejects(ctx.gate.bind("marketing-manager", active.draft.companyBrainId, leaked), "CROSS_ROLE_LEAKAGE");
    const restricted = structuredClone(current.ads) as PortableCompanyBrainRoleProjection;
    Object.assign(restricted.restrictedBoundaries[0]!.source, { structuredValue: "restricted raw value" });
    redigest(restricted);
    await rejects(ctx.gate.bind("ads-specialist", active.draft.companyBrainId, restricted), "RESTRICTED_BOUNDARY_INVALID");
  } finally { await ctx.database.close(); }
});

// Owner decision 2026-11-07 (v2.3.3): a filled "operating" field binds as CONFIRMED (it was FRESHNESS_REVIEW).
test("ASK_HUMAN, UNMAPPED, SOURCE_CONFLICT and CONFIRMED states survive binding unchanged", async () => {
  const ctx = await context();
  try {
    const value = packageFor();
    setAnswer(value, "permissions", "ask_human", "A conflicting consumer-review instruction.");
    value.integrity.digest = digestPortableCompanyBrainPackage(value);
    const active = await activate(ctx, value);
    const binding = await ctx.gate.bind("marketing-manager", active.draft.companyBrainId);
    const state = (sourceRef: string) => binding.projection.knowledge.find((item) => item.source.sourceRef === sourceRef)?.state;
    assert.equal(state("pricing.promotion"), "ASK_HUMAN");
    assert.equal(state("marketing.marketing_goal"), "CONFIRMED");
    assert.equal(state("brand.brand_values"), "UNMAPPED");
    assert.equal(state("permissions.ask_human"), "SOURCE_CONFLICT");
  } finally { await ctx.database.close(); }
});

test("missing required Sales Fact is a configuration gap and fails closed", async () => {
  const ctx = await context();
  try {
    const active = await activate(ctx);
    const sales = structuredClone((await ctx.projections.project(active.draft.companyBrainId)).sales);
    assert.ok(sales.salesFacts);
    sales.salesFacts = sales.salesFacts.filter((fact) => fact.factType !== "FOLLOW_UP_POLICY");
    sales.salesConfigurationGaps = ["FOLLOW_UP_POLICY"];
    redigest(sales);
    await rejects(ctx.gate.bind("sales-consultant", active.draft.companyBrainId, sales), "SALES_CONFIGURATION_GAP");
  } finally { await ctx.database.close(); }
});

test("ACTIVE replacement invalidates the old binding and a new call obtains the new exact Projection", async () => {
  const ctx = await context();
  try {
    const first = await activate(ctx);
    const old = await ctx.gate.bind("brand-ambassador", first.draft.companyBrainId);
    const nextPackage = packageFor("2", randomUUID());
    setAnswer(nextPackage, "foundation", "business_name", "Replacement Generic Studio");
    nextPackage.integrity.digest = digestPortableCompanyBrainPackage(nextPackage);
    const second = await activate(ctx, nextPackage);
    await rejects(ctx.gate.bind("brand-ambassador", first.draft.companyBrainId, old.projection), "ACTIVE_BINDING_MISMATCH");
    const current = await ctx.gate.bind("brand-ambassador", first.draft.companyBrainId);
    assert.equal(current.companyBrain.activeBrainVersionId, second.draft.companyBrainVersionId);
    assert.notEqual(current.bindingDigest, old.bindingDigest);
  } finally { await ctx.database.close(); }
});

test("Portal READY never becomes LIVE/Connected and binding has no Agent, Provider, or production side effect", async () => {
  const ctx = await context();
  try {
    const active = await activate(ctx);
    const before = await sideEffects(ctx.database);
    const ads = await ctx.gate.bind("ads-specialist", active.draft.companyBrainId);
    assert.equal(ads.projection.authorityEvidence.producerReadinessEvidence, "READY");
    assert.equal(ads.projection.authorityEvidence.studentRuntimeStatus, "NOT_EVALUATED");
    assert.equal(ads.projection.authorityEvidence.externalConnectionStatus, "NOT_EVALUATED");
    assert.ok(!JSON.stringify(ads).includes("NexRep"));
    assert.deepEqual(await sideEffects(ctx.database), before);
  } finally { await ctx.database.close(); }
});

test("existing Context Builder emits employee-specific projection context and no full Company Brain", async () => {
  const ctx = await context();
  try {
    const base = await createBaseWorkflow(ctx.database);
    const value = packageFor("1", randomUUID(), base.companyBrainId);
    await activate(ctx, value);
    const runId = randomUUID();
    await ctx.database.query(
      `INSERT INTO agent_runs (id,schema_version,agent_id,campaign_id,task_id,status,attempt,idempotency_key,input,started_at,metadata,created_at)
       VALUES ($1,'1.0.0','marketing-manager',$2,$3,'RUNNING',1,$4,'{}'::jsonb,$5,'{}'::jsonb,$5)`,
      [runId, base.campaign.campaignId, base.marketingTaskId, `binding-test:${runId}`, NOW],
    );
    const agentPackage = await new AgentPackageLoader(fileURLToPath(new URL("../../", import.meta.url))).load("agents/marketing-manager");
    const built = await new ContextBuilderV1(ctx.database, () => NOW).build({
      agentRunId: runId,
      taskId: base.marketingTaskId,
      agentPackage,
      providerKey: null,
      modelKey: null,
    });
    assert.equal("content" in built.companyBrain, false);
    assert.ok("runtimeBinding" in built.companyBrain);
    if ("runtimeBinding" in built.companyBrain) {
      assert.equal(built.companyBrain.runtimeBinding.role, "marketing");
      assert.equal(built.companyBrain.runtimeBinding.agentId, "marketing-manager");
      assert.equal(built.companyBrain.runtimeBinding.companyBrain.activeBrainVersionId, built.companyBrain.versionId);
      assert.equal(built.companyBrain.runtimeBinding.projectionDigest, built.companyBrain.projectionDigest);
    }
  } finally { await ctx.database.close(); }
});

test("production-style Context Builder has no legacy full-Brain fallback", async () => {
  const ctx = await context();
  try {
    const base = await createBaseWorkflow(ctx.database);
    const brain = new CompanyBrainRuntimeService(ctx.database);
    const draft = await brain.createDraft(base.companyBrainId, companyBrainContent("Legacy controlled fixture"));
    await brain.activate(base.companyBrainId, draft.versionNumber);
    const runId = randomUUID();
    await ctx.database.query(
      `INSERT INTO agent_runs (id,schema_version,agent_id,campaign_id,task_id,status,attempt,idempotency_key,input,started_at,metadata,created_at)
       VALUES ($1,'1.0.0','marketing-manager',$2,$3,'RUNNING',1,$4,'{}'::jsonb,$5,'{}'::jsonb,$5)`,
      [runId, base.campaign.campaignId, base.marketingTaskId, `legacy-block:${runId}`, NOW],
    );
    const agentPackage = await new AgentPackageLoader(fileURLToPath(new URL("../../", import.meta.url))).load("agents/marketing-manager");
    await rejects(new ContextBuilderV1(ctx.database).build({ agentRunId: runId, taskId: base.marketingTaskId,
      agentPackage, providerKey: null, modelKey: null }), "WAITING_FOR_ACTIVE_BRAIN");
    await rejects(new ContextBuilderV1(ctx.database).build({ agentRunId: runId, taskId: base.marketingTaskId,
      agentPackage, providerKey: null, modelKey: null, controlledTestFixture: true }), "WAITING_FOR_ACTIVE_BRAIN");
  } finally { await ctx.database.close(); }
});

async function sideEffects(database: PGliteDatabase) {
  return (await database.query<{ runs: number; traces: number; outputs: number; usage: number }>(
    `SELECT (SELECT count(*)::int FROM agent_runs) AS runs,
            (SELECT count(*)::int FROM agent_run_context_traces) AS traces,
            (SELECT count(*)::int FROM agent_outputs) AS outputs,
            (SELECT count(*)::int FROM provider_usage_records) AS usage`,
  )).rows[0];
}
