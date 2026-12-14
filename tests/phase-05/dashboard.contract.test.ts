import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { AgentPackageLoader } from "../../core/agent-packages/agent-package-loader.js";
import { MarketingManagerRuntimeAdapter } from "../../core/agent-runtime/adapters/marketing-manager-runtime.adapter.js";
import { ControlledTestProviderAdapter } from "../../core/agent-runtime/providers/controlled-test-provider.adapter.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import { DashboardDataService } from "../../apps/dashboard/dashboard-data.service.js";
import { createDashboardServer } from "../../apps/dashboard/server.js";
import { campaignBrief, companyBrainContent } from "../fixtures/phase-04.js";
import { createBaseWorkflow, createTestDatabase, TEST_NOW } from "../helpers/workflow-test-context.js";

const projectRoot = fileURLToPath(new URL("../../", import.meta.url));

async function activeRuntime() {
  const database = await createTestDatabase();
  const base = await createBaseWorkflow(database);
  const brains = new CompanyBrainRuntimeService(database, { now: () => TEST_NOW });
  const draft = await brains.createDraft(base.companyBrainId, companyBrainContent("Dashboard"));
  await brains.activate(base.companyBrainId, draft.versionNumber);
  const adapter = new MarketingManagerRuntimeAdapter(
    database,
    new AgentPackageLoader(projectRoot),
    "agents/marketing-manager",
    new ControlledTestProviderAdapter(() => campaignBrief("Dashboard")),
  );
  const execution = await base.engine.runAgentTask(base.marketingTaskId, adapter);
  return { database, base, execution };
}

async function apiServer() {
  const context = await activeRuntime();
  const server = createDashboardServer(context.database);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind.");
  return { ...context, server, baseUrl: `http://127.0.0.1:${address.port}` };
}

test("dashboard reads real workflow data and derives honest employee availability", async () => {
  const context = await activeRuntime();
  try {
    const service = new DashboardDataService(context.database, () => TEST_NOW);
    const home = await service.home();
    assert.deepEqual(home.counts, { campaigns: 1, openTasks: 1, pendingApprovals: 1 });
    const states = new Map(home.employees.map((employee) => [employee.agentId, employee.state]));
    assert.equal(states.get("marketing-manager"), "OPENAI_NOT_CONNECTED");
    assert.equal(states.get("brand-ambassador"), "OPENAI_NOT_CONNECTED");
    assert.equal(states.get("ads-specialist"), "OPENAI_NOT_CONNECTED");
    assert.equal(states.get("sales-consultant"), "OPENAI_NOT_CONNECTED");
    assert.equal((await service.approvals()).length, 1);
    const brain = await service.companyBrain() as Record<string, unknown> | null;
    assert.equal(brain?.versionStatus, "ACTIVE");
    const ads = await service.adsCenter();
    // Dashboard-layer state, not the Ads package manifest: READ comes from /api/meta/connection,
    // and without a configured student controlled write the server reports NOT_CONFIGURED.
    assert.deepEqual(ads.metaExecution, { readSource: "/api/meta/connection", controlledWrite: "NOT_CONFIGURED", launch: "NOT_OPEN" });
  } finally { await context.database.close(); }
});

test("Ask routes a status query without creating campaign work", async () => {
  const database = await createTestDatabase();
  try {
    const before = await database.query<{ count: number }>("SELECT count(*)::int AS count FROM tasks");
    const result = await new DashboardDataService(database, () => TEST_NOW).saveAskCommand({ message: "What is the team status?" });
    const messages = await database.query<{ senderType: string }>(
      `SELECT sender_type AS "senderType" FROM messages WHERE conversation_id = $1 ORDER BY created_at, id`,
      [result.conversationId],
    );
    const after = await database.query<{ count: number }>("SELECT count(*)::int AS count FROM tasks");
    assert.deepEqual(messages.rows.map((row) => row.senderType).sort(), ["HUMAN", "SYSTEM"]);
    assert.equal(after.rows[0]?.count, before.rows[0]?.count);
    assert.equal(result.decision.nextAction, "ANSWER_STATUS");
  } finally { await database.close(); }
});

test("dashboard API exposes live records and Request Revision uses the real Approval Gate", async () => {
  const context = await apiServer();
  try {
    const approvalResponse = await fetch(`${context.baseUrl}/api/approvals`);
    assert.equal(approvalResponse.status, 200);
    const approvals = await approvalResponse.json() as Array<{ id: string; status: string }>;
    assert.equal(approvals[0]?.status, "PENDING");
    const response = await fetch(`${context.baseUrl}/api/approvals/${context.execution.approvalId}/decision`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "REQUEST_REVISION", note: "Strengthen the opening message." }),
    });
    assert.equal(response.status, 200);
    const state = await context.database.query<{ approval: string; task: string; note: string; handoffs: number }>(
      `SELECT approvals.status AS approval, tasks.status AS task, approvals.decision_note AS note,
        (SELECT count(*)::int FROM handoffs WHERE campaign_id = tasks.campaign_id) AS handoffs
       FROM approvals JOIN agent_outputs ON agent_outputs.id = approvals.subject_id
       JOIN tasks ON tasks.id = agent_outputs.task_id WHERE approvals.id = $1`, [context.execution.approvalId],
    );
    assert.deepEqual(state.rows[0], { approval: "REQUEST_REVISION", task: "READY",
      note: "Strengthen the opening message.", handoffs: 0 });
  } finally {
    await new Promise<void>((resolve) => context.server.close(() => resolve()));
    await context.database.close();
  }
});

test("Approve uses the real gate and advances only inside the isolated contract database", async () => {
  const context = await activeRuntime();
  try {
    const result = await new DashboardDataService(context.database, () => TEST_NOW)
      .decideApproval(context.execution.approvalId, { action: "APPROVE", note: "Ready for the next stage." });
    assert.equal(result.decision, "APPROVED");
    assert.ok(result.handoffId);
    assert.ok(result.nextTaskId);
    const state = await context.database.query<{ approval: string; handoffs: number; brandTasks: number }>(
      `SELECT status AS approval,
        (SELECT count(*)::int FROM handoffs WHERE approval_id = approvals.id) AS handoffs,
        (SELECT count(*)::int FROM tasks WHERE campaign_id = approvals.campaign_id AND assigned_agent_id = 'brand-ambassador') AS "brandTasks"
       FROM approvals WHERE id = $1`, [context.execution.approvalId],
    );
    assert.deepEqual(state.rows[0], { approval: "APPROVED", handoffs: 1, brandTasks: 1 });
  } finally { await context.database.close(); }
});

test("New Campaign action uses the real workflow boundary", async () => {
  const database = await createTestDatabase();
  try {
    await createBaseWorkflow(database);
    const before = await database.query<{ campaigns: number; tasks: number }>(
      `SELECT (SELECT count(*)::int FROM campaigns) AS campaigns, (SELECT count(*)::int FROM tasks) AS tasks`,
    );
    const result = await new DashboardDataService(database, () => TEST_NOW).createCampaign({
      name: "Preview Launch", objective: "Promote the next training programme.",
    });
    const after = await database.query<{ campaigns: number; tasks: number; marketingTasks: number }>(
      `SELECT (SELECT count(*)::int FROM campaigns) AS campaigns, (SELECT count(*)::int FROM tasks) AS tasks,
        (SELECT count(*)::int FROM tasks WHERE campaign_id = $1 AND assigned_agent_id = 'marketing-manager') AS "marketingTasks"`,
      [result.campaignId],
    );
    assert.equal(after.rows[0]?.campaigns, (before.rows[0]?.campaigns ?? 0) + 1);
    assert.equal(after.rows[0]?.tasks, (before.rows[0]?.tasks ?? 0) + 1);
    assert.equal(after.rows[0]?.marketingTasks, 1);
  } finally { await database.close(); }
});

test("V2 shell includes complete navigation and mobile, tablet, and desktop layouts", async () => {
  const [html, css, client, zhRaw, enRaw] = await Promise.all([
    readFile(new URL("../../apps/dashboard/public/index.html", import.meta.url), "utf8"),
    readFile(new URL("../../apps/dashboard/public/styles.css", import.meta.url), "utf8"),
    readFile(new URL("../../apps/dashboard/public/app.js", import.meta.url), "utf8"),
    readFile(new URL("../../apps/dashboard/public/locales/zh.json", import.meta.url), "utf8"),
    readFile(new URL("../../apps/dashboard/public/locales/en.json", import.meta.url), "utf8"),
  ]);
  for (const view of ["home", "team", "chat", "campaigns", "campaignNew", "campaign", "tasks", "approvals", "brain", "employee", "marketing", "usage", "settings"]) {
    assert.match(client, new RegExp(`function ${view}\\b|async function ${view}\\b`));
  }
  for (const route of ["home", "team", "chat", "campaigns", "tasks", "approvals", "brain", "marketing", "content-library", "ads-center", "sales-center", "crm", "analytics", "usage", "settings"]) {
    assert.match(html, new RegExp(`#/${route}`));
  }
  assert.match(css, /@media\(min-width:720px\)/);
  assert.match(css, /@media\(min-width:1100px\)/);
  assert.match(css, /\.bottom-nav\{position:fixed/);
  assert.match(client, /localStorage\.setItem\("nexrep-dashboard-language"/);
  assert.doesNotMatch(`${html}\n${css}\n${client}\n${zhRaw}\n${enRaw}`, /Student Owner|OPENAI_API_KEY|AI_PROVIDER_API_KEY|sk-[A-Za-z0-9_-]{12,}/i);
  const zh = JSON.parse(zhRaw) as Record<string, unknown>;
  const en = JSON.parse(enRaw) as Record<string, unknown>;
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
  const literalKeys = [...client.matchAll(/\bt\("([^"]+)"/g)].map((match) => match[1]);
  for (const key of literalKeys) {
    assert.ok(key && key in zh, `Chinese locale is missing ${String(key)}`);
    assert.ok(key && key in en, `English locale is missing ${String(key)}`);
  }
});

test("V4 keeps profile photos configurable and routes priority approval actions through the real gate", async () => {
  const [html, css, client] = await Promise.all([
    readFile(new URL("../../apps/dashboard/public/index.html", import.meta.url), "utf8"),
    readFile(new URL("../../apps/dashboard/public/styles.css", import.meta.url), "utf8"),
    readFile(new URL("../../apps/dashboard/public/app.js", import.meta.url), "utf8"),
  ]);
  assert.match(html, /id="bottom-approval-count"/);
  assert.match(client, /nexrep-dashboard-profile-photo/);
  const settings = await readFile(new URL("../../apps/dashboard/public/settings.js", import.meta.url), "utf8");
  assert.match(settings, /profile-photo-input/);
  assert.match(settings, /profile-photo-remove/);
  // Final Human-confirmed Home order supersedes the earlier approval-first proposal.
  assert.match(client, /home\.teamTitle[\s\S]*homeApprovalPanel\(data\.approvals\)/);
  assert.match(client, /data-home-approval="APPROVE"/);
  assert.match(client, /data-home-approval="REQUEST_REVISION"/);
  assert.match(client, /\/api\/approvals\/\$\{button\.dataset\.id\}\/decision/);
  assert.match(css, /box-shadow:inset 3px 0 0 var\(--teal-bright\)/);
  assert.match(css, /\.employee-portrait img,.employee-ads \.employee-portrait img\{[^}]*object-fit:contain/);
});

test("branding, user, budget, and four employee avatar slots are configuration-driven", async () => {
  const configRaw = await readFile(new URL("../../config/dashboard.config.json", import.meta.url), "utf8");
  const config = JSON.parse(configRaw) as {
    productName: string; profile: { displayName: string }; usage: { monthlyBudgetTarget: number };
    employeeAvatars: Record<string, string>;
  };
  assert.equal(config.productName, "Your Company AI Business System");
  assert.notEqual(config.profile.displayName, "Student Owner");
  assert.equal(config.usage.monthlyBudgetTarget, 20);
  for (const agentId of ["marketing-manager", "brand-ambassador", "ads-specialist", "sales-consultant"]) {
    const webPath = config.employeeAvatars[agentId];
    assert.ok(webPath?.startsWith("/assets/employees/"));
    const asset = await readFile(new URL(`../../apps/dashboard/public${webPath}`, import.meta.url));
    assert.ok(asset.byteLength > 100_000);
  }
  assert.doesNotMatch(configRaw, /OPENAI_API_KEY|AI_PROVIDER_API_KEY|sk-[A-Za-z0-9_-]{12,}/i);
});
