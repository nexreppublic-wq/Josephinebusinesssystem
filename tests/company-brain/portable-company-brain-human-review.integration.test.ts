import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import test from "node:test";

import { PreviewOwnerCompanyBrainReviewerAuthorization } from "../../apps/dashboard/portable-company-brain-reviewer-authorization.js";
import type { PreviewOwnerAuth } from "../../apps/dashboard/preview-owner-auth.js";
import { PortableCompanyBrainImportService } from "../../core/company-brain/import/portable-company-brain-import.service.js";
import {
  PortableCompanyBrainReviewError,
  PortableCompanyBrainReviewService,
} from "../../core/company-brain/review/portable-company-brain-review.service.js";
import type {
  AuthorizedCompanyBrainReviewer,
  CompanyBrainReviewerAuthorizationPort,
} from "../../core/company-brain/review/portable-company-brain-reviewer-authorization.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import { SqlCompanyBrainService } from "../../core/company-brain/services/sql-company-brain.service.js";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import { applyDevelopmentMigrations } from "../../database/dev/migration-runner.js";
import { digestPortableCompanyBrainPackage } from "../../schemas/company-brain/portable/v1/canonical-json.js";
import type { PortableCompanyBrainPackageV1 } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { createSyntheticCompanyBrainFixture } from "../fixtures/portable-company-brain/v1/synthetic-company-brain-package.js";

const syntheticFixture = createSyntheticCompanyBrainFixture();

const NOW = "2026-10-01T09:00:00.000Z";
type MutablePackage = PortableCompanyBrainPackageV1 & Record<string, unknown>;

class TestReviewerAuthorization implements CompanyBrainReviewerAuthorizationPort {
  constructor(readonly workspaceId: string) {}
  async authorize(credential: unknown): Promise<AuthorizedCompanyBrainReviewer | null> {
    if (credential === "owner-session") {
      return { workspaceId: this.workspaceId, reviewerId: "student-owner", authority: "WORKSPACE_OWNER" };
    }
    if (credential === "wrong-workspace-session") {
      return { workspaceId: randomUUID(), reviewerId: "other-owner", authority: "WORKSPACE_OWNER" };
    }
    return null;
  }
}

async function fixture() {
  const database = await PGliteDatabase.memory();
  await applyDevelopmentMigrations(database);
  const workspace = await database.query<{ id: string }>(
    "SELECT id FROM meta_workspaces WHERE deployment_default=true",
  );
  const workspaceId = workspace.rows[0]!.id;
  const authorization = new TestReviewerAuthorization(workspaceId);
  const imports = new PortableCompanyBrainImportService(database, { now: () => NOW });
  const reviews = new PortableCompanyBrainReviewService(database, authorization, { now: () => NOW });
  return { database, workspaceId, imports, reviews };
}

function addAnswer(
  value: MutablePackage,
  moduleId: string,
  questionId: string,
  answer: PortableCompanyBrainPackageV1["modules"][number]["answers"][number]["structuredAnswer"],
  knowledgeType: "long_term" | "operating" = "long_term",
) {
  const module = value.modules.find((entry) => entry.moduleId === moduleId);
  assert.ok(module);
  module.answers.push({
    questionId,
    question: `Synthetic review prompt for ${moduleId}.${questionId}`,
    tier: "core",
    required: true,
    knowledgeType,
    originalLanguage: "en",
    originalAnswer: answer,
    structuredAnswer: answer,
    verification: "HUMAN_ANSWER",
  });
}

function reviewPackage(findings = false): MutablePackage {
  const value = structuredClone(syntheticFixture) as MutablePackage;
  addAnswer(value, "foundation", "business_intro", "A generic learning studio for small teams.");
  addAnswer(value, "foundation", "industry", "Professional education");
  if (findings) {
    addAnswer(value, "foundation", "legal_name", "Generic Learning Studio Limited");
    addAnswer(value, "permissions", "private_info", "Credentials and customer personal data are restricted.");
    addAnswer(value, "pricing", "promotion", "Seasonal classroom offer", "operating");
    addAnswer(value, "permissions", "ask_human", "Ask only when the delivery policy is unknown.");
  }
  value.integrity.digest = digestPortableCompanyBrainPackage(value);
  return value;
}

async function staged(context: Awaited<ReturnType<typeof fixture>>, findings = false) {
  return context.imports.stage(reviewPackage(findings));
}

async function rejectsWith(promise: Promise<unknown>, code: PortableCompanyBrainReviewError["code"]) {
  await assert.rejects(promise, (error: unknown) =>
    error instanceof PortableCompanyBrainReviewError && error.code === code);
}

test("valid DRAFT opens an exact review target with package, version, digest and findings bindings", async () => {
  const context = await fixture();
  try {
    const draft = await staged(context, true);
    const target = await context.reviews.openReview(draft.companyBrainVersionId, "owner-session");
    assert.equal(target.companyId, draft.companyBrainId);
    assert.equal(target.packageId, draft.packageId);
    assert.equal(target.packageDigest, draft.packageDigest);
    assert.equal(target.companyBrainVersionId, draft.companyBrainVersionId);
    assert.match(target.draftDigest, /^[0-9a-f]{64}$/);
    assert.equal(target.openedBy, "student-owner");
    assert.deepEqual(
      new Set(target.findingsSnapshot.map((finding) => finding.code)),
      new Set(["UNMAPPED_KNOWLEDGE", "RESTRICTED_KNOWLEDGE", "ASK_HUMAN", "FRESHNESS_REVIEW", "SOURCE_CONFLICT"]),
    );
  } finally { await context.database.close(); }
});

test("authorized Student workspace owner records the frozen APPROVED decision identity", async () => {
  const context = await fixture();
  try {
    const draft = await staged(context);
    const target = await context.reviews.openReview(draft.companyBrainVersionId, "owner-session");
    await rejectsWith(context.reviews.recordDecision({
      reviewTargetId: target.id,
      expectedDraftDigest: "0".repeat(64),
      decision: "APPROVED",
    }, "owner-session"), "REVIEW_BINDING_MISMATCH");
    const decision = await context.reviews.recordDecision({
      reviewTargetId: target.id,
      expectedDraftDigest: target.draftDigest,
      decision: "APPROVED",
    }, "owner-session");
    assert.equal(decision.reviewer, "student-owner");
    assert.notEqual(decision.reviewer, reviewPackage().verification.confirmedBy);
    assert.equal(decision.reviewedAt, NOW);
    assert.equal(decision.packageId, target.packageId);
    assert.equal(decision.packageDigest, target.packageDigest);
    assert.equal(decision.companyBrainVersionId, target.companyBrainVersionId);
    assert.equal(decision.draftDigest, target.draftDigest);
  } finally { await context.database.close(); }
});

test("unauthenticated and wrong-workspace reviewers are rejected", async () => {
  const context = await fixture();
  try {
    const draft = await staged(context);
    await rejectsWith(context.reviews.openReview(draft.companyBrainVersionId, "unknown-session"), "UNAUTHORIZED_REVIEWER");
    await rejectsWith(context.reviews.openReview(draft.companyBrainVersionId, "wrong-workspace-session"), "UNAUTHORIZED_REVIEWER");
    assert.equal((await context.database.query<{ count: number }>("SELECT count(*)::int AS count FROM portable_company_brain_review_targets")).rows[0]?.count, 0);
  } finally { await context.database.close(); }
});

test("Producer HUMAN_CONFIRMED evidence never auto-creates a Student review or decision", async () => {
  const context = await fixture();
  try {
    await staged(context);
    const counts = await context.database.query<{ targets: number; decisions: number }>(
      `SELECT (SELECT count(*)::int FROM portable_company_brain_review_targets) AS targets,
              (SELECT count(*)::int FROM portable_company_brain_review_decisions) AS decisions`,
    );
    assert.deepEqual(counts.rows, [{ targets: 0, decisions: 0 }]);
  } finally { await context.database.close(); }
});

test("APPROVED records evidence but does not activate the reviewed DRAFT", async () => {
  const context = await fixture();
  try {
    const draft = await staged(context);
    const target = await context.reviews.openReview(draft.companyBrainVersionId, "owner-session");
    await context.reviews.recordDecision({ reviewTargetId: target.id, expectedDraftDigest: target.draftDigest, decision: "APPROVED" }, "owner-session");
    const versions = await context.database.query<{ status: string; activatedAt: Date | null }>(
      `SELECT status, activated_at AS "activatedAt" FROM company_brain_versions WHERE id=$1`,
      [draft.companyBrainVersionId],
    );
    assert.deepEqual(versions.rows, [{ status: "DRAFT", activatedAt: null }]);
  } finally { await context.database.close(); }
});

test("REJECTED records evidence but cannot activate", async () => {
  const context = await fixture();
  try {
    const draft = await staged(context);
    const target = await context.reviews.openReview(draft.companyBrainVersionId, "owner-session");
    await rejectsWith(context.reviews.recordDecision({
      reviewTargetId: target.id,
      expectedDraftDigest: target.draftDigest,
      decision: "REQUEST_REVISION" as "APPROVED",
    }, "owner-session"), "INVALID_DECISION");
    const decision = await context.reviews.recordDecision({ reviewTargetId: target.id, expectedDraftDigest: target.draftDigest, decision: "REJECTED" }, "owner-session");
    assert.equal(decision.decision, "REJECTED");
    assert.equal((await context.database.query<{ count: number }>("SELECT count(*)::int AS count FROM company_brain_versions WHERE status='ACTIVE'")).rows[0]?.count, 0);
  } finally { await context.database.close(); }
});

test("changed DRAFT content after review target creation is stale and requires re-review", async () => {
  const context = await fixture();
  try {
    const draft = await staged(context);
    const target = await context.reviews.openReview(draft.companyBrainVersionId, "owner-session");
    await context.database.exec("ALTER TABLE company_brain_versions DISABLE TRIGGER company_brain_versions_immutable_snapshot");
    await context.database.query(
      "UPDATE company_brain_versions SET content=jsonb_set(content,'{identity,name}',to_jsonb($2::text)) WHERE id=$1",
      [draft.companyBrainVersionId, "Changed after review opened"],
    );
    await context.database.exec("ALTER TABLE company_brain_versions ENABLE TRIGGER company_brain_versions_immutable_snapshot");
    await rejectsWith(context.reviews.recordDecision({ reviewTargetId: target.id, expectedDraftDigest: target.draftDigest, decision: "APPROVED" }, "owner-session"), "STALE_DRAFT");
    assert.equal((await context.database.query<{ count: number }>("SELECT count(*)::int AS count FROM portable_company_brain_review_decisions")).rows[0]?.count, 0);
  } finally { await context.database.close(); }
});

test("review and decision preserve source package provenance and findings unchanged", async () => {
  const context = await fixture();
  try {
    const draft = await staged(context, true);
    const before = await context.database.query<{ source: unknown; findings: unknown }>(
      `SELECT source_snapshot AS source,findings FROM portable_company_brain_imports WHERE package_id=$1`,
      [draft.packageId],
    );
    const target = await context.reviews.openReview(draft.companyBrainVersionId, "owner-session");
    const decision = await context.reviews.recordDecision({ reviewTargetId: target.id, expectedDraftDigest: target.draftDigest, decision: "APPROVED" }, "owner-session");
    const after = await context.database.query<{ source: unknown; findings: unknown }>(
      `SELECT source_snapshot AS source,findings FROM portable_company_brain_imports WHERE package_id=$1`,
      [draft.packageId],
    );
    assert.deepEqual(after.rows, before.rows);
    assert.equal(decision.findingsDigest, target.findingsDigest);
    assert.deepEqual(target.findingsSnapshot, before.rows[0]?.findings);
  } finally { await context.database.close(); }
});

test("existing ACTIVE Brain remains unchanged after an APPROVED review decision", async () => {
  const context = await fixture();
  try {
    const value = reviewPackage();
    await new SqlCompanyBrainService(context.database).create(companyRoot(value.companyId));
    const runtime = new CompanyBrainRuntimeService(context.database, { now: () => NOW });
    const oldDraft = await runtime.createDraft(value.companyId, oldContent());
    const oldActive = await runtime.activate(value.companyId, oldDraft.versionNumber);
    value.packageId = randomUUID(); value.brainRevision = "2";
    value.integrity.digest = digestPortableCompanyBrainPackage(value);
    const imported = await context.imports.stage(value);
    const target = await context.reviews.openReview(imported.companyBrainVersionId, "owner-session");
    await context.reviews.recordDecision({ reviewTargetId: target.id, expectedDraftDigest: target.draftDigest, decision: "APPROVED" }, "owner-session");
    const active = await runtime.getActive(value.companyId);
    assert.equal(active.id, oldActive.id);
    assert.equal(active.content.identity.name, "Existing Active Company");
    assert.equal((await context.database.query<{ status: string }>("SELECT status FROM company_brain_versions WHERE id=$1", [imported.companyBrainVersionId])).rows[0]?.status, "DRAFT");
  } finally { await context.database.close(); }
});

test("duplicate or replayed decision fails and immutable review history is preserved", async () => {
  const context = await fixture();
  try {
    const draft = await staged(context);
    const firstTarget = await context.reviews.openReview(draft.companyBrainVersionId, "owner-session");
    await context.reviews.recordDecision({ reviewTargetId: firstTarget.id, expectedDraftDigest: firstTarget.draftDigest, decision: "REJECTED" }, "owner-session");
    await rejectsWith(context.reviews.recordDecision({ reviewTargetId: firstTarget.id, expectedDraftDigest: firstTarget.draftDigest, decision: "APPROVED" }, "owner-session"), "REVIEW_ALREADY_DECIDED");

    const secondTarget = await context.reviews.openReview(draft.companyBrainVersionId, "owner-session");
    await context.reviews.recordDecision({ reviewTargetId: secondTarget.id, expectedDraftDigest: secondTarget.draftDigest, decision: "APPROVED" }, "owner-session");
    const history = await context.reviews.history(draft.companyBrainVersionId, "owner-session");
    assert.deepEqual(new Set(history.map((entry) => entry.decision)), new Set(["REJECTED", "APPROVED"]));
    assert.equal(new Set(history.map((entry) => entry.id)).size, 2);
    await assert.rejects(context.database.query(
      "UPDATE portable_company_brain_review_decisions SET reviewer='replacement' WHERE id=$1",
      [history[0]!.id],
    ));
    await assert.rejects(context.database.query(
      "DELETE FROM portable_company_brain_review_targets WHERE id=$1",
      [firstTarget.id],
    ));
  } finally { await context.database.close(); }
});

test("Production Preview authorization derives reviewer from the authenticated owner session and current workspace", async () => {
  const context = await fixture();
  try {
    const request = { headers: {}, method: "POST" } as IncomingMessage;
    const auth = {
      config: { username: "configured-owner" },
      authorized: (candidate: IncomingMessage) => candidate === request,
    } as PreviewOwnerAuth;
    const adapter = new PreviewOwnerCompanyBrainReviewerAuthorization(context.database, auth);
    assert.deepEqual(await adapter.authorize(request), {
      workspaceId: context.workspaceId,
      reviewerId: "configured-owner",
      authority: "WORKSPACE_OWNER",
    });
    assert.equal(await adapter.authorize({ headers: {}, method: "POST" } as IncomingMessage), null);
  } finally { await context.database.close(); }
});

function companyRoot(id: string) {
  return { schemaVersion: "1.0.0" as const, id, displayName: "Existing Active Company",
    defaultLocale: "en", defaultTimezone: "UTC", entries: [], metadata: {}, createdAt: NOW, updatedAt: NOW };
}

function oldContent() {
  return { identity: { name: "Existing Active Company", description: "Existing active knowledge." },
    industry: "Existing industry", markets: [], productsAndServices: [], targetCustomers: [], customerProblems: [],
    desiredResults: [], commonObjections: [], sellingPoints: [], evidenceAndProof: [], faq: [],
    brandVoice: { tone: [], preferredLanguage: [], prohibitedLanguage: [] }, languages: ["en"], marketingPlatforms: [],
    businessGoals: [], callsToAction: [], restrictions: [], pendingInformation: [] };
}
