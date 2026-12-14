import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { AgentPackageLoader } from "../../core/agent-packages/agent-package-loader.js";
import { MarketingManagerRuntimeAdapter } from "../../core/agent-runtime/adapters/marketing-manager-runtime.adapter.js";
import {
  loadOpenAIResponsesProviderConfig,
  OpenAIProviderError,
  OpenAIResponsesProviderAdapter,
  type OpenAIResponsesProviderConfig,
  type ProviderFetch,
} from "../../core/agent-runtime/providers/openai-responses-provider.adapter.js";
import { createBaseWorkflow, createTestDatabase, TEST_NOW } from "../helpers/workflow-test-context.js";
import { campaignBrief } from "../fixtures/phase-04.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";

const projectRoot = fileURLToPath(new URL("../../", import.meta.url));
const responseSchema = {
  type: "object",
  properties: { ok: { type: "boolean" } },
  required: ["ok"],
  additionalProperties: false,
};
const credential = ["test", "provider", "credential", "value"].join("-");

function config(overrides: Partial<OpenAIResponsesProviderConfig> = {}): OpenAIResponsesProviderConfig {
  return {
    apiKey: credential,
    modelKey: "test-model",
    structuredOutputName: "test_contract_v1",
    structuredOutputSchema: responseSchema,
    maxOutputTokens: 1_024,
    ...overrides,
  };
}

function request() {
  return {
    agentPackage: { manifest: { agentId: "marketing-manager" } },
    instructions: { content: "Approved instructions" },
    task: { id: "task-id", title: "Test task", taskType: "campaign-brief" },
    context: { schemaVersion: "1.0.0" },
  } as never;
}

test("OpenAI Provider configuration is environment-only and fails closed", () => {
  assert.throws(
    () => loadOpenAIResponsesProviderConfig("test_contract_v1", responseSchema, {}),
    (error: unknown) => error instanceof OpenAIProviderError && error.code === "CONFIGURATION_ERROR",
  );
  const loaded = loadOpenAIResponsesProviderConfig("test_contract_v1", responseSchema, {
    AI_MODEL_PROVIDER: "openai",
    AI_MODEL_NAME: "environment-model",
    AI_PROVIDER_API_KEY: credential,
    AI_PROVIDER_TIMEOUT_MS: "120000",
  });
  assert.equal(loaded.modelKey, "environment-model");
  assert.equal(loaded.apiKey, credential);
  assert.equal(loaded.timeoutMs, 120_000);
  for (const timeout of ["999", "300001", "not-a-number"]) {
    assert.throws(
      () => loadOpenAIResponsesProviderConfig("test_contract_v1", responseSchema, {
        AI_MODEL_PROVIDER: "openai",
        AI_MODEL_NAME: "environment-model",
        AI_PROVIDER_API_KEY: credential,
        AI_PROVIDER_TIMEOUT_MS: timeout,
      }),
      (error: unknown) => error instanceof OpenAIProviderError && error.code === "CONFIGURATION_ERROR",
    );
  }
  for (const maxOutputTokens of [0, -1, 1.5, 32_769]) {
    assert.throws(
      () => new OpenAIResponsesProviderAdapter(config({ maxOutputTokens })),
      (error: unknown) => error instanceof OpenAIProviderError && error.code === "CONFIGURATION_ERROR",
    );
  }
});

test("OpenAI Responses Adapter sends approved instructions, minimum context, and JSON Schema", async () => {
  let captured: RequestInit | undefined;
  const fakeFetch: ProviderFetch = async (_input, init) => {
    captured = init;
    return new Response(JSON.stringify({
      status: "completed",
      model: "test-model",
      usage: {
        input_tokens: 100,
        input_tokens_details: { cached_tokens: 25 },
        output_tokens: 20,
        total_tokens: 120,
      },
      output_text: JSON.stringify({ ok: true }),
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const output = await new OpenAIResponsesProviderAdapter(config(), fakeFetch).generateStructured(request());
  assert.deepEqual(output, { ok: true });
  assert.ok(captured);
  const headers = new Headers(captured.headers);
  assert.equal(headers.get("authorization"), `Bearer ${credential}`);
  const body = JSON.parse(String(captured.body)) as {
    instructions: string;
    input: string;
    max_output_tokens: number;
    store: boolean;
    reasoning: { effort: string };
    text: { format: { type: string; strict: boolean; schema: unknown } };
  };
  assert.equal(body.instructions, "Approved instructions");
  assert.equal(body.max_output_tokens, 1_024);
  assert.equal(body.store, false);
  assert.deepEqual(body.reasoning, { effort: "medium" });
  assert.equal(body.text.format.type, "json_schema");
  assert.equal(body.text.format.strict, true);
  assert.deepEqual(body.text.format.schema, responseSchema);
  assert.deepEqual(Object.keys(JSON.parse(body.input) as object).sort(), ["context", "task"]);
});

test("OpenAI Responses Adapter treats output-token incomplete status as a billable safe failure", async () => {
  const records: Array<{ outcome: string; outputTokens: number | null }> = [];
  const fakeFetch: ProviderFetch = async () => new Response(JSON.stringify({
    id: "response-incomplete-output-limit",
    model: "test-model",
    service_tier: "default",
    status: "incomplete",
    incomplete_details: { reason: "max_output_tokens" },
    usage: { input_tokens: 100, output_tokens: 64, total_tokens: 164 },
    output_text: JSON.stringify({ ok: true }),
  }), { status: 200 });
  const provider = new OpenAIResponsesProviderAdapter(config({
    usageExecutionContext: { category: "validation", purpose: "output-budget-incomplete-test" },
    usageSink: async (record) => { records.push({ outcome: record.outcome, outputTokens: record.outputTokens }); },
  }), fakeFetch);
  await assert.rejects(
    () => provider.generateStructured(request()),
    (error: unknown) => error instanceof OpenAIProviderError && error.code === "INVALID_RESPONSE",
  );
  assert.deepEqual(records, [{ outcome: "failure", outputTokens: 64 }]);
});

for (const [status, code, retryable] of [
  [401, "AUTHENTICATION_ERROR", false],
  [429, "RATE_LIMITED", true],
  [503, "PROVIDER_ERROR", true],
] as const) {
  test(`OpenAI Responses Adapter sanitizes HTTP ${status} failures`, async () => {
    const upstreamDetail = `upstream detail containing ${credential}`;
    const fakeFetch: ProviderFetch = async () => new Response(
      JSON.stringify({ error: { message: upstreamDetail } }),
      { status },
    );
    await assert.rejects(
      () => new OpenAIResponsesProviderAdapter(config(), fakeFetch).generateStructured(request()),
      (error: unknown) => {
        assert.ok(error instanceof OpenAIProviderError);
        assert.equal(error.code, code);
        assert.equal(error.retryable, retryable);
        assert.equal(error.message.includes(credential), false);
        assert.equal(error.message.includes(upstreamDetail), false);
        return true;
      },
    );
  });
}

test("OpenAI Responses Adapter rejects malformed structured output without returning it", async () => {
  const fakeFetch: ProviderFetch = async () => new Response(JSON.stringify({
    status: "completed",
    model: "test-model",
    usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
    output_text: "not-json",
  }), { status: 200 });
  await assert.rejects(
    () => new OpenAIResponsesProviderAdapter(config(), fakeFetch).generateStructured(request()),
    (error: unknown) => error instanceof OpenAIProviderError
      && error.code === "MALFORMED_STRUCTURED_OUTPUT",
  );
});

test("OpenAI Responses Adapter converts aborts into sanitized retryable timeouts", async () => {
  const fakeFetch: ProviderFetch = async () => {
    const error = new Error(`aborted ${credential}`);
    error.name = "AbortError";
    throw error;
  };
  await assert.rejects(
    () => new OpenAIResponsesProviderAdapter(config(), fakeFetch).generateStructured(request()),
    (error: unknown) => error instanceof OpenAIProviderError
      && error.code === "TIMEOUT"
      && error.retryable
      && !error.message.includes(credential),
  );
});

test("Provider failure is recoverable and retry reaches Human Approval without Handoff", async () => {
  const database = await createTestDatabase();
  try {
    const base = await createBaseWorkflow(database);
    await activateSyntheticPortableCompanyBrain(database, base.companyBrainId, { now: TEST_NOW, businessName: "Synthetic Provider Test Company" });

    const failedProvider = new OpenAIResponsesProviderAdapter(
      config(),
      async () => new Response(JSON.stringify({ error: { message: credential } }), { status: 429 }),
    );
    const failedAdapter = new MarketingManagerRuntimeAdapter(
      database,
      new AgentPackageLoader(projectRoot),
      "agents/marketing-manager",
      failedProvider,
      [credential],
    );
    await assert.rejects(
      () => base.engine.runAgentTask(base.marketingTaskId, failedAdapter),
      (error: unknown) => error instanceof OpenAIProviderError && error.code === "RATE_LIMITED",
    );

    const failed = await database.query<{
      taskStatus: string;
      runStatus: string;
      error: unknown;
      approvals: number;
      handoffs: number;
      traces: number;
    }>(
      `SELECT t.status AS "taskStatus", r.status AS "runStatus", r.error,
        (SELECT count(*)::int FROM approvals WHERE campaign_id = t.campaign_id) AS approvals,
        (SELECT count(*)::int FROM handoffs WHERE campaign_id = t.campaign_id) AS handoffs,
        (SELECT count(*)::int FROM agent_run_context_traces WHERE task_id = t.id) AS traces
       FROM tasks t JOIN agent_runs r ON r.task_id = t.id
       WHERE t.id = $1 ORDER BY r.attempt DESC LIMIT 1`,
      [base.marketingTaskId],
    );
    assert.equal(failed.rows[0]?.taskStatus, "BLOCKED");
    assert.equal(failed.rows[0]?.runStatus, "FAILED");
    assert.equal(failed.rows[0]?.approvals, 0);
    assert.equal(failed.rows[0]?.handoffs, 0);
    assert.equal(failed.rows[0]?.traces, 1);
    assert.equal(JSON.stringify(failed.rows[0]?.error).includes(credential), false);

    await base.engine.resumeBlockedTask(base.marketingTaskId, "smoke-test-reviewer");
    const successfulProvider = new OpenAIResponsesProviderAdapter(
      config(),
      async () => new Response(JSON.stringify({
        status: "completed",
        model: "test-model",
        usage: { input_tokens: 100, output_tokens: 50, total_tokens: 150 },
        output_text: JSON.stringify(campaignBrief("Provider Retry")),
      }), { status: 200 }),
    );
    const successfulAdapter = new MarketingManagerRuntimeAdapter(
      database,
      new AgentPackageLoader(projectRoot),
      "agents/marketing-manager",
      successfulProvider,
      [credential],
    );
    const execution = await base.engine.runAgentTask(base.marketingTaskId, successfulAdapter);
    const recovered = await database.query<{
      taskStatus: string;
      approvalStatus: string;
      handoffs: number;
      attempts: number;
    }>(
      `SELECT t.status AS "taskStatus", a.status AS "approvalStatus",
        (SELECT count(*)::int FROM handoffs WHERE campaign_id = t.campaign_id) AS handoffs,
        (SELECT count(*)::int FROM agent_runs WHERE task_id = t.id) AS attempts
       FROM tasks t JOIN approvals a ON a.id = $2 WHERE t.id = $1`,
      [base.marketingTaskId, execution.approvalId],
    );
    assert.deepEqual(recovered.rows[0], {
      taskStatus: "AWAITING_APPROVAL",
      approvalStatus: "PENDING",
      handoffs: 0,
      attempts: 2,
    });
  } finally {
    await database.close();
  }
});
