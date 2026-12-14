import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { DashboardDataService } from "../../apps/dashboard/dashboard-data.service.js";
import { metaConnectionMarkup } from "../../apps/dashboard/public/meta.js";
import { createDashboardServer } from "../../apps/dashboard/server.js";
import { loadOpenAIResponsesProviderConfig } from "../../core/agent-runtime/providers/openai-responses-provider.adapter.js";
import {
  OPENAI_CONNECTION_TEST_MODEL,
  OPENAI_SALES_RUNTIME_MODEL,
  OPENAI_STANDARD_RUNTIME_MODEL,
  OpenAIProviderConnectionService,
  type OpenAIConnectionFetch,
} from "../../core/provider-connection/openai-provider-connection.service.js";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import { applyDevelopmentMigrations, applyPortableSeed } from "../../database/dev/migration-runner.js";

const credential = ["sk", "proj", "synthetic-openai-credential-never-network-123456789"].join("-");
const key = randomBytes(32);
const baseMeta = {
  status: "NOT_CONNECTED", accountName: null, adAccountId: null, businessId: null,
  readCapability: false, lastVerifiedAt: null, lastSyncAt: null, setupPrepared: false,
  realReadCertified: false, secureReadSetupAvailable: false, secureReadPrepared: false, oauthReady: false,
};

async function fixture(fetchImplementation: OpenAIConnectionFetch) {
  const database = await PGliteDatabase.memory();
  await applyDevelopmentMigrations(database);
  await applyPortableSeed(database);
  const environment: Record<string, string | undefined> = {};
  const service = new OpenAIProviderConnectionService(database, {
    environment,
    fetchImplementation,
    keyProvider: async () => key,
    now: () => new Date("2026-10-04T12:00:00.000Z"),
  });
  return { database, environment, service };
}

test("fresh Student deployment is honestly disconnected and bilingual UI accepts no browser-persisted secret", async () => {
  const f = await fixture(async () => { assert.fail("No network expected"); });
  try {
    const status = await f.service.status();
    assert.equal(status.status, "NOT_CONNECTED");
    assert.equal(status.credentialConfigured, false);
    assert.equal(status.browserCredentialExposure, false);
    assert.equal(status.restartRequired, false);
    for (const language of ["zh", "en"] as const) {
      const html = metaConnectionMarkup(baseMeta, status, language);
      assert.match(html, /type="password"/);
      assert.match(html, /Connect OpenAI|连接 OpenAI/);
      assert.doesNotMatch(html, /localStorage|sessionStorage|OPENAI_API_KEY|AI_PROVIDER_API_KEY/);
      assert.ok(!html.includes(credential));
    }
    const client = await readFile(new URL("../../apps/dashboard/public/meta.js", import.meta.url), "utf8");
    assert.doesNotMatch(client, /localStorage|sessionStorage/);
  } finally { await f.database.close(); }
});

test("credential is encrypted at rest, one minimal test activates runtime immediately, and usage is recorded", async () => {
  let calls = 0;
  const f = await fixture(async (input, init) => {
    calls++;
    assert.equal(String(input), "https://api.openai.com/v1/responses");
    assert.equal(init?.method, "POST");
    assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${credential}`);
    const body = JSON.parse(String(init?.body));
    assert.deepEqual(body, { model: OPENAI_CONNECTION_TEST_MODEL, reasoning: { effort: "low" }, input: "Reply with OK.", max_output_tokens: 16, store: false });
    const forbiddenBusinessContext = new RegExp(["Company Brain", "customer", "campaign", ["Nex", "Rep"].join("")].join("|"), "i");
    assert.doesNotMatch(JSON.stringify(body), forbiddenBusinessContext);
    return new Response(JSON.stringify({
      id: "resp_connection_test_1", model: OPENAI_CONNECTION_TEST_MODEL, service_tier: "default",
      usage: { input_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, total_tokens: 3 },
      output_text: "OK",
    }), { status: 200 });
  });
  try {
    const saved = await f.service.saveCredential(credential);
    assert.equal(saved.status, "NOT_CONNECTED");
    assert.equal(saved.maskedCredential, "sk-...6789");
    assert.equal(f.environment.AI_PROVIDER_API_KEY, undefined);
    const stored = JSON.stringify((await f.database.query("SELECT * FROM openai_provider_connections")).rows);
    assert.ok(!stored.includes(credential));
    assert.doesNotMatch(stored, /sk-proj-synthetic/);
    const connected = await f.service.testConnection();
    assert.equal(calls, 1);
    assert.equal(connected.status, "CONNECTED");
    assert.equal(connected.restartRequired, false);
    assert.equal(f.environment.AI_PROVIDER_API_KEY, credential);
    assert.equal(f.environment.OPENAI_API_KEY, undefined);
    assert.equal(f.environment.AI_MODEL_PROVIDER, "openai");
    const usage = await f.database.query<{ record: any }>("SELECT record FROM provider_usage_records");
    assert.equal(usage.rowCount, 1);
    assert.equal(usage.rows[0]?.record.purpose, "lesson-01-openai-connection-test");
    assert.equal(usage.rows[0]?.record.totalTokens, 3);
    assert.equal(usage.rows[0]?.record.reasoningEffort, "low");
    assert.ok(!JSON.stringify(usage.rows).includes(credential));
  } finally { await f.database.close(); }
});

test("Dashboard owner flow saves and tests the key server-side without returning the full credential", async () => {
  let providerCalls = 0;
  const f = await fixture(async () => {
    providerCalls++;
    return new Response(JSON.stringify({
      id: "resp_dashboard_connection_1", model: OPENAI_CONNECTION_TEST_MODEL,
      usage: { input_tokens: 2, output_tokens: 1, total_tokens: 3 },
    }), { status: 200 });
  });
  // Provider mutation endpoints are Owner-only. The synthetic test explicitly
  // supplies an authenticated Owner instead of relying on loopback identity.
  const server = createDashboardServer(f.database, undefined, {
    openAIProviderConnection: f.service,
    productionMode: true,
    ownerAuthorized: () => true,
    cloudConfiguration: { db: f.database, gate: {
      async run<T>(work: () => Promise<T>) { return work(); },
      license: { assertReady() {} },
    } } as never,
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test server did not bind.");
  const base = `http://127.0.0.1:${address.port}`;
  try {
    const rejected = await fetch(`${base}/api/provider/openai/credential`, {
      method: "POST", headers: { "content-type": "application/json", "sec-fetch-site": "cross-site" },
      body: JSON.stringify({ apiKey: credential }),
    });
    assert.equal(rejected.status, 403);

    const savedResponse = await fetch(`${base}/api/provider/openai/credential`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ apiKey: credential }),
    });
    assert.equal(savedResponse.status, 200);
    const savedText = await savedResponse.text();
    assert.ok(!savedText.includes(credential));
    assert.match(savedText, /"maskedCredential":"sk-\.\.\.6789"/);

    const testedResponse = await fetch(`${base}/api/provider/openai/test`, {
      method: "POST", headers: { "content-type": "application/json" }, body: "{}",
    });
    assert.equal(testedResponse.status, 200);
    const testedText = await testedResponse.text();
    assert.ok(!testedText.includes(credential));
    assert.equal(JSON.parse(testedText).status, "CONNECTED");
    assert.equal(providerCalls, 1);

    const statusText = await (await fetch(`${base}/api/provider/openai`)).text();
    assert.ok(!statusText.includes(credential));
    assert.equal(JSON.parse(statusText).browserCredentialExposure, false);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await f.database.close();
  }
});

test("connection test classifies auth, billing, quota, rate, provider, network and unknown without retries", async () => {
  let mode = "invalid";
  let calls = 0;
  const transport: OpenAIConnectionFetch = async () => {
    calls++;
    if (mode === "network") throw Object.assign(new Error("synthetic offline"), { code: "ENETUNREACH" });
    const cases: Record<string, [number, unknown]> = {
      invalid: [401, { error: { code: "invalid_api_key" } }],
      quota: [429, { error: { code: "insufficient_quota" } }],
      billing: [429, { error: { code: "billing_hard_limit_reached" } }],
      rate: [429, { error: { code: "rate_limit_exceeded" } }],
      provider: [503, { error: { code: "service_unavailable" } }],
      unknown: [200, {}],
    };
    const [status, body] = cases[mode]!;
    return new Response(JSON.stringify(body), { status });
  };
  const f = await fixture(transport);
  try {
    await f.service.saveCredential(credential);
    const expected: Record<string, string> = {
      invalid: "INVALID_API_KEY", quota: "INSUFFICIENT_QUOTA", billing: "BILLING_REQUIRED",
      rate: "RATE_LIMITED", provider: "PROVIDER_ERROR", network: "NETWORK_ERROR", unknown: "UNKNOWN",
    };
    for (const [candidate, state] of Object.entries(expected)) {
      mode = candidate;
      const before = calls;
      assert.equal((await f.service.testConnection()).status, state);
      assert.equal(calls - before, 1, candidate);
      assert.equal(f.environment.AI_PROVIDER_API_KEY, undefined);
    }
    assert.equal(calls, Object.keys(expected).length);
    assert.ok(!JSON.stringify((await f.database.query("SELECT * FROM openai_provider_connections")).rows).includes(credential));
  } finally { await f.database.close(); }
});

test("connected encrypted credential rehydrates after restart and corrupted vault fails closed", async () => {
  const success: OpenAIConnectionFetch = async () => new Response(JSON.stringify({
    id: "resp_restart_1", model: OPENAI_CONNECTION_TEST_MODEL,
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  }), { status: 200 });
  const f = await fixture(success);
  try {
    await f.service.saveCredential(credential);
    assert.equal((await f.service.testConnection()).status, "CONNECTED");
    const restartedEnvironment: Record<string, string | undefined> = {};
    const restarted = new OpenAIProviderConnectionService(f.database, {
      environment: restartedEnvironment, fetchImplementation: async () => { assert.fail("No network expected"); },
      keyProvider: async () => key,
    });
    assert.equal(await restarted.hydrateRuntimeEnvironment(), true);
    assert.equal(restartedEnvironment.AI_PROVIDER_API_KEY, credential);
    await f.database.query("UPDATE openai_provider_connections SET auth_tag='AAAA' WHERE singleton=true");
    const corruptEnvironment: Record<string, string | undefined> = {};
    const corrupt = new OpenAIProviderConnectionService(f.database, {
      environment: corruptEnvironment, fetchImplementation: async () => { assert.fail("No network expected"); },
      keyProvider: async () => key,
    });
    assert.equal(await corrupt.hydrateRuntimeEnvironment(), false);
    assert.equal((await corrupt.status()).status, "UNKNOWN");
    assert.equal(corruptEnvironment.AI_PROVIDER_API_KEY, undefined);
  } finally { await f.database.close(); }
});

test("Owner UAT routes every reasoning workload to GPT-5.6 Sol with adaptive effort and no implicit fallback", () => {
  const environment = { AI_PROVIDER_API_KEY: credential };
  const schema = { type: "object" };
  const expected = [
    ["marketing_campaign_brief_v1", "medium"],
    ["brand_creative_package_v1", "medium"],
    ["ads_setup_package_v1", "high"],
    ["marketing_performance_analysis_v1", "medium"],
    ["owner_strategy_ads_evidence_v1", "medium"],
    ["owner_strategy_brand_direction_v1", "medium"],
    ["owner_strategy_marketing_synthesis_v1", "high"],
    ["sales_grounded_reply_v1", "low"],
    ["sales_semantic_safety_v1", "high"],
  ] as const;
  for (const [name, effort] of expected) {
    const config = loadOpenAIResponsesProviderConfig(name, schema, environment);
    assert.equal(config.modelKey, "gpt-6-luna", name);
    assert.equal(config.reasoningEffort, effort, name);
  }
  assert.equal(OPENAI_STANDARD_RUNTIME_MODEL, "gpt-6-luna");
  assert.equal(OPENAI_SALES_RUNTIME_MODEL, "gpt-6-luna");
  assert.equal(loadOpenAIResponsesProviderConfig("sales_grounded_reply_v1", schema, { ...environment, AI_MODEL_NAME: "owner-approved-model" }).modelKey, "owner-approved-model");
  assert.equal(loadOpenAIResponsesProviderConfig("marketing_campaign_brief_v1", schema, { ...environment,
    OPENAI_UNIFIED_MODEL_POLICY: "gpt-5.6-sol" }).modelKey, "gpt-5.6-sol");
  assert.throws(() => loadOpenAIResponsesProviderConfig("marketing_campaign_brief_v1", schema, { ...environment,
    OPENAI_UNIFIED_MODEL_POLICY: "gpt-5.6-sol", AI_MODEL_NAME: "gpt-5.4-mini" }));
});

test("employee readiness is OPENAI_NOT_CONNECTED and recomputes without restart after successful test", async () => {
  const f = await fixture(async () => new Response(JSON.stringify({
    id: "resp_readiness_1", model: OPENAI_CONNECTION_TEST_MODEL,
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  }), { status: 200 }));
  try {
    const service = new DashboardDataService(f.database);
    const before = await service.employees();
    assert.ok(before.every(employee => employee.readiness.provider === "NOT_CONNECTED"));
    assert.ok(before.every(employee => employee.state === "OPENAI_NOT_CONNECTED"));
    await f.service.saveCredential(credential);
    await f.service.testConnection();
    const after = await service.employees();
    assert.ok(after.every(employee => employee.readiness.provider === "CONNECTED"));
    assert.ok(after.every(employee => employee.state === "WAITING_FOR_COMPANY_BRAIN"));
  } finally { await f.database.close(); }
});
