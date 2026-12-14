import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { PortableCompanyBrainActivationService } from "../../core/company-brain/activation/portable-company-brain-activation.service.js";
import { PortableCompanyBrainImportService } from "../../core/company-brain/import/portable-company-brain-import.service.js";
import {
  PortableCompanyBrainRoleProjectionError,
  PortableCompanyBrainRoleProjectionService,
} from "../../core/company-brain/projection/portable-company-brain-role-projection.service.js";
import { PortableCompanyBrainReviewService } from "../../core/company-brain/review/portable-company-brain-review.service.js";
import type {
  AuthorizedCompanyBrainReviewer,
  CompanyBrainReviewerAuthorizationPort,
} from "../../core/company-brain/review/portable-company-brain-reviewer-authorization.js";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import { applyDevelopmentMigrations } from "../../database/dev/migration-runner.js";
import { digestPortableCompanyBrainPackage } from "../../schemas/company-brain/portable/v1/canonical-json.js";
import type {
  PortableCompanyBrainPackageV1,
  PortableJsonValue,
} from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { createSyntheticCompanyBrainFixture } from "../fixtures/portable-company-brain/v1/synthetic-company-brain-package.js";

const syntheticFixture = createSyntheticCompanyBrainFixture();

const NOW = "2026-10-01T12:00:00.000Z";
type MutablePackage = PortableCompanyBrainPackageV1 & Record<string, unknown>;

class TestOwnerAuthorization implements CompanyBrainReviewerAuthorizationPort {
  constructor(readonly workspaceId: string) {}
  async authorize(credential: unknown): Promise<AuthorizedCompanyBrainReviewer | null> {
    return credential === "owner-session"
      ? { workspaceId: this.workspaceId, reviewerId: "student-owner", authority: "WORKSPACE_OWNER" }
      : null;
  }
}

async function context() {
  const database = await PGliteDatabase.memory();
  await applyDevelopmentMigrations(database);
  const workspaceId = (await database.query<{ id: string }>(
    "SELECT id FROM meta_workspaces WHERE deployment_default=true",
  )).rows[0]!.id;
  const authorization = new TestOwnerAuthorization(workspaceId);
  return {
    database,
    imports: new PortableCompanyBrainImportService(database, { now: () => NOW }),
    reviews: new PortableCompanyBrainReviewService(database, authorization, { now: () => NOW }),
    activations: new PortableCompanyBrainActivationService(database, authorization, { now: () => NOW }),
    projections: new PortableCompanyBrainRoleProjectionService(database),
  };
}

function setAnswer(
  value: MutablePackage,
  moduleId: string,
  questionId: string,
  structuredAnswer: PortableJsonValue,
  knowledgeType: "long_term" | "operating" = "long_term",
) {
  const module = value.modules.find((entry) => entry.moduleId === moduleId);
  assert.ok(module, `missing synthetic module ${moduleId}`);
  const existing = module.answers.find((entry) => entry.questionId === questionId);
  const answer = {
    questionId,
    question: `Synthetic prompt for ${moduleId}.${questionId}`,
    tier: "core" as const,
    required: true,
    knowledgeType,
    originalLanguage: "en",
    originalAnswer: structuredAnswer,
    structuredAnswer,
    verification: "HUMAN_ANSWER" as const,
  };
  if (existing) Object.assign(existing, answer);
  else module.answers.push(answer);
}

const qualificationSourceQuestions = new Map([
  ["sales", new Set(["lead_information", "qualified_lead", "unqualified_lead", "lead_priority"])],
  ["emp_sales", new Set(["s_first_questions", "s_qualification", "s_recommendation_rules"])],
]);

function clearQualificationSources(value: MutablePackage): void {
  for (const module of value.modules) {
    const questions = qualificationSourceQuestions.get(module.moduleId);
    if (questions) module.answers = module.answers.filter((answer) => !questions.has(answer.questionId));
  }
}

function packageFor(revision = "1", packageId = syntheticFixture.packageId): MutablePackage {
  const value = structuredClone(syntheticFixture) as MutablePackage;
  value.brainRevision = revision;
  value.packageId = packageId;
  setAnswer(value, "foundation", "business_intro", "A generic learning studio for small teams.");
  setAnswer(value, "foundation", "industry", "Professional education");
  setAnswer(value, "foundation", "legal_name", "Example Learning Studio LLC");
  setAnswer(value, "products", "availability", "Weekday cohorts", "operating");
  setAnswer(value, "products", "delivery_method", "Facilitated workshop");
  setAnswer(value, "products", "delivery_duration", "Two days");
  setAnswer(value, "pricing", "price", 1200);
  setAnswer(value, "pricing", "payment_rules", "Registration is complete after confirmed payment.");
  setAnswer(value, "pricing", "refund_policy", "Human review is required for refunds.");
  setAnswer(value, "pricing", "promotion", "Seasonal workshop credit", "operating");
  setAnswer(value, "pricing", "promotion_validity", "Review before every use", "operating");
  setAnswer(value, "brand", "brand_values", ["Useful", "Clear"]);
  setAnswer(value, "ads", "ad_accounts", "Generic account reference only");
  setAnswer(value, "ads", "ad_budget", "Review current budget before use", "operating");
  setAnswer(value, "sales", "sales_channels", ["Website enquiry"]);
  setAnswer(value, "sales", "lead_information", ["Need", "Timing"]);
  setAnswer(value, "sales", "qualified_lead", ["Clear need", "Suitable delivery window"]);
  setAnswer(value, "sales", "unqualified_lead", ["No applicable need"]);
  setAnswer(value, "sales", "response_time", "Within one business day", "operating");
  setAnswer(value, "permissions", "ask_human", value.permissions!.askHuman);
  setAnswer(value, "permissions", "human_approval", value.permissions!.humanApproval);
  setAnswer(value, "permissions", "private_info", "API keys and customer personal data must never be exposed.");
  setAnswer(value, "permissions", "restricted_people_data", "Customer records are restricted.");
  setAnswer(value, "permissions", "payment_boundary", "A human confirms every binding payment action.");
  setAnswer(value, "claims", "claim_validity", "Check current evidence before publishing.", "operating");
  setAnswer(value, "emp_sales", "s_followup", {
    enabled: true,
    intervals_minutes: [1440, 4320],
    max_attempts: 2,
    stop_lead_stages: ["OPTED_OUT", "HUMAN_TAKEOVER"],
    reset_attempts_on_customer_message: true,
  }, "operating");
  setAnswer(value, "emp_sales", "s_handoff", "Stop AI replies after human takeover.");
  value.modules[0]!.title = `  ${value.modules[0]!.title}  `;
  value.integrity.digest = digestPortableCompanyBrainPackage(value);
  return value;
}

async function activate(
  ctx: Awaited<ReturnType<typeof context>>,
  value = packageFor(),
) {
  const draft = await ctx.imports.stage(value);
  const target = await ctx.reviews.openReview(draft.companyBrainVersionId, "owner-session");
  await ctx.reviews.recordDecision({
    reviewTargetId: target.id,
    expectedDraftDigest: target.draftDigest,
    decision: "APPROVED",
  }, "owner-session");
  await ctx.activations.activate({
    reviewTargetId: target.id,
    companyId: target.companyId,
    packageId: target.packageId,
    packageDigest: target.packageDigest,
    companyBrainVersionId: target.companyBrainVersionId,
    draftDigest: target.draftDigest,
    findingsDigest: target.findingsDigest,
  }, "owner-session");
  return { draft, target };
}

async function projectionRejects(
  promise: Promise<unknown>,
  code: PortableCompanyBrainRoleProjectionError["code"],
) {
  await assert.rejects(promise, (error: unknown) =>
    error instanceof PortableCompanyBrainRoleProjectionError && error.code === code);
}

test("exact ACTIVE Brain produces four deterministic projections bound to exact version and digest", async () => {
  const ctx = await context();
  try {
    const { draft, target } = await activate(ctx);
    const first = await ctx.projections.project(draft.companyBrainId);
    const second = await ctx.projections.project(draft.companyBrainId);
    assert.deepEqual(second, first);
    assert.deepEqual(Object.keys(first).sort(), ["ads", "brand", "marketing", "sales"]);
    for (const role of Object.values(first)) {
      assert.equal(role.binding.activeBrainVersionId, draft.companyBrainVersionId);
      assert.equal(role.binding.activeBrainDigest, target.draftDigest);
      assert.equal(role.binding.packageDigest, draft.packageDigest);
      assert.match(role.projectionDigest, /^[0-9a-f]{64}$/);
      assert.equal(role.authorityEvidence.studentRuntimeStatus, "NOT_EVALUATED");
      assert.equal(role.authorityEvidence.externalConnectionStatus, "NOT_EVALUATED");
      assert.equal(role.authorityEvidence.enabledEmployeePackageIntent, true);
      assert.equal(role.authorityEvidence.producerReadinessEvidence, "READY");
    }
  } finally { await ctx.database.close(); }
});

test("no ACTIVE Brain and DRAFT-only Brain both fail closed", async () => {
  const ctx = await context();
  try {
    await projectionRejects(ctx.projections.project(syntheticFixture.companyId), "WAITING_FOR_ACTIVE_BRAIN");
    const draft = await ctx.imports.stage(packageFor());
    await projectionRejects(ctx.projections.project(draft.companyBrainId), "WAITING_FOR_ACTIVE_BRAIN");
  } finally { await ctx.database.close(); }
});

test("ARCHIVED Brain is never used as current truth and an archive-only company fails closed", async () => {
  const ctx = await context();
  try {
    const first = await activate(ctx);
    const next = packageFor("2", randomUUID());
    setAnswer(next, "foundation", "business_name", "Current Generic Studio");
    next.integrity.digest = digestPortableCompanyBrainPackage(next);
    const second = await activate(ctx, next);
    const projection = await ctx.projections.project(first.draft.companyBrainId);
    assert.equal(projection.marketing.binding.activeBrainVersionId, second.draft.companyBrainVersionId);
    assert.equal(projection.marketing.knowledge.find((item) => item.source.sourceRef === "foundation.business_name")?.value, "Current Generic Studio");
    await ctx.database.query("UPDATE company_brain_versions SET status='ARCHIVED',archived_at=$2 WHERE id=$1", [second.draft.companyBrainVersionId, NOW]);
    await projectionRejects(ctx.projections.project(first.draft.companyBrainId), "WAITING_FOR_ACTIVE_BRAIN");
  } finally { await ctx.database.close(); }
});

test("Frozen role allowlists isolate Marketing, Brand, Ads and Sales knowledge", async () => {
  const ctx = await context();
  try {
    const active = await activate(ctx);
    const projections = await ctx.projections.project(active.draft.companyBrainId);
    const refs = (role: keyof typeof projections) => new Set(projections[role].knowledge.map((item) => item.source.sourceRef));
    assert.ok(refs("marketing").has("emp_marketing.m_primary_kpi"));
    assert.ok(!refs("marketing").has("emp_brand.b_persona"));
    assert.ok(refs("brand").has("emp_brand.b_persona"));
    assert.ok(!refs("brand").has("emp_ads.a_conversion_event"));
    assert.ok(refs("ads").has("emp_ads.a_conversion_event"));
    assert.ok(!refs("ads").has("emp_sales.s_qualification"));
    assert.ok(refs("sales").has("emp_sales.s_qualification"));
    assert.ok(!refs("sales").has("marketing.marketing_goal"));
  } finally { await ctx.database.close(); }
});

test("restricted raw knowledge is omitted while security policy survives as a source-bound boundary", async () => {
  const ctx = await context();
  try {
    const active = await activate(ctx);
    const projections = await ctx.projections.project(active.draft.companyBrainId);
    for (const projection of Object.values(projections)) {
      const policy = projection.restrictedBoundaries.find((entry) => entry.source.sourceRef === "permissions.private_info");
      assert.ok(policy);
      assert.equal(policy.valueOmitted, true);
      assert.equal(policy.boundaryRule, "DATA_CLASSIFICATION_BOUNDARY");
      assert.ok(!("structuredValue" in policy.source));
    }
    const adsBoundary = projections.ads.restrictedBoundaries.find((entry) => entry.source.sourceRef === "ads.ad_accounts");
    assert.equal(adsBoundary?.boundaryRule, "EXTERNAL_CONFIGURATION_BOUNDARY");
    const serialized = JSON.stringify(projections);
    assert.ok(!serialized.includes("Generic account reference only"));
    assert.ok(!serialized.includes("API keys and customer personal data must never be exposed"));
  } finally { await ctx.database.close(); }
});

test("actual secret in ACTIVE provenance fails projection closed", async () => {
  const ctx = await context();
  try {
    const active = await activate(ctx);
    const row = (await ctx.database.query<{ source: MutablePackage }>(
      "SELECT source_snapshot AS source FROM portable_company_brain_imports WHERE company_brain_version_id=$1",
      [active.draft.companyBrainVersionId],
    )).rows[0]!;
    setAnswer(row.source, "brand", "preferred_words", ["sk", "proj", "abcdefghijklmnopqrstuvwx"].join("-"));
    await ctx.database.exec("ALTER TABLE portable_company_brain_imports DISABLE TRIGGER portable_company_brain_imports_immutable");
    await ctx.database.query("UPDATE portable_company_brain_imports SET source_snapshot=$2::jsonb WHERE company_brain_version_id=$1", [active.draft.companyBrainVersionId, JSON.stringify(row.source)]);
    await ctx.database.exec("ALTER TABLE portable_company_brain_imports ENABLE TRIGGER portable_company_brain_imports_immutable");
    await projectionRejects(ctx.projections.project(active.draft.companyBrainId), "SOURCE_SECURITY_VIOLATION");
  } finally { await ctx.database.close(); }
});

// Owner decision 2026-11-07 (v2.3.3): a filled "operating" field is CONFIRMED once its version passed Human review
// and activation (it was FRESHNESS_REVIEW). ASK_HUMAN and UNMAPPED stay explicit.
test("ASK_HUMAN and unmapped states remain explicit; a filled operating field is CONFIRMED", async () => {
  const ctx = await context();
  try {
    const active = await activate(ctx);
    const projections = await ctx.projections.project(active.draft.companyBrainId);
    const state = (role: keyof typeof projections, reference: string) =>
      projections[role].knowledge.find((item) => item.source.sourceRef === reference)?.state;
    assert.equal(state("marketing", "pricing.promotion"), "ASK_HUMAN");
    assert.equal(state("marketing", "marketing.marketing_goal"), "CONFIRMED");
    assert.equal(state("brand", "brand.brand_values"), "UNMAPPED");
    assert.equal(projections.sales.salesFacts?.find((fact) => fact.factType === "PROMOTION")?.state, "ASK_HUMAN");
    assert.equal(projections.sales.salesFacts?.find((fact) => fact.factType === "AVAILABILITY")?.state, "ASK_HUMAN");
    assert.equal(projections.sales.salesFacts?.find((fact) => fact.factType === "FOLLOW_UP_POLICY")?.state, "CONFIRMED");
  } finally { await ctx.database.close(); }
});

test("SOURCE_CONFLICT is projected for Human Review and never silently resolved", async () => {
  const ctx = await context();
  try {
    const value = packageFor();
    setAnswer(value, "permissions", "ask_human", "A different canonical answer that requires review.");
    value.integrity.digest = digestPortableCompanyBrainPackage(value);
    const active = await activate(ctx, value);
    const projections = await ctx.projections.project(active.draft.companyBrainId);
    for (const projection of Object.values(projections)) {
      assert.equal(projection.knowledge.find((item) => item.source.sourceRef === "permissions.ask_human")?.state, "SOURCE_CONFLICT");
      assert.ok(projection.findings.some((finding) => finding.code === "SOURCE_CONFLICT"));
    }
  } finally { await ctx.database.close(); }
});

test("every projected item and transformed/derived fact retains complete ACTIVE source references", async () => {
  const ctx = await context();
  try {
    const active = await activate(ctx);
    const projections = await ctx.projections.project(active.draft.companyBrainId);
    for (const projection of Object.values(projections)) {
      for (const item of projection.knowledge) {
        assert.equal(item.source.packageId, active.draft.packageId);
        assert.equal(item.source.packageDigest, active.draft.packageDigest);
        assert.equal(item.source.activeBrainVersionId, active.draft.companyBrainVersionId);
        assert.equal(item.source.sourceRef, `${item.source.moduleId}.${item.source.questionId}`);
      }
    }
    for (const fact of projections.sales.salesFacts ?? []) {
      assert.ok(fact.sourceReferences.length > 0);
      for (const reference of fact.sourceReferences) {
        assert.equal(reference.activeBrainVersionId, active.draft.companyBrainVersionId);
        assert.equal(reference.packageDigest, active.draft.packageDigest);
      }
    }
  } finally { await ctx.database.close(); }
});

test("Sales projection covers every Frozen fact and correctly produces all four readiness facts", async () => {
  const ctx = await context();
  try {
    const active = await activate(ctx);
    const sales = (await ctx.projections.project(active.draft.companyBrainId)).sales;
    assert.equal(sales.salesFacts?.length, 18);
    assert.deepEqual(sales.salesConfigurationGaps, []);
    const facts = new Map(sales.salesFacts?.map((fact) => [fact.factType, fact]));
    assert.equal(facts.get("CONVERSION_ACTION")?.value.action_id, "emp_ads.a_conversion_event");
    assert.deepEqual(facts.get("SALES_PROCESS")?.value.steps, ["Discover", "Qualify", "Recommend", "Confirm"]);
    assert.deepEqual(facts.get("QUALIFICATION_CRITERIA")?.value.criteria,
      ["Need", "Timing", "Clear need", "Suitable delivery window", "No applicable need"]);
    assert.deepEqual(facts.get("FOLLOW_UP_POLICY")?.value, {
      enabled: true,
      intervals_minutes: [1440, 4320],
      max_attempts: 2,
      stop_lead_stages: ["OPTED_OUT", "HUMAN_TAKEOVER"],
      reset_attempts_on_customer_message: true,
    });
    for (const factType of ["CONVERSION_ACTION", "SALES_PROCESS", "QUALIFICATION_CRITERIA", "FOLLOW_UP_POLICY"]) {
      assert.equal(facts.get(factType)?.requiredForReadiness, true);
      assert.notEqual(facts.get(factType)?.state, "CONFIGURATION_GAP");
    }
  } finally { await ctx.database.close(); }
});

test("Qualification criteria normalization is flat, trimmed, stable, deduplicated, and source-bound", async (t) => {
  const validCases: Array<{ name: string; answers: Array<[string, string, PortableJsonValue]>; expected: string[] }> = [
    { name: "scalar", answers: [["sales", "qualified_lead", "  Clear need  "]], expected: ["Clear need"] },
    { name: "array", answers: [["emp_sales", "s_qualification", [" Timing ", "", "Budget"]]], expected: ["Timing", "Budget"] },
    { name: "nested string leaves", answers: [["emp_sales", "s_qualification", [["Need"], ["Timing"]]]], expected: ["Need", "Timing"] },
    { name: "mixed sources and stable deduplication", answers: [
      ["sales", "qualified_lead", "Need"],
      ["sales", "unqualified_lead", ["Timing", " Need "]],
      ["emp_sales", "s_qualification", ["Timing", "Budget"]],
    ], expected: ["Need", "Timing", "Budget"] },
  ];
  for (const fixture of validCases) {
    await t.test(fixture.name, async () => {
      const ctx = await context();
      try {
        const value = packageFor();
        clearQualificationSources(value);
        for (const [moduleId, questionId, answer] of fixture.answers) setAnswer(value, moduleId, questionId, answer);
        value.integrity.digest = digestPortableCompanyBrainPackage(value);
        const active = await activate(ctx, value);
        const fact = (await ctx.projections.project(active.draft.companyBrainId)).sales.salesFacts
          ?.find((candidate) => candidate.factType === "QUALIFICATION_CRITERIA");
        assert.equal(fact?.state, "CONFIRMED");
        assert.deepEqual(fact?.value.criteria, fixture.expected);
        assert.deepEqual(fact?.sourceReferences.map((source) => source.sourceRef),
          fixture.answers.map(([moduleId, questionId]) => `${moduleId}.${questionId}`));
      } finally { await ctx.database.close(); }
    });
  }
});

test("Qualification criteria unsupported or empty leaves fail closed without coercion", async (t) => {
  const invalidCases: Array<{ name: string; value: PortableJsonValue }> = [
    { name: "object", value: { criterion: "Need" } },
    { name: "number", value: 42 },
    { name: "boolean", value: true },
    { name: "empty final criteria", value: [" ", ""] },
  ];
  for (const fixture of invalidCases) {
    await t.test(fixture.name, async () => {
      const ctx = await context();
      try {
        const value = packageFor();
        clearQualificationSources(value);
        setAnswer(value, "emp_sales", "s_qualification", fixture.value);
        value.integrity.digest = digestPortableCompanyBrainPackage(value);
        const active = await activate(ctx, value);
        const sales = (await ctx.projections.project(active.draft.companyBrainId)).sales;
        const fact = sales.salesFacts?.find((candidate) => candidate.factType === "QUALIFICATION_CRITERIA");
        assert.equal(fact?.state, "CONFIGURATION_GAP");
        assert.ok(sales.salesConfigurationGaps?.includes("QUALIFICATION_CRITERIA"));
        assert.notEqual(typeof fact?.value.criteria, "string");
      } finally { await ctx.database.close(); }
    });
  }
});

test("projection is read-only and creates no ACTIVE Brain or Employee Runtime side effects", async () => {
  const ctx = await context();
  try {
    const active = await activate(ctx);
    const before = await sideEffects(ctx.database);
    await ctx.projections.project(active.draft.companyBrainId);
    await ctx.projections.project(active.draft.companyBrainId);
    assert.deepEqual(await sideEffects(ctx.database), before);
  } finally { await ctx.database.close(); }
});

async function sideEffects(database: PGliteDatabase) {
  return (await database.query<{
    versions: number;
    active: number;
    runs: number;
    traces: number;
    tasks: number;
    handoffs: number;
  }>(
    `SELECT (SELECT count(*)::int FROM company_brain_versions) AS versions,
            (SELECT count(*)::int FROM company_brain_versions WHERE status='ACTIVE') AS active,
            (SELECT count(*)::int FROM agent_runs) AS runs,
            (SELECT count(*)::int FROM agent_run_context_traces) AS traces,
            (SELECT count(*)::int FROM tasks) AS tasks,
            (SELECT count(*)::int FROM handoffs) AS handoffs`,
  )).rows[0];
}
