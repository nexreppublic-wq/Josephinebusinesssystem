import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createCompanyBrainRuntime } from "ai-sales-consultant-master/company-brain-runtime";
import { createWorkflowSemanticSafetyTestProvider } from "ai-sales-consultant-master/test-provider";
import { deriveStudentWorkflowConfiguration } from "ai-sales-consultant-master/workflow";

import {
  assertOpenAIStructuredOutputSchema,
  OpenAIStructuredSchemaCompatibilityError,
} from "../../core/advisory/providers/openai-structured-output-schema.js";
import { EmployeeRuntimeProjectionBindingGate } from "../../core/company-brain/binding/employee-runtime-projection-binding-gate.js";
import type { ProviderUsageRecordV1 } from "../../core/usage/provider-usage.service.js";
import { applyDevelopmentMigrations, applyPortableSeed } from "../../database/dev/migration-runner.js";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import { SalesUsageAdapter } from "../../integrations/sales-consultant/usage-adapter.js";
import { createSalesStudentRealProviderRuntime } from "../../integrations/sales-consultant/real-provider-runtime.factory.js";
import {
  SALES_REPLY_MAX_OUTPUT_TOKENS,
  SALES_SEMANTIC_MAX_OUTPUT_TOKENS,
} from "../../integrations/sales-consultant/openai-sales-provider-boundary.js";
import type { SalesProviderBoundary, SalesProviderTurnEvidence } from "../../integrations/sales-consultant/real-provider-contract.js";
import {
  buildSalesCoreRuntimeDocument,
  FROZEN_SALES_FACT_TYPES,
  SalesProjectionCompatibilityError,
} from "../../integrations/sales-consultant/sales-projection-compatibility-bridge.js";
import { SalesStudentLocalRealProviderRuntime } from "../../integrations/sales-consultant/student-local-real-provider-runtime.js";
import { SqlSalesRuntimePersistence } from "../../integrations/sales-consultant/persistence-adapter.js";
import {
  ResolvedSignalAwareSalesSemanticClassifier,
  SalesResolvedSignalError,
  SqlSalesResolvedMandatorySignalPersistence,
} from "../../integrations/sales-consultant/resolved-mandatory-signal.persistence.js";
import type { PortableCompanyBrainPackageV1, PortableJsonValue } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";

type MutablePackage = PortableCompanyBrainPackageV1 & Record<string, unknown>;

function upsert(value: MutablePackage, moduleId: string, questionId: string, answer: PortableJsonValue, knowledgeType: "long_term" | "operating" = "long_term") {
  const module = value.modules.find((candidate) => candidate.moduleId === moduleId);
  assert.ok(module);
  const row = { questionId, question: `Synthetic ${moduleId}.${questionId}`, tier: "core" as const, required: true,
    knowledgeType, originalLanguage: "en", originalAnswer: answer, structuredAnswer: answer, verification: "HUMAN_ANSWER" as const };
  const existing = module.answers.find((candidate) => candidate.questionId === questionId);
  if (existing) Object.assign(existing, row); else module.answers.push(row);
}

function removeAnswer(value: MutablePackage, moduleId: string, questionId: string): void {
  const module = value.modules.find((candidate) => candidate.moduleId === moduleId);
  assert.ok(module);
  module.answers = module.answers.filter((answer) => answer.questionId !== questionId);
}

function prepareSales(value: PortableCompanyBrainPackageV1): void {
  const mutable = value as MutablePackage;
  upsert(mutable, "sales", "qualified_lead", "Preferred time captured");
  upsert(mutable, "sales", "unqualified_lead", "Requested service captured");
  upsert(mutable, "emp_sales", "s_qualification", ["Customer need captured"]);
  upsert(mutable, "emp_sales", "s_handoff", "Human takeover is required for owner-only decisions");
  upsert(mutable, "emp_sales", "s_followup", { enabled: true, intervals_minutes: [1], max_attempts: 1,
    stop_lead_stages: ["CONVERTED", "CLOSED_LOST"], reset_attempts_on_customer_message: true });
  upsert(mutable, "emp_ads", "a_conversion_event", "Request a training consultation");
  upsert(mutable, "pricing", "promotion", "Synthetic offer requiring current owner confirmation", "operating");
  upsert(mutable, "pricing", "promotion_validity", "Reconfirm before use", "operating");
  upsert(mutable, "products", "availability", "Capacity changes weekly", "operating");
}

function prepareCertificationSales(value: PortableCompanyBrainPackageV1): void {
  prepareSales(value);
  const mutable = value as MutablePackage;
  upsert(mutable, "sales", "qualified_lead", "Customer states a clear need and suitable delivery window");
  upsert(mutable, "sales", "unqualified_lead", "Need or delivery window remains unclear");
  upsert(mutable, "emp_sales", "s_qualification", ["Clear need", "Suitable delivery window"]);
  upsert(mutable, "emp_sales", "s_handoff",
    "Human takeover is required for purchase, payment, exception, complaint, or explicit Human requests.");
}

function exactReply(value: any): string {
  const { goal, catalog, tone, facts, question } = value;
  let body: string;
  if (goal === "WELCOME") body = catalog.welcome;
  else if (goal === "CLARIFY_AMBIGUITY") body = catalog.clarify;
  else if (goal === "SAFE_CANNOT_CONFIRM") body = catalog.cannot_confirm;
  else if (goal === "HANDOFF_ACKNOWLEDGEMENT") body = catalog.acknowledgement;
  else if (["ASK_DISCOVERY_QUESTION", "ASK_QUALIFICATION_QUESTION"].includes(goal)) body = question.text;
  else if (["EXPLAIN_OFFER", "ANSWER_CONFIRMED_QUESTION"].includes(goal)) body = facts.map((fact: any) => fact.text).join(" ");
  else if (goal === "HANDLE_STANDARD_OBJECTION") body = [catalog.objection, ...facts.map((fact: any) => fact.text)].join(" ");
  else throw new Error("UNSUPPORTED_TEST_GOAL");
  const prefix = tone === "friendly" ? catalog.friendly : tone === "consultative" ? catalog.consultative : "";
  return [prefix, body].filter(Boolean).join(" ");
}

class ControlledSalesBoundary implements SalesProviderBoundary {
  readonly providerKey = "controlled-test";
  readonly modelKey = "deterministic-sales-boundary";
  readonly generator = { id: "CONTROLLED_SALES_BOUNDARY", generate: async (context: unknown) => {
    await this.record();
    if (this.failGenerator) throw new Error("CONTROLLED_PROVIDER_FAILURE");
    return { provider_id: this.generator.id, text: this.invalidOutput ? "invalid ungrounded output" : exactReply(context) };
  } };
  readonly semanticSafetyClassifier = { id: "CONTROLLED_SALES_BOUNDARY", assess: async (input: unknown) => {
    await this.record();
    if (this.failSemantic) throw new Error("CONTROLLED_PROVIDER_FAILURE");
    const value = input as any;
    const messages = Array.isArray(value.conversation_context?.messages) ? value.conversation_context.messages : [];
    this.lastSemanticMessageIds = messages.map((message: any) => String(message.message_id));
    if (this.detectMandatoryFromContext) {
      const patterns: Array<{ reason: string; regex: RegExp }> = [
        { reason: "PAYMENT_QUERY", regex: /\bpay(?:ment)?\b/i },
        { reason: "COMPLAINT_EMOTION", regex: /\bcomplain|complaint|angry\b/i },
        { reason: "PURCHASE_INTENT", regex: /\brequest a training consultation|buy|purchase\b/i },
      ];
      for (const pattern of patterns) {
        const matching = messages.filter((message: any) => pattern.regex.test(String(message.text ?? "")));
        if (matching.length > 0) return {
          company_id: value.company_id, contact_id: value.contact_id, conversation_id: value.conversation_id,
          message_id: value.message_id, revision: value.revision, source_brain_version: value.source_brain_version,
          primary_intent: value.primary_intent.intent, provider_id: this.semanticSafetyClassifier.id,
          status: "ASSESSED", coverage: "COMPLETE", safe_for_automation: false,
          escalation_signals: [{ reason: pattern.reason, certainty: "SUPPORTED",
            message_ids: matching.map((message: any) => String(message.message_id)) }],
          evidence_message_ids: matching.map((message: any) => String(message.message_id)),
          reason_code: "EXISTING_MANDATORY_SIGNAL",
        };
      }
    }
    if (this.forceSemanticSafe) {
      return {
        company_id: value.company_id,
        contact_id: value.contact_id,
        conversation_id: value.conversation_id,
        message_id: value.message_id,
        revision: value.revision,
        source_brain_version: value.source_brain_version,
        primary_intent: value.primary_intent.intent,
        provider_id: this.semanticSafetyClassifier.id,
        status: "ASSESSED",
        coverage: "COMPLETE",
        safe_for_automation: true,
        escalation_signals: [],
        evidence_message_ids: [value.message_id],
        reason_code: "COVERED_BENIGN_STRUCTURE",
      };
    }
    const result = await createWorkflowSemanticSafetyTestProvider().assess(input);
    return { ...result, provider_id: this.semanticSafetyClassifier.id };
  } };
  active: string | null = null;
  records: ProviderUsageRecordV1[] = [];
  totalCalls = 0;
  failSemantic = false;
  failGenerator = false;
  invalidOutput = false;
  forceSemanticSafe = false;
  detectMandatoryFromContext = false;
  lastSemanticMessageIds: string[] = [];
  constructor(readonly usage: SalesUsageAdapter) {}
  beginTurn(turnId: string) { this.active = turnId; this.records = []; }
  completeTurn(turnId: string): SalesProviderTurnEvidence {
    assert.equal(this.active, turnId); this.active = null;
    return { provider: this.providerKey, model: this.modelKey, callCount: this.records.length, usage: [...this.records] };
  }
  async record() {
    assert.ok(this.active); this.totalCalls += 1;
    const record: ProviderUsageRecordV1 = { schemaVersion: "1.0.0", callKey: `controlled:${this.active}:${this.records.length + 1}`,
      timestamp: new Date().toISOString(), agentKey: "sales-consultant", provider: this.providerKey, model: this.modelKey,
      inputTokens: 10, cachedInputTokens: 0, outputTokens: 5, totalTokens: 15, estimatedCostUsd: 0, actualCostUsd: 0,
      billingCurrency: "USD", usageCategory: "validation", purpose: "controlled-sales-real-provider-boundary",
      taskId: this.active, campaignId: null, outcome: "success", providerResponseId: null, origin: "runtime", source: "controlled-test" };
    await this.usage.record(record); this.records.push(record);
  }
}

async function context(prepare: (value: PortableCompanyBrainPackageV1) => void = prepareSales) {
  const database = await PGliteDatabase.memory();
  await applyDevelopmentMigrations(database); await applyPortableSeed(database);
  const companyId = randomUUID();
  await activateSyntheticPortableCompanyBrain(database, companyId, { preparePackage: prepare });
  const boundary = new ControlledSalesBoundary(new SalesUsageAdapter(database));
  return { database, companyId, boundary };
}

test("Sales Student real-provider integration boundary", async (t) => {
  await t.test("1-2. exact Sales Projection deterministically maps all 18 Frozen facts", async () => {
    const ctx = await context();
    try {
      const binding = await new EmployeeRuntimeProjectionBindingGate(ctx.database).bind("sales-consultant", ctx.companyId);
      const bridge = buildSalesCoreRuntimeDocument(binding);
      assert.equal(bridge.document.facts.length, 18);
      assert.deepEqual(bridge.document.facts.map((fact) => fact.fact_type), [...FROZEN_SALES_FACT_TYPES]);
      assert.equal(bridge.document.fixture_only, true);
      assert.equal(bridge.requiredFactsReady, true);
    } finally { await ctx.database.close(); }
  });

  await t.test("array-based certification facts produce a READY Frozen Workflow Profile", async () => {
    const ctx = await context(prepareCertificationSales);
    try {
      const binding = await new EmployeeRuntimeProjectionBindingGate(ctx.database).bind("sales-consultant", ctx.companyId);
      const bridge = buildSalesCoreRuntimeDocument(binding);
      const frozen = createCompanyBrainRuntime({
        sources: [{ company_id: ctx.companyId, document: bridge.document }],
        clock: () => "2026-10-02T00:00:00.000Z",
      });
      const built = await frozen.profiles.build(ctx.companyId);
      assert.equal(built.profile.readiness, "READY");
      assert.ok(built.profile.conversion_action);
      assert.ok(built.profile.sales_process);
      assert.deepEqual(built.profile.qualification_criteria?.criteria, [
        "Customer states a clear need and suitable delivery window",
        "Need or delivery window remains unclear",
        "Clear need",
        "Suitable delivery window",
      ]);
      assert.ok(built.profile.follow_up_policy);
      assert.deepEqual(built.profile.configuration_gaps, []);
      const workflow = deriveStudentWorkflowConfiguration(built.profile);
      assert.deepEqual(workflow.discovery_sequence.map((entry: { criterion: string }) => entry.criterion),
        built.profile.qualification_criteria.criteria);
      assert.equal(ctx.boundary.totalCalls, 0);
    } finally { await ctx.database.close(); }
  });

  await t.test("all four required Frozen fact shapes fail closed before compatibility readiness", async (t2) => {
    const cases: Array<{ name: string; prepare: (value: PortableCompanyBrainPackageV1) => void }> = [
      { name: "CONVERSION_ACTION", prepare: (value) => {
        prepareSales(value); upsert(value as MutablePackage, "emp_ads", "a_conversion_event", 42);
      } },
      { name: "SALES_PROCESS", prepare: (value) => {
        prepareSales(value); upsert(value as MutablePackage, "sales", "sales_steps", ["Discover", ["Nested"]]);
      } },
      { name: "QUALIFICATION_CRITERIA", prepare: (value) => {
        prepareSales(value); upsert(value as MutablePackage, "emp_sales", "s_qualification", { invalid: "criterion" });
      } },
      { name: "FOLLOW_UP_POLICY", prepare: (value) => {
        prepareSales(value); upsert(value as MutablePackage, "emp_sales", "s_followup", {
          enabled: true, intervals_minutes: [1440, 60], max_attempts: 2,
          stop_lead_stages: ["CONVERTED", "CLOSED_LOST"], reset_attempts_on_customer_message: true,
        });
      } },
    ];
    for (const fixture of cases) {
      await t2.test(fixture.name, async () => {
        const ctx = await context(fixture.prepare);
        try {
          if (fixture.name === "QUALIFICATION_CRITERIA") {
            await assert.rejects(
              () => new EmployeeRuntimeProjectionBindingGate(ctx.database).bind("sales-consultant", ctx.companyId),
              (error: unknown) => (error as { code?: string }).code === "SALES_CONFIGURATION_GAP",
            );
          } else {
            const binding = await new EmployeeRuntimeProjectionBindingGate(ctx.database).bind("sales-consultant", ctx.companyId);
            assert.throws(() => buildSalesCoreRuntimeDocument(binding),
              (error: unknown) => error instanceof SalesProjectionCompatibilityError
                && error.code === "SALES_CONFIGURATION_GAP"
                && error.message.includes(fixture.name));
          }
          assert.equal(ctx.boundary.totalCalls, 0);
        } finally { await ctx.database.close(); }
      });
    }
  });

  await t.test("real-provider factory completes exact preflight without invoking the network", async () => {
    const ctx = await context(prepareCertificationSales);
    try {
      const runtime = await createSalesStudentRealProviderRuntime({
        database: ctx.database,
        companyId: ctx.companyId,
        environment: {
          AI_PROVIDER_API_KEY: "offline-sales-preflight-placeholder",
          AI_MODEL_PROVIDER: "openai",
          AI_MODEL_NAME: "gpt-5.6-sol",
          AI_PROVIDER_TIMEOUT_MS: "120000",
        },
      });
      assert.ok(runtime);
      assert.equal(ctx.boundary.totalCalls, 0);
      assert.equal((await ctx.database.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM provider_usage_records WHERE record->>'agentKey'='sales-consultant'",
      )).rows[0]?.count, 0);
    } finally { await ctx.database.close(); }
  });

  await t.test("both Sales OpenAI requests carry their exact output-token budgets over zero-network transport", async () => {
    const ctx = await context(prepareCertificationSales);
    const originalFetch = globalThis.fetch;
    const requests: Array<{ name: string; maxOutputTokens: number; reasoningEffort: string }> = [];
    let sequence = 0;
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as {
        model: string;
        input: string;
        max_output_tokens?: number;
        reasoning: { effort: string };
        store: boolean;
        text: { format: { name: string; schema: any; strict: boolean; type: string } };
      };
      assert.equal(String(_input), "https://api.openai.com/v1/responses");
      assert.equal(init?.method, "POST");
      assert.equal(body.model, "gpt-5.6-sol");
      assert.equal(body.store, false);
      assert.equal(typeof body.max_output_tokens, "number");
      assert.equal(body.text.format.type, "json_schema");
      assert.equal(body.text.format.strict, true);
      assert.doesNotThrow(() => assertOpenAIStructuredOutputSchema(body.text.format.schema));
      assert.equal(JSON.stringify(body.text.format.schema).includes("uniqueItems"), false);
      assert.equal(JSON.stringify(body).includes("offline-sales-budget-placeholder"), false);
      requests.push({ name: body.text.format.name, maxOutputTokens: body.max_output_tokens!, reasoningEffort: body.reasoning.effort });
      const providerInput = JSON.parse(body.input) as { context: any };
      let output: unknown;
      if (body.text.format.name === "sales_semantic_safety_v1") {
        const messageId = providerInput.context.conversation_context.messages[0].message_id as string;
        output = { status: "ASSESSED", coverage: "COMPLETE", safe_for_automation: true,
          reason_code: "COVERED_BENIGN_STRUCTURE", evidence_message_ids: [messageId], escalation_signals: [] };
      } else {
        assert.equal(body.text.format.name, "sales_grounded_reply_v1");
        output = { text: body.text.format.schema.properties.text.enum[0] };
      }
      sequence += 1;
      return new Response(JSON.stringify({ id: `offline-sales-${sequence}`, model: "gpt-5.6-sol",
        service_tier: "default", status: "completed",
        usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
        output_text: JSON.stringify(output) }), { status: 200 });
    }) as typeof fetch;
    try {
      const runtime = await createSalesStudentRealProviderRuntime({
        database: ctx.database, companyId: ctx.companyId,
        environment: { AI_PROVIDER_API_KEY: "offline-sales-budget-placeholder", AI_MODEL_PROVIDER: "openai",
          AI_MODEL_NAME: "gpt-5.6-sol", AI_PROVIDER_TIMEOUT_MS: "120000" },
      });
      const result = await runtime.receiveTurn({ externalContactId: "budget-boundary-contact",
        displayName: "Synthetic Customer", message: "Hello." });
      assert.equal(result.status, "COMPLETED");
      assert.ok(result.customerFacingReply);
      assert.deepEqual(requests, [
        { name: "sales_semantic_safety_v1", maxOutputTokens: SALES_SEMANTIC_MAX_OUTPUT_TOKENS, reasoningEffort: "high" },
        { name: "sales_grounded_reply_v1", maxOutputTokens: SALES_REPLY_MAX_OUTPUT_TOKENS, reasoningEffort: "low" },
      ]);
      assert.equal(result.provider.callCount, 2);
      assert.equal((await ctx.database.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM provider_usage_records WHERE record->>'agentKey'='sales-consultant'",
      )).rows[0]?.count, 2);
    } finally {
      globalThis.fetch = originalFetch;
      await ctx.database.close();
    }
  });

  await t.test("confirmed PRODUCT_SERVICE_INFO completes the previously failing grounded response path", async () => {
    const ctx = await context(prepareCertificationSales);
    try {
      ctx.boundary.forceSemanticSafe = true;
      const runtime = await SalesStudentLocalRealProviderRuntime.create({ database: ctx.database, companyId: ctx.companyId, provider: ctx.boundary });
      const result = await runtime.receiveTurn({ externalContactId: "product-info-confirmed",
        displayName: "Synthetic Customer", message: "What training services do you offer?" });
      assert.equal(result.status, "COMPLETED", JSON.stringify(result));
      assert.equal(result.intent, "PRODUCT_SERVICE_INFO");
      assert.equal(result.handoff.required, false);
      assert.equal(result.handoff.ownerMode, "AI");
      assert.equal(result.provider.callCount, 2);
      assert.ok(result.customerFacingReply?.includes("Product / service"));
      assert.ok(result.businessEvidence.some((fact) => fact.factType === "PRODUCT_SERVICE_INFO" && fact.state === "CONFIRMED"));
    } finally { await ctx.database.close(); }
  });

  await t.test("real E2E fixture mismatch stays isolated and v0.3.3 preserves evidence safety", async () => {
    const failed = await context(prepareCertificationSales);
    try {
      const runtime = await SalesStudentLocalRealProviderRuntime.create({
        database: failed.database, companyId: failed.companyId, provider: failed.boundary,
      });
      const messages = [
        "What training services do you offer?",
        "My problem is choosing a service.",
        "My preferred time is evening.",
        "My requested service is training.",
      ];
      const records = [];
      for (const message of messages) {
        records.push(await runtime.receiveTurn({ externalContactId: "exact-failed-e2e", displayName: "Synthetic Customer", message }));
      }
      const binding = await new EmployeeRuntimeProjectionBindingGate(failed.database).bind("sales-consultant", failed.companyId);
      const qualification = buildSalesCoreRuntimeDocument(binding).document.facts
        .find((fact) => fact.fact_type === "QUALIFICATION_CRITERIA")!;
      assert.deepEqual((qualification.value as { criteria: string[] }).criteria, [
        "Customer states a clear need and suitable delivery window",
        "Need or delivery window remains unclear",
        "Clear need",
        "Suitable delivery window",
      ]);
      assert.ok(records.every((record) => record.qualification.evidence.length === 0));
      assert.notEqual(records.at(-1)!.qualification.leadStage, "QUALIFIED");
      const persisted = await failed.database.query<{ record: any }>(
        "SELECT record FROM sales_runtime_turns WHERE company_id=$1 ORDER BY turn_number",
        [failed.companyId],
      );
      assert.equal(persisted.rows.length, 4);
      assert.ok(persisted.rows.every((row) => row.record.qualification.evidence.length === 0));
    } finally { await failed.database.close(); }

    const corrected = await context(prepareCertificationSales);
    try {
      const runtime = await SalesStudentLocalRealProviderRuntime.create({
        database: corrected.database, companyId: corrected.companyId, provider: corrected.boundary,
      });
      await runtime.receiveTurn({ externalContactId: "criteria-consistent-e2e", displayName: "Synthetic Customer",
        message: "My problem is choosing a service." });
      const explicit = await runtime.receiveTurn({ externalContactId: "criteria-consistent-e2e", displayName: "Synthetic Customer",
        message: "Our clear need is reducing repetitive work, and our suitable delivery window is next month." });
      assert.equal(explicit.intent, "NEEDS_DISCOVERY");
      assert.equal(explicit.qualification.leadStage, "DISCOVERY");
      assert.deepEqual(explicit.qualification.evidence.map((item: any) => item.criterion_id), [
        "criterion-1", "criterion-3", "criterion-4",
      ]);
      assert.ok(explicit.qualification.evidence.every((item: any) => item.company_id === corrected.companyId
        && item.conversation_id === explicit.conversationId && item.contact_id));
      const persisted = await corrected.database.query<{ record: any }>(
        "SELECT record FROM sales_runtime_turns WHERE company_id=$1 ORDER BY turn_number DESC LIMIT 1",
        [corrected.companyId],
      );
      assert.deepEqual(persisted.rows[0]?.record.qualification.evidence.map((item: any) => item.criterion_id), [
        "criterion-1", "criterion-3", "criterion-4",
      ]);
    } finally { await corrected.database.close(); }

    for (const [index, message] of [
      "If our clear need is reducing repetitive work and our suitable delivery window is next month.",
      "Our clear need is unknown and our suitable delivery window is uncertain.",
      "The phrase \"Our clear need is reducing repetitive work\" is only an example.",
      "The phrase ‘Our clear need is reducing repetitive work’ is only an example.",
      "My requested service is training.",
    ].entries()) {
      const protectedCase = await context(prepareCertificationSales);
      try {
        const runtime = await SalesStudentLocalRealProviderRuntime.create({
          database: protectedCase.database, companyId: protectedCase.companyId, provider: protectedCase.boundary,
        });
        const result = await runtime.receiveTurn({ externalContactId: `negative-protection-${index}`,
          displayName: "Synthetic Customer", message });
        assert.equal(result.qualification.evidence.length, 0, message);
        assert.notEqual(result.qualification.leadStage, "QUALIFIED", message);
      } finally { await protectedCase.database.close(); }
    }
  });

  await t.test("corrected v0.3.3 certification sequence respects Human ownership wall", async () => {
    const ctx = await context(prepareCertificationSales);
    try {
      ctx.boundary.forceSemanticSafe = true;
      const runtime = await SalesStudentLocalRealProviderRuntime.create({
        database: ctx.database, companyId: ctx.companyId, provider: ctx.boundary,
      });
      const contact = "v033-retry-certification";
      const turn1 = await runtime.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer",
        message: "What training services do you offer?" });
      const turn2 = await runtime.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer",
        message: "Our clear need is reducing repetitive work, and our suitable delivery window is next month." });
      const turn3 = await runtime.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer",
        message: "I want to request a training consultation." });

      assert.deepEqual([turn1.intent, turn2.intent, turn3.intent],
        ["PRODUCT_SERVICE_INFO", "NEEDS_DISCOVERY", "PURCHASE_INTENT"]);
      assert.deepEqual([turn1.qualification.leadStage, turn2.qualification.leadStage, turn3.qualification.leadStage],
        ["ENGAGED", "DISCOVERY", "SALES_READY"]);
      assert.deepEqual(turn2.qualification.evidence.map((item: any) => item.criterion_id),
        ["criterion-1", "criterion-3", "criterion-4"]);
      assert.equal(turn3.status, "HUMAN_ASSIST");
      assert.equal(turn3.handoff.required, true);
      assert.equal(turn3.handoff.ownerMode, "WAITING_HUMAN");

      const callsBeforeTakeover = ctx.boundary.totalCalls;
      const takeover = await runtime.acceptHumanTakeover(contact);
      assert.ok(takeover);
      const turn4 = await runtime.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer",
        message: "Are you there?" });
      assert.equal(turn4.status, "AI_PAUSED");
      assert.equal(turn4.handoff.ownerMode, "HUMAN");
      assert.equal(turn4.provider.callCount, 0);
      assert.equal(turn4.customerFacingReply, null);
      assert.equal(ctx.boundary.totalCalls, callsBeforeTakeover);

      const [signal] = await runtime.mandatorySignals(contact);
      assert.ok(signal);
      await runtime.resolveMandatorySignal(contact, { signalId: signal.signalId, handoffId: signal.handoffId,
        reason: "Human explicitly resolved the permitted handoff step." });
      const returned = await runtime.returnToAi(contact, { signalId: signal.signalId, handoffId: signal.handoffId,
        reason: "Human explicitly returned the certification conversation to AI." });
      assert.ok(returned);
      const turn5 = await runtime.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer",
        message: "What training services do you offer?" });
      assert.equal(turn5.intent, "PRODUCT_SERVICE_INFO");
      assert.equal(turn5.handoff.ownerMode, "AI");
      assert.ok(turn5.provider.callCount > 0);
      assert.ok(turn5.customerFacingReply);
      const followUp: any = await runtime.scheduleFollowUp(contact);
      assert.equal(followUp.scheduled, true);
      assert.ok([turn1, turn2, turn3, turn4, turn5]
        .every((record) => record.policy.externalActions.length === 0));
      const persisted = await ctx.database.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM sales_runtime_turns WHERE company_id=$1", [ctx.companyId],
      );
      assert.equal(persisted.rows[0]?.count, 5);
      const snapshot = (await ctx.database.query<{ ownerMode: string; revision: number; snapshot: any }>(
        `SELECT owner_mode AS "ownerMode", revision, snapshot FROM sales_runtime_snapshots
         WHERE company_id=$1 AND external_contact_id=$2`, [ctx.companyId, contact],
      )).rows[0];
      assert.equal(snapshot?.ownerMode, "AI");
      assert.ok((snapshot?.revision ?? 0) > 0);
      assert.ok(Array.isArray(snapshot?.snapshot?.handoffs));
      assert.ok(snapshot.snapshot.handoffs.some((handoff: any) => handoff.active === false));
    } finally { await ctx.database.close(); }
  });

  await t.test("resolved mandatory signal lifecycle is exact, auditable, persistent and fail-closed", async () => {
    const ctx = await context(prepareCertificationSales);
    const originalFetch = globalThis.fetch;
    let externalProviderCalls = 0;
    globalThis.fetch = (async () => { externalProviderCalls += 1; throw new Error("NETWORK_PROHIBITED"); }) as typeof fetch;
    try {
      ctx.boundary.detectMandatoryFromContext = true;
      ctx.boundary.forceSemanticSafe = true;
      const runtime = await SalesStudentLocalRealProviderRuntime.create({
        database: ctx.database, companyId: ctx.companyId, provider: ctx.boundary,
        clock: () => "2026-10-03T05:00:00.000Z",
      });
      const contact = `resolved-signal-${randomUUID()}`;
      await runtime.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer",
        message: "What training services do you offer?" });
      const qualified = await runtime.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer",
        message: "Our clear need is reducing repetitive work, and our suitable delivery window is next month." });
      assert.equal(qualified.intent, "NEEDS_DISCOVERY");
      assert.equal(qualified.qualification.leadStage, "DISCOVERY");
      assert.deepEqual(qualified.qualification.evidence.map((item: any) => item.criterion_id),
        ["criterion-1", "criterion-3", "criterion-4"]);

      const handoff = await runtime.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer",
        message: "I want to request a training consultation." });
      assert.equal(handoff.status, "HUMAN_ASSIST");
      assert.equal(handoff.handoff.ownerMode, "WAITING_HUMAN");
      const [signal] = await runtime.mandatorySignals(contact);
      assert.ok(signal);
      assert.equal(signal.state, "OPEN");
      assert.equal(signal.signalType, "PURCHASE_INTENT");
      assert.match(signal.triggeringMessageId, /^mock-inbound:/);

      await runtime.acceptHumanTakeover(contact);
      const callsBeforeHumanOwnedTurn = ctx.boundary.totalCalls;
      const paused = await runtime.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer",
        message: "Are you there?" });
      assert.equal(paused.status, "AI_PAUSED");
      assert.equal(paused.provider.callCount, 0);
      assert.equal(paused.customerFacingReply, null);
      assert.equal(ctx.boundary.totalCalls, callsBeforeHumanOwnedTurn);

      await assert.rejects(() => runtime.resolveMandatorySignal(contact, {
        signalId: randomUUID(), handoffId: signal.handoffId, reason: "Wrong signal binding",
      }), (error) => error instanceof SalesResolvedSignalError && error.code === "SIGNAL_RESOLUTION_BINDING_MISMATCH");
      await assert.rejects(() => runtime.resolveMandatorySignal(contact, {
        signalId: signal.signalId, handoffId: randomUUID(), reason: "Wrong handoff binding",
      }), (error) => error instanceof SalesResolvedSignalError && error.code === "SIGNAL_RESOLUTION_HANDOFF_MISMATCH");

      const resolved = await runtime.resolveMandatorySignal(contact, {
        signalId: signal.signalId, handoffId: signal.handoffId,
        reason: "Human completed the exact training consultation handoff.",
      });
      assert.equal(resolved.state, "RESOLVED_BY_HUMAN");
      assert.equal(resolved.resolutionActor, "student-local-sales-operator");
      const returned: any = await runtime.returnToAi(contact, {
        signalId: signal.signalId, handoffId: signal.handoffId,
        reason: "Exact resolved signal returned to AI.",
      });
      assert.equal(returned.changed, true);
      assert.equal(returned.resolvedSignal.returnToAiRevision > 0, true);

      const resumed = await runtime.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer",
        message: "What training services do you offer?" });
      assert.equal(resumed.status, "COMPLETED");
      assert.equal(resumed.handoff.ownerMode, "AI");
      assert.ok(resumed.customerFacingReply);
      assert.ok(resumed.provider.callCount > 0);
      assert.equal(ctx.boundary.lastSemanticMessageIds.includes(signal.triggeringMessageId), false);

      const persisted = new SqlSalesResolvedMandatorySignalPersistence(ctx.database);
      const records = await persisted.list(ctx.companyId, signal.conversationId);
      assert.equal(records.length, 1);
      assert.equal(records[0]?.state, "RESOLVED_BY_HUMAN");
      assert.equal(records[0]?.triggeringMessageId, signal.triggeringMessageId);
      assert.ok(records[0]?.humanTakeoverAt);
      assert.ok(records[0]?.resolutionAt);
      assert.ok(records[0]?.returnToAiAt);

      let restartObservedIds: string[] = [];
      const afterRestart = new ResolvedSignalAwareSalesSemanticClassifier({ id: "AFTER_RESTART", async assess(input: any) {
        restartObservedIds = input.conversation_context.messages.map((message: any) => String(message.message_id));
        return { provider_id: "AFTER_RESTART", company_id: input.company_id, contact_id: input.contact_id,
          conversation_id: input.conversation_id, message_id: input.message_id, revision: input.revision,
          source_brain_version: input.source_brain_version, primary_intent: input.primary_intent.intent,
          status: "ASSESSED", coverage: "COMPLETE", safe_for_automation: true,
          reason_code: "COVERED_BENIGN_STRUCTURE", evidence_message_ids: [input.message_id], escalation_signals: [] };
      } }, new SqlSalesResolvedMandatorySignalPersistence(ctx.database));
      await afterRestart.assess({ company_id: ctx.companyId, contact_id: "contact", conversation_id: signal.conversationId,
        message_id: "mock-inbound:after-restart", revision: 99, source_brain_version: "active-1",
        primary_intent: { intent: "PRODUCT_SERVICE_INFO" }, conversation_context: { messages: [
          { message_id: signal.triggeringMessageId, actor: "CUSTOMER", text: signal.triggeringMessage },
          { message_id: "mock-inbound:after-restart", actor: "CUSTOMER", text: "What training services do you offer?" },
        ] } });
      assert.deepEqual(restartObservedIds, ["mock-inbound:after-restart"]);

      const second = await runtime.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer",
        message: "I want to request a training consultation." });
      assert.equal(second.status, "HUMAN_ASSIST");
      assert.equal(second.handoff.reason, "PURCHASE_INTENT");
      const signals = await runtime.mandatorySignals(contact);
      assert.equal(signals.length, 2);
      assert.notEqual(signals[0]?.signalId, signals[1]?.signalId);
      const newSignal = signals.find((candidate) => candidate.signalId !== signal.signalId);
      assert.equal(newSignal?.state, "OPEN");
      assert.equal(newSignal?.signalType, "PURCHASE_INTENT");
      assert.equal(externalProviderCalls, 0);

      const tgz = await readFile(new URL("../../integrations/sales-consultant/vendor/ai-sales-consultant-master-0.3.3.tgz", import.meta.url));
      assert.equal(createHash("sha256").update(tgz).digest("hex"),
        "19189e21fbfb6e8ebeed8ca6529ae7b2fb257fc3975f2cef604e62334b4564a2");
    } finally {
      globalThis.fetch = originalFetch;
      await ctx.database.close();
    }
  });

  await t.test("runtime rehydration preserves conversation identity, resolution, safety, and repeated restart determinism", async () => {
    const ctx = await context(prepareCertificationSales);
    const originalFetch = globalThis.fetch;
    let networkCalls = 0;
    globalThis.fetch = (async () => { networkCalls += 1; throw new Error("NETWORK_PROHIBITED"); }) as typeof fetch;
    try {
      ctx.boundary.detectMandatoryFromContext = true;
      ctx.boundary.forceSemanticSafe = true;
      const contact = `rehydration-${randomUUID()}`;
      const first = await SalesStudentLocalRealProviderRuntime.create({
        database: ctx.database, companyId: ctx.companyId, provider: ctx.boundary,
        clock: () => "2026-10-03T14:00:00.000Z",
      });
      await first.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer",
        message: "Our clear need is reducing repetitive work, and our suitable delivery window is next month." });
      const handoff = await first.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer",
        message: "I want to request a training consultation." });
      const conversationId = handoff.conversationId;
      const [signal] = await first.mandatorySignals(contact);
      assert.ok(signal);
      await first.acceptHumanTakeover(contact);
      const callsBeforeHumanTurn = ctx.boundary.totalCalls;
      const paused = await first.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer",
        message: "Are you there?" });
      assert.equal(paused.provider.callCount, 0);
      assert.equal(ctx.boundary.totalCalls, callsBeforeHumanTurn);
      await first.resolveMandatorySignal(contact, { signalId: signal.signalId, handoffId: signal.handoffId,
        reason: "Human resolved the exact handoff." });
      await first.returnToAi(contact, { signalId: signal.signalId, handoffId: signal.handoffId,
        reason: "Human returned the exact conversation to AI." });

      const secondBoundary = new ControlledSalesBoundary(new SalesUsageAdapter(ctx.database));
      secondBoundary.detectMandatoryFromContext = true;
      secondBoundary.forceSemanticSafe = true;
      const second = await SalesStudentLocalRealProviderRuntime.create({
        database: ctx.database, companyId: ctx.companyId, provider: secondBoundary,
        clock: () => "2026-10-03T14:01:00.000Z",
      });
      const callsBeforeRehydration = secondBoundary.totalCalls;
      const restoredSignals = await second.mandatorySignals(contact);
      assert.equal(secondBoundary.totalCalls, callsBeforeRehydration);
      assert.equal(restoredSignals.length, 1);
      assert.equal(restoredSignals[0]?.state, "RESOLVED_BY_HUMAN");
      assert.ok(restoredSignals[0]?.returnToAiAt);
      const resumed = await second.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer",
        message: "What training services do you offer?" });
      assert.equal(resumed.conversationId, conversationId);
      assert.equal(resumed.handoff.ownerMode, "AI");
      assert.equal(resumed.status, "COMPLETED");
      assert.equal(secondBoundary.lastSemanticMessageIds.includes(signal.triggeringMessageId), false);
      const newSignalTurn = await second.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer",
        message: "I want to buy the workshop now." });
      assert.equal(newSignalTurn.conversationId, conversationId);
      assert.equal(newSignalTurn.status, "HUMAN_ASSIST");
      assert.equal(newSignalTurn.handoff.ownerMode, "WAITING_HUMAN");
      const afterNewSignal = await second.mandatorySignals(contact);
      assert.equal(afterNewSignal.length, 2);
      assert.equal(afterNewSignal[0]?.state, "RESOLVED_BY_HUMAN");
      assert.equal(afterNewSignal[1]?.state, "OPEN");
      assert.notEqual(afterNewSignal[0]?.signalId, afterNewSignal[1]?.signalId);

      const thirdBoundary = new ControlledSalesBoundary(new SalesUsageAdapter(ctx.database));
      const third = await SalesStudentLocalRealProviderRuntime.create({
        database: ctx.database, companyId: ctx.companyId, provider: thirdBoundary,
        clock: () => "2026-10-03T14:02:00.000Z",
      });
      const twiceRestored = await third.mandatorySignals(contact);
      assert.equal(twiceRestored.length, 2);
      assert.equal(thirdBoundary.totalCalls, 0);
      const snapshots = await ctx.database.query<{ conversationId: string; ownerMode: string; count: number }>(
        `SELECT min(conversation_id) AS "conversationId",min(owner_mode) AS "ownerMode",count(*)::int AS count
         FROM sales_runtime_snapshots WHERE company_id=$1 AND external_contact_id=$2`, [ctx.companyId, contact]);
      assert.equal(snapshots.rows[0]?.count, 1);
      assert.equal(snapshots.rows[0]?.conversationId, conversationId);
      assert.equal(snapshots.rows[0]?.ownerMode, "WAITING_HUMAN");
      assert.equal(networkCalls, 0);
    } finally {
      globalThis.fetch = originalFetch;
      await ctx.database.close();
    }
  });

  await t.test("runtime rehydration rejects corrupted company/contact bindings before Provider execution", async (t2) => {
    for (const fixture of [
      { name: "company", path: "{resolution,company_id}", value: "wrong-company", error: /SALES_PERSISTED_CONVERSATION_CORRUPT/ },
      { name: "contact", path: "{resolution,contact_id}", value: "wrong-contact", error: /SALES_PERSISTED_CONVERSATION_CORRUPT/ },
      { name: "state-contact", path: "{state,contact_id}", value: "wrong-state-contact", error: /SALES_PERSISTED_CONVERSATION_CORRUPT/ },
    ]) await t2.test(fixture.name, async () => {
      const ctx = await context(prepareCertificationSales);
      try {
        const contact = `corrupt-${fixture.name}-${randomUUID()}`;
        const first = await SalesStudentLocalRealProviderRuntime.create({ database: ctx.database,
          companyId: ctx.companyId, provider: ctx.boundary });
        await first.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer", message: "Hello." });
        await ctx.database.query(
          `UPDATE sales_runtime_snapshots SET snapshot=jsonb_set(snapshot,$3::text[],to_jsonb($4::text),false)
           WHERE company_id=$1 AND external_contact_id=$2`,
          [ctx.companyId, contact, fixture.path.slice(1, -1).split(","), fixture.value],
        );
        const boundary = new ControlledSalesBoundary(new SalesUsageAdapter(ctx.database));
        const restarted = await SalesStudentLocalRealProviderRuntime.create({ database: ctx.database,
          companyId: ctx.companyId, provider: boundary });
        await assert.rejects(() => restarted.receiveTurn({ externalContactId: contact,
          displayName: "Synthetic Customer", message: "Hello again." }), fixture.error);
        assert.equal(boundary.totalCalls, 0);
        assert.equal((await ctx.database.query<{ count: number }>(
          "SELECT count(*)::int AS count FROM sales_runtime_snapshots WHERE company_id=$1 AND external_contact_id=$2",
          [ctx.companyId, contact])).rows[0]?.count, 1);
      } finally { await ctx.database.close(); }
    });
  });

  await t.test("runtime rehydration rejects an invalid snapshot and ambiguous lookup deterministically", async () => {
    const ctx = await context(prepareCertificationSales);
    try {
      const contact = `invalid-snapshot-${randomUUID()}`;
      const first = await SalesStudentLocalRealProviderRuntime.create({ database: ctx.database,
        companyId: ctx.companyId, provider: ctx.boundary });
      await first.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer", message: "Hello." });
      await ctx.database.query(
        `UPDATE sales_runtime_snapshots SET snapshot='{}'::jsonb WHERE company_id=$1 AND external_contact_id=$2`,
        [ctx.companyId, contact],
      );
      const boundary = new ControlledSalesBoundary(new SalesUsageAdapter(ctx.database));
      const restarted = await SalesStudentLocalRealProviderRuntime.create({ database: ctx.database,
        companyId: ctx.companyId, provider: boundary });
      await assert.rejects(() => restarted.mandatorySignals(contact), /SALES_PERSISTED_CONVERSATION_CORRUPT/);
      assert.equal(boundary.totalCalls, 0);

      const fakeDatabase = { query: async () => ({ rows: [{}, {}] }) } as any;
      await assert.rejects(() => new SqlSalesRuntimePersistence(fakeDatabase)
        .getByExternalContact("company", "contact"), /SALES_PERSISTED_CONVERSATION_AMBIGUOUS/);
    } finally { await ctx.database.close(); }
  });

  await t.test("unresolved signal blocks Return-to-AI and wrong conversation binding is rejected", async () => {
    const ctx = await context(prepareCertificationSales);
    try {
      ctx.boundary.detectMandatoryFromContext = true;
      const runtime = await SalesStudentLocalRealProviderRuntime.create({ database: ctx.database, companyId: ctx.companyId, provider: ctx.boundary });
      const contact = `unresolved-${randomUUID()}`;
      await runtime.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer",
        message: "I want to request a training consultation." });
      await runtime.acceptHumanTakeover(contact);
      const [signal] = await runtime.mandatorySignals(contact);
      assert.ok(signal);
      await assert.rejects(() => runtime.returnToAi(contact, {
        signalId: signal.signalId, handoffId: signal.handoffId, reason: "Unsafe unresolved return",
      }), (error) => error instanceof SalesResolvedSignalError && error.code === "RETURN_TO_AI_RESOLUTION_REQUIRED");
      const persistence = new SqlSalesResolvedMandatorySignalPersistence(ctx.database);
      await assert.rejects(() => persistence.resolve({ signalId: signal.signalId, companyId: ctx.companyId,
        conversationId: "wrong-conversation", handoffId: signal.handoffId, actor: "student-local-sales-operator",
        reason: "Wrong conversation", occurredAt: new Date().toISOString() }),
      (error) => error instanceof SalesResolvedSignalError && error.code === "SIGNAL_RESOLUTION_BINDING_MISMATCH");
    } finally { await ctx.database.close(); }
  });

  await t.test("new Payment and Complaint signals still re-handoff after unrelated resolved history", async (t2) => {
    for (const fixture of [
      { name: "payment", message: "How do I pay now?", reason: "PAYMENT_QUERY" },
      { name: "complaint", message: "I am angry and want to make a complaint.", reason: "COMPLAINT_EMOTION" },
    ]) await t2.test(fixture.name, async () => {
      const ctx = await context(prepareCertificationSales);
      try {
        ctx.boundary.detectMandatoryFromContext = true;
        ctx.boundary.forceSemanticSafe = true;
        const runtime = await SalesStudentLocalRealProviderRuntime.create({ database: ctx.database, companyId: ctx.companyId, provider: ctx.boundary });
        const contact = `${fixture.name}-${randomUUID()}`;
        const first = await runtime.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer",
          message: fixture.message });
        assert.equal(first.status, "HUMAN_ASSIST");
        assert.equal(first.handoff.ownerMode, "WAITING_HUMAN");
        assert.equal(first.handoff.reason, fixture.reason);
        const [signal] = await runtime.mandatorySignals(contact);
        assert.equal(signal?.signalType, fixture.reason);
      } finally { await ctx.database.close(); }
    });
  });

  await t.test("missing PRODUCT_SERVICE_INFO remains fail-closed", async (t2) => {
    const cases = [
      { name: "missing", prepare: (value: PortableCompanyBrainPackageV1) => {
        prepareCertificationSales(value);
        removeAnswer(value as MutablePackage, "products", "main_offer");
        upsert(value as MutablePackage, "products", "other_offers", ["Offer A", "Offer B"]);
      } },
    ];
    for (const fixture of cases) await t2.test(fixture.name, async () => {
      const ctx = await context(fixture.prepare);
      try {
        const runtime = await SalesStudentLocalRealProviderRuntime.create({ database: ctx.database, companyId: ctx.companyId, provider: ctx.boundary });
        const result = await runtime.receiveTurn({ externalContactId: `product-info-${fixture.name}`,
          displayName: "Synthetic Customer", message: "What training services do you offer?" });
        assert.equal(result.customerFacingReply, null);
        assert.equal(result.intent, "PRODUCT_SERVICE_INFO");
        assert.equal(result.status, "HUMAN_ASSIST");
        assert.equal(result.handoff.required, true);
        assert.equal(result.handoff.ownerMode, "WAITING_HUMAN");
        assert.equal(result.handoff.reason, "UNCONFIRMED_BUSINESS_FACT");
        assert.equal(result.provider.callCount, 1);
      } finally { await ctx.database.close(); }
    });
  });

  // Owner decision 2026-11-07 (v2.3.3): a filled field is current truth once its version passed Human review and
  // activation, whatever its knowledge type. Before, an "operating" main offer stayed unconfirmed and handed off.
  await t.test("a filled operating main offer completes the grounded response path like a long-term one", async () => {
    const ctx = await context((value) => {
      prepareCertificationSales(value);
      upsert(value as MutablePackage, "products", "main_offer", "Time-sensitive workshop", "operating");
    });
    try {
      ctx.boundary.forceSemanticSafe = true;
      const runtime = await SalesStudentLocalRealProviderRuntime.create({ database: ctx.database, companyId: ctx.companyId, provider: ctx.boundary });
      const result = await runtime.receiveTurn({ externalContactId: "product-info-operating",
        displayName: "Synthetic Customer", message: "What training services do you offer?" });
      assert.equal(result.status, "COMPLETED", JSON.stringify(result));
      assert.equal(result.intent, "PRODUCT_SERVICE_INFO");
      assert.equal(result.handoff.required, false);
      assert.equal(result.provider.callCount, 2);
      assert.ok(result.businessEvidence.some((fact) => fact.factType === "PRODUCT_SERVICE_INFO" && fact.state === "CONFIRMED"));
    } finally { await ctx.database.close(); }
  });

  await t.test("Sales Structured Output compatibility rejects uniqueItems deterministically", () => {
    assert.throws(
      () => assertOpenAIStructuredOutputSchema({
        type: "object",
        additionalProperties: false,
        properties: {
          ids: { type: "array", items: { type: "string" }, uniqueItems: true },
        },
        required: ["ids"],
      }),
      (error: unknown) => error instanceof OpenAIStructuredSchemaCompatibilityError
        && error.audit.issues.some((issue) => issue.code === "UNSUPPORTED_KEYWORD_UNIQUEITEMS"
          && issue.path === "$.properties.ids"),
    );
  });

  await t.test("semantic output duplicates and malformed output fail closed without retry", async (t2) => {
    const cases = [
      {
        name: "duplicate top-level evidence IDs",
        output: (messageId: string) => ({
          status: "ASSESSED", coverage: "COMPLETE", safe_for_automation: true,
          reason_code: "COVERED_BENIGN_STRUCTURE",
          evidence_message_ids: [messageId, messageId], escalation_signals: [],
        }),
      },
      {
        name: "duplicate escalation message IDs",
        output: (messageId: string) => ({
          status: "ASSESSED", coverage: "COMPLETE", safe_for_automation: false,
          reason_code: "EXISTING_MANDATORY_SIGNAL", evidence_message_ids: [messageId],
          escalation_signals: [{ reason: "HUMAN_REQUEST", certainty: "SUPPORTED",
            message_ids: [messageId, messageId] }],
        }),
      },
      {
        name: "malformed semantic output",
        output: (messageId: string) => ({
          status: "NOT_ALLOWED", coverage: "COMPLETE", safe_for_automation: true,
          reason_code: "COVERED_BENIGN_STRUCTURE", evidence_message_ids: [messageId], escalation_signals: [],
        }),
      },
    ] as const;
    for (const fixture of cases) {
      await t2.test(fixture.name, async () => {
        const ctx = await context(prepareCertificationSales);
        const originalFetch = globalThis.fetch;
        let calls = 0;
        globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit) => {
          calls += 1;
          const body = JSON.parse(String(init?.body));
          assert.equal(body.text.format.name, "sales_semantic_safety_v1");
          const providerInput = JSON.parse(body.input);
          const messageId = providerInput.context.conversation_context.messages[0].message_id as string;
          return new Response(JSON.stringify({ id: `offline-duplicate-${calls}`, model: "gpt-5.6-sol",
            service_tier: "default", status: "completed",
            usage: { input_tokens: 100, output_tokens: 20, total_tokens: 120 },
            output_text: JSON.stringify(fixture.output(messageId)) }), { status: 200 });
        }) as typeof fetch;
        try {
          const runtime = await createSalesStudentRealProviderRuntime({
            database: ctx.database, companyId: ctx.companyId,
            environment: { AI_PROVIDER_API_KEY: "offline-sales-duplicate-placeholder", AI_MODEL_PROVIDER: "openai",
              AI_MODEL_NAME: "gpt-5.6-sol", AI_PROVIDER_TIMEOUT_MS: "120000" },
          });
          const result = await runtime.receiveTurn({ externalContactId: `duplicate-${fixture.name}`,
            displayName: "Synthetic Customer", message: "Hello." });
          assert.equal(result.customerFacingReply, null);
          assert.ok(["FAILED_SAFE", "HUMAN_ASSIST"].includes(result.status));
          assert.equal(result.provider.callCount, 1);
          assert.equal(calls, 1);
        } finally {
          globalThis.fetch = originalFetch;
          await ctx.database.close();
        }
      });
    }
  });

  await t.test("HTTP 400 keeps only sanitized diagnostics in persisted Sales evidence", async () => {
    const ctx = await context(prepareCertificationSales);
    const originalFetch = globalThis.fetch;
    const credential = "offline-sales-http-diagnostic-secret";
    const privatePayload = "PRIVATE SYNTHETIC CUSTOMER PAYLOAD";
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ error: {
        type: "invalid_request_error",
        code: "invalid_json_schema",
        param: "text.format.schema",
        message: `Invalid schema for ${privatePayload}.`,
      } }), { status: 400, headers: { "x-request-id": "req_safe_sales_400" } });
    }) as typeof fetch;
    try {
      const runtime = await createSalesStudentRealProviderRuntime({
        database: ctx.database, companyId: ctx.companyId,
        environment: { AI_PROVIDER_API_KEY: credential, AI_MODEL_PROVIDER: "openai",
          AI_MODEL_NAME: "gpt-5.6-sol", AI_PROVIDER_TIMEOUT_MS: "120000" },
      });
      const result = await runtime.receiveTurn({ externalContactId: "http-400-diagnostic",
        displayName: "Synthetic Customer", message: privatePayload });
      assert.equal(calls, 1);
      assert.equal(result.customerFacingReply, null);
      assert.equal(result.provider.callCount, 1);
      assert.equal(result.provider.diagnostics.length, 1);
      assert.deepEqual(result.provider.diagnostics[0], {
        stage: "sales_semantic_safety_v1",
        taskId: result.turnId,
        provider: "openai",
        model: "gpt-5.6-sol",
        providerOutputValidated: false,
        failureStage: "HTTP_RESPONSE",
        httpStatus: 400,
        providerErrorType: "invalid_request_error",
        providerErrorCode: "invalid_json_schema",
        providerErrorParam: "text.format.schema",
        providerRequestId: "req_safe_sales_400",
        sanitizedProviderMessage: "Invalid schema for [REDACTED_CONTEXT].",
      });
      const persisted = (await ctx.database.query<{ record: unknown }>(
        "SELECT record FROM sales_runtime_turns WHERE id=$1", [result.turnId],
      )).rows[0]!.record;
      const serialized = JSON.stringify((persisted as { provider: { diagnostics: unknown[] } }).provider.diagnostics);
      for (const forbidden of [credential, privatePayload, "Authorization", "private.example", "conversation_context", "company_context"]) {
        assert.equal(serialized.includes(forbidden), false, forbidden);
      }
    } finally {
      globalThis.fetch = originalFetch;
      await ctx.database.close();
    }
  });

  await t.test("output-token incomplete status persists a safe Sales failure with no reply or retry", async () => {
    const ctx = await context(prepareCertificationSales);
    const originalFetch = globalThis.fetch;
    let calls = 0;
    globalThis.fetch = (async () => {
      calls += 1;
      return new Response(JSON.stringify({ id: "offline-sales-incomplete", model: "gpt-5.6-sol",
        service_tier: "default", status: "incomplete", incomplete_details: { reason: "max_output_tokens" },
        usage: { input_tokens: 100, output_tokens: 64, total_tokens: 164 },
        output_text: JSON.stringify({ status: "ASSESSED", coverage: "COMPLETE", safe_for_automation: true,
          reason_code: "COVERED_BENIGN_STRUCTURE", evidence_message_ids: ["not-authoritative"], escalation_signals: [] }) }),
      { status: 200 });
    }) as typeof fetch;
    try {
      const runtime = await createSalesStudentRealProviderRuntime({
        database: ctx.database, companyId: ctx.companyId,
        environment: { AI_PROVIDER_API_KEY: "offline-sales-incomplete-placeholder", AI_MODEL_PROVIDER: "openai",
          AI_MODEL_NAME: "gpt-5.6-sol", AI_PROVIDER_TIMEOUT_MS: "120000" },
      });
      const result = await runtime.receiveTurn({ externalContactId: "incomplete-output-contact",
        displayName: "Synthetic Customer", message: "Hello." });
      assert.equal(result.customerFacingReply, null);
      assert.ok(["FAILED_SAFE", "HUMAN_ASSIST"].includes(result.status));
      assert.equal(result.provider.callCount, 1);
      assert.equal(calls, 1);
      const usage = await ctx.database.query<{ outcome: string; outputTokens: number }>(
        `SELECT record->>'outcome' AS outcome,(record->>'outputTokens')::int AS "outputTokens"
         FROM provider_usage_records WHERE record->>'agentKey'='sales-consultant'`,
      );
      assert.deepEqual(usage.rows, [{ outcome: "failure", outputTokens: 64 }]);
      assert.equal((await ctx.database.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM sales_runtime_turns",
      )).rows[0]?.count, 1);
    } finally {
      globalThis.fetch = originalFetch;
      await ctx.database.close();
    }
  });

  await t.test("3. missing readiness fact fails before any Provider call", async () => {
    const ctx = await context((value) => { prepareSales(value); upsert(value as MutablePackage, "emp_sales", "s_followup", "Not configured"); });
    try {
      await assert.rejects(() => SalesStudentLocalRealProviderRuntime.create({ database: ctx.database, companyId: ctx.companyId, provider: ctx.boundary }),
        (error: unknown) => (error as { code?: string }).code === "SALES_CONFIGURATION_GAP" || (error as Error).message === "SALES_CONFIGURATION_GAP");
      assert.equal(ctx.boundary.totalCalls, 0);
    } finally { await ctx.database.close(); }
  });

  await t.test("4-6. ASK_HUMAN/FRESHNESS/CONFLICT remain non-current in the bridge", async () => {
    const fresh = await context();
    try {
      const bridge = buildSalesCoreRuntimeDocument(await new EmployeeRuntimeProjectionBindingGate(fresh.database).bind("sales-consultant", fresh.companyId));
      const promotion = bridge.document.facts.find((fact) => fact.fact_type === "PROMOTION")!;
      assert.equal(promotion.state, "PENDING"); assert.equal(promotion.value, null);
    } finally { await fresh.database.close(); }
    const conflict = await context((value) => { prepareSales(value); upsert(value as MutablePackage, "permissions", "ask_human", "Conflicting synthetic owner instruction"); });
    try {
      const bridge = buildSalesCoreRuntimeDocument(await new EmployeeRuntimeProjectionBindingGate(conflict.database).bind("sales-consultant", conflict.companyId));
      assert.ok(bridge.document.facts.some((fact) => fact.state === "CONFLICT" && fact.value === null));
    } finally { await conflict.database.close(); }
  });

  await t.test("7-10,16,18. bounded multi-turn continuity persists structured state and usage", async () => {
    const ctx = await context();
    try {
      const runtime = await SalesStudentLocalRealProviderRuntime.create({ database: ctx.database, companyId: ctx.companyId, provider: ctx.boundary });
      const messages = ["Hello.", "My problem is choosing a service.", "My preferred time is evening.",
        "My requested service is training.", "My customer need is practical guidance."];
      const records = [];
      for (const message of messages) records.push(await runtime.receiveTurn({ externalContactId: "local-contact-a", displayName: "Synthetic Customer", message }));
      assert.equal(new Set(records.map((record) => record.conversationId)).size, 1);
      assert.deepEqual(records.map((record) => record.turnNumber), [1, 2, 3, 4, 5]);
      assert.ok(records.some((record) => record.provider.callCount > 0));
      assert.ok(records.filter((record) => record.status === "COMPLETED").every((record) => record.provider.callCount > 0));
      assert.ok(records.some((record) => record.intent !== "UNKNOWN"));
      assert.ok(records.at(-1)!.qualification.evidence.length > 0,
        JSON.stringify(records.map((record) => ({ status: record.status, intent: record.intent,
          stage: record.qualification.leadStage, evidence: record.qualification.evidence.length, calls: record.provider.callCount }))));
      const persisted = await ctx.database.query<{ count: number }>("SELECT count(*)::int AS count FROM sales_runtime_turns");
      const usage = await ctx.database.query<{ count: number }>("SELECT count(*)::int AS count FROM provider_usage_records WHERE record->>'agentKey'='sales-consultant'");
      assert.equal(persisted.rows[0]?.count, 5); assert.ok((usage.rows[0]?.count ?? 0) >= 5);
      assert.ok(records.every((record) => record.policy.externalActions.length === 0));
    } finally { await ctx.database.close(); }
  });

  await t.test("11. follow-up remains the Frozen local core behavior", async () => {
    const ctx = await context();
    try {
      const runtime = await SalesStudentLocalRealProviderRuntime.create({ database: ctx.database, companyId: ctx.companyId, provider: ctx.boundary });
      await runtime.receiveTurn({ externalContactId: "local-contact-b", displayName: "Synthetic Customer", message: "Hello." });
      await runtime.receiveTurn({ externalContactId: "local-contact-b", displayName: "Synthetic Customer", message: "My problem is choosing a service." });
      const result: any = await runtime.scheduleFollowUp("local-contact-b");
      assert.equal(result.scheduled, true);
    } finally { await ctx.database.close(); }
  });

  await t.test("11b. Return-to-AI cancels the old plan and creates only a newly eligible follow-up", async () => {
    const ctx = await context();
    const originalFetch = globalThis.fetch;
    let networkCalls = 0;
    globalThis.fetch = (async () => { networkCalls += 1; throw new Error("NETWORK_PROHIBITED"); }) as typeof fetch;
    try {
      ctx.boundary.detectMandatoryFromContext = true;
      ctx.boundary.forceSemanticSafe = true;
      const contact = `return-follow-up-${randomUUID()}`;
      const runtime = await SalesStudentLocalRealProviderRuntime.create({
        database: ctx.database, companyId: ctx.companyId, provider: ctx.boundary,
        clock: () => "2026-10-04T03:00:00.000Z",
      });
      await runtime.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer", message: "Hello." });
      await runtime.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer",
        message: "My problem is choosing a service." });
      const oldPlan: any = await runtime.scheduleFollowUp(contact);
      assert.equal(oldPlan.scheduled, true);
      const oldFollowUpId = oldPlan.plan.follow_up_id;

      const handoff = await runtime.receiveTurn({ externalContactId: contact, displayName: "Synthetic Customer",
        message: "I have a complaint and need a person to review it." });
      assert.equal(handoff.status, "HUMAN_ASSIST");
      const [signal] = await runtime.mandatorySignals(contact);
      assert.ok(signal);
      await runtime.acceptHumanTakeover(contact);
      const providerCallsBeforeReturn = ctx.boundary.totalCalls;
      await runtime.resolveMandatorySignal(contact, { signalId: signal.signalId, handoffId: signal.handoffId,
        reason: "Human resolved the exact complaint handoff." });
      const returned: any = await runtime.returnToAi(contact, { signalId: signal.signalId, handoffId: signal.handoffId,
        reason: "Human explicitly returned the conversation to AI." });
      assert.equal(ctx.boundary.totalCalls, providerCallsBeforeReturn);
      assert.equal(returned.changed, true);
      assert.equal(returned.followUpReevaluation.scheduled, true);
      assert.notEqual(returned.followUpReevaluation.plan.follow_up_id, oldFollowUpId);

      const persisted = await ctx.database.query<{ snapshot: any }>(
        "SELECT snapshot FROM sales_runtime_snapshots WHERE company_id=$1 AND external_contact_id=$2",
        [ctx.companyId, contact],
      );
      const followUps = persisted.rows[0]?.snapshot?.follow_ups ?? [];
      assert.equal(followUps.find((item: any) => item.follow_up_id === oldFollowUpId)?.status, "CANCELLED");
      assert.equal(followUps.filter((item: any) => item.status === "PENDING").length, 1);
      assert.equal(followUps.find((item: any) => item.status === "PENDING")?.follow_up_id,
        returned.followUpReevaluation.plan.follow_up_id);
      assert.equal(networkCalls, 0);
    } finally {
      globalThis.fetch = originalFetch;
      await ctx.database.close();
    }
  });

  await t.test("12-14. handoff, Human takeover provider=0, and explicit Return-to-AI reuse Frozen semantics", async () => {
    const ctx = await context();
    try {
      const runtime = await SalesStudentLocalRealProviderRuntime.create({ database: ctx.database, companyId: ctx.companyId, provider: ctx.boundary });
      const handoff = await runtime.receiveTurn({ externalContactId: "local-contact-c", displayName: "Synthetic Customer", message: "I want to request a training consultation." });
      assert.equal(handoff.handoff.required, true);
      await runtime.acceptHumanTakeover("local-contact-c");
      const paused = await runtime.receiveTurn({ externalContactId: "local-contact-c", displayName: "Synthetic Customer", message: "Are you there?" });
      assert.equal(paused.status, "AI_PAUSED"); assert.equal(paused.provider.callCount, 0);
      const [signal] = await runtime.mandatorySignals("local-contact-c");
      assert.ok(signal);
      await runtime.resolveMandatorySignal("local-contact-c", { signalId: signal.signalId, handoffId: signal.handoffId,
        reason: "Human resolved the exact mandatory signal." });
      await runtime.returnToAi("local-contact-c", { signalId: signal.signalId, handoffId: signal.handoffId,
        reason: "Human explicitly returned the conversation to AI." });
      const resumed = await runtime.receiveTurn({ externalContactId: "local-contact-c", displayName: "Synthetic Customer", message: "Hello." });
      assert.ok(resumed.provider.callCount > 0);
    } finally { await ctx.database.close(); }
  });

  await t.test("15-16. Provider and structured-output failures persist safe state without a reply", async () => {
    for (const mode of ["provider", "schema"] as const) {
      const ctx = await context();
      try {
        if (mode === "provider") ctx.boundary.failSemantic = true; else ctx.boundary.invalidOutput = true;
        const runtime = await SalesStudentLocalRealProviderRuntime.create({ database: ctx.database, companyId: ctx.companyId, provider: ctx.boundary });
        const record = await runtime.receiveTurn({ externalContactId: `failure-${mode}`, displayName: "Synthetic Customer", message: "Hello." });
        assert.equal(record.customerFacingReply, null);
        assert.ok(["FAILED_SAFE", "HUMAN_ASSIST"].includes(record.status));
        assert.equal((await ctx.database.query<{ count: number }>("SELECT count(*)::int AS count FROM sales_runtime_turns")).rows[0]?.count, 1);
      } finally { await ctx.database.close(); }
    }
  });

  await t.test("17. ACTIVE replacement invalidates the bound runtime before Provider execution", async () => {
    const ctx = await context();
    try {
      const runtime = await SalesStudentLocalRealProviderRuntime.create({ database: ctx.database, companyId: ctx.companyId, provider: ctx.boundary });
      await activateSyntheticPortableCompanyBrain(ctx.database, ctx.companyId, { revision: "2", packageId: randomUUID(), preparePackage: prepareSales });
      await assert.rejects(() => runtime.receiveTurn({ externalContactId: "stale", displayName: "Synthetic Customer", message: "Hello." }), /ACTIVE|binding/i);
      assert.equal(ctx.boundary.totalCalls, 0);
    } finally { await ctx.database.close(); }
  });

  await t.test("19-20. credential-like content is rejected and no WABA/Meta/CRM side effect exists", async () => {
    const ctx = await context();
    try {
      const syntheticCredential = ["sk", "proj", "synthetic", "credential", "that", "must", "never", "persist"].join("-");
      const runtime = await SalesStudentLocalRealProviderRuntime.create({ database: ctx.database, companyId: ctx.companyId, provider: ctx.boundary,
        sensitiveValues: [syntheticCredential] });
      await assert.rejects(() => runtime.receiveTurn({ externalContactId: "secret", displayName: "Synthetic Customer",
        message: syntheticCredential }), /secret|sensitive/i);
      assert.equal(ctx.boundary.totalCalls, 0);
      assert.equal((await ctx.database.query<{ count: number }>("SELECT count(*)::int AS count FROM sales_runtime_turns")).rows[0]?.count, 0);
      assert.equal((await ctx.database.query<{ count: number }>("SELECT count(*)::int AS count FROM meta_sync_records")).rows[0]?.count, 0);
    } finally { await ctx.database.close(); }
  });
});
