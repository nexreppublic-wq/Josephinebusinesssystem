import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { approvalReviewCard, bindApprovalDecisions, feedbackRequired } from "../../apps/dashboard/public/approval-review.js";
import { ApprovalOutputRendererRegistry, registerApprovalRenderer, renderApprovalOutput } from "../../apps/dashboard/public/approval-renderers/registry.js";
import { DashboardDataService } from "../../apps/dashboard/dashboard-data.service.js";
import { FakeBrandAgent } from "../../core/agent-runtime/adapters/fake-brand-agent.js";
import { FakeAdsAgent } from "../../core/agent-runtime/adapters/fake-ads-agent.js";
import { FakeMarketingAgent } from "../../core/agent-runtime/adapters/fake-marketing-agent.js";
import { createBaseWorkflow, createTestDatabase, TEST_NOW } from "../helpers/workflow-test-context.js";
import { campaignBrief } from "../fixtures/phase-04.js";

const context = { agentRunId: randomUUID(), campaignId: randomUUID(), campaignName: "Readable English Campaign",
  campaignObjective: "Reach business owners", taskId: randomUUID(), taskTitle: "Prepare output", attempt: 1 };
const brand = await new FakeBrandAgent().run(context);
const ads = await new FakeAdsAgent().run(context);
const dictionaries = Object.fromEntries(await Promise.all(["zh", "en"].map(async language => [language,
  JSON.parse(await readFile(new URL(`../../apps/dashboard/public/locales/${language}.json`, import.meta.url), "utf8")) as Record<string, string>])));
const translate = (language: string) => (key: string, parameters: Record<string, unknown> = {}) =>
  Object.entries(parameters).reduce((text, [name, value]) => text.replaceAll(`{${name}}`, String(value)), dictionaries[language]![key] || key);
const helpers = (language: string) => ({ language, t: translate(language), employeeName: (id: string) => id,
  fmtDate: () => "Date", pill: () => "Pending" });

test("Marketing Renderer exposes actual brief fields, preserves prose, omits invented fields and technical contracts", () => {
  const payload = campaignBrief("Readable");
  const original = JSON.stringify(payload);
  for (const language of ["zh", "en"]) {
    const html = renderApprovalOutput({ outputType: "campaign-brief", payload }, language);
    for (const content of [payload.marketing_goal, payload.target_audience, payload.core_message, payload.cta_text, "Controlled offering", "Controlled KPI"]) assert.ok(html.includes(content));
    assert.doesNotMatch(html, /source_checks|reference_fallback_used|brief_status|<pre|\["|CONTROLLED_TEST_COMPANY/);
    assert.match(html, /<ol/); assert.doesNotMatch(html, /Next Recommended Action|Marketing Plan/);
  }
  assert.equal(JSON.stringify(payload), original);
});

test("Brand Renderer shows hooks/scripts/storyboard as readable numbered content and translates business restrictions", () => {
  for (const language of ["zh", "en"]) {
    const html = renderApprovalOutput(brand, language);
    for (const content of [brand.payload.creativePlan.hooks[0], brand.payload.creativePlan.scripts[0]!.hook,
      brand.payload.creativePlan.storyboard[0]!.visual, brand.payload.creativePlan.copyVariants[0]!.body]) assert.ok(html.includes(content!));
    assert.match(html, /<ol class="review-items">/);
    assert.doesNotMatch(html, /contractVersion|sourceChecks|previousOutputId|NOT_AUTHORIZED|NOT_CREATED|PLANNING_ONLY|<pre|00000000-/);
    assert.ok(html.includes(language === "zh" ? "尚未授权" : "Not authorized"));
    assert.ok(html.includes(language === "zh" ? "尚未创建" : "Not created"));
    assert.ok(html.includes(language === "zh" ? "视频脚本" : "Video scripts"));
  }
});

test("Ads Renderer includes real budget/KPI/targeting/readiness and readable Meta restrictions", () => {
  for (const language of ["zh", "en"]) {
    const html = renderApprovalOutput(ads, language);
    for (const content of [ads.payload.adsSetup.campaignObjective, ads.payload.audienceAndTargeting.approvedAudienceTranslation,
      ads.payload.budget.currency, ads.payload.monitoringAndKpi.primaryKpi]) assert.ok(html.includes(content));
    assert.doesNotMatch(html, /contractVersion|sourceChecks|metaLaunch|NOT_ENABLED|READY_FOR_HUMAN_REVIEW|dashboardAgentRuntime|<pre/);
    assert.ok(html.includes(language === "zh" ? "未启用" : "Not enabled"));
    assert.ok(html.includes(language === "zh" ? "Meta 连接状态" : "Meta connection status"));
  }
  const zero = structuredClone(ads.payload); zero.budget.recommendedDailyMinimum = 0;
  assert.ok(renderApprovalOutput({ ...ads, payload: zero }, "en").includes('>US$0</p>'));
});

test("renderer registry is extensible and unknown types never default to raw JSON", () => {
  assert.deepEqual([...ApprovalOutputRendererRegistry.keys()], ["creative-asset", "campaign-brief", "creative-package", "ads-setup-package"]);
  registerApprovalRenderer("future-test-contract", () => "<p>Readable future output</p>");
  try { assert.match(renderApprovalOutput({ outputType: "future-test-contract", payload: {} }, "en"), /Readable future output/); }
  finally { ApprovalOutputRendererRegistry.delete("future-test-contract"); }
  assert.doesNotMatch(renderApprovalOutput({ outputType: "unknown", payload: { privateId: randomUUID() } }, "en"), /privateId|<pre/);
});

test("Human View is default, Raw Data and previous versions are closed, decisions follow content", () => {
  for (const language of ["zh", "en"]) {
    const item = { ...brand, id: randomUUID(), outputId: randomUUID(), status: "PENDING", campaignName: "English content",
      taskTitle: "Create Creative Package", payload: { ...brand.payload, revision: { ...brand.payload.revision, sequence: 2 } },
      previousVersions: [{ ...brand, outputId: randomUUID() }] };
    const original = JSON.stringify(item);
    const html = approvalReviewCard(item, helpers(language));
    assert.match(html, /data-review-mode="human"/);
    assert.match(html, /<details class="json-details review-raw">/);
    assert.match(html, /<details class="previous-versions">/);
    assert.doesNotMatch(html, /<details[^>]*\bopen\b/);
    assert.ok(html.indexOf('class="approval-decision"') > html.indexOf('class="human-review"'));
    assert.ok(html.includes(language === "zh" ? "版本 2" : "Version 2"));
    assert.ok(html.includes(language === "zh" ? "版本 1" : "Version 1"));
    assert.ok(html.includes(language === "zh" ? "开发者／高级详情" : "Developer / Advanced"));
    assert.ok(html.includes('data-decision="APPROVE"')); assert.ok(html.includes('data-decision="REQUEST_REVISION"')); assert.ok(html.includes('data-decision="REJECT"'));
    assert.equal(JSON.stringify(item), original);
  }
});

test("technical values and unsafe markup are hidden or escaped while generated content is not translated", () => {
  const payload = campaignBrief();
  payload.offer["internalReferences"] = { outputId: randomUUID() };
  payload.core_message = '<script>alert("x")</script> Original English';
  const html = renderApprovalOutput({ outputType: "campaign-brief", payload }, "zh");
  assert.doesNotMatch(html, /internalReferences|outputId|<script>/);
  assert.match(html, /&lt;script&gt;/); assert.match(html, /Original English/);
});

test("actual decision handler requires revision/reject feedback and sends only confirmed valid decisions", async () => {
  for (const language of ["zh", "en"]) {
    for (const action of ["APPROVE", "REQUEST_REVISION", "REJECT"]) {
      let handler: (() => Promise<void>) | undefined, focused = false;
      const calls: Array<{ action: string; note: string }> = [];
      const feedback = { value: "", setAttribute() {}, removeAttribute() {}, focus() { focused = true; } };
      const validation = { hidden: true, textContent: "" };
      const button = { dataset: { decision: action, id: "isolated-id" }, disabled: false,
        addEventListener(_event: string, listener: () => Promise<void>) { handler = listener; }, closest: () => card };
      const card = { querySelector: (selector: string) => selector === ".decision-note" ? feedback : validation, querySelectorAll: () => [button] };
      bindApprovalDecisions({ root: { querySelectorAll: () => [button] }, t: translate(language),
        api: async (_url: string, input: { body: string }) => { calls.push(JSON.parse(input.body)); }, confirmApproval: () => true,
        notify() {}, errorText: String, refresh: async () => {} });
      await handler!();
      if (action !== "APPROVE") {
        assert.equal(calls.length, 0); assert.equal(validation.hidden, false); assert.equal(focused, true);
        assert.equal(validation.textContent, dictionaries[language]!["approvals.noteRequired"]);
        feedback.value = "Hook 太普通，我要更针对老板和销售人员。"; await handler!();
        assert.deepEqual(calls, [{ action, note: feedback.value }]);
      } else assert.deepEqual(calls, [{ action: "APPROVE", note: "" }]);
    }
  }
  assert.equal(feedbackRequired("REJECT", " \n"), true); assert.equal(feedbackRequired("APPROVE", ""), false);
});

test("Dashboard validation rejects missing feedback without changing the existing Approval Gate", async () => {
  const database = await createTestDatabase();
  try {
    const base = await createBaseWorkflow(database);
    const execution = await base.engine.runAgentTask(base.marketingTaskId, new FakeMarketingAgent());
    const service = new DashboardDataService(database, () => TEST_NOW);
    for (const action of ["REQUEST_REVISION", "REJECT"]) await assert.rejects(service.decideApproval(execution.approvalId, { action, note: " \n" }));
    assert.equal((await service.approvals())[0]!.status, "PENDING");
    await service.decideApproval(execution.approvalId, { action: "APPROVE", note: "" });
    assert.equal((await service.approvals())[0]!.status, "APPROVED");
    const handoffs = await database.query<{ count: number }>("SELECT count(*)::int AS count FROM handoffs"); assert.equal(handoffs.rows[0]?.count, 1);
  } finally { await database.close(); }
});

test("revision loop saves Human feedback and API preserves V1/V2 with same fixture timestamps", async () => {
  const database = await createTestDatabase();
  try {
    const base = await createBaseWorkflow(database);
    const v1 = await base.engine.runAgentTask(base.marketingTaskId, new FakeMarketingAgent());
    const service = new DashboardDataService(database, () => TEST_NOW);
    const original = (await service.approvals())[0]!.payload;
    const feedback = "Hook 太普通，我要更针对老板和销售人员。";
    await service.decideApproval(v1.approvalId, { action: "REQUEST_REVISION", note: feedback });
    const v2 = await base.engine.runAgentTask(base.marketingTaskId, new FakeMarketingAgent());
    const rows = await service.approvals();
    const current = rows.find(row => row.outputId === v2.outputId)!;
    assert.equal(current.versionNumber, 2);
    const previous = current.previousVersions as Array<Record<string, unknown>>;
    assert.equal(previous.length, 1); assert.equal(previous[0]!.outputId, v1.outputId); assert.deepEqual(previous[0]!.payload, original);
    const prior = rows.find(row => row.outputId === v1.outputId)!;
    assert.match(String(prior.decisionNote), /Hook 太普通/); assert.deepEqual(prior.payload, original);
    assert.equal(current.status, "PENDING");
  } finally { await database.close(); }
});

test("renderer responsive rules retain a one-column mobile/tablet view and constrain advanced raw data", async () => {
  const css = await readFile(new URL("../../apps/dashboard/public/styles.css", import.meta.url), "utf8");
  assert.match(css, /human-review\{[^}]*grid-template-columns:1fr/);
  assert.match(css, /@media\(min-width:1100px\)\{\.human-review\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /review-text\{[^}]*overflow-wrap:anywhere/);
  assert.match(css, /review-raw pre\{max-height:400px;overflow:auto/);
  assert.deepEqual(Object.keys(dictionaries.zh!).sort(), Object.keys(dictionaries.en!).sort());
});
