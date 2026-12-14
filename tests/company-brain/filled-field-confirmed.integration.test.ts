import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { PortableCompanyBrainActivationService } from "../../core/company-brain/activation/portable-company-brain-activation.service.js";
import { DiscussionBrainReader } from "../../core/company-brain/discussion-brain-reader.js";
import { discussionBrainDemand } from "../../core/company-brain/discussion-brain-demand.js";
import { DashboardCompanyBrainEditor } from "../../core/company-brain/editor/dashboard-company-brain-editor.js";
import { filledAnswer, PortableCompanyBrainRoleProjectionService } from "../../core/company-brain/projection/portable-company-brain-role-projection.service.js";
import { PortableCompanyBrainReviewService } from "../../core/company-brain/review/portable-company-brain-review.service.js";
import type { AuthorizedCompanyBrainReviewer, CompanyBrainReviewerAuthorizationPort } from "../../core/company-brain/review/portable-company-brain-reviewer-authorization.js";
import { applyDevelopmentMigrations, applyPortableSeed } from "../../database/dev/migration-runner.js";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import { ownerSalesHandoffReason } from "../../integrations/sales-consultant/owner-active-brain-whatsapp-sales-port.js";
import type { PortableCompanyBrainPackageV1, PortableJsonValue } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";
import { prepareSyntheticWhatsAppSalesBrain } from "../helpers/synthetic-whatsapp-sales-brain.js";

// Owner decision 2026-11-07 (v2.3.3): a field the Owner or student filled in is CONFIRMED once its version passed the
// normal Human review and activation, whatever its knowledge type; an empty or missing field goes to a human.
// Opening hours and capacity are released once filled; promotions and discount authority keep their rules.
// Synthetic data only, in-memory PGlite, no network.
type MutablePackage = PortableCompanyBrainPackageV1 & Record<string, unknown>;
function upsert(value: MutablePackage, moduleId: string, questionId: string, answer: PortableJsonValue, knowledgeType: "long_term" | "operating") {
  const module = value.modules.find(candidate => candidate.moduleId === moduleId);
  assert.ok(module, moduleId);
  const row = { questionId, question: `Synthetic ${moduleId}.${questionId}`, tier: "core" as const, required: true,
    knowledgeType, originalLanguage: "zh", originalAnswer: answer, structuredAnswer: answer, verification: "HUMAN_ANSWER" as const };
  const existing = module.answers.find(candidate => candidate.questionId === questionId);
  if (existing) Object.assign(existing, row); else module.answers.push(row);
}
const schedule = "Workshop：每周二、四 晚上 8–11 点；Practical：每周三、日 下午 2–6 点（合成）";
function prepare(value: PortableCompanyBrainPackageV1) {
  const mutable = value as MutablePackage;
  prepareSyntheticWhatsAppSalesBrain(value);
  upsert(mutable, "products", "availability", schedule, "operating");
  upsert(mutable, "operations", "operating_hours", "营业时间：周一至周五 10:00–18:00（合成）", "operating");
  upsert(mutable, "operations", "capacity_limits", "每班上限 20 人（合成）", "operating");
  upsert(mutable, "pricing", "discount_authority", "只有负责人可以决定折扣（合成）", "operating");
  upsert(mutable, "ads", "ad_budget", "每月 RM300（合成）", "operating");
  // Empty answers the Portal schema still allows: an empty list, a list of blanks, an empty object.
  upsert(mutable, "products", "offer_excludes", [], "long_term");
  upsert(mutable, "products", "other_offers", ["   "], "operating");
  upsert(mutable, "faq", "process_faq", {}, "long_term");
}

class Owner implements CompanyBrainReviewerAuthorizationPort {
  constructor(readonly workspaceId: string) {}
  async authorize(value: unknown): Promise<AuthorizedCompanyBrainReviewer | null> {
    return value === "portable-test-owner" ? { workspaceId: this.workspaceId, reviewerId: "portable-test-owner", authority: "WORKSPACE_OWNER" } : null;
  }
}

async function setup() {
  const database = await PGliteDatabase.memory();
  await applyDevelopmentMigrations(database);
  await applyPortableSeed(database);
  const companyId = randomUUID();
  await activateSyntheticPortableCompanyBrain(database, companyId, { preparePackage: prepare, revision: "7" });
  const workspaceId = (await database.query<{ id: string }>("SELECT id FROM meta_workspaces WHERE deployment_default=true")).rows[0]!.id;
  return { database, companyId, owner: new Owner(workspaceId) };
}
type Context = Awaited<ReturnType<typeof setup>>;
const projections = (ctx: Context) => new PortableCompanyBrainRoleProjectionService(ctx.database).project(ctx.companyId);
const state = (projection: Awaited<ReturnType<typeof projections>>["sales"], ref: string) =>
  projection.knowledge.find(item => item.source.sourceRef === ref)?.state ?? "NOT_IN_PROJECTION";
async function aiContext(ctx: Context, question: string) {
  const read = await new DiscussionBrainReader(ctx.database).read("sales", discussionBrainDemand(question), question);
  return { given: read.brain?.knowledge.map(item => item.source.sourceRef) ?? [], answerable: read.answerabilitySourceRefs,
    unresolved: read.brain?.unresolvedSourceRefs ?? [] };
}

test("a filled 'operating' field is CONFIRMED after review and activation, and the Sales AI gets it", async () => {
  const ctx = await setup();
  try {
    const { sales, marketing } = await projections(ctx);
    assert.equal(state(sales, "products.availability"), "CONFIRMED", "course dates (operating) are current truth");
    assert.equal(state(marketing, "products.availability"), "CONFIRMED", "for every employee that reads them");
    const ai = await aiContext(ctx, "请问课程什么时候开始？");
    assert.ok(ai.given.includes("products.availability"), "the AI gets the course dates");
    assert.ok(ai.answerable.includes("products.availability"), "and may answer from them");
    const fact = sales.salesFacts?.find(item => item.factType === "FOLLOW_UP_POLICY");
    assert.equal(fact?.state, "CONFIRMED", "a filled operating Sales fact is CONFIRMED too");
  } finally { await ctx.database.close(); }
});

test("a Dashboard edit that is reviewed and activated reaches the AI the same way", async () => {
  const ctx = await setup();
  try {
    const at = new Date(Date.now() - 60_000).toISOString(), now = () => at;
    const editor = new DashboardCompanyBrainEditor(ctx.database, { now });
    const base = (await editor.editable()).base;
    const changed = "Workshop：每周二、四 晚上 8–11 点；Practical：每周三、日 下午 2–6 点；地点：Puchong（合成）";
    const staged = await editor.stage({ baseVersionId: base.versionId, basePackageDigest: base.packageDigest,
      changes: [{ ref: "products.availability", value: changed }] });
    const reviews = new PortableCompanyBrainReviewService(ctx.database, ctx.owner, { now });
    const review = await reviews.openReview(staged.result.companyBrainVersionId, "portable-test-owner");
    // Before review and activation the edit is only a DRAFT: the AI still sees the ACTIVE version.
    assert.equal((await projections(ctx)).sales.knowledge.find(item => item.source.sourceRef === "products.availability")?.value, schedule);
    await reviews.recordDecision({ reviewTargetId: review.id, expectedDraftDigest: review.draftDigest, decision: "APPROVED" }, "portable-test-owner");
    await new PortableCompanyBrainActivationService(ctx.database, ctx.owner, { now }).activate({ reviewTargetId: review.id, companyId: review.companyId,
      packageId: review.packageId, packageDigest: review.packageDigest, companyBrainVersionId: review.companyBrainVersionId,
      draftDigest: review.draftDigest, findingsDigest: review.findingsDigest }, "portable-test-owner");
    const item = (await projections(ctx)).sales.knowledge.find(entry => entry.source.sourceRef === "products.availability");
    assert.equal(item?.state, "CONFIRMED");
    assert.equal(item?.value, changed);
    assert.ok((await aiContext(ctx, "请问课程什么时候开始？")).given.includes("products.availability"));
  } finally { await ctx.database.close(); }
});

test("opening hours and capacity are released once filled; the AI gets the hours", async () => {
  const ctx = await setup();
  try {
    const { sales } = await projections(ctx);
    assert.equal(state(sales, "operations.operating_hours"), "CONFIRMED");
    assert.equal(state(sales, "operations.capacity_limits"), "CONFIRMED");
    const ai = await aiContext(ctx, "你们的营业时间是几点？");
    assert.ok(ai.given.includes("operations.operating_hours"));
    assert.ok(ai.answerable.includes("operations.operating_hours"));
  } finally { await ctx.database.close(); }
});

test("empty or missing fields go to a human", async () => {
  const ctx = await setup();
  try {
    const { sales } = await projections(ctx);
    for (const ref of ["products.offer_excludes", "products.other_offers", "faq.process_faq"]) {
      assert.equal(state(sales, ref), "ASK_HUMAN", `${ref} is empty`);
    }
    assert.equal(state(sales, "products.delivery_duration"), "NOT_IN_PROJECTION", "a field the Brain does not have is not given at all");
    const ai = await aiContext(ctx, "课程有哪些其他产品？不包含什么？");
    assert.ok(!ai.given.some(ref => ["products.offer_excludes", "products.other_offers"].includes(ref)), "empty fields never reach the AI");
    assert.ok(ai.unresolved.includes("products.offer_excludes"));
    for (const [value, filled] of [["x", true], ["  ", false], [[], false], [["", " "], false], [{}, false], [{ a: [] }, false], [{ a: "x" }, true], [0, true], [null, false]] as const) {
      assert.equal(filledAnswer(value as PortableJsonValue), filled, JSON.stringify(value));
    }
  } finally { await ctx.database.close(); }
});

test("other gates are unchanged: promotions, discount authority, ASK_HUMAN fields, discount and refund handoff", async () => {
  const ctx = await setup();
  try {
    const { sales, ads } = await projections(ctx);
    assert.equal(state(sales, "pricing.promotion"), "ASK_HUMAN", "promotions always go to a human");
    assert.equal(state(sales, "pricing.discount_authority"), "FRESHNESS_REVIEW", "discount authority keeps its review rule");
    assert.equal(state(ads, "ads.ad_budget"), "ASK_HUMAN", "an ASK_HUMAN field other than hours/capacity stays ASK_HUMAN even when filled");
    assert.equal(sales.salesFacts?.find(item => item.factType === "PROMOTION")?.state, "ASK_HUMAN");
    assert.equal(sales.salesFacts?.find(item => item.factType === "AVAILABILITY")?.state, "ASK_HUMAN", "the frozen AVAILABILITY fact keeps its mapping");
    assert.ok(sales.restrictedBoundaries.every(item => item.valueOmitted === true));
    assert.equal(ownerSalesHandoffReason("可以给我折扣吗？"), "POLICY");
    assert.equal(ownerSalesHandoffReason("我要退款"), "POLICY");
    assert.equal(ownerSalesHandoffReason("我要找真人客服"), "CUSTOMER_REQUESTS_HUMAN");
  } finally { await ctx.database.close(); }
});
