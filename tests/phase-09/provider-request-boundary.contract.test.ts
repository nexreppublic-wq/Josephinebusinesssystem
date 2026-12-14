import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { z } from "zod";
import { AdsSetupPackagePayloadV1Schema } from "../../agents/ads-specialist/output-schema/v1/ads-setup-package.schema.js";
import { AgentPackageLoader } from "../../core/agent-packages/agent-package-loader.js";
import { AdsSpecialistRuntimeAdapter } from "../../core/agent-runtime/adapters/ads-specialist-runtime.adapter.js";
import { FakeMarketingAgent } from "../../core/agent-runtime/adapters/fake-marketing-agent.js";
import { FakeBrandAgent } from "../../core/agent-runtime/adapters/fake-brand-agent.js";
import { FakeAdsAgent } from "../../core/agent-runtime/adapters/fake-ads-agent.js";
import { MissingBusinessInputError, composeProviderRequestBoundary } from "../../core/agent-runtime/provider-request-boundary.js";
import { OpenAIResponsesProviderAdapter } from "../../core/agent-runtime/providers/openai-responses-provider.adapter.js";
import type { AgentRuntimeContextV1 } from "../../core/context-builder/context.schema.js";
import { createBaseWorkflow, createTestDatabase } from "../helpers/workflow-test-context.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const fakeCredential = "offline-only-credential-do-not-use";

for (const scenario of ["valid", "inconsistent", "missing", "budget-inconsistent", "ready-metadata", "secret"] as const) {
  test(`offline OpenAI transport + Ads Runtime: ${scenario}; no real network, correct gates and trace`, async () => {
    const db = await createTestDatabase();
    try {
      const base = await createBaseWorkflow(db);
      await activateSyntheticPortableCompanyBrain(db, base.companyBrainId, { businessName: "Synthetic Provider Boundary Company" });
      await db.query("UPDATE campaigns SET metadata=jsonb_build_object('working_language','zh') WHERE id=$1", [base.campaign.campaignId]);
      const marketing = await base.engine.runAgentTask(base.marketingTaskId, new FakeMarketingAgent());
      const next = await base.engine.decideApproval(marketing.approvalId, "APPROVED", "offline-fixture-human");
      const brand = await base.engine.runAgentTask(next.nextTaskId!, new FakeBrandAgent());
      const adsStage = await base.engine.decideApproval(brand.approvalId, "APPROVED", "offline-fixture-human");
      const taskId = adsStage.nextTaskId!;
      const fixture = await new FakeAdsAgent().run({ agentRunId: randomUUID(), campaignId: base.campaign.campaignId,
        campaignName: "Development Test", campaignObjective: "我要推广下个月的 Business System。", taskId, taskTitle: "Ads setup", attempt: 1 });
      const payload = AdsSetupPackagePayloadV1Schema.parse(fixture.payload);
      payload.sourceChecks.approvedCampaignBriefOutputId = marketing.outputId;
      payload.sourceChecks.approvedCreativePackageOutputId = brand.outputId;
      payload.budget.currency = "MYR";
      payload.budget.recommendedDailyMinimum = 20;
      payload.budget.recommendedDailyMaximum = 60;
      payload.budget.allocationRationale = "开发测试：建议每日预算 RM20 – RM60，仅供人工审核。";
      if (scenario === "inconsistent" || scenario === "missing") {
        // Reconstructed failure fixture, NOT the original captured provider response.
        payload.launchPreparation.checklist = [{ item: "confirmed_destination", status: "BLOCKED",
          note: "Owner 必须提供已确认目的地；这是准备投放所需的业务输入。",
          fieldKey:"cta_destination",reasonCode:"MISSING_REQUIRED_INPUT",evidenceReference:null }];
        if (scenario === "missing") payload.launchPreparation.readiness = "BLOCKED_MISSING_INPUT";
      }
      if (scenario === "budget-inconsistent") payload.budget.recommendedDailyMaximum = 19;
      if (scenario === "ready-metadata") {
        payload.launchPreparation.checklist = [{ item: "Approved inputs", status: "READY",
          note: "This raw checklist prose must not enter the safe persisted diagnostic.",
          fieldKey: "cta_destination", reasonCode: "MISSING_REQUIRED_INPUT",
          evidenceReference: { sourceOutputId: marketing.outputId, sourcePath: "cta_destination" } }] as never;
      }
      if (scenario === "secret") payload.budget.allocationRationale = fakeCredential;
      if (scenario === "missing") assert.ok(AdsSetupPackagePayloadV1Schema.safeParse(payload).success,
        "Approved schema remains unchanged and accepts a structurally valid blocked response");
      let calls = 0;
      const provider = new OpenAIResponsesProviderAdapter({ apiKey: fakeCredential, modelKey: "offline-model",
        structuredOutputName: "ads_setup_package_v1", structuredOutputSchema: z.toJSONSchema(AdsSetupPackagePayloadV1Schema) },
      async (url, init) => {
        calls++;
        assert.equal(String(url), "https://api.openai.com/v1/responses");
        const body = JSON.parse(String(init?.body));
        const context = JSON.parse(body.input).context as AgentRuntimeContextV1;
        assert.equal(context.deployment!.workingLanguage, "zh");
        assert.equal(context.deployment!.languageSource, "CAMPAIGN");
        assert.equal(context.deployment!.businessCurrency, "MYR");
        assert.equal(context.deployment!.adsCurrency, "MYR");
        assert.equal(context.deployment!.providerBillingCurrency, "USD");
        assert.match(body.instructions, /Business Currency = MYR; Human Display Symbol = RM; Provider Billing Currency = USD/);
        assert.match(body.instructions, /working_language = zh; human-facing business content must use Chinese/);
        assert.match(body.instructions, /Return the ISO code MYR in budget.currency/);
        assert.match(body.instructions, /ANY launchPreparation.checklist item.*BLOCKED_MISSING_INPUT/);
        assert.match(body.instructions, /recommendedDailyMaximum >= budget.recommendedDailyMinimum/);
        assert.match(body.instructions, /Do not invent missing business inputs/);
        assert.equal(body.instructions.includes(fakeCredential), false);
        assert.equal(body.text.format.strict, true);
        assert.deepEqual(body.text.format.schema, z.toJSONSchema(AdsSetupPackagePayloadV1Schema));
        assert.equal(body.store, false);
        assert.deepEqual(body.reasoning, { effort: "high" });
        return new Response(JSON.stringify({ status: "completed", model: "offline-model", usage: {input_tokens: 0, output_tokens: 0, total_tokens: 0},
          output_text: JSON.stringify(payload) }), {status: 200});
      });
      const adapter = new AdsSpecialistRuntimeAdapter(db, new AgentPackageLoader(root), "agents/ads-specialist", provider, [fakeCredential]);
      if (scenario === "valid") {
        const result = await base.engine.runAgentTask(taskId, adapter);
        const output = await db.query<{payload: typeof payload}>("SELECT payload FROM agent_outputs WHERE id=$1", [result.outputId]);
        assert.equal(output.rows[0]!.payload.budget.currency, "MYR");
        assert.match(output.rows[0]!.payload.budget.allocationRationale, /建议每日预算/);
      } else {
        await assert.rejects(() => base.engine.runAgentTask(taskId, adapter), error => {
          if (scenario === "missing") return error instanceof MissingBusinessInputError && error.code === "BLOCKED_MISSING_INPUT" && error.recoverable;
          if (scenario === "secret") return error instanceof Error && !error.message.includes(fakeCredential);
          assert.ok(error instanceof z.ZodError);
          if (scenario !== "ready-metadata") {
            assert.equal(error.issues[0]!.message, scenario === "inconsistent" ? "A blocked checklist item prevents review readiness." : "Maximum budget must not be below minimum budget.");
          }
          return true;
        });
      }
      assert.equal(calls, 1, "One mock call, no automatic retry; injected fetch never accesses network");
      const state = await db.query<{status:string;outputs:number;approvals:number;pending:number;traces:number;handoffs:number}>(`
        SELECT t.status,
        (SELECT count(*)::int FROM agent_outputs o WHERE o.task_id=t.id) AS outputs,
        (SELECT count(*)::int FROM approvals a JOIN agent_outputs o ON o.id=a.subject_id WHERE o.task_id=t.id) AS approvals,
        (SELECT count(*)::int FROM approvals a JOIN agent_outputs o ON o.id=a.subject_id WHERE o.task_id=t.id AND a.status='PENDING') AS pending,
        (SELECT count(*)::int FROM agent_run_context_traces x WHERE x.task_id=t.id) AS traces,
        (SELECT count(*)::int FROM handoffs) AS handoffs FROM tasks t WHERE t.id=$1`, [taskId]);
      assert.deepEqual(state.rows[0], {status: scenario === "valid" ? "AWAITING_APPROVAL" : "BLOCKED",
        outputs: scenario === "valid" ? 1 : 0, approvals: scenario === "valid" ? 1 : 0,
        pending: scenario === "valid" ? 1 : 0, traces: 1, handoffs: 2});
      const runs = await db.query<{status:string;error:unknown}>("SELECT status,error FROM agent_runs WHERE task_id=$1", [taskId]);
      assert.equal(runs.rows[0]!.status, scenario === "valid" ? "SUCCEEDED" : "FAILED");
      assert.equal(JSON.stringify(runs.rows).includes(fakeCredential), false);
      if (scenario === "missing") assert.match(JSON.stringify(runs.rows[0]!.error), /BLOCKED_MISSING_INPUT/);
      if (scenario === "ready-metadata") {
        const error = runs.rows[0]!.error as any;
        assert.equal(error.code, "SCHEMA_VALIDATION_FAILED");
        assert.equal(error.details.validator, "ADS_SETUP_PACKAGE_DOMAIN_SCHEMA");
        assert.equal(error.details.reasonCode, "READY_CHECKLIST_METADATA_INVALID");
        assert.equal(error.details.taskId, taskId);
        assert.equal(typeof error.details.runId, "string");
        assert.equal(error.details.providerOutputValidated, false);
        assert.deepEqual(error.details.checklistFindings, [{ checklistIndex: 0,
          normalizedFieldKey: "cta_destination", candidateReasonCode: "MISSING_REQUIRED_INPUT",
          invalidMetadataKeys: ["fieldKey", "reasonCode", "evidenceReference"] }]);
        assert.equal(JSON.stringify(error.details).includes("raw checklist prose"), false);
      }
      if (scenario !== "valid") {
        await base.engine.resumeBlockedTask(taskId, "offline-fixture-human");
        const resumed = await db.query<{status:string}>("SELECT status FROM tasks WHERE id=$1", [taskId]);
        assert.equal(resumed.rows[0]!.status, "READY");
        assert.equal(calls, 1, "Resuming a Task does not generate an Output or make another call");
      }
      await assert.rejects(() => base.engine.assertAdsLaunchAllowed(base.campaign.campaignId));
    } finally { await db.close(); }
  });
}

test("portable provider boundary supports English and explicit non-business ad currency without translating enums", () => {
  const context = {agentId:"ads-specialist",deployment:{workingLanguage:"en",businessCurrency:"MYR",adsCurrency:"USD",
    adsCurrencySource:"META_ACCOUNT",providerBillingCurrency:"USD"}} as AgentRuntimeContextV1;
  const text = composeProviderRequestBoundary(context);
  assert.match(text,/human-facing business content must use English/);
  assert.match(text,/Ads Budget Currency = USD, from explicit ad account currency context/);
  assert.match(text,/Human Display Symbol = RM/);
  assert.match(text,/READY_FOR_HUMAN_REVIEW/);
  assert.equal(text.includes("NexRep"),false);
  const alternate = composeProviderRequestBoundary({...context,deployment:{...context.deployment!,businessCurrency:"EUR",adsCurrency:"EUR"}});
  assert.match(alternate,/Business Currency = EUR; Human Display Symbol = EUR/);
  assert.match(alternate,/Return the ISO code EUR/);
});
