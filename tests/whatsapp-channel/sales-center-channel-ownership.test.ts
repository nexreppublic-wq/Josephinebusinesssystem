import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import { applyDevelopmentMigrations } from "../../database/dev/migration-runner.js";
import type { SalesProductionChannelPort } from "../../integrations/sales-consultant/production-channel-port.js";
import { WhatsAppProductionChannelCore } from "../../integrations/whatsapp-cloud/channel-core.js";
import { WhatsAppChannelPersistence } from "../../integrations/whatsapp-cloud/persistence.js";
import { WhatsAppDashboardChannelService } from "../../integrations/whatsapp-cloud/dashboard-channel.service.js";
import { whatsappDashboardHttp } from "../../apps/dashboard/whatsapp-channel-http.js";
import { OwnerSalesReadService } from "../../apps/dashboard/owner-sales-read.service.js";
import type { NormalizedWhatsAppEvent } from "../../schemas/whatsapp/v1/channel.schema.js";
import { OwnerSalesHandoffReasons } from "../../integrations/sales-consultant/owner-active-brain-whatsapp-sales-port.js";
import { StudentCloudSalesHandoffReasons } from "../../integrations/sales-consultant/owner-whatsapp-sales-port.js";

// Owner v2.3.3 WABA test on the new site: the customer detail page (#/sales-center/<id>) answered "Human takeover"
// with PRODUCTION_CHANNEL_NOT_CONNECTED while the Inbox takeover worked, and real WhatsApp customers carried the
// "Fictional demo lead" label. Synthetic only: in-memory PGlite, stub Sales port, no network.
const origin = "https://student.test.invalid";

async function fixture() {
  const db = await PGliteDatabase.memory();
  await applyDevelopmentMigrations(db);
  const persistence = new WhatsAppChannelPersistence(db);
  const connectionId = await persistence.configure({ id: randomUUID(), companyId: "synthetic-company", metaAppId: "10001",
    businessAccountId: "20001", wabaId: "30001", phoneNumberId: "40001", displayPhoneNumber: null,
    credentialReference: "synthetic-vault-reference", webhookPublicUrl: "https://synthetic.invalid/webhooks/whatsapp" });
  await db.query("UPDATE whatsapp_channel_connections SET state='CONNECTED',coexistence_evidence_at=CURRENT_TIMESTAMP WHERE id=$1", [connectionId]);
  // Test double, not a certified Frozen Sales adapter: it hands the customer to a Human and authorizes the Owner's commands.
  const sales: SalesProductionChannelPort = {
    async processInboundCustomerMessage() { return { outcome: "HANDOFF_REQUESTED", providerCallCount: 0, groundedOutboundReply: null,
      handoff: { reason: "BRAIN_INFO_MISSING" } }; },
    async inspectCurrentOwnership() { return null; },
    async requestHumanTakeover() { return { authorized: true, reasonCode: null }; },
    async requestReturnToAi() { return { authorized: true, reasonCode: null }; },
  };
  const core = new WhatsAppProductionChannelCore(persistence, sales);
  const channel = new WhatsAppDashboardChannelService(core, "synthetic-company", connectionId, () => true);
  const event: NormalizedWhatsAppEvent = { schemaVersion: "1.0.0", kind: "MESSAGE", externalEventId: "sales-center-1",
    dedupeKey: "synthetic:sales-center-1", payloadSha256: "a".repeat(64),
    account: { wabaId: "30001", phoneNumberId: "40001", displayPhoneNumber: null },
    occurredAt: new Date().toISOString(), customer: { waId: "6591234567", displayName: "Synthetic Real Customer" },
    message: { type: "text", supported: true, text: "Synthetic inbound", contextExternalMessageId: null } };
  await core.process((await persistence.claim([event]))[0]!.eventId);
  return { db, channel, sales: new OwnerSalesReadService(db, channel), routes: whatsappDashboardHttp(channel, () => true) };
}

// Calls the real /api/sales-channel/* handler (Owner check is the injected predicate; Origin check is real).
async function channelCall(routes: ReturnType<typeof whatsappDashboardHttp>, path: string, init: { method?: string; body?: string }) {
  const request = Readable.from(init.body ? [Buffer.from(init.body)] : []) as unknown as IncomingMessage;
  Object.assign(request, { method: init.method ?? "GET", url: path,
    headers: { host: "student.test.invalid", origin, "content-type": "application/json" } });
  let status = 0, body = "";
  const response = { headersSent: false, writeHead(code: number) { status = code; return response; },
    end(value?: string) { if (value) body += value; }, destroy() {} };
  assert.equal(await routes(request, response as unknown as ServerResponse, new URL(path, origin)), true);
  return { status, value: body ? JSON.parse(body) : null };
}

// The page escapes text through a DOM span; this stand-in does the same escaping without a browser.
const escapes: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };
(globalThis as { document?: unknown }).document ??= { createElement: () => {
  let text = "";
  return { set textContent(value: string) { text = value; }, get innerHTML() { return text.replace(/[&<>]/g, c => escapes[c]!); } };
} };

// Minimal stand-in for the page: records the HTML and the click/submit handlers the Sales Center binds.
function fakeApp() {
  const handlers = new Map<string, (event: unknown) => Promise<void>>();
  const app = { innerHTML: "", handlers,
    querySelectorAll: () => [],
    // Only an element the page actually rendered (its data- attribute is in the HTML) is found.
    querySelector(selector: string) {
      const attribute = /^\[(data-[a-z-]+)\]$/.exec(selector)?.[1];
      if (!attribute || !new RegExp(`\\s${attribute}[\\s=>]`).test(app.innerHTML)) return null;
      return { addEventListener: (_type: string, handler: (event: unknown) => Promise<void>) => { handlers.set(selector, handler); } };
    } };
  return app;
}

async function mountedSalesCenter(f: Awaited<ReturnType<typeof fixture>>, encodedId: string | null) {
  const zh = JSON.parse(await readFile(new URL("../../apps/dashboard/public/locales/zh.json", import.meta.url), "utf8")) as Record<string, string>;
  const t = (key: string, values: Record<string, unknown> = {}) => (zh[key] ?? key).replace(/\{(\w+)\}/g, (_m, name) => String(values[name] ?? ""));
  const calls: { path: string; method: string; body: unknown }[] = [];
  const api = async (path: string, init: { method?: string; body?: string } = {}) => {
    const method = init.method ?? "GET";
    calls.push({ path, method, body: init.body ? JSON.parse(init.body) : null });
    if (path.startsWith("/api/sales-channel/")) {
      const result = await channelCall(f.routes, path, init);
      if (result.status >= 400) throw new Error(result.value?.code ?? `HTTP_${result.status}`);
      return result.value;
    }
    if (method !== "GET") throw new Error("PRODUCTION_CHANNEL_NOT_CONNECTED"); // what the legacy /api/sales POST answers in production
    if (path === "/api/sales/status") return f.sales.status();
    if (path === "/api/sales/leads") return f.sales.leads();
    if (path === "/api/sales/handoffs") return f.sales.handoffs();
    const match = path.match(/^\/api\/sales\/conversations\/([^/]+)$/);
    if (match) return f.sales.conversation(decodeURIComponent(match[1]!));
    throw new Error("NOT_USED_IN_THIS_TEST");
  };
  const notices: string[] = [];
  const app = fakeApp();
  const { mountSalesCenter } = await import("../../apps/dashboard/public/sales-center.js");
  await mountSalesCenter({ app, api, language: "zh", t, notify: (message: string) => notices.push(message) }, encodedId);
  return { app, calls, notices };
}

test("a real WhatsApp lead is labelled as a real customer and its detail page knows it is a channel conversation", async () => {
  const f = await fixture();
  try {
    const [lead] = await f.sales.leads();
    assert.equal(lead?.channel_conversation, true);
    const inbox = await f.channel.conversation(String(lead!.conversation_id), { authenticated: true, companyId: "synthetic-company", reference: "synthetic-owner" });
    assert.equal(lead!.revision, inbox.revision, "the Sales Center revision is the Inbox ownership revision");
    assert.equal((await f.sales.conversation(String(lead!.conversation_id)))?.lead.channel_conversation, true);

    const list = await mountedSalesCenter(f, null);
    assert.match(list.app.innerHTML, /真实客户/);
    assert.doesNotMatch(list.app.innerHTML, /虚构演示客户/);
    assert.match(list.app.innerHTML, /Synthetic Real Customer/);
    // Handoff queue card: the reason is shown in Chinese, not as the raw code.
    assert.match(list.app.innerHTML, /<p>公司大脑缺少这项资料<\/p>/);
    assert.doesNotMatch(list.app.innerHTML, /Brain Info Missing/);
  } finally { await f.db.close(); }
});

test("detail page Human takeover and Return to AI use the Inbox channel route, not the legacy production 409", async () => {
  const f = await fixture();
  try {
    const [lead] = await f.sales.leads();
    const id = String(lead!.conversation_id);
    assert.equal(lead!.owner_mode, "WAITING_HUMAN");

    const waiting = await mountedSalesCenter(f, encodeURIComponent(id));
    assert.match(waiting.app.innerHTML, /<h2>公司大脑缺少这项资料<\/h2>/, "the handoff card heading is the Chinese reason");
    const takeover = waiting.app.handlers.get("[data-sales-takeover]");
    assert.ok(takeover, "the WAITING_HUMAN detail page shows the takeover button");
    const button = { disabled: false, dataset: { revision: String(lead!.revision) } };
    await takeover!({ currentTarget: button });
    const takeoverCall = waiting.calls.find(call => call.method === "POST");
    assert.deepEqual(takeoverCall, { path: `/api/sales-channel/conversations/${id}/takeover`, method: "POST",
      body: { expectedRevision: lead!.revision } });
    assert.deepEqual(waiting.notices, ["人工接手已完成。"]);
    const human = (await f.sales.leads())[0]!;
    assert.equal(human.owner_mode, "HUMAN");

    const humanPage = await mountedSalesCenter(f, encodeURIComponent(id));
    const returnToAi = humanPage.app.handlers.get("[data-sales-return]");
    assert.ok(returnToAi, "the HUMAN detail page shows the Return to AI form");
    const form = {};
    const originalFormData = globalThis.FormData;
    globalThis.FormData = class { get() { return "Synthetic resolved by Owner"; } } as unknown as typeof FormData;
    try { await returnToAi!({ preventDefault() {}, currentTarget: form }); }
    finally { globalThis.FormData = originalFormData; }
    const returnCall = humanPage.calls.find(call => call.method === "POST");
    assert.deepEqual(returnCall, { path: `/api/sales-channel/conversations/${id}/resume`, method: "POST",
      body: { expectedRevision: human.revision, reason: "Synthetic resolved by Owner" } });
    assert.equal((await f.sales.leads())[0]!.owner_mode, "AI");
    assert.ok(!humanPage.notices.some(notice => /PRODUCTION_CHANNEL_NOT_CONNECTED/.test(notice)));
  } finally { await f.db.close(); }
});

test("the handoff card and queue card keep dark text on their light surface in every theme", async () => {
  const css = await readFile(new URL("../../apps/dashboard/public/sales-center.css", import.meta.url), "utf8");
  const rule = (selector: string) => css.split("}").map(part => part.trim()).find(part => part.startsWith(`${selector}{`)) ?? "";
  for (const selector of [".sales-handoff-alert h2", ".sales-queue-card h3", ".sales-queue-card p"]) {
    assert.match(rule(selector), /color:#[0-9a-f]{6}/i, `${selector} has its own dark color instead of inheriting the theme ink`);
  }
  assert.match(rule(".sales-handoff-alert"), /background:linear-gradient\(105deg,#fff4e9,#fffaf6\)/);
  assert.match(rule(".sales-queue-card"), /background:#fff9f3/);
});

test("every handoff reason the Sales Center can show has its own Chinese and English label", async () => {
  const read = async (name: string) => JSON.parse(await readFile(new URL(`../../apps/dashboard/public/locales/${name}.json`, import.meta.url), "utf8")) as Record<string, string>;
  const [zh, en] = [await read("zh"), await read("en")];
  // Reasons the two WhatsApp Sales ports return, the queue default, and the channel's own WAITING_HUMAN reasons.
  const reasons = [...new Set([...OwnerSalesHandoffReasons, ...StudentCloudSalesHandoffReasons, "MANDATORY_HUMAN_SIGNAL",
    "DASHBOARD_HUMAN_TAKEOVER", "HUMAN_TAKEOVER_DISPATCH_UNRESOLVED", "COEXISTENCE_HUMAN_PHONE_MESSAGE_ECHO",
    "UNEXPECTED_COEXISTENCE_HUMAN_PHONE_MESSAGE_ECHO"])];
  for (const reason of reasons) {
    const key = `sales.value.${reason}`;
    assert.ok(zh[key] && /\p{Script=Han}/u.test(zh[key]!), `${key} has a Chinese label`);
    assert.ok(en[key] && en[key] !== reason, `${key} has an English label`);
  }
  assert.equal(zh["sales.value.BRAIN_INFO_MISSING"], "公司大脑缺少这项资料");
});
