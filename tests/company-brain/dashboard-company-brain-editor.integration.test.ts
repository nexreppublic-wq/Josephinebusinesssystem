import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { companyBrainEditorHttp } from "../../apps/dashboard/company-brain-editor-http.js";
import { CompanyBrainHttpController } from "../../apps/dashboard/company-brain-http.js";
import { PortableCompanyBrainActivationService } from "../../core/company-brain/activation/portable-company-brain-activation.service.js";
import { resolveAuthoritativeActiveCompanyBrain } from "../../core/company-brain/active-company-brain-resolver.js";
import { EmployeeRuntimeProjectionBindingGate } from "../../core/company-brain/binding/employee-runtime-projection-binding-gate.js";
import { CompanyBrainEditorError, DashboardCompanyBrainEditor, portalImportAllowed } from "../../core/company-brain/editor/dashboard-company-brain-editor.js";
import { PortableCompanyBrainRestoreService } from "../../core/company-brain/restore/portable-company-brain-restore.service.js";
import { PortableCompanyBrainReviewService } from "../../core/company-brain/review/portable-company-brain-review.service.js";
import type { AuthorizedCompanyBrainReviewer, CompanyBrainReviewerAuthorizationPort } from "../../core/company-brain/review/portable-company-brain-reviewer-authorization.js";
import { applyDevelopmentMigrations, applyPortableSeed } from "../../database/dev/migration-runner.js";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import { digestPortableCompanyBrainPackage, verifyPortableCompanyBrainPackageDigest } from "../../schemas/company-brain/portable/v1/canonical-json.js";
import type { PortableCompanyBrainPackageV1, PortableJsonValue } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";

type MutablePackage = PortableCompanyBrainPackageV1 & Record<string, unknown>;
function upsert(value: MutablePackage, moduleId: string, questionId: string, answer: PortableJsonValue, knowledgeType: "long_term" | "operating" = "long_term") {
  const module = value.modules.find(candidate => candidate.moduleId === moduleId);
  assert.ok(module, moduleId);
  const row = { questionId, question: `Synthetic ${moduleId}.${questionId}`, tier: "core" as const, required: true,
    knowledgeType, originalLanguage: "en", originalAnswer: answer, structuredAnswer: answer, verification: "HUMAN_ANSWER" as const };
  const existing = module.answers.find(candidate => candidate.questionId === questionId);
  if (existing) Object.assign(existing, row); else module.answers.push(row);
}
// The Sales preparation used by the reconfiguration test, plus the fields the editor shows.
function prepare(value: PortableCompanyBrainPackageV1) {
  const mutable = value as MutablePackage;
  upsert(mutable, "sales", "qualified_lead", "Preferred date captured");
  upsert(mutable, "sales", "unqualified_lead", "Requested course remains unclear");
  upsert(mutable, "emp_sales", "s_qualification", ["Course need captured", "Preferred date captured"]);
  upsert(mutable, "emp_sales", "s_handoff", "Human takeover is required for payment, discount, complaint and owner-only decisions.");
  upsert(mutable, "emp_sales", "s_followup", { enabled: true, intervals_minutes: [1440], max_attempts: 1,
    stop_lead_stages: ["CONVERTED", "CLOSED_LOST"], reset_attempts_on_customer_message: true });
  upsert(mutable, "emp_ads", "a_conversion_event", "Register for the selected course date");
  upsert(mutable, "pricing", "promotion", "Synthetic owner-confirmed promotion", "operating");
  upsert(mutable, "pricing", "price", "RM100 per synthetic course");
  upsert(mutable, "products", "availability", "Every Saturday 10:00-13:00", "operating");
  upsert(mutable, "positioning", "key_strengths", ["Hands-on", "Small classes"]);
  // Portal exports FAQ as "question｜answer" strings; an object-shaped list is not editable.
  upsert(mutable, "faq", "top_faq", ["Do I need experience? | No."]);
  upsert(mutable, "faq", "objections", [{ question: "SYNTHETIC", answer: "SYNTHETIC" }]);
}

class Owner implements CompanyBrainReviewerAuthorizationPort {
  constructor(readonly workspaceId: string) {}
  async authorize(value: unknown): Promise<AuthorizedCompanyBrainReviewer | null> {
    return value === "portable-test-owner" || (value && typeof value === "object" && (value as { headers?: Record<string, string> }).headers?.["x-test-owner"] === "1")
      ? { workspaceId: this.workspaceId, reviewerId: "portable-test-owner", authority: "WORKSPACE_OWNER" } : null;
  }
}

async function setup() {
  const database = await PGliteDatabase.memory();
  await applyDevelopmentMigrations(database);
  await applyPortableSeed(database);
  const companyId = randomUUID();
  const first = await activateSyntheticPortableCompanyBrain(database, companyId, { preparePackage: prepare, revision: "7" });
  const workspaceId = (await database.query<{ id: string }>("SELECT id FROM meta_workspaces WHERE deployment_default=true")).rows[0]!.id;
  let tick = 0;
  const now = () => new Date(Date.UTC(2026, 10, 6, 1, 0, tick++)).toISOString();
  return { database, companyId, first, owner: new Owner(workspaceId), now, editor: new DashboardCompanyBrainEditor(database, { now }) };
}

async function reviewAndActivate(database: PGliteDatabase, owner: Owner, versionId: string, now: () => string) {
  const reviews = new PortableCompanyBrainReviewService(database, owner, { now });
  const review = await reviews.openReview(versionId, "portable-test-owner");
  await reviews.recordDecision({ reviewTargetId: review.id, expectedDraftDigest: review.draftDigest, decision: "APPROVED" }, "portable-test-owner");
  await new PortableCompanyBrainActivationService(database, owner, { now }).activate({ reviewTargetId: review.id, companyId: review.companyId,
    packageId: review.packageId, packageDigest: review.packageDigest, companyBrainVersionId: review.companyBrainVersionId,
    draftDigest: review.draftDigest, findingsDigest: review.findingsDigest }, "portable-test-owner");
}

const rejects = (work: () => Promise<unknown>, code: string, ref: string | null = null) => assert.rejects(work,
  (error: unknown) => error instanceof CompanyBrainEditorError && error.code === code && (ref === null || error.ref === ref));
const count = async (database: PGliteDatabase) => (await database.query<{ count: number }>("SELECT count(*)::int AS count FROM portable_company_brain_imports")).rows[0]!.count;

test("Dashboard edit: derive from ACTIVE, price needs Owner confirmation, preview writes nothing, stage, review, activate, restore", async () => {
  const ctx = await setup();
  try {
    const editable = await ctx.editor.editable();
    assert.equal(editable.origin, "PORTAL");
    assert.equal(editable.base.brainRevision, "7");
    const refs = editable.fields.map(field => field.ref);
    for (const ref of ["products.main_offer", "pricing.price", "products.availability", "faq.top_faq", "foundation.business_intro", "positioning.key_strengths"]) assert.ok(refs.includes(ref), ref);
    assert.ok(!refs.includes("permissions.ai_can_do") && !refs.includes("pricing.price_packages"), "only listed fields that exist");
    assert.ok(!refs.includes("faq.objections"), "a list of objects is not offered");
    await rejects(() => ctx.editor.preview({ baseVersionId: editable.base.versionId, basePackageDigest: editable.base.packageDigest,
      changes: [{ ref: "faq.objections", value: ["x"] }] }), "COMPANY_BRAIN_EDIT_FIELD_NOT_EDITABLE", "faq.objections");
    assert.equal(editable.fields.find(field => field.ref === "pricing.price")!.price, true);
    const base = { baseVersionId: editable.base.versionId, basePackageDigest: editable.base.packageDigest };

    const changes = [
      { ref: "products.availability", value: "Every Saturday 14:00-17:00\nNext class 2026-11-21" },
      { ref: "pricing.price", value: "RM120 per synthetic course" },
      { ref: "positioning.key_strengths", value: ["Hands-on", "Small classes", "  ", "Bilingual"] },
    ];
    await rejects(() => ctx.editor.preview({ ...base, changes }), "COMPANY_BRAIN_PRICE_CONFIRMATION_REQUIRED", "pricing.price");
    const confirmed = changes.map(change => change.ref === "pricing.price" ? { ...change, priceConfirmed: true } : change);
    const before = await count(ctx.database);
    const preview = await ctx.editor.preview({ ...base, changes: confirmed });
    assert.equal(await count(ctx.database), before, "preview writes nothing");
    assert.equal(preview.newBrainRevision, `7+dashboard.${before + 1}`);
    assert.deepEqual(preview.priceChanges, ["pricing.price"]);
    assert.deepEqual(preview.changes.map(change => [change.ref, change.before, change.after]), [
      ["products.availability", "Every Saturday 10:00-13:00", "Every Saturday 14:00-17:00\nNext class 2026-11-21"],
      ["pricing.price", "RM100 per synthetic course", "RM120 per synthetic course"],
      ["positioning.key_strengths", ["Hands-on", "Small classes"], ["Hands-on", "Small classes", "Bilingual"]],
    ]);

    // Refusals: stale base, fields outside the list, empty values, no real change, newline in a list item.
    await rejects(() => ctx.editor.preview({ ...base, basePackageDigest: "0".repeat(64), changes: confirmed }), "COMPANY_BRAIN_EDIT_STALE");
    await rejects(() => ctx.editor.preview({ ...base, changes: [{ ref: "permissions.ai_can_do", value: ["anything"] }] }), "COMPANY_BRAIN_EDIT_FIELD_NOT_EDITABLE", "permissions.ai_can_do");
    await rejects(() => ctx.editor.preview({ ...base, changes: [{ ref: "pricing.price_packages", value: ["x"], priceConfirmed: true }] }), "COMPANY_BRAIN_EDIT_FIELD_NOT_EDITABLE");
    await rejects(() => ctx.editor.preview({ ...base, changes: [{ ref: "products.main_offer", value: "   " }] }), "COMPANY_BRAIN_EDIT_VALUE_EMPTY");
    await rejects(() => ctx.editor.preview({ ...base, changes: [{ ref: "products.availability", value: "Every Saturday 10:00-13:00" }] }), "COMPANY_BRAIN_EDIT_NO_CHANGES");
    await rejects(() => ctx.editor.preview({ ...base, changes: [{ ref: "faq.top_faq", value: ["a\nb"] }] }), "COMPANY_BRAIN_EDIT_VALUE_INVALID");
    await rejects(() => ctx.editor.preview({ ...base, changes: [{ ref: "products.main_offer", value: "x".repeat(10_001) }] }), "COMPANY_BRAIN_EDIT_VALUE_TOO_LONG");
    await rejects(() => ctx.editor.preview({ ...base, changes: [{ ref: "products.main_offer", value: "Text with a \u0007 bell" }] }), "COMPANY_BRAIN_EDIT_VALUE_INVALID");

    // Stage: a new DRAFT through the normal import, nothing else changed in the package.
    const staged = await ctx.editor.stage({ ...base, changes: confirmed });
    assert.equal(staged.result.outcome, "DRAFT_CREATED");
    assert.equal(staged.result.brainRevision, preview.newBrainRevision);
    assert.notEqual(staged.result.packageId, ctx.first.packageValue.packageId);
    const draft = (await ctx.database.query<{ snapshot: PortableCompanyBrainPackageV1; status: string }>(
      `SELECT i.source_snapshot AS snapshot,v.status FROM portable_company_brain_imports i JOIN company_brain_versions v ON v.id=i.company_brain_version_id
       WHERE v.id=$1`, [staged.result.companyBrainVersionId])).rows[0]!;
    assert.equal(draft.status, "DRAFT");
    assert.ok(verifyPortableCompanyBrainPackageDigest(draft.snapshot), "integrity recomputed");
    assert.equal(draft.snapshot.verification.confirmedBy, "Owner (NexRep Dashboard)");
    const original = structuredClone(ctx.first.packageValue) as PortableCompanyBrainPackageV1;
    const answer = (value: PortableCompanyBrainPackageV1, ref: string) => { const [m, q] = ref.split("."); return value.modules.find(x => x.moduleId === m)!.answers.find(x => x.questionId === q)!; };
    assert.deepEqual(answer(draft.snapshot, "pricing.price"), { ...answer(original, "pricing.price"), structuredAnswer: "RM120 per synthetic course", originalAnswer: "RM120 per synthetic course", verification: "HUMAN_ANSWER" });
    assert.equal(answer(draft.snapshot, "positioning.key_strengths").originalAnswer, "Hands-on\nSmall classes\nBilingual");
    // Everything else is the ACTIVE package as it was.
    const strip = (value: PortableCompanyBrainPackageV1) => { const copy = structuredClone(value) as MutablePackage;
      for (const ref of ["products.availability", "pricing.price", "positioning.key_strengths"]) { const a = answer(copy, ref); a.structuredAnswer = "X"; a.originalAnswer = "X"; }
      for (const key of ["packageId", "brainRevision", "confirmedAt", "verification", "integrity"]) delete copy[key]; return copy; };
    assert.deepEqual(strip(draft.snapshot), strip(original));
    // The ACTIVE brain is unchanged until review and activation.
    assert.equal((await resolveAuthoritativeActiveCompanyBrain(ctx.database))!.versionId, editable.base.versionId);

    await reviewAndActivate(ctx.database, ctx.owner, staged.result.companyBrainVersionId, ctx.now);
    const active = await resolveAuthoritativeActiveCompanyBrain(ctx.database);
    assert.equal(active!.versionId, staged.result.companyBrainVersionId);
    // The AI-facing projection quotes the Owner-confirmed price.
    const binding = await new EmployeeRuntimeProjectionBindingGate(ctx.database).bind("sales-consultant", ctx.companyId);
    assert.equal(JSON.stringify(binding.projection.salesFacts?.find(fact => fact.factType === "PRICING")?.value).includes("RM120"), true);

    const again = await ctx.editor.editable();
    assert.equal(again.origin, "DASHBOARD");
    assert.equal(again.fields.find(field => field.ref === "pricing.price")!.value, "RM120 per synthetic course");
    // The old base can no longer be edited against.
    await rejects(() => ctx.editor.stage({ ...base, changes: [{ ref: "products.main_offer", value: "Late edit" }] }), "COMPANY_BRAIN_EDIT_STALE");
    // A second edit continues the Dashboard revision line.
    const second = await ctx.editor.stage({ baseVersionId: again.base.versionId, basePackageDigest: again.base.packageDigest,
      changes: [{ ref: "faq.top_faq", value: ["Is it beginner friendly? | Yes."] }] });
    assert.equal(second.result.brainRevision, `7+dashboard.${before + 2}`);

    // Restore the original Portal version through the existing restore flow.
    const restores = new PortableCompanyBrainRestoreService(ctx.database, ctx.owner, { now: ctx.now });
    const target = await restores.openReview(editable.base.versionId, "portable-test-owner");
    await restores.recordDecision({ restoreTargetId: target.id, expectedSourceBrainDigest: target.sourceBrainDigest, decision: "APPROVED" }, "portable-test-owner");
    await restores.activate(target.id, "portable-test-owner");
    assert.equal((await resolveAuthoritativeActiveCompanyBrain(ctx.database))!.versionId, editable.base.versionId);
  } finally { await ctx.database.close(); }
});

test("Portal re-import after Dashboard edits needs explicit replace confirmation", async () => {
  const ctx = await setup();
  try {
    const portal = (revision: string) => { const value = structuredClone(ctx.first.packageValue) as MutablePackage;
      value.packageId = randomUUID(); value.brainRevision = revision; upsert(value, "products", "availability", `Portal ${revision}`, "operating");
      value.integrity.digest = digestPortableCompanyBrainPackage(value); return value; };
    assert.equal(await portalImportAllowed(ctx.database, portal("8"), false), true, "nothing was edited in the Dashboard yet");
    const editable = await ctx.editor.editable();
    const staged = await ctx.editor.stage({ baseVersionId: editable.base.versionId, basePackageDigest: editable.base.packageDigest,
      changes: [{ ref: "products.availability", value: "Dashboard schedule" }] });
    assert.equal(await portalImportAllowed(ctx.database, portal("8"), false), false, "an unactivated Dashboard draft would be replaced");
    await reviewAndActivate(ctx.database, ctx.owner, staged.result.companyBrainVersionId, ctx.now);
    assert.equal(await portalImportAllowed(ctx.database, portal("8"), false), false, "the ACTIVE brain was made in the Dashboard");
    assert.equal(await portalImportAllowed(ctx.database, portal("8"), true), true, "Owner confirmed the replacement");
    assert.equal(await portalImportAllowed(ctx.database, ctx.first.packageValue, false), true, "re-sending an imported package changes nothing");

    // Through the real import route: refused with a fixed code, accepted with ?replaceDashboardEdits=1.
    const brainRoutes = new CompanyBrainHttpController(ctx.database, ctx.owner, ctx.now);
    const editorRoutes = companyBrainEditorHttp(ctx.database, ctx.owner, { now: ctx.now });
    const server = createServer((request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      void editorRoutes(request, response, url).then(async handled => { if (!handled && !await brainRoutes.handle(request, response, url)) { response.writeHead(404); response.end(); } });
    });
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const call = (path: string, body?: unknown, owner = true) => fetch(`${base}${path}`, { method: body === undefined ? "GET" : "POST",
      headers: { "content-type": "application/json", ...(owner ? { "x-test-owner": "1" } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    try {
      const refused = await call("/api/company-brain/import", portal("9"));
      assert.equal(refused.status, 409);
      assert.equal(((await refused.json()) as { code: string }).code, "COMPANY_BRAIN_DASHBOARD_EDITS_WOULD_BE_REPLACED");
      assert.equal((await call("/api/company-brain/import?replaceDashboardEdits=1", portal("9"))).status, 201);

      // Editor routes: Owner only, fixed codes.
      assert.equal((await call("/api/company-brain/editor", undefined, false)).status, 401);
      const view = await (await call("/api/company-brain/editor")).json() as { base: { versionId: string; packageDigest: string }; origin: string };
      assert.equal(view.origin, "DASHBOARD");
      const body = { baseVersionId: view.base.versionId, basePackageDigest: view.base.packageDigest, changes: [{ ref: "pricing.price", value: "RM130" }] };
      const noConfirm = await call("/api/company-brain/editor/preview", body);
      assert.equal(noConfirm.status, 400);
      assert.deepEqual(await noConfirm.json(), { code: "COMPANY_BRAIN_PRICE_CONFIRMATION_REQUIRED", ref: "pricing.price" });
      const withConfirm = { ...body, changes: [{ ...body.changes[0]!, priceConfirmed: true }] };
      assert.equal((await call("/api/company-brain/editor/preview", withConfirm)).status, 200);
      const stagedHttp = await call("/api/company-brain/editor/stage", withConfirm);
      assert.equal(stagedHttp.status, 201);
      assert.deepEqual(((await stagedHttp.json()) as { changed: string[] }).changed, ["pricing.price"]);
      assert.equal((await call("/api/company-brain/editor/preview", { ...withConfirm, extra: 1 })).status, 400);
      assert.equal((await call("/api/company-brain/editor/nope", {})).status, 404);
    } finally { await new Promise<void>(done => server.close(() => done())); }
  } finally { await ctx.database.close(); }
});

test("editor page: escapes brain text, price fields carry the Owner confirmation box, diff shows before and after", async () => {
  const { companyBrainEditorMarkup, companyBrainDiffMarkup } = await import("../../apps/dashboard/public/company-brain-editor.js");
  const html = companyBrainEditorMarkup({ base: { versionId: "v", packageId: "p", packageDigest: "d", brainRevision: "7" }, origin: "DASHBOARD", fields: [
    { ref: "pricing.price", group: "pricing", price: true, kind: "text", question: "Price?", value: "RM1 <script>alert(1)</script>" },
    { ref: "faq.top_faq", group: "faq", price: false, kind: "list", question: "<b>FAQ</b>", value: ["Q1 | A1", "Q2 | A2"] },
  ] }, "zh");
  assert.doesNotMatch(html, /<script>|<b>FAQ/);
  assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.match(html, /data-price-confirm="pricing\.price"/);
  assert.doesNotMatch(html, /data-price-confirm="faq\.top_faq"/);
  assert.match(html, /Q1 \| A1\nQ2 \| A2<\/textarea>/);
  assert.match(html, /会盖掉这些 Dashboard 修改/);
  const diff = companyBrainDiffMarkup({ newBrainRevision: "7+dashboard.3", changes: [
    { ref: "pricing.price", group: "pricing", question: "Price?", price: true, before: "RM1", after: "RM2 <img src=x onerror=1>" }] }, "en");
  assert.match(diff, /RM1[\s\S]*RM2 &lt;img/);
  assert.doesNotMatch(diff, /<img/);
  assert.match(diff, /7\+dashboard\.3/);
  assert.match(diff, /confirmed by you/);
});

test("a Dashboard draft built on an older base cannot be reviewed, decided or activated once a newer version is ACTIVE", async () => {
  const ctx = await setup();
  try {
    const { PortableCompanyBrainImportService } = await import("../../core/company-brain/import/portable-company-brain-import.service.js");
    const { dashboardDraftProvenance } = await import("../../core/company-brain/editor/dashboard-draft-provenance.js");
    const reviews = new PortableCompanyBrainReviewService(ctx.database, ctx.owner, { now: ctx.now });
    const activations = new PortableCompanyBrainActivationService(ctx.database, ctx.owner, { now: ctx.now });
    const v1 = await ctx.editor.editable();
    const base = { baseVersionId: v1.base.versionId, basePackageDigest: v1.base.packageDigest };
    const edit = (value: string) => ctx.editor.stage({ ...base, changes: [{ ref: "products.availability", value }] });

    // The draft and its source record are written together; the record names the base exactly.
    const a1 = await edit("Old-base edit 1");
    assert.deepEqual(await dashboardDraftProvenance(ctx.database, a1.result.companyBrainVersionId), {
      companyBrainVersionId: a1.result.companyBrainVersionId, packageId: a1.result.packageId, packageDigest: a1.result.packageDigest,
      baseVersionId: v1.base.versionId, basePackageDigest: v1.base.packageDigest, changedRefs: ["products.availability"] });
    // Three old-base drafts, each stopped at a different later step.
    const r1 = await reviews.openReview(a1.result.companyBrainVersionId, "portable-test-owner");
    await reviews.recordDecision({ reviewTargetId: r1.id, expectedDraftDigest: r1.draftDigest, decision: "APPROVED" }, "portable-test-owner");
    const a2 = await edit("Old-base edit 2");
    const r2 = await reviews.openReview(a2.result.companyBrainVersionId, "portable-test-owner");
    const a3 = await edit("Old-base edit 3");

    // A newer version becomes ACTIVE (another Dashboard edit from the same base, reviewed and activated).
    const b = await edit("Newer edit");
    await reviewAndActivate(ctx.database, ctx.owner, b.result.companyBrainVersionId, ctx.now);
    const activeB = (await resolveAuthoritativeActiveCompanyBrain(ctx.database))!.versionId;
    assert.equal(activeB, b.result.companyBrainVersionId);

    const stale = (code: string) => (error: unknown) => (error as { code?: string }).code === code;
    await assert.rejects(() => activations.activate({ reviewTargetId: r1.id, companyId: r1.companyId, packageId: r1.packageId, packageDigest: r1.packageDigest,
      companyBrainVersionId: r1.companyBrainVersionId, draftDigest: r1.draftDigest, findingsDigest: r1.findingsDigest }, "portable-test-owner"),
      stale("DASHBOARD_DRAFT_BASE_STALE"), "approved before, activated after: refused at activation");
    await assert.rejects(() => reviews.recordDecision({ reviewTargetId: r2.id, expectedDraftDigest: r2.draftDigest, decision: "APPROVED" }, "portable-test-owner"),
      stale("DASHBOARD_DRAFT_BASE_STALE"), "review opened before, decided after: refused at the decision");
    await assert.rejects(() => reviews.openReview(a3.result.companyBrainVersionId, "portable-test-owner"),
      stale("DASHBOARD_DRAFT_BASE_STALE"), "review opened after: refused at once");
    assert.equal((await resolveAuthoritativeActiveCompanyBrain(ctx.database))!.versionId, activeB, "the newer version stays ACTIVE");

    // Through the HTTP routes the Owner gets the fixed code (translated in the page).
    const brainRoutes = new CompanyBrainHttpController(ctx.database, ctx.owner, ctx.now);
    const server = createServer((request, response) => { void brainRoutes.handle(request, response, new URL(request.url ?? "/", "http://127.0.0.1")); });
    await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
    try {
      const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/company-brain/activate`, { method: "POST",
        headers: { "content-type": "application/json", "x-test-owner": "1" }, body: JSON.stringify({ reviewTargetId: r1.id, companyId: r1.companyId,
          packageId: r1.packageId, packageDigest: r1.packageDigest, companyBrainVersionId: r1.companyBrainVersionId, draftDigest: r1.draftDigest,
          findingsDigest: r1.findingsDigest, humanConfirmed: true, replaceActiveConfirmed: true }) });
      assert.equal(response.status, 409);
      assert.equal(((await response.json()) as { code: string }).code, "DASHBOARD_DRAFT_BASE_STALE");
    } finally { await new Promise<void>(done => server.close(() => done())); }

    // Editing from the new ACTIVE works again.
    const fresh = await ctx.editor.editable();
    const again = await ctx.editor.stage({ baseVersionId: fresh.base.versionId, basePackageDigest: fresh.base.packageDigest,
      changes: [{ ref: "products.availability", value: "Edit from the new base" }] });
    await reviewAndActivate(ctx.database, ctx.owner, again.result.companyBrainVersionId, ctx.now);

    // All or nothing: if the source record cannot be written, no draft is left behind.
    const before = await count(ctx.database);
    const pkg = structuredClone(ctx.first.packageValue) as MutablePackage;
    pkg.packageId = randomUUID(); pkg.brainRevision = "hook-rollback"; pkg.integrity.digest = digestPortableCompanyBrainPackage(pkg);
    await assert.rejects(() => new PortableCompanyBrainImportService(ctx.database, { now: ctx.now }).stage(pkg, { afterInsert: async () => { throw new Error("SYNTHETIC_HOOK_FAILURE"); } }), /SYNTHETIC_HOOK_FAILURE/);
    assert.equal(await count(ctx.database), before);
    assert.equal((await ctx.database.query<{ count: number }>("SELECT count(*)::int AS count FROM company_brain_versions WHERE status='DRAFT'")).rows[0]!.count,
      (await ctx.database.query<{ count: number }>("SELECT count(*)::int AS count FROM company_brain_versions v JOIN portable_company_brain_imports i ON i.company_brain_version_id=v.id WHERE v.status='DRAFT'")).rows[0]!.count,
      "no orphan DRAFT version");
  } finally { await ctx.database.close(); }
});

test("a file claiming a '+dashboard.N' revision is not trusted: Portal replacement still needs confirmation", async () => {
  const ctx = await setup();
  try {
    const forged = (revision: string, packageId: string = randomUUID()) => { const value = structuredClone(ctx.first.packageValue) as MutablePackage;
      value.packageId = packageId; value.brainRevision = revision; upsert(value, "products", "availability", `Forged ${revision}`, "operating");
      value.integrity.digest = digestPortableCompanyBrainPackage(value); return value; };
    // Without Dashboard edits a forged label changes nothing; once imported it is still a Portal version.
    const portalWithLabel = forged("7+dashboard.42");
    assert.equal(await portalImportAllowed(ctx.database, portalWithLabel, false), true);
    const imported = await new (await import("../../core/company-brain/import/portable-company-brain-import.service.js")).PortableCompanyBrainImportService(ctx.database, { now: ctx.now }).stage(portalWithLabel);
    await reviewAndActivate(ctx.database, ctx.owner, imported.companyBrainVersionId, ctx.now);
    assert.equal((await ctx.editor.editable()).origin, "PORTAL", "the revision text does not make it a Dashboard version");
    assert.equal(await portalImportAllowed(ctx.database, forged("8"), false), true, "no real Dashboard edit yet");

    // After a real Dashboard edit, a file claiming a Dashboard revision is refused without confirmation.
    const view = await ctx.editor.editable();
    const staged = await ctx.editor.stage({ baseVersionId: view.base.versionId, basePackageDigest: view.base.packageDigest,
      changes: [{ ref: "products.availability", value: "Real Dashboard edit" }] });
    await reviewAndActivate(ctx.database, ctx.owner, staged.result.companyBrainVersionId, ctx.now);
    assert.equal((await ctx.editor.editable()).origin, "DASHBOARD");
    assert.equal(await portalImportAllowed(ctx.database, forged("9+dashboard.99"), false), false, "forged Dashboard revision");
    assert.equal(await portalImportAllowed(ctx.database, forged(staged.result.brainRevision), false), false, "copy of the real Dashboard revision text");
    assert.equal(await portalImportAllowed(ctx.database, forged("9+dashboard.99", staged.result.packageId), false), false, "the Dashboard packageId with other content");
    assert.equal(await portalImportAllowed(ctx.database, forged("9+dashboard.99"), true), true, "the Owner confirmed");
    assert.equal(await portalImportAllowed(ctx.database, portalWithLabel, false), true, "re-sending a stored package (same packageId and digest)");
  } finally { await ctx.database.close(); }
});
