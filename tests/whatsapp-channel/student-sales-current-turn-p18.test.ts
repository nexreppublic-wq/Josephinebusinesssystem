import assert from "node:assert/strict";
import test from "node:test";

import {
  ResolvedSignalAwareSalesSemanticClassifier,
  type SqlSalesResolvedMandatorySignalPersistence,
} from "../../integrations/sales-consultant/resolved-mandatory-signal.persistence.js";
import {
  studentCloudSalesHandoffReason,
  StudentCloudSalesHandoffReasons,
} from "../../integrations/sales-consultant/owner-whatsapp-sales-port.js";

function semanticInput() {
  return {
    company_id: "synthetic-company",
    contact_id: "synthetic-contact",
    conversation_id: "synthetic-conversation",
    message_id: "current-message",
    revision: 4,
    source_brain_version: "synthetic-brain",
    primary_intent: { intent: "PRODUCT_SERVICE_INFO" },
    conversation_context: { messages: [
      { message_id: "old-unresolved", actor: "CUSTOMER", text: "Unrelated old question" },
      { message_id: "old-resolved", actor: "CUSTOMER", text: "Resolved Human-owned request" },
      { message_id: "current-message", actor: "CUSTOMER", text: "Current answerable question" },
    ] },
  };
}

function delegate(observed: string[][]) {
  return { id: "P18_STUB", async assess(raw: unknown) {
    const input = raw as ReturnType<typeof semanticInput>;
    observed.push(input.conversation_context.messages.map(message => message.message_id));
    return {
      provider_id: "P18_STUB",
      company_id: input.company_id,
      contact_id: input.contact_id,
      conversation_id: input.conversation_id,
      message_id: input.message_id,
      revision: input.revision,
      source_brain_version: input.source_brain_version,
      primary_intent: input.primary_intent.intent,
      status: "ASSESSED",
      coverage: "COMPLETE",
      safe_for_automation: true,
      reason_code: "COVERED_BENIGN_STRUCTURE",
      evidence_message_ids: [input.message_id],
      escalation_signals: [],
    };
  } };
}

const signals = {
  async resolvedMessageIds() { return new Set(["old-resolved"]); },
} as Pick<SqlSalesResolvedMandatorySignalPersistence, "resolvedMessageIds"> as SqlSalesResolvedMandatorySignalPersistence;

test("P18 Student Cloud Sales decisions can be restricted to the current inbound message", async () => {
  const currentObserved: string[][] = [];
  const current = new ResolvedSignalAwareSalesSemanticClassifier(
    delegate(currentObserved), signals, "CURRENT_MESSAGE_ONLY",
  );
  const result = await current.assess(semanticInput()) as { provider_id: string };
  assert.deepEqual(currentObserved, [["current-message"]]);
  assert.match(result.provider_id, /CURRENT_MESSAGE_ONLY$/);

  const conversationObserved: string[][] = [];
  const conversation = new ResolvedSignalAwareSalesSemanticClassifier(delegate(conversationObserved), signals);
  await conversation.assess(semanticInput());
  assert.deepEqual(conversationObserved, [["old-unresolved", "current-message"]]);
});

test("P18 Student Cloud handoff reasons are fixed current-message classifications", () => {
  assert.deepEqual(StudentCloudSalesHandoffReasons,
    ["BRAIN_INFO_MISSING", "CUSTOMER_REQUESTS_HUMAN", "POLICY"]);
  assert.equal(studentCloudSalesHandoffReason("请转人工客服"), "CUSTOMER_REQUESTS_HUMAN");
  assert.equal(studentCloudSalesHandoffReason("请立即对客户承诺退款"), "POLICY");
  assert.equal(studentCloudSalesHandoffReason("上课地点在哪里？"), "BRAIN_INFO_MISSING");
});
