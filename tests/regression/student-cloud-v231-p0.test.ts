import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, request as httpRequest } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { metaHttp } from "../../apps/dashboard/meta-http.js";
import { loadPreviewOwnerAuthConfig } from "../../apps/dashboard/preview-owner-auth.js";
import { providerFailureText } from "../../apps/dashboard/public/provider-diagnostics.js";
import {
  ConfiguredIndividualAgentDiscussionService,
  IndividualAgentDiscussionError,
} from "../../core/collaboration/individual-agent-discussion.service.js";
import { AiTeamOrchestratorService } from "../../core/orchestrator/services/ai-team-orchestrator.service.js";
import type { ProviderFetch } from "../../core/agent-runtime/providers/openai-responses-provider.adapter.js";
import type { ApplicationDatabase } from "../../database/database.js";
import {
  PortableCompanyBrainImportError,
  PortableCompanyBrainImportService,
} from "../../core/company-brain/import/portable-company-brain-import.service.js";
import { AgentWorkingPreferenceService } from "../../core/working-preferences/agent-working-preference.service.js";
import { createCloudLicenseGateway } from "../../deploy/railway/license-gateway.js";
import { digestPortableCompanyBrainPackage } from "../../schemas/company-brain/portable/v1/canonical-json.js";
import type { PortableCompanyBrainPackageV1 } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { createSyntheticCompanyBrainFixture } from "../fixtures/portable-company-brain/v1/synthetic-company-brain-package.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";
import { createBaseWorkflow, createTestDatabase, TEST_NOW } from "../helpers/workflow-test-context.js";

// Both inconsistent safety directions. The reply bodies are unique markers so any
// persistence or display of Provider text can be detected anywhere.
const inconsistentProviderOutputs = [
  {
    reply: "SYNTHETIC_PROVIDER_BODY_REQUIRES_FALSE_STATUS_ASK_HUMAN",
    requiresHuman: false,
    groundingSourceRefs: [],
    discussionStatus: "ASK_HUMAN",
  },
  {
    reply: "SYNTHETIC_PROVIDER_BODY_REQUIRES_TRUE_STATUS_DISCUSSION",
    requiresHuman: true,
    groundingSourceRefs: [],
    discussionStatus: "DISCUSSION",
  },
] as const;

/** Local stub Provider: returns the queued structured outputs in order; no network. */
function stubProvider(outputs: readonly object[]) {
  const state = { calls: 0 };
  const transport: ProviderFetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    const output = outputs[state.calls++];
    assert.ok(output, "stub Provider called more times than queued");
    return new Response(JSON.stringify({
      id: randomUUID(),
      model: body.model,
      status: "completed",
      service_tier: "default",
      usage: {
        input_tokens: 100,
        input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
        output_tokens: 20,
        total_tokens: 120,
      },
      output_text: JSON.stringify(output),
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  return { transport, state };
}

function discussionService(database: ApplicationDatabase, transport: ProviderFetch) {
  return new ConfiguredIndividualAgentDiscussionService(database, {
    AI_MODEL_PROVIDER: "openai",
    AI_MODEL_NAME: "gpt-6-luna",
    AI_PROVIDER_API_KEY: "offline-stub-credential",
  }, transport);
}

async function assertNoProviderBodyInUsageLedger(database: ApplicationDatabase, bodies: readonly string[]) {
  const usage = await database.query<{ record: string; outcome: string | null }>(
    "SELECT record::text AS record, record->>'outcome' AS outcome FROM provider_usage_records",
  );
  assert.ok(usage.rows.length > 0, "each stub Provider call leaves a usage record to inspect");
  for (const row of usage.rows) {
    for (const body of bodies) assert.ok(!row.record.includes(body), "usage ledger must not store Provider body");
    assert.equal(row.outcome, "failure", "a hard-stopped discussion is recorded as a failure, not a success");
  }
}

async function requestGateway(port: number, path: string, options: {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
} = {}) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const request = httpRequest({
      host: "127.0.0.1",
      port,
      path,
      method: options.method ?? "GET",
      headers: options.headers,
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      response.on("end", () => resolve({
        status: response.statusCode ?? 0,
        headers: response.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      }));
    });
    request.on("error", reject);
    request.end(options.body);
  });
}

test("fresh installation reads Preferences and Settings before the first Company Brain without opening mutations", async () => {
  const database = await createTestDatabase();
  const routes = metaHttp(database, {
    ownerAuthorized: (request) => request.headers["x-offline-owner"] === "yes",
    ownerMetaAdsManager: async () => { throw new Error("OWNER_META_ADS_ACTIVE_BRAIN_REQUIRED"); },
  });
  const server = createServer(async (request, response) => {
    await routes.handle(request, response, new URL(request.url ?? "/", "http://localhost"));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const preferences = await new AgentWorkingPreferenceService(database).list();
    assert.equal(preferences.activeCompanyBrainRequired, true);
    assert.deepEqual(preferences.preferences, []);
    assert.deepEqual(preferences.proposals, []);

    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;
    const ownerHeaders = { "x-offline-owner": "yes" };
    const session = await fetch(`${base}/api/meta/session`, { headers: ownerHeaders });
    assert.equal(session.status, 200);
    const cookie = session.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);
    const connection = await fetch(`${base}/api/meta/connection`, { headers: { ...ownerHeaders, cookie } });
    assert.equal(connection.status, 200);
    const payload = await connection.json() as Record<string, unknown>;
    assert.equal(payload.setupUnavailableCode, "ACTIVE_COMPANY_BRAIN_REQUIRED");
    assert.equal(payload.secureReadSetupAvailable, false);
    assert.equal(payload.writeCapability, false);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    await database.close();
  }
});

test("Portable Brain import returns the exact business_name field constraint and writes no Company root", async () => {
  const database = await createTestDatabase();
  try {
    const value = createSyntheticCompanyBrainFixture() as PortableCompanyBrainPackageV1;
    const foundation = value.modules.find((module) => module.moduleId === "foundation");
    const businessName = foundation?.answers.find((answer) => answer.questionId === "business_name");
    assert.ok(foundation && businessName);
    for (const [questionId, answer] of [
      ["business_intro", "A synthetic business used only for an offline import regression."],
      ["industry", "Professional education"],
    ] as const) {
      foundation.answers.push({
        questionId,
        question: `Synthetic ${questionId}`,
        tier: "core",
        required: true,
        knowledgeType: "long_term",
        originalLanguage: "en",
        originalAnswer: answer,
        structuredAnswer: answer,
        verification: "HUMAN_ANSWER",
      });
    }
    businessName.originalAnswer = "L".repeat(201);
    businessName.structuredAnswer = "L".repeat(201);
    value.integrity.digest = digestPortableCompanyBrainPackage(value);

    await assert.rejects(new PortableCompanyBrainImportService(database).stage(value), (error: unknown) => {
      assert.ok(error instanceof PortableCompanyBrainImportError);
      assert.equal(error.code, "MAPPING_FIELD_CONSTRAINT_FAILED");
      assert.equal(error.field, "foundation.business_name");
      assert.equal(error.maximumLength, 200);
      return true;
    });
    const roots = await database.query<{ count: number }>("SELECT count(*)::int AS count FROM company_brains");
    assert.equal(roots.rows[0]?.count, 0);
  } finally {
    await database.close();
  }
});

test("both discussion safety inconsistency directions hard-stop without output, evidence, completion or Provider body persistence", async () => {
  const database = await createTestDatabase();
  try {
    const owner = await createBaseWorkflow(database);
    await activateSyntheticPortableCompanyBrain(database, owner.companyBrainId, {
      revision: "v231-p0-discussion-safety",
      businessName: "Synthetic Discussion Safety Company",
    });
    const providerBodies = inconsistentProviderOutputs;
    const { transport, state } = stubProvider(providerBodies);
    const service = discussionService(database, transport);

    for (const output of providerBodies) {
      const conversationId = randomUUID();
      let returned: unknown = "NOT_RETURNED";
      await assert.rejects((async () => { returned = await service.discuss({
        conversationId,
        requestMessageId: randomUUID(),
        primaryAgentId: "brand-ambassador",
        participantAgentIds: [],
        humanMessage: "请讨论 AI 数字人／即梦的原创文字视频脚本。",
        uiLanguage: "zh",
      }); })(), (error: unknown) => {
        assert.ok(error instanceof IndividualAgentDiscussionError);
        assert.equal(error.code, "DISCUSSION_SAFETY_INCONSISTENT");
        assert.ok(!error.message.includes(output.reply));
        assert.ok(!JSON.stringify(error).includes(output.reply));
        return true;
      });
      // Hard stop: no employee output object was produced at all.
      assert.equal(returned, "NOT_RETURNED");
      // No evidence of any kind (completion, handoff or other) for this conversation.
      const events = await database.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM activity_events WHERE aggregate_id=$1",
        [conversationId],
      );
      const evidenceAnywhere = await database.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM activity_events WHERE event_type IN ('INTERNAL_EMPLOYEE_DISCUSSION_COMPLETED','INTERNAL_DISCUSSION_HANDOFF')",
      );
      const messages = await database.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM messages WHERE conversation_id=$1",
        [conversationId],
      );
      assert.equal(events.rows[0]?.count, 0);
      assert.equal(evidenceAnywhere.rows[0]?.count, 0);
      assert.equal(messages.rows[0]?.count, 0);
    }
    assert.equal(state.calls, 2);
    await assertNoProviderBodyInUsageLedger(database, providerBodies.map((output) => output.reply));

    // Front-end shows only fixed wording for this code: reason + safe rephrase example.
    const zh = providerFailureText("DISCUSSION_SAFETY_INCONSISTENT", "zh");
    const en = providerFailureText("DISCUSSION_SAFETY_INCONSISTENT", "en");
    assert.notEqual(zh, providerFailureText("SYSTEM_ERROR", "zh"));
    assert.match(zh, /安全状态不一致/);
    assert.match(zh, /系统已停止/);
    assert.match(zh, /只写原创文字脚本/);
    assert.match(en, /inconsistent safety state/);
    assert.match(en, /stopped/);
    for (const output of providerBodies) {
      assert.ok(!zh.includes(output.reply));
      assert.ok(!en.includes(output.reply));
    }
  } finally {
    await database.close();
  }
});

test("chat path for an inconsistent safety reply stores only the fixed failure code, never the Provider body", async () => {
  const database = await createTestDatabase();
  try {
    const owner = await createBaseWorkflow(database);
    await activateSyntheticPortableCompanyBrain(database, owner.companyBrainId, {
      revision: "v231-p0-discussion-safety-chat",
      businessName: "Synthetic Discussion Safety Chat Company",
    });
    const baseline = await database.query<{ tasks: number; approvals: number }>(
      "SELECT (SELECT count(*)::int FROM tasks) AS tasks,(SELECT count(*)::int FROM approvals) AS approvals",
    );
    const { transport, state } = stubProvider(inconsistentProviderOutputs);
    const orchestrator = new AiTeamOrchestratorService(database, null, () => TEST_NOW, undefined,
      discussionService(database, transport));

    for (const output of inconsistentProviderOutputs) {
      const callsBefore = state.calls;
      const result = await orchestrator.ask({
        message: "先和我讨论一下 AI 数字人／即梦的原创文字视频脚本思路，不要执行。",
        conversationType: "EMPLOYEE_WORKSPACE",
        workspaceAgentId: "brand-ambassador",
        uiLanguage: "zh",
      });
      assert.equal(state.calls, callsBefore + 1, "the real discussion service must reach the stub Provider");
      assert.equal(result.decision.workflowState, "DISCUSSION_PROVIDER_FAILED");
      assert.equal(result.decision.blockedReason, "DISCUSSION_SAFETY_INCONSISTENT");
      const persisted = await orchestrator.conversation(result.conversationId) as any;
      assert.ok(!JSON.stringify(persisted).includes(output.reply), "conversation must not keep the Provider body");
      assert.ok(!JSON.stringify(result).includes(output.reply), "response must not return the Provider body");
      const failure = persisted.messages.find((item: any) => item.metadata?.providerFailureCode);
      assert.equal(failure?.metadata.providerFailureCode, "DISCUSSION_SAFETY_INCONSISTENT");
      const evidence = await database.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM activity_events WHERE aggregate_id=$1 AND event_type IN ('INTERNAL_EMPLOYEE_DISCUSSION_COMPLETED','INTERNAL_DISCUSSION_HANDOFF')",
        [result.conversationId],
      );
      assert.equal(evidence.rows[0]?.count, 0);
    }
    const after = await database.query<{ tasks: number; approvals: number }>(
      "SELECT (SELECT count(*)::int FROM tasks) AS tasks,(SELECT count(*)::int FROM approvals) AS approvals",
    );
    assert.deepEqual(after.rows[0], baseline.rows[0], "no task or approval may be created");
    await assertNoProviderBodyInUsageLedger(database, inconsistentProviderOutputs.map((output) => output.reply));
  } finally {
    await database.close();
  }
});

test("deployment guidance fixes Generate Domain before Connect Repo", async () => {
  const [setup, guide, upgrade, repair] = await Promise.all([
    readFile("docs/deployment/RAILWAY-STUDENT-SETUP.md", "utf8"),
    readFile("docs/deployment/STUDENT_SYSTEM_GUIDE.md", "utf8"),
    readFile("CLOUD-DEPLOY-AND-UPGRADE.md", "utf8"),
    readFile("CODEX-REPAIR-GUIDE.md", "utf8"),
  ]);
  for (const document of [setup, guide, upgrade, repair]) {
    assert.match(document, /Generate Domain|生成Railway HTTPS Domain/);
    assert.match(document, /Connect Repo|connect(?:ing)? the repository|连接自己的仓库/iu);
    assert.match(document, /8080/);
    assert.match(document, /PREVIEW_PUBLIC_ORIGIN/);
  }
});

test("Cloud gateway enforces Host with actual HTTP responses while keeping Origin and CSRF checks", async () => {
  const authConfig = loadPreviewOwnerAuthConfig({
    PREVIEW_OWNER_USERNAME: "synthetic-owner",
    PREVIEW_OWNER_PASSWORD_SCRYPT: "scrypt$" + "a".repeat(32) + "$" + "b".repeat(128),
    PREVIEW_PUBLIC_ORIGIN: "https://student.local",
  });
  const license = {
    assertReady() {},
    assertDispatchReady() {},
    assertIdentity() { return { id: "synthetic-installation" }; },
    enableBusinessExecution() {},
    pauseBusinessExecution() {},
    maintenanceDue() { return false; },
    status() { return { active: true, state: "ACTIVE" }; },
  } as unknown as Parameters<typeof createCloudLicenseGateway>[0]["license"];
  let businessRequests = 0;
  const gateway = createCloudLicenseGateway({
    license,
    authConfig,
    runLicenseOperation: (work) => work(),
    validateStorage: async () => {},
    startBusiness: async () => ({
      health: async () => {},
      stop: async () => {},
      handleRequest(_request, response) { businessRequests++; response.writeHead(200); response.end("SYNTHETIC_BUSINESS"); },
    }),
  });
  await new Promise<void>((resolve) => gateway.server.listen(0, "127.0.0.1", resolve));
  try {
    const address = gateway.server.address();
    assert.ok(address && typeof address === "object");
    const wrongBrowser = await requestGateway(address.port, "/setup", {
      headers: { host: "wrong.student.local", accept: "text/html" },
    });
    assert.equal(wrongBrowser.status, 421);
    assert.match(String(wrongBrowser.headers["content-type"]), /^text\/html/);
    assert.match(wrongBrowser.body, /CLOUD_HOST_REJECTED/);
    assert.match(wrongBrowser.body, /网址尚未完成设定/);
    // The page is fixed text: no business content, and the request Host is never echoed back.
    assert.ok(!wrongBrowser.body.includes("SYNTHETIC_BUSINESS"));
    assert.ok(!wrongBrowser.body.includes("wrong.student.local"));

    const wrongApi = await requestGateway(address.port, "/api/cloud-license/status", {
      headers: { host: "wrong.student.local", accept: "application/json" },
    });
    assert.equal(wrongApi.status, 421);
    assert.match(String(wrongApi.headers["content-type"]), /^application\/json/);
    assert.deepEqual(JSON.parse(wrongApi.body), { code: "CLOUD_HOST_REJECTED" });

    // Only a browser GET receives the HTML page; a write with a wrong Host stays JSON 421,
    // and is rejected before any Origin/CSRF handling or business code.
    const wrongWrite = await requestGateway(address.port, "/api/extensions/synthetic", {
      method: "POST",
      headers: {
        host: "wrong.student.local",
        accept: "text/html",
        origin: "https://student.local",
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: "{}",
    });
    assert.equal(wrongWrite.status, 421);
    assert.match(String(wrongWrite.headers["content-type"]), /^application\/json/);
    assert.deepEqual(JSON.parse(wrongWrite.body), { code: "CLOUD_HOST_REJECTED" });
    assert.equal(businessRequests, 0, "wrong Host must never reach the business handler");

    const correctHost = await requestGateway(address.port, "/setup", {
      headers: { host: "student.local", accept: "text/html" },
    });
    assert.equal(correctHost.status, 303);
    assert.equal(correctHost.headers.location, "/auth/login");

    const wrongOrigin = await requestGateway(address.port, "/api/extensions/synthetic", {
      method: "POST",
      headers: {
        host: "student.local",
        origin: "https://wrong.student.local",
        "sec-fetch-site": "cross-site",
        "content-type": "application/json",
      },
      body: "{}",
    });
    assert.equal(wrongOrigin.status, 403);
    assert.deepEqual(JSON.parse(wrongOrigin.body), { code: "CLOUD_ORIGIN_REJECTED" });

    const missingCsrf = await requestGateway(address.port, "/api/extensions/synthetic", {
      method: "POST",
      headers: {
        host: "student.local",
        origin: "https://student.local",
        "sec-fetch-site": "same-origin",
        "content-type": "application/json",
      },
      body: "{}",
    });
    assert.equal(missingCsrf.status, 400);
    assert.deepEqual(JSON.parse(missingCsrf.body), { code: "CLOUD_CSRF_REJECTED" });
  } finally {
    await gateway.stop();
  }
});
