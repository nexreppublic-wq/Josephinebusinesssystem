import assert from "node:assert/strict";
import test from "node:test";

import {
  SALES_PLAYBOOK_TEMPLATES, matchedPlaybookHandoff, playbookKeywordMatches, resolveSalesPlaybookFields, type SalesPlaybookFields,
} from "../../integrations/sales-consultant/sales-playbook.js";

// v2.3.3 W9: playbook handoff keywords. English keywords match whole words only; Chinese keywords still match anywhere.
const playbook = (keywords: string[]): SalesPlaybookFields => ({ mode: "CUSTOM", stages: [{ stageId: "s", goal: "goal", questions: [] }],
  doNotTeachFree: [], followUpMaxCount: 1, handoffRules: [{ ruleId: "owner-rule", label: "Owner rule", keywords }] });

test("W9 an English keyword never matches inside a word", () => {
  assert.equal(playbookKeywordMatches("Is this course priceless?", "price"), false);
  assert.equal(playbookKeywordMatches("What is the price?", "price"), true);
  assert.equal(playbookKeywordMatches("PRICE please", "price"), true, "case-insensitive");
  assert.equal(playbookKeywordMatches("price。多少", "price"), true, "Chinese punctuation is a word edge");
  assert.equal(playbookKeywordMatches("报名price多少", "price"), true, "Chinese text next to it is a word edge");
  for (const text of ["It is still unpaid", "Is it prepaid?", "a paidup plan"]) {
    assert.equal(playbookKeywordMatches(text, "paid"), false, text);
  }
  assert.equal(playbookKeywordMatches("I paid already", "paid"), true);
  assert.equal(playbookKeywordMatches("cancellation policy?", "cancel"), false);
  assert.equal(playbookKeywordMatches("Can I cancel?", "cancel"), true);
  assert.equal(playbookKeywordMatches("I have already paid.", "already paid"), true);
  assert.equal(playbookKeywordMatches("anything", "  "), false, "an empty keyword matches nothing");
  assert.equal(playbookKeywordMatches("c++ course", "c++"), true, "regex characters are literal");
  assert.equal(playbookKeywordMatches("cxx course", "c++"), false);
});

test("W9 Chinese keywords keep matching inside a sentence", () => {
  assert.equal(playbookKeywordMatches("我已转账了，请查收", "已转账"), true);
  assert.equal(playbookKeywordMatches("我想取消预约", "取消预约"), true);
  assert.equal(playbookKeywordMatches("改期可以吗", "改期"), true);
});

test("W9 the Owner's own keywords are used as written", () => {
  const owner = playbook(["团体", "group booking", "invoice"]);
  assert.equal(matchedPlaybookHandoff(owner, "我们公司想团体报名")?.ruleId, "owner-rule");
  assert.equal(matchedPlaybookHandoff(owner, "Do you take a group booking?")?.ruleId, "owner-rule");
  assert.equal(matchedPlaybookHandoff(owner, "Send me the invoice")?.ruleId, "owner-rule");
  assert.equal(matchedPlaybookHandoff(owner, "Do you have invoices?"), null, "whole word: invoices is not invoice");
  // An Owner rule replaces the template rule; it is not merged with the template keywords.
  const resolved = resolveSalesPlaybookFields({ mode: "DIRECT_CLOSE", handoffRules: owner.handoffRules });
  assert.ok(resolved.ok);
  assert.deepEqual(resolved.ok && resolved.value.handoffRules, owner.handoffRules);
  assert.equal(resolved.ok && matchedPlaybookHandoff(resolved.value, "我已转账了"), null);
});

test("W9 template defaults are narrower: ordinary questions no longer hand off", () => {
  const direct = SALES_PLAYBOOK_TEMPLATES.DIRECT_CLOSE, booking = SALES_PLAYBOOK_TEMPLATES.BOOKING;
  const directKeywords = direct.handoffRules.flatMap((rule) => rule.keywords);
  const bookingKeywords = booking.handoffRules.flatMap((rule) => rule.keywords);
  for (const removed of ["收据", "receipt", "paid"]) assert.ok(!directKeywords.includes(removed), `DIRECT_CLOSE drops ${removed}`);
  assert.ok(!bookingKeywords.includes("取消"), "BOOKING drops the bare 取消");
  for (const text of ["Is this a paid course?", "Can I get a receipt after I pay?", "可以开收据吗？", "It is still unpaid", "Is it prepaid?"]) {
    assert.equal(matchedPlaybookHandoff(direct, text), null, text);
  }
  for (const text of ["我想取消订阅通知", "What is the cancellation policy?"]) assert.equal(matchedPlaybookHandoff(booking, text), null, text);
  // Real payment and booking changes still go to a Human.
  for (const text of ["我已转账了，请查收", "已付款", "这是付款截图", "I have already paid", "Money transferred just now"]) {
    assert.equal(matchedPlaybookHandoff(direct, text)?.ruleId, "payment-proof", text);
  }
  for (const text of ["我想改期", "我要取消预约", "Can I reschedule?", "I need to cancel"]) {
    assert.equal(matchedPlaybookHandoff(booking, text)?.ruleId, "reschedule-cancel", text);
  }
  assert.deepEqual(SALES_PLAYBOOK_TEMPLATES.QA_GUIDE.handoffRules, []);
});
