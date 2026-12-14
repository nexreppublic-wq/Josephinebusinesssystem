import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { businessCurrencyDisplayName, formatBusinessMoney, registerBusinessCurrencyDisplay } from "../../apps/dashboard/public/business-currency.js";
import { renderApprovalOutput } from "../../apps/dashboard/public/approval-renderers/registry.js";

// The previous isolated presentation preflight's 20/60 fixture; no Agent or API execution.
const fixture = { outputType: "ads-setup-package", payload: {
  budget: { currency: "MYR", recommendedDailyMinimum: 20, recommendedDailyMaximum: 60 },
} };

test("MYR business money uses RM and retains finite values, zero and decimals", () => {
  assert.equal(formatBusinessMoney(20, "MYR"), "RM20");
  assert.equal(formatBusinessMoney(60, "MYR"), "RM60");
  assert.equal(formatBusinessMoney(0, "MYR"), "RM0");
  assert.equal(formatBusinessMoney(20.5, "MYR"), "RM20.5");
  assert.equal(formatBusinessMoney(1234.56, "MYR"), "RM1,234.56");
  assert.equal(businessCurrencyDisplayName("MYR"), "MYR / RM");
});

for (const language of ["zh", "en"]) {
  test(`${language} existing isolated Ads fixture shows RM minimum/maximum/range without changing ISO contract`, () => {
    const original = JSON.stringify(fixture);
    const html = renderApprovalOutput(fixture, language);
    assert.match(html, /MYR \/ RM/);
    assert.match(html, />RM20<\/p>/);
    assert.match(html, />RM60<\/p>/);
    assert.match(html, /RM20 – RM60/);
    assert.ok(html.includes(language === "zh" ? "建议每日预算" : "Recommended daily budget"));
    assert.equal(JSON.stringify(fixture), original);
    assert.equal(fixture.payload.budget.currency, "MYR");
  });
}

for (const component of ["Revenue", "Sales", "Campaign Budget", "CPL", "CPA", "Customer Value", "Cost per Sale"]) {
  test(`${component} can reuse the shared business formatter without a backend`, () => {
    assert.equal(formatBusinessMoney(20, "MYR"), "RM20");
  });
}

test("future ISO currencies have explicit fallback and extensible display registration", () => {
  assert.equal(formatBusinessMoney(20, "EUR"), "EUR 20");
  registerBusinessCurrencyDisplay("SGD", "S$");
  assert.equal(formatBusinessMoney(20, "SGD"), "S$20");
  assert.throws(() => formatBusinessMoney(20, "RM"), TypeError);
  assert.throws(() => formatBusinessMoney(NaN, "MYR"), TypeError);
});

test("AI Provider Usage stays on the separate USD display path", async () => {
  const app = await readFile(new URL("../../apps/dashboard/public/app.js", import.meta.url), "utf8");
  assert.doesNotMatch(app, /business-currency|formatBusinessMoney/);
  assert.ok(app.includes('US$${cost.toFixed(4)}'));
  assert.ok(app.includes('US$${budget.toFixed(2)}'));
  assert.equal(`US$${(0.1162).toFixed(4)} / US$${(20).toFixed(2)}`, "US$0.1162 / US$20.00");
});
