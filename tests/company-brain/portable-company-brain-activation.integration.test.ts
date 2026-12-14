import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  PortableCompanyBrainActivationError,
  PortableCompanyBrainActivationService,
  type AuthorizedPortableCompanyBrainActivationInput,
} from "../../core/company-brain/activation/portable-company-brain-activation.service.js";
import { PortableCompanyBrainImportService } from "../../core/company-brain/import/portable-company-brain-import.service.js";
import {
  PortableCompanyBrainReviewService,
} from "../../core/company-brain/review/portable-company-brain-review.service.js";
import type {
  AuthorizedCompanyBrainReviewer,
  CompanyBrainReviewerAuthorizationPort,
} from "../../core/company-brain/review/portable-company-brain-reviewer-authorization.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import { applyDevelopmentMigrations } from "../../database/dev/migration-runner.js";
import { digestPortableCompanyBrainPackage } from "../../schemas/company-brain/portable/v1/canonical-json.js";
import type { PortableCompanyBrainPackageV1 } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { createSyntheticCompanyBrainFixture } from "../fixtures/portable-company-brain/v1/synthetic-company-brain-package.js";

const syntheticFixture = createSyntheticCompanyBrainFixture();

const NOW = "2026-10-01T10:00:00.000Z";
type MutablePackage = PortableCompanyBrainPackageV1 & Record<string, unknown>;

class TestOwnerAuthorization implements CompanyBrainReviewerAuthorizationPort {
  constructor(readonly workspaceId: string) {}
  async authorize(credential: unknown): Promise<AuthorizedCompanyBrainReviewer | null> {
    if (credential === "owner-session") {
      return { workspaceId: this.workspaceId, reviewerId: "student-owner", authority: "WORKSPACE_OWNER" };
    }
    if (credential === "alternate-owner-session") {
      return { workspaceId: this.workspaceId, reviewerId: "alternate-owner", authority: "WORKSPACE_OWNER" };
    }
    if (credential === "wrong-workspace-session") {
      return { workspaceId: randomUUID(), reviewerId: "student-owner", authority: "WORKSPACE_OWNER" };
    }
    return null;
  }
}

async function fixture() {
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
  };
}

function addAnswer(value: MutablePackage, moduleId: string, questionId: string, answer: string) {
  const module = value.modules.find((entry) => entry.moduleId === moduleId);
  assert.ok(module);
  module.answers.push({ questionId, question: `Synthetic activation prompt for ${moduleId}.${questionId}`,
    tier: "core", required: true, knowledgeType: "long_term", originalLanguage: "en",
    originalAnswer: answer, structuredAnswer: answer, verification: "HUMAN_ANSWER" });
}

function packageFor(revision = "1", packageId = syntheticFixture.packageId): MutablePackage {
  const value = structuredClone(syntheticFixture) as MutablePackage;
  value.brainRevision = revision;
  value.packageId = packageId;
  addAnswer(value, "foundation", "business_intro", "A generic learning studio for small teams.");
  addAnswer(value, "foundation", "industry", "Professional education");
  value.integrity.digest = digestPortableCompanyBrainPackage(value);
  return value;
}

function activationInput(target: Awaited<ReturnType<PortableCompanyBrainReviewService["openReview"]>>): AuthorizedPortableCompanyBrainActivationInput {
  return { reviewTargetId: target.id, companyId: target.companyId, packageId: target.packageId,
    packageDigest: target.packageDigest, companyBrainVersionId: target.companyBrainVersionId,
    draftDigest: target.draftDigest, findingsDigest: target.findingsDigest };
}

async function approved(
  context: Awaited<ReturnType<typeof fixture>>,
  value = packageFor(),
) {
  const draft = await context.imports.stage(value);
  const target = await context.reviews.openReview(draft.companyBrainVersionId, "owner-session");
  const decision = await context.reviews.recordDecision({
    reviewTargetId: target.id, expectedDraftDigest: target.draftDigest, decision: "APPROVED",
  }, "owner-session");
  return { draft, target, decision, input: activationInput(target) };
}

async function rejectsWith(promise: Promise<unknown>, code: PortableCompanyBrainActivationError["code"]) {
  await assert.rejects(promise, (error: unknown) =>
    error instanceof PortableCompanyBrainActivationError && error.code === code);
}

test("first approved exact DRAFT becomes the only ACTIVE Brain with complete audit evidence", async () => {
  const context = await fixture();
  try {
    const binding = await approved(context);
    const result = await context.activations.activate(binding.input, "owner-session");
    assert.equal(result.outcome, "ACTIVATED");
    assert.equal(result.activation.companyId, binding.input.companyId);
    assert.equal(result.activation.packageId, binding.input.packageId);
    assert.equal(result.activation.packageDigest, binding.input.packageDigest);
    assert.equal(result.activation.brainVersionId, binding.input.companyBrainVersionId);
    assert.equal(result.activation.brainDigest, binding.input.draftDigest);
    assert.equal(result.activation.findingsDigest, binding.input.findingsDigest);
    assert.equal(result.activation.reviewTargetId, binding.target.id);
    assert.equal(result.activation.reviewDecisionId, binding.decision.id);
    assert.equal(result.activation.reviewer, "student-owner");
    assert.equal(result.activation.reviewedAt, binding.decision.reviewedAt);
    assert.equal(result.activation.activatedBy, "student-owner");
    assert.equal(result.activation.activatedAt, NOW);
    assert.equal(result.activation.previousActiveVersionId, null);
    assert.equal(result.activation.resultingActiveVersionId, binding.draft.companyBrainVersionId);
    const versions = await context.database.query<{ id: string; status: string }>(
      "SELECT id,status FROM company_brain_versions ORDER BY version_number",
    );
    assert.deepEqual(versions.rows, [{ id: binding.draft.companyBrainVersionId, status: "ACTIVE" }]);
  } finally { await context.database.close(); }
});

test("replacement activation atomically archives old ACTIVE and activates the approved DRAFT", async () => {
  const context = await fixture();
  try {
    const first = await approved(context);
    await context.activations.activate(first.input, "owner-session");
    const firstContent = (await context.database.query<{ content: unknown }>(
      "SELECT content FROM company_brain_versions WHERE id=$1",
      [first.draft.companyBrainVersionId],
    )).rows[0]!.content;
    const nextPackage = packageFor("2", randomUUID());
    nextPackage.modules[1]!.answers[0]!.structuredAnswer = ["Growing teams"];
    nextPackage.integrity.digest = digestPortableCompanyBrainPackage(nextPackage);
    const second = await approved(context, nextPackage);
    const result = await context.activations.activate(second.input, "owner-session");
    assert.equal(result.activation.previousActiveVersionId, first.draft.companyBrainVersionId);
    const versions = await context.database.query<{ id: string; status: string; content: unknown }>(
      "SELECT id,status,content FROM company_brain_versions ORDER BY version_number",
    );
    assert.deepEqual(versions.rows.map(({ id, status }) => ({ id, status })), [
      { id: first.draft.companyBrainVersionId, status: "ARCHIVED" },
      { id: second.draft.companyBrainVersionId, status: "ACTIVE" },
    ]);
    assert.deepEqual(versions.rows[0]?.content, firstContent);
    assert.equal((await context.database.query<{ count: number }>("SELECT count(*)::int AS count FROM company_brain_versions WHERE status='ACTIVE'")).rows[0]?.count, 1);
  } finally { await context.database.close(); }
});

test("archive plus activation plus audit roll back together when target activation fails", async () => {
  const context = await fixture();
  try {
    const first = await approved(context);
    await context.activations.activate(first.input, "owner-session");
    const second = await approved(context, packageFor("2", randomUUID()));
    await context.database.exec(`CREATE FUNCTION fail_test_activation() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN IF OLD.status='DRAFT' AND NEW.status='ACTIVE' THEN RAISE EXCEPTION 'synthetic activation failure'; END IF; RETURN NEW; END; $$;
      CREATE TRIGGER fail_test_activation BEFORE UPDATE ON company_brain_versions
      FOR EACH ROW EXECUTE FUNCTION fail_test_activation();`);
    await assert.rejects(context.activations.activate(second.input, "owner-session"));
    await context.database.exec("DROP TRIGGER fail_test_activation ON company_brain_versions; DROP FUNCTION fail_test_activation();");
    const versions = await context.database.query<{ id: string; status: string }>(
      "SELECT id,status FROM company_brain_versions ORDER BY version_number",
    );
    assert.deepEqual(versions.rows.map(({ id, status }) => ({ id, status })), [
      { id: first.draft.companyBrainVersionId, status: "ACTIVE" },
      { id: second.draft.companyBrainVersionId, status: "DRAFT" },
    ]);
    assert.equal((await context.database.query<{ count: number }>("SELECT count(*)::int AS count FROM portable_company_brain_activations")).rows[0]?.count, 1);
  } finally { await context.database.close(); }
});

test("no Review, no Decision and REJECTED decision all fail closed", async () => {
  const context = await fixture();
  try {
    const draft = await context.imports.stage(packageFor());
    await rejectsWith(context.activations.activate({ reviewTargetId: randomUUID(), companyId: draft.companyBrainId,
      packageId: draft.packageId, packageDigest: draft.packageDigest, companyBrainVersionId: draft.companyBrainVersionId,
      draftDigest: "0".repeat(64), findingsDigest: "0".repeat(64) }, "owner-session"), "NO_REVIEW");
    const target = await context.reviews.openReview(draft.companyBrainVersionId, "owner-session");
    await rejectsWith(context.activations.activate(activationInput(target), "owner-session"), "NO_DECISION");
    await context.reviews.recordDecision({ reviewTargetId: target.id, expectedDraftDigest: target.draftDigest, decision: "REJECTED" }, "owner-session");
    await rejectsWith(context.activations.activate(activationInput(target), "owner-session"), "REVIEW_NOT_APPROVED");
    assert.equal((await context.database.query<{ status: string }>("SELECT status FROM company_brain_versions WHERE id=$1", [draft.companyBrainVersionId])).rows[0]?.status, "DRAFT");
  } finally { await context.database.close(); }
});

test("every caller binding mismatch is rejected without activation", async () => {
  const context = await fixture();
  try {
    const binding = await approved(context);
    const mutations: Array<Partial<AuthorizedPortableCompanyBrainActivationInput>> = [
      { companyId: randomUUID() }, { packageId: randomUUID() }, { packageDigest: "0".repeat(64) },
      { companyBrainVersionId: randomUUID() }, { draftDigest: "0".repeat(64) }, { findingsDigest: "0".repeat(64) },
    ];
    for (const mutation of mutations) {
      await rejectsWith(context.activations.activate({ ...binding.input, ...mutation }, "owner-session"), "ACTIVATION_BINDING_MISMATCH");
    }
    assert.equal((await context.database.query<{ status: string }>("SELECT status FROM company_brain_versions WHERE id=$1", [binding.draft.companyBrainVersionId])).rows[0]?.status, "DRAFT");
  } finally { await context.database.close(); }
});

test("changed DRAFT or findings after approval are stale and cannot activate", async () => {
  const contentContext = await fixture();
  try {
    const binding = await approved(contentContext);
    await contentContext.database.exec("ALTER TABLE company_brain_versions DISABLE TRIGGER company_brain_versions_immutable_snapshot");
    await contentContext.database.query(
      "UPDATE company_brain_versions SET content=jsonb_set(content,'{identity,name}',to_jsonb($2::text)) WHERE id=$1",
      [binding.draft.companyBrainVersionId, "Changed after approval"],
    );
    await contentContext.database.exec("ALTER TABLE company_brain_versions ENABLE TRIGGER company_brain_versions_immutable_snapshot");
    await rejectsWith(contentContext.activations.activate(binding.input, "owner-session"), "STALE_DRAFT");
  } finally { await contentContext.database.close(); }

  const findingsContext = await fixture();
  try {
    const binding = await approved(findingsContext);
    await findingsContext.database.exec("ALTER TABLE portable_company_brain_imports DISABLE TRIGGER portable_company_brain_imports_immutable");
    await findingsContext.database.query(
      "UPDATE portable_company_brain_imports SET findings=findings || $2::jsonb WHERE company_brain_version_id=$1",
      [binding.draft.companyBrainVersionId, JSON.stringify([{ code: "ASK_HUMAN", sourceRefs: ["synthetic.changed"], requiresHumanReview: true, detail: "Changed" }])],
    );
    await findingsContext.database.exec("ALTER TABLE portable_company_brain_imports ENABLE TRIGGER portable_company_brain_imports_immutable");
    await rejectsWith(findingsContext.activations.activate(binding.input, "owner-session"), "STALE_DRAFT");
  } finally { await findingsContext.database.close(); }
});

test("unauthorized, wrong-workspace and different-owner contexts cannot activate", async () => {
  const context = await fixture();
  try {
    const binding = await approved(context);
    await rejectsWith(context.activations.activate(binding.input, "unknown-session"), "UNAUTHORIZED_ACTIVATOR");
    await rejectsWith(context.activations.activate(binding.input, "wrong-workspace-session"), "UNAUTHORIZED_ACTIVATOR");
    await rejectsWith(context.activations.activate(binding.input, "alternate-owner-session"), "UNAUTHORIZED_ACTIVATOR");
  } finally { await context.database.close(); }
});

test("Producer confirmation cannot bypass Student Review or the legacy activation method", async () => {
  const context = await fixture();
  try {
    const draft = await context.imports.stage(packageFor());
    const runtime = new CompanyBrainRuntimeService(context.database, { now: () => NOW });
    await assert.rejects(runtime.activate(draft.companyBrainId, draft.versionNumber), /authorized activation transaction/);
    assert.equal((await context.database.query<{ status: string }>("SELECT status FROM company_brain_versions WHERE id=$1", [draft.companyBrainVersionId])).rows[0]?.status, "DRAFT");
    assert.equal((await context.database.query<{ count: number }>("SELECT count(*)::int AS count FROM portable_company_brain_activations")).rows[0]?.count, 0);
  } finally { await context.database.close(); }
});

test("tampered package provenance fails closed", async () => {
  const context = await fixture();
  try {
    const binding = await approved(context);
    await context.database.exec("ALTER TABLE portable_company_brain_imports DISABLE TRIGGER portable_company_brain_imports_immutable");
    await context.database.query(
      "UPDATE portable_company_brain_imports SET source_snapshot=jsonb_set(source_snapshot,'{packageId}',to_jsonb($2::text)) WHERE company_brain_version_id=$1",
      [binding.draft.companyBrainVersionId, randomUUID()],
    );
    await context.database.exec("ALTER TABLE portable_company_brain_imports ENABLE TRIGGER portable_company_brain_imports_immutable");
    await rejectsWith(context.activations.activate(binding.input, "owner-session"), "PACKAGE_PROVENANCE_MISMATCH");
  } finally { await context.database.close(); }
});

test("successful activation replay is idempotent and does not rewrite history", async () => {
  const context = await fixture();
  try {
    const binding = await approved(context);
    const beforeImport = await context.database.query<{ source: unknown }>(
      "SELECT source_snapshot AS source FROM portable_company_brain_imports WHERE package_id=$1", [binding.input.packageId],
    );
    const first = await context.activations.activate(binding.input, "owner-session");
    const replay = await context.activations.activate(binding.input, "owner-session");
    assert.equal(first.outcome, "ACTIVATED");
    assert.equal(replay.outcome, "ALREADY_ACTIVE");
    assert.deepEqual(replay.activation, first.activation);
    assert.equal((await context.database.query<{ count: number }>("SELECT count(*)::int AS count FROM portable_company_brain_activations")).rows[0]?.count, 1);
    assert.equal((await context.database.query<{ count: number }>("SELECT count(*)::int AS count FROM company_brain_versions WHERE status='ACTIVE'")).rows[0]?.count, 1);
    assert.deepEqual(await context.database.query<{ source: unknown }>(
      "SELECT source_snapshot AS source FROM portable_company_brain_imports WHERE package_id=$1", [binding.input.packageId],
    ), beforeImport);
    await assert.rejects(context.database.query(
      "UPDATE portable_company_brain_activations SET activated_by='replacement' WHERE id=$1", [first.activation.id],
    ));
  } finally { await context.database.close(); }
});

test("activation creates no Role Projection or Employee Runtime side effects", async () => {
  const context = await fixture();
  try {
    const binding = await approved(context);
    const before = await sideEffects(context.database);
    await context.activations.activate(binding.input, "owner-session");
    assert.deepEqual(await sideEffects(context.database), before);
  } finally { await context.database.close(); }
});

async function sideEffects(database: PGliteDatabase) {
  return (await database.query<{ runs: number; traces: number; tasks: number; handoffs: number }>(
    `SELECT (SELECT count(*)::int FROM agent_runs) AS runs,
            (SELECT count(*)::int FROM agent_run_context_traces) AS traces,
            (SELECT count(*)::int FROM tasks) AS tasks,
            (SELECT count(*)::int FROM handoffs) AS handoffs`,
  )).rows[0];
}
