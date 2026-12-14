import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";

import { SalesHttpController } from "../../apps/dashboard/sales-http.js";
import { SalesCommandError } from "../../integrations/sales-consultant/command-bridge.js";
import { SalesDashboardAdapter } from "../../integrations/sales-consultant/dashboard-adapter.js";

const root = resolve(import.meta.dirname, "../..");
const read = (path: string) => readFile(resolve(root, path), "utf8");

async function journeyA(adapter = new SalesDashboardAdapter()) {
  for (let index = 0; index < 6; index += 1) await adapter.runDemo(index === 0 ? "START_A" : "NEXT_A");
  const lead = (await adapter.listLeads())[0]!;
  return { adapter, lead, detail: (await adapter.getConversation(lead.conversation_id))! };
}

async function journeyB(adapter = new SalesDashboardAdapter()) {
  await adapter.runDemo("START_B");
  await adapter.runDemo("NEXT_B");
  await adapter.runDemo("NEXT_B");
  await adapter.runDemo("NEXT_B");
  const scheduled = (await adapter.listLeads())[0]!;
  const scheduledDetail = (await adapter.getConversation(scheduled.conversation_id))!;
  await adapter.runDemo("NEXT_B");
  const final = (await adapter.getConversation(scheduled.conversation_id))!;
  return { adapter, scheduled, scheduledDetail, final };
}

test("D2-01 Sales Center route works", async () => {
  const [app, server] = await Promise.all([read("apps/dashboard/public/app.js"), read("apps/dashboard/server.ts")]);
  assert.match(app, /route === "sales-center"[^\n]+mountSalesCenter/);
  assert.match(server, /\/api\/sales\/status/);
});

test("D2-02 Home unchanged", async () => {
  const source = await read("apps/dashboard/public/app.js");
  const employeeCard = source.slice(source.indexOf("function employeeCard"), source.indexOf("function homeApprovalPanel"));
  const home = source.slice(source.indexOf("async function home()"), source.indexOf("async function team()"));
  assert.doesNotMatch(employeeCard, /SalesDashboard|mountSales/);
  assert.match(employeeCard, /employee\.agentId === "sales-consultant" \? "#\/sales-center"/);
  assert.doesNotMatch(home, /SalesDashboard|mountSales|sales-center/);
});

test("D2-03 other 3 agent pages unchanged", async () => {
  const source = await read("apps/dashboard/public/app.js");
  assert.match(source, /if\(id==="sales-consultant"\)\{await mountSalesEmployee/);
  assert.doesNotMatch(source, /if\(id==="(?:marketing-manager|brand-ambassador|ads-specialist)"\).*mountSales/);
});

test("D2-04 Lead List reads authoritative state", async () => {
  const adapter = new SalesDashboardAdapter();
  await adapter.runDemo("START_A");
  await adapter.runDemo("NEXT_A");
  const lead = (await adapter.listLeads())[0]!;
  assert.equal(lead.lead_stage, "ENGAGED");
  assert.equal(lead.intent, "PRICE_QUERY");
  assert.equal(lead.owner_mode, "AI");
});

test("D2-05 8 Locked Fields map correctly", async () => {
  const adapter = new SalesDashboardAdapter(); await adapter.runDemo("START_A");
  const lead = (await adapter.listLeads())[0]!;
  for (const key of ["contact_id", "conversation_id", "lead_stage", "intent", "owner_mode", "handoff_reason", "next_follow_up_at", "last_message_at"]) assert.ok(key in lead, key);
});

test("D2-06 Conversation Timeline", async () => {
  const adapter = new SalesDashboardAdapter(); await adapter.runDemo("START_A");
  const lead = (await adapter.listLeads())[0]!; const detail = await adapter.getConversation(lead.conversation_id);
  assert.deepEqual(detail?.messages.map((message) => message.actor), ["CUSTOMER", "AI"]);
});

test("D2-07 Customer Summary separation", async () => {
  const { detail } = await journeyA();
  assert.deepEqual(Object.keys(detail.customer_summary).sort(), ["customer_supplied_information", "grounded_company_facts", "handoff_reason", "questions_and_objections", "suggested_human_next_step", "system_decisions", "unconfirmed_business_facts"].sort());
  assert.ok(detail.customer_summary.customer_supplied_information.length > 0);
  assert.ok(detail.customer_summary.grounded_company_facts.length > 0);
  assert.equal("intent_event_id" in detail.customer_summary.system_decisions, false);
  assert.equal(detail.customer_summary.questions_and_objections.some((item)=>item.includes("mock-inbound")),false);
});

test("D2-08 Handoff Queue", async () => {
  const { adapter, lead } = await journeyA(); const queue = await adapter.listHandoffs();
  assert.equal(queue.length, 1); assert.equal(queue[0]?.lead.conversation_id, lead.conversation_id);
});

test("D2-09 Take Over uses command bridge", async () => {
  const { adapter, detail } = await journeyA(); const result = await adapter.takeover(detail.lead.conversation_id, detail.lead.revision);
  assert.equal(result?.lead.owner_mode, "HUMAN"); assert.equal(result?.handoff?.accepted_by, "dashboard-preview-operator");
});

test("D2-10 browser cannot spoof operator", async () => {
  const controller = new SalesHttpController();
  for (let index = 0; index < 6; index += 1) await controller.demo({ action: index === 0 ? "START_A" : "NEXT_A" });
  const lead = (await controller.leads())[0]!;
  const result = await controller.takeover(lead.conversation_id, { expectedRevision: lead.revision, operator_id: "browser-forged" });
  assert.equal(result?.handoff?.accepted_by, "dashboard-preview-operator");
});

test("D2-11 Return to AI requires HUMAN + reason", async () => {
  const { adapter, detail } = await journeyA(); const human = (await adapter.takeover(detail.lead.conversation_id, detail.lead.revision))!;
  await assert.rejects(() => adapter.returnToAi(human.lead.conversation_id, human.lead.revision, ""), SalesCommandError);
  const returned = await adapter.returnToAi(human.lead.conversation_id, human.lead.revision, "Human review complete");
  assert.equal(returned?.lead.owner_mode, "AI");
});

test("D2-12 WAITING_HUMAN cannot Return directly", async () => {
  const { adapter, detail } = await journeyA();
  await assert.rejects(() => adapter.returnToAi(detail.lead.conversation_id, detail.lead.revision, "Skip takeover"), /Only a human-owned/);
});

test("D2-13 HUMAN displays AI PAUSED", async () => {
  const [ui, en, zh] = await Promise.all([read("apps/dashboard/public/sales-center.js"), read("apps/dashboard/public/locales/en.json"), read("apps/dashboard/public/locales/zh.json")]);
  assert.match(ui, /sales\.aiPaused/); assert.match(en, /AI PAUSED/); assert.match(zh, /AI 已暂停/);
});

test("D2-14 Follow-up visibility", async () => {
  const { scheduled, scheduledDetail } = await journeyB();
  assert.ok(scheduled.next_follow_up_at); assert.equal(scheduledDetail.follow_up?.status, "PENDING"); assert.equal(scheduledDetail.follow_up?.attempt_number, 1);
});

test("D2-15 Journey A full Dashboard flow", async () => {
  const { adapter, detail } = await journeyA();
  assert.equal(detail.lead.lead_stage, "SALES_READY"); assert.equal(detail.lead.intent, "PURCHASE_INTENT"); assert.equal(detail.lead.owner_mode, "WAITING_HUMAN");
  const human = await adapter.takeover(detail.lead.conversation_id, detail.lead.revision); assert.equal(human?.lead.owner_mode, "HUMAN");
});

test("D2-16 Journey B full Dashboard flow", async () => {
  const { scheduledDetail, final } = await journeyB();
  assert.equal(scheduledDetail.follow_up?.status, "PENDING"); assert.equal(final.follow_up?.status, "CANCELLED"); assert.equal(final.lead.owner_mode, "AI");
  assert.equal(final.messages.filter((message) => message.actor === "AI").length, 4);
  assert.match(await read("apps/dashboard/public/sales-center.js"), /keepDetail=button\.dataset\.salesDemo/);
});

test("D2-17 stale revision command rejected", async () => {
  const { adapter, detail } = await journeyA();
  await assert.rejects(() => adapter.takeover(detail.lead.conversation_id, detail.lead.revision - 1), /Conversation changed/);
});

test("D2-18 cross-company read leakage = 0", async () => {
  const { adapter, lead } = await journeyA();
  assert.deepEqual(await adapter.listLeads("another-company"), []); assert.equal(await adapter.getConversation(lead.conversation_id, "another-company"), null);
});

test("D2-19 Demo controls local-only", () => {
  const status = new SalesDashboardAdapter().getStatus();
  assert.equal(status.integration, "LOCAL_PREVIEW"); assert.equal(status.productionRuntime, false); assert.equal(status.whatsappConnected, false); assert.equal(status.crmConnected, false);
});

test("D2-20 no Production calls", async () => {
  const source = await read("integrations/sales-consultant/local-preview-runtime.ts");
  assert.doesNotMatch(source, /fetch\s*\(|https?:\/\/|openai|graph\.facebook|waba/i);
});

test("D2-21 no Dashboard direct owner mutation", async () => {
  const source = await read("integrations/sales-consultant/command-bridge.ts");
  assert.match(source, /acceptHandoff/); assert.match(source, /returnToAi/); assert.doesNotMatch(source, /owner_mode\s*=/);
});

test("D2-22 historical v0.3.3 and installed v0.3.4 package integrity are exact", async () => {
  const historical = JSON.parse(await read("integrations/sales-consultant/release-candidate.v0.3.3.integrity.json"));
  const current = JSON.parse(await read("integrations/sales-consultant/release-candidate.v0.3.4.runtime-rehydration.integrity.json"));
  const historicalArtifact = await readFile(resolve(root, "integrations/sales-consultant", historical.artifact));
  const currentArtifact = await readFile(resolve(root, current.candidateArtifact.path));
  const installed = JSON.parse(await read("node_modules/ai-sales-consultant-master/package.json"));
  assert.equal(createHash("sha256").update(historicalArtifact).digest("hex"), historical.sha256);
  assert.equal(createHash("sha256").update(currentArtifact).digest("hex"), current.candidateArtifact.sha256);
  assert.equal(installed.version, "0.3.4");
});

test("D2-23 Chinese UI", async () => {
  const locale = JSON.parse(await read("apps/dashboard/public/locales/zh.json"));
  for (const key of ["sales.title", "sales.takeover", "sales.returnToAi", "sales.customerSupplied", "sales.aiPaused"]) assert.ok(locale[key]);
});

test("D2-24 English UI", async () => {
  const locale = JSON.parse(await read("apps/dashboard/public/locales/en.json"));
  for (const key of ["sales.title", "sales.takeover", "sales.returnToAi", "sales.customerSupplied", "sales.aiPaused"]) assert.ok(locale[key]);
});

test("D2-25 Desktop responsive", async () => {
  const css = await read("apps/dashboard/public/sales-center.css"); assert.match(css, /sales-columns\{display:grid;grid-template-columns:/);
});

test("D2-26 Tablet responsive", async () => {
  const css = await read("apps/dashboard/public/sales-center.css"); assert.match(css, /@media\(max-width:1050px\)/);
});

test("D2-27 Mobile responsive", async () => {
  const css = await read("apps/dashboard/public/sales-center.css"); assert.match(css, /@media\(max-width:640px\)/); assert.match(css, /sales-detail-grid\{grid-template-columns:1fr/);
});
