import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import test from "node:test";

import { DashboardDataService, employeeDisplayState, salesStatusWithWhatsAppMode,
  type SalesConsultantLiveStatus } from "../../apps/dashboard/dashboard-data.service.js";
import { OwnerSalesReadService } from "../../apps/dashboard/owner-sales-read.service.js";
import type { WhatsAppDashboardChannelService } from "../../integrations/whatsapp-cloud/dashboard-channel.service.js";
import { WhatsAppChannelPersistence } from "../../integrations/whatsapp-cloud/persistence.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";
import { createTestDatabase, markTestOpenAIConnected } from "../helpers/workflow-test-context.js";

const root = resolve(import.meta.dirname, "../..");
const read = (path: string) => readFile(resolve(root, path), "utf8");

test("D3.1-01 Sales keeps authoritative state separate from Home presentation", async () => {
  const source = await read("apps/dashboard/dashboard-data.service.ts");
  assert.match(source, /agentId === "sales-consultant"[\s\S]*state: "NOT_CONFIGURED"[\s\S]*homePresentation:[\s\S]*badgeState: "NOT_CONFIGURED"[\s\S]*footerState: "NOT_CONNECTED"[\s\S]*tone: "offline"/);
  const registry = JSON.parse(await read("config/agent-registry.json"));
  assert.equal(registry.agents.find((agent: { agentId: string }) => agent.agentId === "sales-consultant")?.status, "LIVE");
});

test("D3.1-02 approved Chinese and English copy is exact", async () => {
  const [zh, en] = await Promise.all([
    read("apps/dashboard/public/locales/zh.json").then(JSON.parse),
    read("apps/dashboard/public/locales/en.json").then(JSON.parse),
  ]);
  assert.equal(zh["status.online"], "已上线");
  assert.equal(zh["status.onlineChannelPending"], "已上线 · 待连接渠道");
  assert.equal(en["status.online"], "Online");
  assert.equal(en["status.onlineChannelPending"], "Online · Channel connection pending");
});

test("D3.1-03 Home alone opts into the Sales presentation mapping", async () => {
  const source = await read("apps/dashboard/public/app.js");
  const home = source.slice(source.indexOf("async function home()"), source.indexOf("async function team()"));
  const team = source.slice(source.indexOf("async function team()"), source.indexOf("function chatContext"));
  assert.match(home, /employeeCard\(employee, true\)/);
  assert.match(team, /data\.employees\.map\(employeeCard\)/);
  assert.match(source, /ONLINE: "status\.online"/);
  assert.match(source, /ONLINE_CHANNEL_PENDING: "status\.onlineChannelPending"/);
});

test("D3.1-04 Card structure and action stay unchanged; Home Sales opens Sales Center", async () => {
  const source = await read("apps/dashboard/public/app.js");
  const card = source.slice(source.indexOf("function employeeCard"), source.indexOf("function homeApprovalPanel"));
  for (const fragment of [
    'class="card employee-card employee-${role}"',
    'employee.agentId === "sales-consultant" ? "#/sales-center" : `#/employee/${esc(employee.agentId)}`',
    'href="#/chat/${esc(employee.agentId)}"',
    'href="${workspaceHref}"',
    'class="employee-portrait"',
    'class="employee-body"',
    'class="employee-metrics"',
    'class="card-footer"',
    't("team.openWorkspace")',
  ]) assert.ok(card.includes(fragment), fragment);
  assert.doesNotMatch(card, /Production Ready|WABA Connected/);
});

test("D3.1-05 All four installed employees and Home layout remain available", async () => {
  const registry = JSON.parse(await read("config/agent-registry.json"));
  const states = Object.fromEntries(registry.agents.map((agent: { agentId: string; status: string }) => [agent.agentId, agent.status]));
  assert.deepEqual(states, {
    "marketing-manager": "LIVE",
    "brand-ambassador": "LIVE",
    "ads-specialist": "LIVE",
    "sales-consultant": "LIVE",
  });
  const source = await read("apps/dashboard/public/app.js");
  const home = source.slice(source.indexOf("async function home()"), source.indexOf("async function team()"));
  for (const row of ["data-home-row=\"1\"", "data-home-row=\"2\"", "data-home-row=\"3\"", "data-home-row=\"4\""]) assert.ok(home.includes(row), row);
});

test("D3.1-06 Sales Center retains preview and disconnected-channel truth", async () => {
  const [ui, runtime] = await Promise.all([
    read("apps/dashboard/public/sales-center.js"),
    read("integrations/sales-consultant/local-preview-runtime.ts"),
  ]);
  assert.match(ui, /sales\.localPreview/);
  assert.match(ui, /sales\.demoOnly/);
  assert.doesNotMatch(ui + runtime, /WABA Connected|Production Ready/);
  assert.doesNotMatch(runtime, /fetch\s*\(|graph\.facebook|openai/i);
});

test("D3.1-07 historical v0.3.3 and installed v0.3.4 remain exact", async () => {
  const historical = JSON.parse(await read("integrations/sales-consultant/release-candidate.v0.3.3.integrity.json"));
  const current = JSON.parse(await read("integrations/sales-consultant/release-candidate.v0.3.4.runtime-rehydration.integrity.json"));
  assert.equal(createHash("sha256").update(await readFile(resolve(root, "integrations/sales-consultant", historical.artifact))).digest("hex"), historical.sha256);
  assert.equal(createHash("sha256").update(await readFile(resolve(root, current.candidateArtifact.path))).digest("hex"), current.candidateArtifact.sha256);
  assert.equal(JSON.parse(await read("node_modules/ai-sales-consultant-master/package.json")).version, "0.3.4");
});

// v2.3.3 (Owner P17 pattern): the Home Sales card said "未配置 / 未连接" while WhatsApp AI was replying to customers
// (ALL_AI). It now reads the live Company Brain, Provider, Sales runtime and WhatsApp Vault mode; anything short of
// a running AI mode stays at the fail-closed NOT_CONFIGURED / NOT_CONNECTED presentation (D3.1-01).
const ready: SalesConsultantLiveStatus = { readiness: "READY", runtime: "READY", companyBrain: "ACTIVE", provider: "CONNECTED",
  whatsappConnected: true, whatsappUnavailable: false };
const failClosed = { state: "NOT_CONFIGURED", label: "Not configured", tone: "offline",
  homePresentation: { badgeState: "NOT_CONFIGURED", footerState: "NOT_CONNECTED", tone: "offline" } };
const live = { state: "LIVE", label: "Live", tone: "live", homePresentation: { badgeState: "LIVE", footerState: "LIVE", tone: "live" } };
const sales = (status: SalesConsultantLiveStatus | null) => employeeDisplayState("sales-consultant", "0.3.4", "READY", "LIVE", true, true, status);

test("D3.1-08 Home Sales is LIVE only when Brain, Provider, Sales runtime and a WhatsApp AI mode are all live", async () => {
  for (const mode of ["ALL_AI", "CONTROLLED_AI"]) assert.deepEqual(sales({ ...ready, whatsappMode: mode }), live, mode);
  for (const mode of ["OFF", "RECEIVE_ONLY", "CONTROLLED_HUMAN", null]) assert.deepEqual(sales({ ...ready, whatsappMode: mode }), failClosed, String(mode));
  assert.deepEqual(sales(ready), failClosed, "WhatsApp mode unknown");
  for (const [name, change] of [["brain", { companyBrain: "NOT_CONFIGURED" }], ["provider", { provider: "NOT_CONNECTED" }],
    ["readiness", { readiness: "WAITING_FOR_REQUIREMENTS" }], ["runtime", { runtime: "NOT_READY" }],
    ["channel", { whatsappConnected: false }], ["unavailable", { whatsappUnavailable: true }]] as const)
    assert.deepEqual(sales({ ...ready, whatsappMode: "ALL_AI", ...change }), failClosed, name);
  assert.deepEqual(sales(null), failClosed, "no status source (local preview)");
  assert.equal(employeeDisplayState("sales-consultant", "0.3.4", "READY", "LIVE", true, false, { ...ready, whatsappMode: "ALL_AI" }).state,
    "OPENAI_NOT_CONNECTED", "the dashboard's own Provider check still comes first");
  assert.equal(employeeDisplayState("marketing-manager", "1.0.0", "READY", "LIVE", true, true, { ...ready, whatsappMode: "ALL_AI" }).state, "LIVE");
  assert.deepEqual(salesStatusWithWhatsAppMode(ready, { status: { state: "ALL_AI" }, unavailableCode: null }),
    { ...ready, whatsappMode: "ALL_AI", whatsappUnavailable: false });
  assert.equal(salesStatusWithWhatsAppMode(ready, { status: { state: "ALL_AI" }, unavailableCode: "OWNER_CHANNEL_RUNTIME_START_FAILED" }).whatsappUnavailable, true);
});

test("D3.1-09 Home Sales card follows the real Sales status and WhatsApp mode end to end (synthetic, offline)", async () => {
  const database = await createTestDatabase();
  try {
    const companyId = randomUUID(), connectionId = randomUUID();
    await activateSyntheticPortableCompanyBrain(database, companyId);
    await markTestOpenAIConnected(database);
    const registry = (await database.query<{ status: string; version: string }>(
      "SELECT status,package_version AS version FROM agent_registry WHERE agent_id='sales-consultant'")).rows[0];
    assert.deepEqual(registry, { status: "LIVE", version: "0.3.4" });
    await new WhatsAppChannelPersistence(database).configure({ id: connectionId, companyId, metaAppId: "10001", businessAccountId: "20001",
      wabaId: "30001", phoneNumberId: "40001", webhookPublicUrl: "https://student-home.example.test/webhooks/whatsapp",
      credentialReference: "synthetic-home-vault" });
    await database.query(`UPDATE whatsapp_channel_connections SET state='CONNECTED',transport_mode='PURE_CLOUD',
      cloud_api_confirmed_at=CURRENT_TIMESTAMP,cloud_api_confirmation_reference='SYNTHETIC_OFFLINE_TEST' WHERE id=$1`, [connectionId]);
    const aiChannel = { companyId, connectionId, core: { receiveOnly: false, replyPolicy: {} },
      controlledHumanEnabled: () => false, outboundEnabled: () => true } as unknown as WhatsAppDashboardChannelService;
    const ownerSales = new OwnerSalesReadService(database, () => aiChannel);
    let mode = "ALL_AI", unavailableCode: string | null = null, broken = false;
    const service = new DashboardDataService(database, undefined, null, null, undefined, async () => {
      if (broken) throw new Error("SYNTHETIC_STATUS_SOURCE_DOWN");
      return salesStatusWithWhatsAppMode(await ownerSales.status(), { status: { state: mode }, unavailableCode });
    });
    const card = async () => {
      const row = (await service.employees()).find(item => item.agentId === "sales-consultant")!;
      return { state: row.state, homePresentation: (row as { homePresentation?: unknown }).homePresentation };
    };
    assert.deepEqual(await card(), { state: "LIVE", homePresentation: live.homePresentation });
    mode = "CONTROLLED_AI";
    assert.deepEqual(await card(), { state: "LIVE", homePresentation: live.homePresentation });
    for (const next of ["RECEIVE_ONLY", "CONTROLLED_HUMAN", "OFF"]) {
      mode = next;
      assert.deepEqual(await card(), { state: "NOT_CONFIGURED", homePresentation: failClosed.homePresentation }, next);
    }
    mode = "ALL_AI"; unavailableCode = "OWNER_CHANNEL_RUNTIME_START_FAILED_EMERGENCY_OFF_AVAILABLE";
    assert.equal((await card()).state, "NOT_CONFIGURED", "channel failed to load");
    unavailableCode = null; broken = true;
    assert.equal((await card()).state, "NOT_CONFIGURED", "status source throws");
    broken = false;
    await database.query("UPDATE whatsapp_channel_connections SET state='CONFIGURATION_REQUIRED' WHERE id=$1", [connectionId]);
    assert.equal((await card()).state, "NOT_CONFIGURED", "channel not connected");
    const preview = new DashboardDataService(database);
    assert.equal((await preview.employees()).find(item => item.agentId === "sales-consultant")?.state, "NOT_CONFIGURED", "no resolver");
  } finally { await database.close(); }
});

test("D3.1-10 only the student cloud binds the dynamic Sales status, from the Sales status and the WhatsApp Vault", async () => {
  const server = await read("apps/dashboard/server.ts");
  assert.match(server, /options\.productionMode&&options\.studentChannelSetup\?async\(\)=>\{\s*const \[sales,waba\]=await Promise\.all\(\[ownerSales\.status\(\),options\.studentChannelSetup!\.wabaStatus\(\)\]\);\s*return salesStatusWithWhatsAppMode\(sales,waba\);\s*\}:undefined/);
  assert.match(server, /new OwnerSalesReadService\(database, options\.whatsappChannel\)/);
});
