import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { createCompanyBrainRuntime } from "ai-sales-consultant-master/company-brain-runtime";

import { EmployeeRuntimeProjectionBindingGate } from "../../core/company-brain/binding/employee-runtime-projection-binding-gate.js";
import { applyDevelopmentMigrations, applyPortableSeed } from "../../database/dev/migration-runner.js";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import {
  assessCustomerFactPresentationReadiness,
  type CustomerFactPresentationClassification,
} from "../../integrations/sales-consultant/customer-fact-presentation-readiness.js";
import {
  buildSalesCoreRuntimeDocument,
  FROZEN_SALES_FACT_TYPES,
} from "../../integrations/sales-consultant/sales-projection-compatibility-bridge.js";
import type {
  PortableCompanyBrainPackageV1,
  PortableJsonValue,
} from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";

type MutablePackage = PortableCompanyBrainPackageV1 & Record<string, unknown>;

function upsert(
  value: MutablePackage,
  moduleId: string,
  questionId: string,
  answer: PortableJsonValue,
  knowledgeType: "long_term" | "operating" = "long_term",
): void {
  const module = value.modules.find((candidate) => candidate.moduleId === moduleId);
  assert.ok(module);
  const row = { questionId, question: `Synthetic ${moduleId}.${questionId}`, tier: "core" as const, required: true,
    knowledgeType, originalLanguage: "en", originalAnswer: answer, structuredAnswer: answer, verification: "HUMAN_ANSWER" as const };
  const existing = module.answers.find((candidate) => candidate.questionId === questionId);
  if (existing) Object.assign(existing, row); else module.answers.push(row);
}

function remove(value: MutablePackage, moduleId: string, questionId: string): void {
  const module = value.modules.find((candidate) => candidate.moduleId === moduleId);
  assert.ok(module);
  module.answers = module.answers.filter((answer) => answer.questionId !== questionId);
}

function prepareCompatibility(value: PortableCompanyBrainPackageV1): void {
  const mutable = value as MutablePackage;
  upsert(mutable, "products", "main_offer", "Primary confirmed workshop");
  upsert(mutable, "products", "other_offers", ["Secondary confirmed workshop"]);
  upsert(mutable, "products", "product_variants", ["Team", "Individual"]);
  upsert(mutable, "products", "offer_includes", ["Guided practice", "Reference guide"]);
  upsert(mutable, "products", "availability", "Capacity changes weekly", "operating");
  upsert(mutable, "products", "delivery_method", "Facilitated workshop");
  upsert(mutable, "pricing", "price", 1200);
  upsert(mutable, "pricing", "payment_rules", "Registration is complete after confirmed payment.");
  upsert(mutable, "pricing", "refund_policy", "Human review is required for refunds.");
  upsert(mutable, "pricing", "promotion", "Synthetic owner-reviewed offer", "operating");
  upsert(mutable, "sales", "qualified_lead", ["Clear need", "Suitable delivery window"]);
  upsert(mutable, "sales", "unqualified_lead", ["No applicable need"]);
  upsert(mutable, "emp_ads", "a_conversion_event", "Request a training consultation");
  upsert(mutable, "emp_sales", "s_qualification", ["Clear need", "Suitable delivery window"]);
  upsert(mutable, "emp_sales", "s_handoff", "Human takeover is required for owner-only decisions.");
  upsert(mutable, "emp_sales", "s_followup", { enabled: true, intervals_minutes: [1440], max_attempts: 1,
    stop_lead_stages: ["CONVERTED", "CLOSED_LOST"], reset_attempts_on_customer_message: true });
}

async function context(prepare: (value: PortableCompanyBrainPackageV1) => void = prepareCompatibility) {
  const database = await PGliteDatabase.memory();
  await applyDevelopmentMigrations(database);
  await applyPortableSeed(database);
  const companyId = randomUUID();
  const active = await activateSyntheticPortableCompanyBrain(database, companyId, { preparePackage: prepare });
  const binding = await new EmployeeRuntimeProjectionBindingGate(database).bind("sales-consultant", companyId);
  const bridge = buildSalesCoreRuntimeDocument(binding);
  return { database, companyId, active, binding, bridge };
}

test("all 18 Frozen fact types are classified through the actual Frozen public presenter", async () => {
  const ctx = await context();
  try {
    const result = await assessCustomerFactPresentationReadiness(ctx.bridge);
    assert.deepEqual(result.evidence.map((item) => item.factType), [...FROZEN_SALES_FACT_TYPES]);
    assert.equal(result.evidence.length, 18);
    const classifications = new Map(result.evidence.map((item) => [item.factType, item.classification]));
    const expected: Record<string, CustomerFactPresentationClassification> = {
      COMPANY_IDENTITY: "NOT_PUBLICLY_PRESENTED",
      PRODUCT_SERVICE_INFO: "PRESENTABLE",
      PRICING: "PRESENTABLE",
      AVAILABILITY: "PENDING",
      SALES_PROCESS: "PRESENTABLE",
      PAYMENT_POLICY: "NOT_PUBLICLY_PRESENTED",
      REFUND_POLICY: "PRESENTABLE",
      PROMOTION: "NOT_PUBLICLY_PRESENTED",
      GUARANTEE: "INCOMPATIBLE_SHAPE",
      ELIGIBILITY: "PRESENTABLE",
      COMPANY_POLICY: "INCOMPATIBLE_SHAPE",
      DELIVERY_FULFILMENT: "PRESENTABLE",
      CUSTOMER_SEGMENTS: "NOT_PUBLICLY_PRESENTED",
      FAQ: "PRESENTABLE",
      BRAND_TONE: "NOT_PUBLICLY_PRESENTED",
      CONVERSION_ACTION: "NOT_PUBLICLY_PRESENTED",
      QUALIFICATION_CRITERIA: "NOT_PUBLICLY_PRESENTED",
      FOLLOW_UP_POLICY: "NOT_PUBLICLY_PRESENTED",
    };
    assert.deepEqual(Object.fromEntries(classifications), expected);
    assert.equal(result.status, "BLOCKED");
    const frozen = createCompanyBrainRuntime({
      sources: [{ company_id: ctx.companyId, document: ctx.bridge.document }],
      clock: () => "2026-10-02T00:00:00.000Z",
    });
    assert.equal((await frozen.profiles.build(ctx.companyId)).profile.readiness, "READY");
    assert.deepEqual(result.evidence.filter((item) => item.classification === "INCOMPATIBLE_SHAPE")
      .map((item) => [item.factType, item.reason, item.sanitizedErrorCode]), [
      ["GUARANTEE", "FACT_PRESENTATION_INCOMPATIBLE", "UNSUPPORTED_PUBLIC_FACT_SHAPE"],
      ["COMPANY_POLICY", "FACT_PRESENTATION_INCOMPATIBLE", "UNSAFE_PUBLIC_FACT_VALUE"],
    ]);
  } finally { await ctx.database.close(); }
});

test("confirmed main offer maps deterministically to the canonical public shape with provenance intact", async () => {
  const ctx = await context();
  try {
    const projected = ctx.binding.projection.salesFacts?.find((fact) => fact.factType === "PRODUCT_SERVICE_INFO");
    const runtime = ctx.bridge.document.facts.find((fact) => fact.fact_type === "PRODUCT_SERVICE_INFO");
    const repeated = buildSalesCoreRuntimeDocument(ctx.binding).document.facts
      .find((fact) => fact.fact_type === "PRODUCT_SERVICE_INFO");
    assert.equal(projected?.state, "CONFIRMED");
    assert.deepEqual(projected?.value, {
      name: "Primary confirmed workshop",
      variants: ["Team", "Individual"],
      deliverables: ["Guided practice", "Reference guide"],
    });
    assert.equal(runtime?.state, "CONFIRMED");
    assert.deepEqual(runtime?.value, projected?.value);
    assert.equal(repeated?.fact_id, runtime?.fact_id);
    assert.equal(repeated?.source_reference, runtime?.source_reference);
    assert.deepEqual(projected?.sourceReferences.map((source) => source.sourceRef), [
      "products.main_offer", "products.offer_includes", "products.product_variants", "products.other_offers",
    ]);
    for (const source of projected?.sourceReferences ?? []) {
      assert.equal(source.activeBrainVersionId, ctx.binding.companyBrain.activeBrainVersionId);
      assert.equal(source.activeBrainDigest, ctx.binding.companyBrain.activeBrainDigest);
      assert.equal(source.packageDigest, ctx.binding.companyBrain.packageDigest);
      assert.equal(source.verification, "HUMAN_ANSWER");
    }
    assert.match(runtime?.source_reference ?? "", /^portable-v1:/);
    assert.doesNotMatch(JSON.stringify(projected?.value), /NexRep/i);
  } finally { await ctx.database.close(); }
});

test("missing, non-canonical, and malformed main offers fail closed without arbitrary selection", async (t) => {
  const cases: Array<{
    name: string;
    prepare: (value: PortableCompanyBrainPackageV1) => void;
    expectedProjection: "CONFIGURATION_GAP";
    expectedClassification: "CONFIGURATION_GAP";
  }> = [
    { name: "missing main offer", prepare: (value) => {
      prepareCompatibility(value); remove(value as MutablePackage, "products", "main_offer");
    }, expectedProjection: "CONFIGURATION_GAP", expectedClassification: "CONFIGURATION_GAP" },
    { name: "multiple offers without authoritative main offer", prepare: (value) => {
      prepareCompatibility(value); remove(value as MutablePackage, "products", "main_offer");
      upsert(value as MutablePackage, "products", "other_offers", ["Offer A", "Offer B"]);
    }, expectedProjection: "CONFIGURATION_GAP", expectedClassification: "CONFIGURATION_GAP" },
    { name: "malformed scalar main offer", prepare: (value) => {
      prepareCompatibility(value); upsert(value as MutablePackage, "products", "main_offer", 42);
    }, expectedProjection: "CONFIGURATION_GAP", expectedClassification: "CONFIGURATION_GAP" },
    { name: "unsupported object main offer", prepare: (value) => {
      prepareCompatibility(value); upsert(value as MutablePackage, "products", "main_offer", { label: "Not canonical" });
    }, expectedProjection: "CONFIGURATION_GAP", expectedClassification: "CONFIGURATION_GAP" },
  ];
  for (const fixture of cases) {
    await t.test(fixture.name, async () => {
      const ctx = await context(fixture.prepare);
      try {
        const projected = ctx.binding.projection.salesFacts?.find((fact) => fact.factType === "PRODUCT_SERVICE_INFO");
        const runtime = ctx.bridge.document.facts.find((fact) => fact.fact_type === "PRODUCT_SERVICE_INFO");
        const readiness = await assessCustomerFactPresentationReadiness(ctx.bridge);
        const evidence = readiness.evidence.find((item) => item.factType === "PRODUCT_SERVICE_INFO");
        assert.equal(projected?.state, fixture.expectedProjection);
        assert.equal(projected?.value.name, null);
        assert.equal(runtime?.state, "PENDING");
        assert.equal(runtime?.value, null);
        assert.equal(evidence?.classification, fixture.expectedClassification);
      } finally { await ctx.database.close(); }
    });
  }
});

// Owner decision 2026-11-07 (v2.3.3): a filled field is current truth once its version passed Human review and
// activation, whatever its knowledge type. Before, an "operating" main offer stayed FRESHNESS_REVIEW / PENDING.
test("a filled operating main offer is CONFIRMED and presentable after review and activation", async () => {
  const ctx = await context((value) => {
    prepareCompatibility(value); upsert(value as MutablePackage, "products", "main_offer", "Time-sensitive workshop", "operating");
  });
  try {
    const fact = ctx.binding.projection.salesFacts?.find((candidate) => candidate.factType === "PRODUCT_SERVICE_INFO");
    assert.equal(fact?.state, "CONFIRMED");
    assert.equal(fact?.value.name, "Time-sensitive workshop");
    assert.equal((await assessCustomerFactPresentationReadiness(ctx.bridge)).evidence
      .find((item) => item.factType === "PRODUCT_SERVICE_INFO")?.classification, "PRESENTABLE");
  } finally { await ctx.database.close(); }
});

test("explicit main offer remains canonical when additional offers exist", async () => {
  const ctx = await context((value) => {
    prepareCompatibility(value);
    upsert(value as MutablePackage, "products", "main_offer", "Authoritative primary offer");
    upsert(value as MutablePackage, "products", "other_offers", ["Alternative A", "Alternative B"]);
  });
  try {
    const fact = ctx.binding.projection.salesFacts?.find((candidate) => candidate.factType === "PRODUCT_SERVICE_INFO");
    assert.equal(fact?.state, "CONFIRMED");
    assert.equal(fact?.value.name, "Authoritative primary offer");
    assert.notEqual(fact?.value.name, "Alternative A");
    assert.equal((await assessCustomerFactPresentationReadiness(ctx.bridge)).evidence
      .find((item) => item.factType === "PRODUCT_SERVICE_INFO")?.classification, "PRESENTABLE");
  } finally { await ctx.database.close(); }
});
