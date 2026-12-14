import assert from "node:assert/strict";
import test from "node:test";

import { discussionBrainDemand } from "../../core/company-brain/discussion-brain-demand.js";
import { relevantFactTerms } from "../../core/company-brain/retrieval-terms.js";
import {
  ownerSalesCurrentTurnClassification,
} from "../../integrations/sales-consultant/owner-active-brain-whatsapp-sales-port.js";
import { GroundingEvidenceSchema } from "../../integrations/sales-consultant/production-channel-port.js";
import { ownerAiReplyNeedsApproval } from "../../integrations/whatsapp-cloud/owner-ai-auto-policy.js";

const exactPriceEvidence = GroundingEvidenceSchema.parse({
  sourceRefs: ["pricing.currency", "pricing.price"],
  verification: {
    "pricing.currency": "HUMAN_ANSWER",
    "pricing.price": "HUMAN_ANSWER",
  },
  priceGate: {
    directPriceQuestion: true,
    requiredSourceRefsPresent: true,
    verificationConfirmed: true,
    exactAmountAndCurrencyMatch: true,
    decision: "VERIFIED_EXACT",
  },
});

const mismatchedPriceEvidence = GroundingEvidenceSchema.parse({
  sourceRefs: ["pricing.currency", "pricing.price"],
  verification: {
    "pricing.currency": "HUMAN_ANSWER",
    "pricing.price": "HUMAN_ANSWER",
  },
  priceGate: {
    directPriceQuestion: true,
    requiredSourceRefsPresent: true,
    verificationConfirmed: true,
    exactAmountAndCurrencyMatch: false,
    decision: "REQUIRES_REVIEW",
  },
});

// All cases below are deterministic offline fixtures. They do not connect to
// WhatsApp or a model Provider and must not be reported as real-channel PASS.

test("SYNTHETIC P19 explicit Human request is classified before review", () => {
  assert.equal(ownerSalesCurrentTurnClassification("我要找真人"), "HUMAN_REQUESTED");
});

test("SYNTHETIC P19 protected policy is classified before review", () => {
  assert.equal(ownerSalesCurrentTurnClassification("请保证退款并给我优惠"), "POLICY");
});

test("SYNTHETIC P19 answerable preparation enters strict review", () => {
  assert.equal(
    ownerSalesCurrentTurnClassification("AI Growth Workshop（Level 1）需要编程基础吗？"),
    "ANSWERABILITY_REVIEW",
  );
});

test("SYNTHETIC P19 prerequisite retrieval remains bounded to product facts", () => {
  const demand = discussionBrainDemand("AI Growth Workshop（Level 1）需要编程基础吗？");
  assert.equal(demand.scope, "COMPANY");
  assert.ok(demand.modules.includes("products"));
  assert.ok(demand.modules.includes("faq"));
  const terms = relevantFactTerms("AI Growth Workshop prerequisite preparation");
  assert.ok(terms.includes("products"));
});

test("SYNTHETIC P20 preparation does not become a price question", () => {
  const demand = discussionBrainDemand("我是零基础，上 AI Growth Workshop 之前需要先准备什么吗？");
  assert.equal(demand.priceQuestion, false);
  assert.ok(demand.modules.includes("products"));
});

test("SYNTHETIC P20 direct price question enters the price gate", () => {
  assert.equal(discussionBrainDemand("AI Growth Workshop 多少钱？").priceQuestion, true);
});

test("SYNTHETIC P20 exact price evidence contains both confirmed refs", () => {
  assert.deepEqual(exactPriceEvidence.sourceRefs, ["pricing.currency", "pricing.price"]);
  assert.equal(exactPriceEvidence.priceGate.decision, "VERIFIED_EXACT");
});

test("SYNTHETIC P20 mismatched price is Human Approval draft", () => {
  assert.equal(ownerAiReplyNeedsApproval("多少钱？", "USD 251", mismatchedPriceEvidence), true);
});

test("SYNTHETIC P20 discount stays Human Approval", () => {
  assert.equal(ownerAiReplyNeedsApproval("有折扣吗？", "有折扣。"), true);
});

test("SYNTHETIC P20 refund stays policy-classified", () => {
  assert.equal(ownerSalesCurrentTurnClassification("可以退款吗？"), "POLICY");
});

test("SYNTHETIC P20 missing fact and Human request retain distinct handoff classes", () => {
  assert.equal(ownerSalesCurrentTurnClassification("上课地点在哪里？"), "ANSWERABILITY_REVIEW");
  assert.equal(ownerSalesCurrentTurnClassification("我要找真人"), "HUMAN_REQUESTED");
});

test("SYNTHETIC P21 informational enrolment question is not a transaction", () => {
  assert.equal(ownerAiReplyNeedsApproval("请告诉我如何报名", null), false);
});

test("SYNTHETIC P21 informational preparation reply is not a transaction", () => {
  assert.equal(
    ownerAiReplyNeedsApproval(null, "请准备好 Email 和相关账号，并留意报名班次的课前通知。"),
    false,
  );
});

test("SYNTHETIC P21 explicit seat hold requires approval", () => {
  assert.equal(ownerAiReplyNeedsApproval("帮我保留一个名额", null), true);
});

test("SYNTHETIC P21 enrollment guarantee requires approval", () => {
  assert.equal(ownerAiReplyNeedsApproval("保证我能报到吗", null), true);
});

test("SYNTHETIC P21 discount request requires approval", () => {
  assert.equal(ownerAiReplyNeedsApproval("有折扣吗？", null), true);
});

test("SYNTHETIC P21 payment request requires approval", () => {
  assert.equal(ownerAiReplyNeedsApproval("请替我付款", null), true);
});

test("SYNTHETIC P21 refund request requires approval", () => {
  assert.equal(ownerAiReplyNeedsApproval("我要退款", null), true);
});

test("SYNTHETIC P21 complaint requires approval", () => {
  assert.equal(ownerAiReplyNeedsApproval("我要投诉", null), true);
});

test("SYNTHETIC P21 invoice request requires approval", () => {
  assert.equal(ownerAiReplyNeedsApproval("请开发票", null), true);
});

test("SYNTHETIC P21 exact verified direct price remains eligible", () => {
  assert.equal(ownerAiReplyNeedsApproval("多少钱？", "USD 250", exactPriceEvidence), false);
});

test("SYNTHETIC P21 non-exact direct price remains approval-bound", () => {
  assert.equal(ownerAiReplyNeedsApproval("多少钱？", "USD 251", mismatchedPriceEvidence), true);
});

