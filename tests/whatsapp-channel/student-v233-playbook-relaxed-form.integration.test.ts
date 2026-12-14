import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createDashboardServer } from "../../apps/dashboard/server.js";
import { PLAYBOOK_CODE_FORMAT as PAGE_CODE_FORMAT, PLAYBOOK_MONETARY as PAGE_MONETARY, playbookErrorText, playbookFormParse,
  playbookNoticeText } from "../../apps/dashboard/public/sales-playbook-form.js";
import { SalesPlaybookHttpController } from "../../apps/dashboard/sales-playbook-http.js";
import { StudentCloudConfigurationContract } from "../../core/deployment-config/student-cloud-contract.js";
import { CloudUpgradeCoordinator } from "../../core/student-update/cloud-coordination.js";
import { PLAYBOOK_CODE_FORMAT, PLAYBOOK_MONETARY, fixedPlaybookHandoff, resolveSalesPlaybookFields }
  from "../../integrations/sales-consultant/sales-playbook.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";
import { activateSyntheticWhatsAppSalesBrain } from "../helpers/synthetic-whatsapp-sales-brain.js";

// v2.3.3 (Owner decision 2026-11-09): the sales playbook form is lenient and says why a save was refused.
// Only the name is required; formats are tidied instead of refused; money amounts and code-like text stay refused,
// and the fixed Human handoff contract cannot change. Synthetic, generic content only.

const localeT = async (language: "zh" | "en") => {
  const dictionary = JSON.parse(await readFile(new URL(`../../apps/dashboard/public/locales/${language}.json`, import.meta.url), "utf8")) as Record<string, string>;
  return (key: string, variables: Record<string, string | number> = {}) => {
    let value = dictionary[key] ?? key;
    for (const [name, replacement] of Object.entries(variables)) value = value.replaceAll(`{${name}}`, String(replacement));
    return value;
  };
};
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries({ mode: "CUSTOM", stages: "", doNotTeachFree: "", followUpMaxCount: "2", handoffs: "", ...fields })) data.append(name, value);
  return data;
};
// Five handoff lines in the shapes an Owner really pastes: a full-width colon, a line without a colon, a 1-character
// keyword, a repeated keyword with extra spaces, a blank line in between, and an English keyword with a space.
const OWNER_HANDOFFS = [
  "客户表示已付款或发来付款凭证：已付款，付款截图 ，  转账截图",
  "客户要退款或者退钱",
  "分期: 分期, 分期付款, 期",
  "",
  "投诉:  投诉、不满意、投诉",
  "想找真人: 真人, talk to human, 客服",
].join("\n");
const OWNER_DESCRIPTION = "学员报名、上课前想先了解课程。先问需求再推荐；价格以公司大脑为准，AI 不可以自己改价格或设定优惠。";

async function fixture() {
  const database = await createTestDatabase();
  await activateSyntheticWhatsAppSalesBrain(database);
  return { database, http: new SalesPlaybookHttpController(database) };
}

test("the Owner's pasted content saves: description with 报名/上课/价格/改, five tidied handoff lines, empty stages", async () => {
  const f = await fixture();
  try {
    const parsed = playbookFormParse(form({ handoffs: OWNER_HANDOFFS }));
    assert.deepEqual(parsed.playbook.handoffRules.map((rule) => [rule.label, rule.keywords]), [
      ["客户表示已付款或发来付款凭证", ["已付款", "付款截图", "转账截图"]],
      ["客户要退款或者退钱", ["客户要退款", "退钱"]],
      ["分期", ["分期", "分期付款"]],
      ["投诉", ["投诉", "不满意"]],
      ["想找真人", ["真人", "talk to human", "客服"]],
    ]);
    assert.deepEqual(parsed.lines.handoffRules, [1, 2, 3, 5, 6], "each rule remembers its line in the box");
    assert.deepEqual(parsed.notices, [{ kind: "shortKeyword", line: 3, keyword: "期" }]);
    assert.equal(playbookNoticeText(parsed.notices, await localeT("zh")), "已自动整理：一律转真人第 3 行：略过 1 个字的关键词「期」");
    const saved = await f.http.create({ name: "报名流程", description: OWNER_DESCRIPTION, playbook: parsed.playbook }, "playbook-owner");
    assert.equal(saved.status, "DRAFT");
    assert.equal(saved.naturalLanguageIntent, OWNER_DESCRIPTION);
    assert.deepEqual(saved.definition.stages, []);
    assert.deepEqual(saved.definition.doNotTeachFree, []);
    assert.equal(saved.definition.handoffRules.length, 5);
    // The fixed Human handoff contract is still written by the service and cannot be changed by the form.
    assert.deepEqual(saved.definition.handoff, fixedPlaybookHandoff());
    // Only the name is required: everything else empty still saves (the name stands in for the description).
    const minimal = await f.http.create({ name: "只有名称", playbook: playbookFormParse(form({})).playbook }, "playbook-owner");
    assert.equal(minimal.naturalLanguageIntent, "只有名称");
    await assert.rejects(f.http.create({ name: " ", playbook: { mode: "CUSTOM" } }, "playbook-owner"),
      (error: any) => error.status === 400 && error.validation?.field === "name" && error.validation.reason === "REQUIRED");
  } finally { await f.database.close(); }
});

test("wider limits: 20 stages and 10 questions per stage save; one more names the box, the line and the limit", async () => {
  const f = await fixture();
  try {
    const zh = await localeT("zh"), en = await localeT("en");
    const stageLines = (count: number) => Array.from({ length: count }, (_, index) => `第${index + 1}个目标 | 问题一；问题二`).join("\n");
    const twenty = playbookFormParse(form({ stages: stageLines(20) }));
    assert.equal((await f.http.create({ name: "二十个阶段", playbook: twenty.playbook }, "playbook-owner")).definition.stages.length, 20);
    const tooMany = playbookFormParse(form({ stages: stageLines(21) }));
    const lines = await f.http.create({ name: "太多阶段", playbook: tooMany.playbook }, "playbook-owner").then(() => null, (error) => error);
    assert.deepEqual(lines?.validation, { field: "stages", line: null, reason: "TOO_MANY_LINES", limit: 20 });
    assert.equal(playbookErrorText(lines, zh, tooMany.lines), "阶段：最多 20 行，请删掉几行。");
    assert.equal(playbookErrorText(lines, en, tooMany.lines), "Stages: At most 20 lines; remove some lines.");
    const questions = Array.from({ length: 11 }, (_, index) => `问题${index + 1}`).join("；");
    const crowded = playbookFormParse(form({ stages: `欢迎客户\n\n介绍课程 | ${questions}` }));
    const crowdedError = await f.http.create({ name: "太多问题", playbook: crowded.playbook }, "playbook-owner").then(() => null, (error) => error);
    assert.deepEqual(crowdedError?.validation, { field: "stages", line: 2, reason: "TOO_MANY_QUESTIONS", limit: 10 });
    assert.equal(playbookErrorText(crowdedError, zh, crowded.lines), "阶段第 3 行：这一行最多 10 个问题（问题之间用「；」分开）。", "line 3 of the box (a blank line is in between)");
    const thirtyOne = playbookFormParse(form({ handoffs: Array.from({ length: 31 }, (_, index) => `情况${index + 1}: 关键词${index + 1}`).join("\n") }));
    const rulesError = await f.http.create({ name: "太多转真人", playbook: thirtyOne.playbook }, "playbook-owner").then(() => null, (error) => error);
    assert.deepEqual(rulesError?.validation, { field: "handoffRules", line: null, reason: "TOO_MANY_LINES", limit: 30 });
    assert.equal(playbookErrorText(rulesError, zh, thirtyOne.lines), "一律转真人：最多 30 行，请删掉几行。");
    assert.equal(playbookErrorText({ validation: { field: "followUpMaxCount", line: null, reason: "FOLLOW_UP_RANGE", limit: 5 } }, zh), "最多跟进次数：请填 0 到 5 之间的整数。");
    await assert.rejects(f.http.create({ name: "跟进太多", playbook: { mode: "QA_GUIDE", followUpMaxCount: 9 } }, "playbook-owner"),
      (error: any) => error.validation?.field === "followUpMaxCount" && error.validation.reason === "FOLLOW_UP_RANGE");
  } finally { await f.database.close(); }
});

test("money amounts and code-like text are still refused, naming the box and the line", async () => {
  const f = await fixture();
  try {
    const zh = await localeT("zh");
    const refused = async (body: unknown) => f.http.create(body, "playbook-owner").then(() => assert.fail("must be refused"), (error) => error);
    const handoffs = playbookFormParse(form({ handoffs: "已付款: 已付款\n\n分期: 分期 RM100" }));
    const money = await refused({ name: "金额", playbook: handoffs.playbook });
    assert.equal(money.status, 409);
    assert.equal(money.code, "BUSINESS_FACT_OVERRIDE_FORBIDDEN");
    assert.deepEqual(money.validation, { field: "handoffRules", line: 2, reason: "MONEY", limit: null });
    assert.equal(playbookErrorText(money, zh, handoffs.lines), "一律转真人第 3 行：含有金额（例如 RM100、$50、100元）。价格只能来自公司大脑，请拿掉金额。");
    for (const [field, fields] of [["stages", { stages: "报名 | 只要 $50 吗" }], ["doNotTeachFree", { doNotTeachFree: "不教\n不送 100元 教材" }]] as const) {
      const parsed = playbookFormParse(form(fields));
      const error = await refused({ name: "金额", playbook: parsed.playbook });
      assert.equal(error.code, "BUSINESS_FACT_OVERRIDE_FORBIDDEN", field);
      assert.equal(error.validation.field, field);
      assert.equal(error.validation.reason, "MONEY");
    }
    const description = await refused({ name: "说明金额", description: "优惠价 RM 99 只限今天", playbook: { mode: "QA_GUIDE" } });
    assert.deepEqual(description.validation, { field: "description", line: null, reason: "MONEY", limit: null });
    assert.equal(playbookErrorText(description, zh), "说明：含有金额（例如 RM100、$50、100元）。价格只能来自公司大脑，请拿掉金额。");
    const code = await refused({ name: "程式", playbook: playbookFormParse(form({ doNotTeachFree: "{\"steps\": []}" })).playbook });
    assert.equal(code.code, "INTERNAL_JSON_NOT_ACCEPTED");
    assert.deepEqual(code.validation, { field: "doNotTeachFree", line: 1, reason: "CODE_FORMAT", limit: null });
    const codeDescription = await refused({ name: "程式说明", description: "```json", playbook: { mode: "QA_GUIDE" } });
    assert.equal(codeDescription.validation.field, "description");
    // The fixed handoff contract is never an input.
    assert.equal(resolveSalesPlaybookFields({ mode: "QA_GUIDE", handoff: { aiStopRequired: false } }).ok, false);
  } finally { await f.database.close(); }
});

test("the server tidies the same way when the form is bypassed (spaces, 1-character and repeated keywords)", () => {
  const resolved = resolveSalesPlaybookFields({ mode: "CUSTOM", followUpMaxCount: 1, doNotTeachFree: ["  ", "不教  完整　课程"],
    stages: [{ stageId: "s1", goal: " ", questions: ["  您想学什么？ "] }, { stageId: "s2", goal: "", questions: [] }],
    handoffRules: [{ ruleId: "r1", label: "", keywords: ["退", "退款", " 退款 ", "Refund", "refund"] }, { ruleId: "r2", label: "只有一个字", keywords: ["退"] }] });
  assert.ok(resolved.ok);
  assert.deepEqual(resolved.value.doNotTeachFree, ["不教 完整 课程"]);
  assert.deepEqual(resolved.value.stages, [{ stageId: "s1", goal: "您想学什么？", questions: [] }]);
  assert.deepEqual(resolved.value.handoffRules, [{ ruleId: "r1", label: "退款, Refund", keywords: ["退款", "Refund"] }]);
});

test("production reply: the generic message stays, and the field, line and reason come with it", async () => {
  const f = await fixture();
  // The License gate is a local stub (it admits); every other production rule is the real one.
  const cloudConfiguration = new StudentCloudConfigurationContract(f.database, new CloudUpgradeCoordinator({ assertReady() {} }));
  const server = createDashboardServer(f.database, undefined, { productionMode: true, ownerAuthorized: () => true, cloudConfiguration });
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address(); if (!address || typeof address === "string") throw new Error("TEST_SERVER_BIND_FAILED");
    const response = await fetch(`http://127.0.0.1:${address.port}/api/sales/playbooks`, { method: "POST",
      headers: { "content-type": "application/json", "x-nexrep-config-version": "2" },
      body: JSON.stringify({ name: "金额", playbook: playbookFormParse(form({ handoffs: "分期: 分期 RM100" })).playbook }) });
    assert.equal(response.status, 409);
    const body = await response.json() as Record<string, unknown>;
    assert.equal(body.error, "Request could not be completed.");
    assert.equal(body.code, "BUSINESS_FACT_OVERRIDE_FORBIDDEN");
    assert.deepEqual(body.validation, { field: "handoffRules", line: 1, reason: "MONEY", limit: null });
    assert.ok(!JSON.stringify(body).includes("RM100"), "the typed text is never echoed");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await f.database.close();
  }
});

test("the form shows examples as grey placeholder text, and the boxes stay readable in a dark theme", async () => {
  const ui = await readFile(new URL("../../apps/dashboard/public/sales-center.js", import.meta.url), "utf8");
  assert.match(ui, /name="stages" rows="5" placeholder="\$\{escapeHtml\(example\.stages\)\}">\$\{escapeHtml\(initial\.stages\)\}/);
  assert.match(ui, /name="handoffs" rows="5" placeholder="\$\{escapeHtml\(example\.handoffs\)\}">/);
  assert.match(ui, /stages: "", doNotTeachFree: "", handoffs: ""/, "a new form starts empty, not pre-filled with the example");
  const playbookForm = ui.slice(ui.indexOf("<form data-playbook-form>"), ui.indexOf("</form>", ui.indexOf("<form data-playbook-form>")));
  assert.match(playbookForm, /name="name" required/);
  assert.equal((playbookForm.match(/ required/g) ?? []).length, 2, "only the name (and the follow-up number) are required");
  assert.match(ui, /data-playbook-example/);
  const css = await readFile(new URL("../../apps/dashboard/public/sales-center.css", import.meta.url), "utf8");
  const rule = css.match(/\.sales-workflow-builder input,\.sales-workflow-builder textarea\{([^}]*)\}/)?.[1] ?? "";
  // The text box takes both colours from the theme, so a dark theme can never give white text on a white box.
  assert.match(rule, /background:var\(--paper,#fff\)/);
  assert.match(rule, /color:var\(--ink,#1d211f\)/);
  assert.match(css, /\.sales-workflow-builder textarea::placeholder\{color:var\(--muted,#667085\);opacity:1\}/);
});

// Reviewer 2 NO-GO on fae7931: tidying must never drop unsafe text before it is checked.
const LONG_WITH_AMOUNT = "这是一个很长很长的关键词用来测试超过四十个字的情况而且里面还藏着金额 RM100 的内容";
const LONG_PLAIN = "这是一个很长很长的关键词用来测试超过四十个字的情况而且没有任何金额或者程式格式在里面喔";
const FENCE = "`".repeat(3);

test("NO-GO fix, page: an amount or code-like text in any line is refused before keywords are skipped or a line is dropped", async () => {
  const zh = await localeT("zh");
  assert.ok([...LONG_WITH_AMOUNT].length > 40 && [...LONG_PLAIN].length > 40);
  // The page and the server use the same expressions.
  assert.equal(String(PAGE_MONETARY), String(PLAYBOOK_MONETARY));
  assert.equal(String(PAGE_CODE_FORMAT), String(PLAYBOOK_CODE_FORMAT));
  const cases: Array<[string, string, string, number]> = [
    ["unsafe label, every keyword 1 character", "已付款: 已付款\n分期 RM100: 期, 款", "MONEY", 2],
    ["unsafe label, every keyword too long", `说明 ${FENCE}: ${LONG_PLAIN}`, "CODE_FORMAT", 1],
    ["the amount only in a keyword that tidying skips", `投诉: 投诉\n\n分期: 分期, ${LONG_WITH_AMOUNT}`, "MONEY", 3],
    ["a line without a colon and no usable keyword", "已付款: 已付款\nRM5", "MONEY", 2],
  ];
  for (const [name, handoffs, reason, line] of cases) {
    assert.deepEqual(playbookFormParse(form({ handoffs })).issue, { field: "handoffRules", line, reason, limit: null }, name);
  }
  assert.equal(playbookErrorText({ validation: playbookFormParse(form({ handoffs: cases[0]![1] })).issue }, zh),
    "一律转真人第 2 行：含有金额（例如 RM100、$50、100元）。价格只能来自公司大脑，请拿掉金额。");
  assert.deepEqual(playbookFormParse(form({ stages: "欢迎\n介绍 | 只要 $9" })).issue, { field: "stages", line: 2, reason: "MONEY", limit: null });
  assert.equal(playbookFormParse(form({ handoffs: OWNER_HANDOFFS, stages: "欢迎客户 | 想学什么？" })).issue, null, "ordinary content is not affected");
  // The page sends nothing when there is an issue.
  const ui = await readFile(new URL("../../apps/dashboard/public/sales-center.js", import.meta.url), "utf8");
  const submit = ui.slice(ui.indexOf("const parsed = playbookFromForm(data);"));
  assert.ok(submit.includes("if (parsed.issue) {") && submit.indexOf("if (parsed.issue) {") < submit.indexOf("await api(target"));
});

test("NO-GO fix, API: the server checks every submitted string before tidying, without relying on the page", async () => {
  const f = await fixture();
  try {
    const refused = async (playbook: Record<string, unknown>) => f.http.create({ name: "直接 API",
      playbook: { mode: "CUSTOM", followUpMaxCount: 2, ...playbook } }, "playbook-owner").then(() => assert.fail("must be refused"), (error) => error);
    const safe = { ruleId: "r1", label: "已付款", keywords: ["已付款"] };
    const cases: Array<[string, unknown[], string, string, number]> = [
      ["unsafe label, every keyword 1 character", [safe, { ruleId: "r2", label: "分期 RM100", keywords: ["期", "款"] }],
        "BUSINESS_FACT_OVERRIDE_FORBIDDEN", "MONEY", 2],
      ["unsafe label, every keyword too long", [{ ruleId: "r1", label: `${FENCE}json`, keywords: [LONG_PLAIN] }],
        "INTERNAL_JSON_NOT_ACCEPTED", "CODE_FORMAT", 1],
      ["the amount only in a keyword", [safe, { ruleId: "r2", label: "分期", keywords: ["分期", LONG_WITH_AMOUNT] }],
        "BUSINESS_FACT_OVERRIDE_FORBIDDEN", "MONEY", 2],
      ["an amount among keywords tidying would remove", [{ ruleId: "r1", label: "", keywords: ["期", "$5"] }],
        "BUSINESS_FACT_OVERRIDE_FORBIDDEN", "MONEY", 1],
    ];
    for (const [name, handoffRules, code, reason, line] of cases) {
      const error = await refused({ handoffRules });
      assert.equal(error.status, 409, name);
      assert.equal(error.code, code, name);
      assert.deepEqual(error.validation, { field: "handoffRules", line, reason, limit: null }, name);
    }
    // A stage whose goal is blank (tidying would rewrite it) and a blank-looking do-not-teach line are checked too.
    assert.deepEqual((await refused({ stages: [{ stageId: "s1", goal: " ", questions: ["只要 100元"] }] })).validation,
      { field: "stages", line: 1, reason: "MONEY", limit: null });
    assert.deepEqual((await refused({ doNotTeachFree: ["不教", ` ${FENCE} `] })).validation,
      { field: "doNotTeachFree", line: 2, reason: "CODE_FORMAT", limit: null });
    // Ordinary content tidied the same way still saves.
    const saved = await f.http.create({ name: "一般内容", playbook: { mode: "CUSTOM", followUpMaxCount: 2,
      handoffRules: [safe, { ruleId: "r2", label: "", keywords: ["期", "款"] }, { ruleId: "r3", label: "投诉", keywords: ["投诉", "不满意"] }] } },
      "playbook-owner");
    assert.deepEqual(saved.definition.handoffRules.map((rule: { ruleId: string }) => rule.ruleId), ["r1", "r3"]);
  } finally { await f.database.close(); }
});
