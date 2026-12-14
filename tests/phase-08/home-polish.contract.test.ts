import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { bindChatKeyboard } from "../../apps/dashboard/public/chat-keyboard.js";
import { runInNewContext } from "node:vm";
import { randomUUID } from "node:crypto";
import { chatInputError } from "../../apps/dashboard/public/chat-presentation.js";

test("reusable Chat keyboard sends Enter, preserves Shift/mobile multiline and guards CJK composition/repeat/busy", () => {
  const listeners: Record<string, (event: any) => void> = {};
  let sends = 0, busy = false, mobile = false;
  bindChatKeyboard({ addEventListener: (type: string, fn: (event: any) => void) => { listeners[type] = fn; } }, { submit: () => { sends++; }, busy: () => busy, mobile: () => mobile });
  const enter = (options = {}) => listeners.keydown!({ key: "Enter", preventDefault() {}, ...options });
  enter(); assert.equal(sends, 1);
  enter({ shiftKey: true }); enter({ isComposing: true }); enter({ keyCode: 229 }); enter({ repeat: true }); assert.equal(sends, 1);
  listeners.compositionstart!({}); enter(); assert.equal(sends, 1); listeners.compositionend!({});
  busy = true; enter(); assert.equal(sends, 1); busy = false;
  mobile = true; enter(); assert.equal(sends, 1); mobile = false; enter(); assert.equal(sends, 2);
});

test("Final Home row order, configured greeting, true KPIs, empty business results and single Chat runtime are wired", async () => {
  const app = await readFile(new URL("../../apps/dashboard/public/app.js", import.meta.url), "utf8");
  const home = app.slice(app.indexOf("async function home()"), app.indexOf("function chatContext"));
  let last = -1;
  for (const row of [1, 2, 3, 4, 5]) { const index = home.indexOf(`data-home-row="${row}"`); assert.ok(index > last); last = index; }
  assert.match(home, /config.profile.displayName/); assert.match(home, /data.counts.openTasks/); assert.match(home, /data.counts.pendingApprovals/);
  assert.match(home, /online.*data.employees.length/); assert.match(home, /home.noRevenue/); assert.match(home, /home.waitingCRM/);
  assert.doesNotMatch(home, /RM\s*\d|revenue_amount.*\d/);
  assert.match(app, /homeCommand = input.value/); assert.match(app, /chatForm.requestSubmit\(\)/); assert.match(app, /textarea"\).readOnly = true/);
});

test("every official output contract has zh/en display resources and Approval never uses Create Task title", async () => {
  const registry = await readFile(new URL("../../apps/dashboard/public/output-display.js", import.meta.url), "utf8");
  const en = JSON.parse(await readFile(new URL("../../apps/dashboard/public/locales/en.json", import.meta.url), "utf8"));
  const zh = JSON.parse(await readFile(new URL("../../apps/dashboard/public/locales/zh.json", import.meta.url), "utf8"));
  for (const agent of ["marketing-manager", "brand-ambassador", "ads-specialist"]) {
    const contracts = JSON.parse(await readFile(new URL(`../../agents/${agent}/output-schema/output-contract-registry.v1.json`, import.meta.url), "utf8"));
    const serialized = JSON.stringify(contracts); const types = [...serialized.matchAll(/"outputType":"([^"]+)"/g)].map(match => match[1]!);
    for (const type of types) assert.ok(registry.includes(`"${type}"`));
  }
  for (const key of ["output.campaignBrief", "output.creativePackage", "output.adsSetupPackage", "output.contentPack", "output.weeklyReport"]) { assert.ok(en[key]); assert.ok(zh[key]); assert.doesNotMatch(en[key], /Create/); }
  const approval = await readFile(new URL("../../apps/dashboard/public/approval-review.js", import.meta.url), "utf8");
  assert.match(approval, /outputDisplayName\(item.outputType, t\)/); assert.doesNotMatch(approval, /item.taskTitle \|\|/);
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());
});

test("actual Chat form Enter/button share one request, blank/whitespace never call API, and input recovers after sending", async () => {
  const source = await readFile(new URL("../../apps/dashboard/public/app.js", import.meta.url), "utf8");
  const start = source.indexOf("function chatHistoryMarkup("); const chat = source.slice(start, source.indexOf("\nfunction campaignCard", start));
  for (const language of ["zh", "en"]) {
    const inputEvents: Record<string, (event: any) => void> = {}; const formEvents: Record<string, (event: any) => Promise<void>> = {};
    const input = { value: "", readOnly: false, addEventListener: (type: string, fn: (event: any) => void) => { inputEvents[type] = fn; }, setAttribute() {}, removeAttribute() {}, focus() {} };
    const button = { disabled: false, textContent: "" }; const validation = { hidden: true, textContent: "" };
    let pending: Promise<void> = Promise.resolve(); let release!: (value: unknown) => void; let posts = 0;
    const form = { querySelector: (selector: string) => selector === "textarea" ? input : button,
      addEventListener: (type: string, fn: (event: any) => Promise<void>) => { formEvents[type] = fn; },
      requestSubmit: () => { pending = formEvents.submit!({ currentTarget: form, preventDefault() {} }); }, reset: () => { input.value = ""; } };
    const globals = { chatContext: () => ({ workspace: null, storageKey: "test", type: "AI_TEAM" }), localStorage: { getItem: () => null, setItem() {} },
      language, app: { innerHTML: "" }, t: (key: string) => key, head: () => "", esc: (value: string) => value,
      chatMessage: () => "", chatInputError, bindChatKeyboard, homeCommand: null, matchMedia: () => ({ matches: false }), crypto: { randomUUID },
      createChatFollowController: () => ({ afterRender() {}, scrollLatest() {} }), bindOwnerStrategyRetry() {}, ownerStrategySessionMarkup: () => "",
      document: { querySelectorAll: () => [], querySelector: (selector: string) => selector === "#ask-form" ? form : selector === "#chat-validation" ? validation : { innerHTML: "" } },
      FormData: class { get() { return input.value; } }, notify() {}, errorText: String,
      api: async (_url: string, options?: unknown) => { if (options) { posts++; return new Promise(resolve => { release = resolve; }); } return { id: randomUUID(), messages: [] }; } };
    await runInNewContext(`${chat}; chat();`, globals);
    const enter = () => inputEvents.keydown!({ key: "Enter", preventDefault() {} });
    enter(); await pending; assert.equal(posts, 0); assert.equal(validation.textContent, chatInputError("", language));
    input.value = " \n\t"; enter(); await pending; assert.equal(posts, 0);
    input.value = "Isolated keyboard test"; enter(); assert.equal(posts, 1); assert.equal(input.readOnly, true);
    enter(); form.requestSubmit(); assert.equal(posts, 1);
    release({ conversationId: randomUUID(), decision: { nextAction: "REVIEW_APPROVAL" } });
    await new Promise(resolve => setTimeout(resolve, 0)); assert.equal(button.disabled, false); assert.equal(input.readOnly, false);
    input.value = "Button send fixture"; form.requestSubmit(); assert.equal(posts, 2);
    release({ conversationId: randomUUID(), decision: { nextAction: "REVIEW_APPROVAL" } }); await pending;
    assert.equal(input.readOnly, false); assert.equal(button.disabled, false);
  }
});
