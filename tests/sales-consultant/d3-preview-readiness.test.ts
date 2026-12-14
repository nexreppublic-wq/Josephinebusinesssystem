import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";

import { SalesDashboardAdapter } from "../../integrations/sales-consultant/dashboard-adapter.js";

const root = resolve(import.meta.dirname, "../..");
const read = (path: string) => readFile(resolve(root, path), "utf8");

async function runA(language: "zh" | "en" = "en") {
  const adapter = new SalesDashboardAdapter();
  await adapter.runDemo("SET_LANGUAGE", language);
  for (let index = 0; index < 6; index += 1) await adapter.runDemo(index === 0 ? "START_A" : "NEXT_A");
  const lead = (await adapter.listLeads())[0]!;
  return { adapter, lead, detail: (await adapter.getConversation(lead.conversation_id))! };
}

async function runBThroughSchedule(language: "zh" | "en" = "en") {
  const adapter = new SalesDashboardAdapter();
  await adapter.runDemo("SET_LANGUAGE", language);
  await adapter.runDemo("START_B");
  await adapter.runDemo("NEXT_B");
  await adapter.runDemo("NEXT_B");
  await adapter.runDemo("NEXT_B");
  const lead = (await adapter.listLeads())[0]!;
  return { adapter, lead, detail: (await adapter.getConversation(lead.conversation_id))! };
}

test("D3-01 Chinese Journey language consistent", async () => {
  const { detail } = await runA("zh");
  const customer = detail.messages.filter((message) => message.actor === "CUSTOMER");
  const ai = detail.messages.filter((message) => message.actor === "AI");
  assert.ok(customer.every((message) => /[\p{Script=Han}]/u.test(message.text)));
  assert.ok(ai.length > 0 && ai.every((message) => /[\p{Script=Han}]/u.test(message.text)));
  assert.equal(detail.lead.lead_stage, "SALES_READY");
});

test("D3-02 English Journey language consistent", async () => {
  const { detail } = await runA("en");
  const messages = detail.messages.filter((message) => ["CUSTOMER", "AI"].includes(message.actor));
  assert.ok(messages.length > 0 && messages.every((message) => !/[\p{Script=Han}]/u.test(message.text)));
});

test("D3-03 Demo data clearly fictional", () => {
  const status = new SalesDashboardAdapter().getStatus();
  assert.equal(status.demo.companyDisplayName, "Your Company");
  assert.equal(status.demo.dataClassification, "DEMO_FICTIONAL_DATA");
  assert.equal(status.productionRuntime, false);
});

test("D3-04 no TST in audience-facing demo", async () => {
  const { detail } = await runA();
  const ui = await read("apps/dashboard/public/sales-center.js");
  assert.doesNotMatch(JSON.stringify(detail), /\bTST\b/);
  assert.doesNotMatch(ui, /\bTST\b/);
  assert.match(JSON.stringify(detail), /MYR/);
});

test("D3-05 no internal IDs in primary UI", async () => {
  const ui = await read("apps/dashboard/public/sales-center.js");
  const detailsStart = ui.indexOf("<details class=\"card sales-technical\"");
  assert.ok(detailsStart > 0);
  assert.match(ui.slice(detailsStart), /lockedFields/);
  assert.match(ui, /sales\.selectedLead/);
});

test("D3-06 Journey A step mode works", async () => {
  const adapter = new SalesDashboardAdapter();
  await adapter.runDemo("START_A");
  const status = adapter.getStatus();
  assert.equal(status.demo.journeys.A.runtimeStep, 1);
  assert.equal(status.demo.journeys.A.presentationStep, 2);
  assert.equal((await adapter.listLeads()).length, 1);
});

test("D3-07 Journey A reset works", async () => {
  const adapter = new SalesDashboardAdapter(); await adapter.runDemo("START_A"); await adapter.runDemo("RESET");
  assert.equal((await adapter.listLeads()).length, 0);
  assert.equal(adapter.getStatus().demo.journeys.A.presentationStep, 0);
});

test("D3-08 Journey B step mode works", async () => {
  const adapter = new SalesDashboardAdapter(); await adapter.runDemo("START_B");
  assert.equal(adapter.getStatus().demo.journeys.B.runtimeStep, 1);
  assert.equal((await adapter.listLeads()).length, 1);
});

test("D3-09 Journey B reset works", async () => {
  const { adapter } = await runBThroughSchedule(); await adapter.runDemo("RESET");
  assert.equal((await adapter.listLeads()).length, 0);
  assert.equal(adapter.getStatus().demo.journeys.B.presentationStep, 0);
});

test("D3-10 Takeover visual state correct", async () => {
  const { adapter, detail } = await runA();
  const taken = await adapter.takeover(detail.lead.conversation_id, detail.lead.revision);
  assert.equal(taken?.lead.owner_mode, "HUMAN");
  assert.equal(taken?.ownership.can_take_over, false);
  assert.equal(taken?.ownership.can_return_to_ai, true);
  assert.equal(adapter.getStatus().demo.journeys.A.presentationStep, 14);
});

test("D3-11 AI PAUSED visible", async () => {
  const [ui, en, zh] = await Promise.all([read("apps/dashboard/public/sales-center.js"), read("apps/dashboard/public/locales/en.json"), read("apps/dashboard/public/locales/zh.json")]);
  assert.match(ui, /sales\.aiPausedShort/); assert.match(en, /AI PAUSED/); assert.match(zh, /AI 已暂停/);
});

test("D3-12 Follow-up PENDING visible", async () => {
  const { detail } = await runBThroughSchedule();
  assert.equal(detail.lead.lead_stage, "NURTURE");
  assert.equal(detail.follow_up?.status, "PENDING");
});

test("D3-13 Follow-up CANCELLED visible", async () => {
  const { adapter, lead } = await runBThroughSchedule(); await adapter.runDemo("NEXT_B");
  const detail = await adapter.getConversation(lead.conversation_id);
  assert.equal(detail?.follow_up?.status, "CANCELLED");
  assert.equal(detail?.follow_up?.ai_continues_safely, true);
});

test("D3-14 Demo reset touches Sales Preview only", async () => {
  const source = await read("integrations/sales-consultant/local-preview-runtime.ts");
  assert.doesNotMatch(source, /database|campaign|approval|truncate|delete\s+from/i);
  assert.match(source, /this\.runtime = this\.composeRuntime\(\)/);
});

test("D3-15 Home unchanged", async () => {
  const source = await read("apps/dashboard/public/app.js");
  const employeeCard = source.slice(source.indexOf("function employeeCard"), source.indexOf("function homeApprovalPanel"));
  const home = source.slice(source.indexOf("async function home()"), source.indexOf("async function team()"));
  assert.doesNotMatch(employeeCard + home, /sales-status|sales-demo|SalesDashboard/);
});

test("D3-16 All four installed agents remain available", async () => {
  const registry = JSON.parse(await read("config/agent-registry.json"));
  const states = Object.fromEntries(registry.agents.map((agent: any) => [agent.agentId, agent.status]));
  assert.deepEqual(states, { "marketing-manager": "LIVE", "brand-ambassador": "LIVE", "ads-specialist": "LIVE", "sales-consultant": "LIVE" });
});

test("D3-17 Local Preview label visible", async () => {
  const [ui, en, zh] = await Promise.all([read("apps/dashboard/public/sales-center.js"), read("apps/dashboard/public/locales/en.json"), read("apps/dashboard/public/locales/zh.json")]);
  assert.match(ui, /sales\.localPreview/); assert.match(en, /Local Preview/); assert.match(zh, /本地预览/);
});

test("D3-18 no Production calls", async () => {
  const source = await read("integrations/sales-consultant/local-preview-runtime.ts");
  assert.doesNotMatch(source, /fetch\s*\(|https?:\/\/|openai|graph\.facebook|waba/i);
});

test("D3-19 Human-approved v0.3.3 history and frozen v0.3.4 dependency remain byte-identical", async () => {
  const historical = JSON.parse(await read("integrations/sales-consultant/release-candidate.v0.3.3.integrity.json"));
  const current = JSON.parse(await read("integrations/sales-consultant/release-candidate.v0.3.4.runtime-rehydration.integrity.json"));
  assert.equal(createHash("sha256").update(await readFile(resolve(root, "integrations/sales-consultant", historical.artifact))).digest("hex"), historical.sha256);
  assert.equal(createHash("sha256").update(await readFile(resolve(root, current.candidateArtifact.path))).digest("hex"), current.candidateArtifact.sha256);
  assert.equal(JSON.parse(await read("node_modules/ai-sales-consultant-master/package.json")).version, "0.3.4");
});

test("D3-20 Desktop projector readability", async () => {
  const [ui, css] = await Promise.all([read("apps/dashboard/public/sales-center.js"), read("apps/dashboard/public/sales-center.css")]);
  assert.match(ui, /sales-handoff-alert/); assert.match(ui, /sales-demo-milestones/); assert.match(ui, /sales-rehearsal/);
  assert.match(css, /grid-template-columns:minmax\(0,1\.45fr\)/); assert.match(css, /@media\(max-width:1050px\)/); assert.match(css, /@media\(max-width:640px\)/);
});
