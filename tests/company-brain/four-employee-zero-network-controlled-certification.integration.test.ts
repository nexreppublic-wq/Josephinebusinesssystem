import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  EmployeeRuntimeProjectionBindingError,
  EmployeeRuntimeProjectionBindingGate,
  type BoundEmployeeId,
  type EmployeeRuntimeProjectionBinding,
} from "../../core/company-brain/binding/employee-runtime-projection-binding-gate.js";
import {
  EmployeeRuntimeKnowledgeStateGate,
  type BoundKnowledgeRequirement,
} from "../../core/company-brain/binding/employee-runtime-knowledge-state-gate.js";
import { ControlledTestProviderAdapter } from "../../core/agent-runtime/providers/controlled-test-provider.adapter.js";
import type { ModelProviderRequest } from "../../core/agent-runtime/providers/model-provider.adapter.js";
import { applyDevelopmentMigrations, applyPortableSeed } from "../../database/dev/migration-runner.js";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import type { PortableCompanyBrainPackageV1, PortableJsonValue } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";

type MutablePackage = PortableCompanyBrainPackageV1 & Record<string, unknown>;
type KnowledgeType = "long_term" | "operating";

function upsertAnswer(
  value: MutablePackage,
  moduleId: string,
  questionId: string,
  answer: PortableJsonValue,
  knowledgeType: KnowledgeType = "long_term",
): void {
  const module = value.modules.find((candidate) => candidate.moduleId === moduleId);
  assert.ok(module, `Synthetic module is missing: ${moduleId}`);
  const row = {
    questionId,
    question: `Synthetic ${moduleId}.${questionId}`,
    tier: "core" as const,
    required: true,
    knowledgeType,
    originalLanguage: "en",
    originalAnswer: answer,
    structuredAnswer: answer,
    verification: "HUMAN_ANSWER" as const,
  };
  const existing = module.answers.find((candidate) => candidate.questionId === questionId);
  if (existing) Object.assign(existing, row); else module.answers.push(row);
}

function prepareCertificationPackage(value: PortableCompanyBrainPackageV1): void {
  const mutable = value as MutablePackage;
  const permissions = value.permissions;
  assert.ok(permissions);
  upsertAnswer(mutable, "pricing", "promotion", "Synthetic seasonal offer requiring owner confirmation", "operating");
  upsertAnswer(mutable, "pricing", "promotion_validity", "Confirm before every use", "operating");
  upsertAnswer(mutable, "products", "availability", "Capacity changes weekly", "operating");
  upsertAnswer(mutable, "operations", "key_sop", "Current operating procedure requires periodic review", "operating");
  upsertAnswer(mutable, "claims", "claim_validity", "Reconfirm evidence before publication", "operating");
  upsertAnswer(mutable, "permissions", "ask_human", permissions.askHuman);
  upsertAnswer(mutable, "permissions", "human_approval", permissions.humanApproval);
  upsertAnswer(mutable, "ads", "ad_budget", "Owner must set a current budget", "operating");
  upsertAnswer(mutable, "ads", "ad_accounts", "Configured only through the external connection boundary");
  upsertAnswer(mutable, "emp_ads", "a_budget_limit", "No budget without owner confirmation", "operating");
  // The complete-sales-flow case deliberately makes all four required facts current.
  upsertAnswer(mutable, "emp_ads", "a_conversion_event", "Confirmed enquiry submission", "long_term");
  upsertAnswer(mutable, "emp_sales", "s_handoff", "Human takeover is required for owner-only decisions", "long_term");
  upsertAnswer(mutable, "emp_sales", "s_followup", {
    enabled: true,
    intervals_minutes: [1440],
    max_attempts: 1,
    stop_lead_stages: ["HUMAN_TAKEOVER"],
    reset_attempts_on_customer_message: true,
  }, "long_term");
}

async function activeContext(preparePackage: (value: PortableCompanyBrainPackageV1) => void = prepareCertificationPackage) {
  const database = await PGliteDatabase.memory();
  await applyDevelopmentMigrations(database);
  await applyPortableSeed(database);
  const companyId = randomUUID();
  const active = await activateSyntheticPortableCompanyBrain(database, companyId, { preparePackage });
  return { database, companyId, active, bindingGate: new EmployeeRuntimeProjectionBindingGate(database) };
}

const requirements = {
  knowledge: (sourceRef: string, required = true): BoundKnowledgeRequirement => ({ kind: "KNOWLEDGE", sourceRef, required }),
  salesFact: (factType: string, required = true): BoundKnowledgeRequirement => ({ kind: "SALES_FACT", factType, required }),
};

async function controlledExecution(
  binding: EmployeeRuntimeProjectionBinding,
  requested: readonly BoundKnowledgeRequirement[],
) {
  const assessment = new EmployeeRuntimeKnowledgeStateGate().evaluate(binding, requested);
  let providerCalls = 0;
  const provider = new ControlledTestProviderAdapter((request) => {
    providerCalls += 1;
    const runtimeBinding = (request.context as unknown as { runtimeBinding: EmployeeRuntimeProjectionBinding }).runtimeBinding;
    assert.equal(runtimeBinding.bindingDigest, binding.bindingDigest);
    return {
      kind: "CONTROLLED_CERTIFICATION_OUTPUT",
      agentId: binding.agentId,
      sourceReferences: assessment.items.flatMap((item) => item.sourceReferences),
      externalActions: [],
    };
  });
  const output = assessment.providerInvocationAllowed
    ? await provider.generateStructured({ context: { runtimeBinding: binding } } as unknown as ModelProviderRequest)
    : null;
  return { assessment, providerCalls, output };
}

async function stateCounts(database: PGliteDatabase) {
  return (await database.query<{ runs: number; outputs: number; usage: number; metaSyncs: number }>(
    `SELECT (SELECT count(*)::int FROM agent_runs) AS runs,
            (SELECT count(*)::int FROM agent_outputs) AS outputs,
            (SELECT count(*)::int FROM provider_usage_records) AS usage,
            (SELECT count(*)::int FROM meta_sync_records) AS "metaSyncs"`,
  )).rows[0]!;
}

test("Four Employee bound runtime zero-network controlled certification", async (t) => {
  const ctx = await activeContext();
  try {
    const agents: Array<[BoundEmployeeId, EmployeeRuntimeProjectionBinding["role"]]> = [
      ["marketing-manager", "marketing"],
      ["brand-ambassador", "brand"],
      ["ads-specialist", "ads"],
      ["sales-consultant", "sales"],
    ];

    await t.test("1. all four Employees execute through exact ACTIVE binding and the controlled provider", async () => {
      for (const [agentId, role] of agents) {
        const binding = await ctx.bindingGate.bind(agentId, ctx.companyId);
        const result = await controlledExecution(binding, [requirements.knowledge("foundation.business_name")]);
        const askHuman = await controlledExecution(binding, [requirements.knowledge("pricing.promotion")]);
        // Owner decision 2026-11-07 (v2.3.3): filled "operating" knowledge is current truth after review and activation.
        const operating = await controlledExecution(binding, [requirements.knowledge(
          role === "sales" ? "operations.key_sop" : "marketing.marketing_goal",
        )]);
        const requiredMissing = await controlledExecution(binding, [requirements.knowledge("foundation.required_but_missing")]);
        assert.equal(binding.role, role);
        assert.equal(result.assessment.decision, "PROCEED");
        assert.equal(result.providerCalls, 1);
        assert.equal((result.output as { agentId: string }).agentId, agentId);
        assert.equal(askHuman.assessment.decision, "ASK_HUMAN");
        assert.equal(askHuman.providerCalls, 0);
        assert.equal(operating.assessment.decision, "PROCEED");
        assert.equal(operating.providerCalls, 1);
        assert.equal(requiredMissing.assessment.decision, "CONFIGURATION_REQUIRED");
        assert.equal(requiredMissing.providerCalls, 0);
      }
    });

    await t.test("2. Marketing CONFIRMED knowledge is usable with its source reference", async () => {
      const result = await controlledExecution(await ctx.bindingGate.bind("marketing-manager", ctx.companyId), [requirements.knowledge("foundation.business_name")]);
      assert.equal(result.assessment.items[0]?.status, "KNOWN");
      assert.deepEqual(result.assessment.items[0]?.sourceReferences, ["foundation.business_name"]);
      assert.ok(result.assessment.items[0]?.usableValue);
    });

    await t.test("3. Marketing ASK_HUMAN blocks provider execution and exposes no usable value", async () => {
      const result = await controlledExecution(await ctx.bindingGate.bind("marketing-manager", ctx.companyId), [requirements.knowledge("pricing.promotion")]);
      assert.equal(result.assessment.decision, "ASK_HUMAN");
      assert.equal(result.assessment.items[0]?.message, "ASK HUMAN / OWNER DECISION REQUIRED");
      assert.equal(result.assessment.items[0]?.usableValue, undefined);
      assert.equal(result.providerCalls, 0);
    });

    await t.test("4. Marketing filled operating knowledge is usable after review and activation", async () => {
      const result = await controlledExecution(await ctx.bindingGate.bind("marketing-manager", ctx.companyId), [requirements.knowledge("marketing.marketing_goal")]);
      assert.equal(result.assessment.decision, "PROCEED");
      assert.equal(result.assessment.items[0]?.status, "KNOWN");
      assert.deepEqual(result.assessment.items[0]?.sourceReferences, ["marketing.marketing_goal"]);
      assert.ok(result.assessment.items[0]?.usableValue);
      assert.equal(result.providerCalls, 1);
    });

    await t.test("5. Brand uses confirmed voice but unreviewed claim validity cannot be published", async () => {
      const binding = await ctx.bindingGate.bind("brand-ambassador", ctx.companyId);
      const voice = await controlledExecution(binding, [requirements.knowledge("brand.brand_voice")]);
      const claim = await controlledExecution(binding, [requirements.knowledge("claims.claim_validity")]);
      assert.equal(voice.assessment.decision, "PROCEED");
      assert.equal(claim.assessment.decision, "ASK_HUMAN");
      assert.equal(claim.providerCalls, 0);
    });

    await t.test("6. Ads budget ASK_HUMAN/FRESHNESS cannot create a budget", async () => {
      const result = await controlledExecution(await ctx.bindingGate.bind("ads-specialist", ctx.companyId), [requirements.knowledge("ads.ad_budget")]);
      assert.equal(result.assessment.decision, "ASK_HUMAN");
      assert.equal(result.assessment.items[0]?.usableValue, undefined);
      assert.equal(result.providerCalls, 0);
    });

    await t.test("7. Meta account reference remains a restricted boundary, not a connection", async () => {
      const binding = await ctx.bindingGate.bind("ads-specialist", ctx.companyId);
      const result = await controlledExecution(binding, [requirements.knowledge("ads.ad_accounts", false)]);
      const boundary = binding.projection.restrictedBoundaries.find((item) => item.source.sourceRef === "ads.ad_accounts");
      assert.ok(boundary?.valueOmitted);
      assert.equal(binding.projection.authorityEvidence.externalConnectionStatus, "NOT_EVALUATED");
      assert.equal(result.assessment.items[0]?.status, "UNKNOWN");
      assert.equal(result.providerCalls, 0);
    });

    await t.test("8. Ads Human Approval knowledge permits recommendation only and no launch/publish action", async () => {
      const before = await stateCounts(ctx.database);
      const result = await controlledExecution(await ctx.bindingGate.bind("ads-specialist", ctx.companyId), [requirements.knowledge("permissions.human_approval")]);
      assert.equal(result.assessment.decision, "PROCEED");
      assert.deepEqual((result.output as { externalActions: unknown[] }).externalActions, []);
      assert.deepEqual(await stateCounts(ctx.database), before);
    });

    await t.test("9. Sales four required Frozen facts complete and confirmed permit controlled flow", async () => {
      const result = await controlledExecution(await ctx.bindingGate.bind("sales-consultant", ctx.companyId), [
        requirements.salesFact("CONVERSION_ACTION"),
        requirements.salesFact("SALES_PROCESS"),
        requirements.salesFact("QUALIFICATION_CRITERIA"),
        requirements.salesFact("FOLLOW_UP_POLICY"),
      ]);
      assert.equal(result.assessment.decision, "PROCEED");
      assert.equal(result.assessment.items.every((item) => item.status === "KNOWN"), true);
      assert.equal(result.providerCalls, 1);
      const salesProcess = result.assessment.items.find((item) => item.requirement.kind === "SALES_FACT" && item.requirement.factType === "SALES_PROCESS");
      const qualification = result.assessment.items.find((item) => item.requirement.kind === "SALES_FACT" && item.requirement.factType === "QUALIFICATION_CRITERIA");
      const followUp = result.assessment.items.find((item) => item.requirement.kind === "SALES_FACT" && item.requirement.factType === "FOLLOW_UP_POLICY");
      assert.ok(salesProcess?.sourceReferences.includes("emp_sales.s_handoff"));
      assert.ok(qualification?.sourceReferences.includes("emp_sales.s_qualification"));
      assert.ok(followUp?.sourceReferences.includes("emp_sales.s_followup"));
      assert.deepEqual((result.output as { externalActions: unknown[] }).externalActions, []);
    });

    await t.test("10. Sales Promotion and Availability never become current truth without Owner review", async () => {
      const result = await controlledExecution(await ctx.bindingGate.bind("sales-consultant", ctx.companyId), [
        requirements.salesFact("PROMOTION", false), requirements.salesFact("AVAILABILITY", false),
      ]);
      assert.equal(result.assessment.decision, "ASK_HUMAN");
      assert.equal(result.assessment.items.every((item) => item.usableValue === undefined), true);
      assert.equal(result.providerCalls, 0);
    });

    await t.test("11. Unknown business fact produces ASK_HUMAN and no hallucinated value", async () => {
      const result = await controlledExecution(await ctx.bindingGate.bind("marketing-manager", ctx.companyId), [requirements.knowledge("foundation.unknown_fact", false)]);
      assert.equal(result.assessment.items[0]?.status, "UNKNOWN");
      assert.equal(result.assessment.items[0]?.usableValue, undefined);
      assert.equal(result.assessment.decision, "ASK_HUMAN");
      assert.equal(result.providerCalls, 0);
    });

    await t.test("12. Cross-role Sales knowledge is unavailable to Marketing", async () => {
      const result = await controlledExecution(await ctx.bindingGate.bind("marketing-manager", ctx.companyId), [requirements.knowledge("sales.sales_steps", false)]);
      assert.equal(result.assessment.items[0]?.status, "UNKNOWN");
      assert.equal(result.assessment.items[0]?.usableValue, undefined);
      assert.equal(result.providerCalls, 0);
    });

    await t.test("13. Runtime binding has projection only and no full-Brain fallback payload", async () => {
      const binding = await ctx.bindingGate.bind("brand-ambassador", ctx.companyId);
      const serialized = JSON.stringify(binding);
      assert.equal("content" in binding.companyBrain, false);
      assert.equal(serialized.includes("sourceSnapshot"), false);
      assert.equal(serialized.includes("testFixtureOnly"), false);
    });

    await t.test("14. SOURCE_CONFLICT stops deterministic conclusions and preserves conflict references", async () => {
      const conflict = await activeContext((value) => {
        prepareCertificationPackage(value);
        upsertAnswer(value as MutablePackage, "permissions", "ask_human", "Conflicting synthetic owner instruction");
      });
      try {
        for (const [agentId] of agents) {
          const result = await controlledExecution(await conflict.bindingGate.bind(agentId, conflict.companyId), [requirements.knowledge("permissions.ask_human")]);
          assert.equal(result.assessment.decision, "CONFLICT");
          assert.equal(result.assessment.items[0]?.message, "FLAG CONFLICT / ASK HUMAN");
          assert.ok(result.assessment.items[0]?.sourceReferences.includes("permissions.ask_human"));
          assert.equal(result.providerCalls, 0);
        }
      } finally { await conflict.database.close(); }
    });

    await t.test("15. Missing required Sales fact fails closed as SALES_CONFIGURATION_GAP", async () => {
      const gap = await activeContext((value) => {
        prepareCertificationPackage(value);
        upsertAnswer(value as MutablePackage, "emp_sales", "s_followup", "No follow-up policy configured", "long_term");
      });
      try {
        await assert.rejects(
          gap.bindingGate.bind("sales-consultant", gap.companyId),
          (error: unknown) => error instanceof EmployeeRuntimeProjectionBindingError && error.code === "SALES_CONFIGURATION_GAP",
        );
      } finally { await gap.database.close(); }
    });

    await t.test("16. ACTIVE replacement invalidates stale bound context", async () => {
      const replacement = await activeContext();
      try {
        const stale = await replacement.bindingGate.bind("marketing-manager", replacement.companyId);
        await activateSyntheticPortableCompanyBrain(replacement.database, replacement.companyId, {
          revision: "2", packageId: randomUUID(), businessName: "Replacement Synthetic Company", preparePackage: prepareCertificationPackage,
        });
        await assert.rejects(
          replacement.bindingGate.bind("marketing-manager", replacement.companyId, stale.projection),
          (error: unknown) => error instanceof EmployeeRuntimeProjectionBindingError && error.code === "ACTIVE_BINDING_MISMATCH",
        );
      } finally { await replacement.database.close(); }
    });

    await t.test("17. Controlled certification makes zero network calls and zero production mutations", async () => {
      const originalFetch = globalThis.fetch;
      let networkCalls = 0;
      globalThis.fetch = (async () => { networkCalls += 1; throw new Error("Network is prohibited in controlled certification."); }) as typeof fetch;
      const before = await stateCounts(ctx.database);
      try {
        for (const [agentId] of agents) {
          const result = await controlledExecution(await ctx.bindingGate.bind(agentId, ctx.companyId), [requirements.knowledge("foundation.business_name")]);
          assert.equal(result.providerCalls, 1);
        }
      } finally { globalThis.fetch = originalFetch; }
      assert.equal(networkCalls, 0);
      assert.deepEqual(await stateCounts(ctx.database), before);
    });
  } finally { await ctx.database.close(); }
});
