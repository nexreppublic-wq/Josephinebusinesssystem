import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { ScopedEnvironmentMetaSecretStore } from "../../integrations/meta-ads/credentials.js";
import {
  CampaignExecutionLayerError,
  FileMetaExecutionJournal,
  GenericMetaWriteExecutionCore,
  MetaExecutionContractError,
  MetaExecutionJournalError,
  MetaWriteTransportError,
  assertMetaExecutionRequest,
  buildCampaignExecutionRequest,
  computeMetaExecutionAuthorizationDigest,
  computeMetaExecutionConfigurationDigest,
  createLiveCampaignExecutor,
  materializeCampaignCreate,
  verifyMetaExecutionReadBack,
  type HumanApprovedCampaignConfiguration,
  type JsonObject,
  type MaterializedCampaignCreate,
  type MetaExecutionAuthorization,
  type MetaExecutionRequest,
  type MetaTransportCommand,
  type MetaTransportResponse,
  type MetaWriteConnectionBinding,
  type MetaWriteTransport,
} from "../../integrations/meta-ads/write-execution/index.js";

const NOW = new Date("2026-10-04T02:00:00.000Z");
const ACCOUNT_ID = "9876543210123456";
const META_CAMPAIGN_ID = "23860000000000001";

function approvedConfiguration(sequence = 1): HumanApprovedCampaignConfiguration {
  return {
    binding: {
      schemaVersion: "1.0.0",
      internalCampaignId: `internal-campaign-${sequence}`,
      taskId: `ads-task-${sequence}`,
      adsOutput: { id: `ads-output-${sequence}`, version: "1.0.0" },
      activeBrain: { versionId: `active-brain-${sequence}`, digestSha256: "b".repeat(64) },
      adsPlanApprovalId: `ads-plan-approval-${sequence}`,
      adAccountId: ACCOUNT_ID,
      campaignName: `Human Approved Campaign ${sequence}`,
      objective: "OUTCOME_TRAFFIC",
      status: "PAUSED",
      specialAdCategories: [],
      isAdSetBudgetSharingEnabled: false,
      campaignBudgetUsed: false,
      provenance: {
        classification: "HUMAN_APPROVED",
        authority: `human-campaign-execution-approval-${sequence}`,
        approvedBy: "human-owner",
        approvedAt: "2026-10-04T01:00:00.000Z",
        sourceEvidence: "04_EVIDENCE/human-approved-campaign-authority.json",
      },
    },
    connection: {
      connectionId: "student-meta-account-synthetic",
      adAccountId: ACCOUNT_ID,
      graphVersion: "v26.0",
    },
    planApproval: {
      approvalType: "ADS_PLAN_APPROVAL",
      approvalId: `ads-plan-approval-${sequence}`,
      adsOutputId: `ads-output-${sequence}`,
      adsOutputVersion: "1.0.0",
      approvedBy: "human-owner",
      approvedAt: "2026-10-04T00:30:00.000Z",
      status: "APPROVED",
    },
    campaignContext: {
      cta: "LEARN_MORE",
      destination: "https://example.test/approved-campaign",
      schedule: { startAt: "2026-10-05T00:00:00.000Z", endAt: "2026-10-31T23:59:59.000Z" },
      trackingLimitation: "Campaign CREATE only; PAUSED; no Ad Set, Ad, Publish, Activate or Spend.",
    },
  };
}

function readyConnection(materialized: MaterializedCampaignCreate): MetaWriteConnectionBinding {
  return {
    ...structuredClone(materialized.configuration.connection),
    status: "CONNECTED",
    scopes: ["ads_read", "ads_management"],
    readCapability: true,
    writeCapability: true,
    credentialReference: "campaign-secret-reference-01",
    writePermissionVerifiedAt: "2026-10-04T01:30:00.000Z",
  };
}

function authorization(materialized: MaterializedCampaignCreate, sequence = 1): MetaExecutionAuthorization {
  const input = {
    approvalType: "META_EXECUTION_AUTHORIZATION" as const,
    authorizationId: `campaign-create-authorization-${sequence}`,
    purpose: "CREATE_NON_DELIVERING" as const,
    taskId: materialized.configuration.binding.taskId,
    adsOutputId: materialized.configuration.binding.adsOutput.id,
    adsOutputVersion: materialized.configuration.binding.adsOutput.version,
    brainVersionId: materialized.configuration.binding.activeBrain.versionId,
    brainDigestSha256: materialized.configuration.binding.activeBrain.digestSha256,
    connectionId: materialized.configuration.connection.connectionId,
    adAccountId: materialized.configuration.connection.adAccountId,
    action: "CAMPAIGN_CREATE" as const,
    configurationDigestSha256: materialized.configurationDigestSha256,
    parentObjectIds: { campaignId: null, adSetId: null, creativeId: null },
    idempotencyKey: `campaign-create-idempotency-${sequence}`,
    authorizedBy: "human-owner",
    authorizedAt: "2026-10-04T01:50:00.000Z",
    notBefore: "2026-10-04T01:55:00.000Z",
    expiresAt: "2026-10-04T02:05:00.000Z",
    singleUse: true as const,
    automaticRetryAllowed: false as const,
  };
  return { ...input, authorizationDigestSha256: computeMetaExecutionAuthorizationDigest(input) };
}

function validRequest(sequence = 1): MetaExecutionRequest {
  const materialized = materializeCampaignCreate(approvedConfiguration(sequence));
  return buildCampaignExecutionRequest(materialized, readyConnection(materialized), authorization(materialized, sequence), NOW);
}

function rebind(request: MetaExecutionRequest): MetaExecutionRequest {
  request.configurationDigestSha256 = computeMetaExecutionConfigurationDigest(request);
  request.executionAuthorization.configurationDigestSha256 = request.configurationDigestSha256;
  request.executionAuthorization.taskId = request.taskId;
  request.executionAuthorization.adsOutputId = request.adsOutput.id;
  request.executionAuthorization.adsOutputVersion = request.adsOutput.version;
  request.executionAuthorization.brainVersionId = request.activeBrain.versionId;
  request.executionAuthorization.brainDigestSha256 = request.activeBrain.digestSha256;
  request.executionAuthorization.connectionId = request.connection.connectionId;
  request.executionAuthorization.adAccountId = request.connection.adAccountId;
  request.executionAuthorization.authorizationDigestSha256 = computeMetaExecutionAuthorizationDigest(request.executionAuthorization);
  return request;
}

function observed(request: MetaExecutionRequest, id = META_CAMPAIGN_ID): JsonObject {
  return {
    ...structuredClone(request.readBack.expected),
    id,
    account_id: request.connection.adAccountId,
    effective_status: "CAMPAIGN_PAUSED",
  };
}

class OfflineCampaignTransport implements MetaWriteTransport {
  readonly commands: MetaTransportCommand[] = [];
  createBody: JsonObject = { id: META_CAMPAIGN_ID };
  readBody: JsonObject;
  createError: Error | null = null;

  constructor(private readonly request: MetaExecutionRequest) {
    this.readBody = observed(request);
  }

  async create(command: MetaTransportCommand): Promise<MetaTransportResponse> {
    this.commands.push(structuredClone(command));
    if (this.createError) throw this.createError;
    return { httpStatus: 200, body: structuredClone(this.createBody), requestId: "offline-create", traceId: null };
  }

  async readBack(command: MetaTransportCommand): Promise<MetaTransportResponse> {
    this.commands.push(structuredClone(command));
    return { httpStatus: 200, body: structuredClone(this.readBody), requestId: "offline-get", traceId: null };
  }
}

async function journalFixture(): Promise<{ journal: FileMetaExecutionJournal; close(): Promise<void> }> {
  const root = await mkdtemp(path.join(tmpdir(), "meta-campaign-execution-"));
  return { journal: new FileMetaExecutionJournal(root), close: () => rm(root, { recursive: true, force: true }) };
}

const passCases = [
  ["exact approved Campaign payload", (request: MetaExecutionRequest) => assert.deepEqual(request.payload, {
    name: "Human Approved Campaign 1", objective: "OUTCOME_TRAFFIC", special_ad_categories: [], status: "PAUSED", is_adset_budget_sharing_enabled: false,
  })],
  ["status PAUSED", (request: MetaExecutionRequest) => assert.equal(request.payload.status, "PAUSED")],
  ["special_ad_categories []", (request: MetaExecutionRequest) => assert.deepEqual(request.payload.special_ad_categories, [])],
  ["is_adset_budget_sharing_enabled false", (request: MetaExecutionRequest) => assert.equal(request.payload.is_adset_budget_sharing_enabled, false)],
  ["correct Ad Account binding", (request: MetaExecutionRequest) => assert.equal(request.campaignBinding?.adAccountId, request.connection.adAccountId)],
  ["correct Human-approved configuration binding", (request: MetaExecutionRequest) => assert.equal(request.campaignBinding?.provenance.classification, "HUMAN_APPROVED")],
] as const;

for (const [name, assertion] of passCases) {
  test(`Campaign required PASS: ${name}`, () => assertion(validRequest(1)));
}

const failCases: Array<{ name: string; mutate(request: MetaExecutionRequest): void; code: string }> = [
  { name: "wrong Campaign name", mutate: (r) => { r.payload.name = "Changed Campaign"; }, code: "CAMPAIGN_CONFIGURATION_BINDING_MISMATCH" },
  { name: "wrong objective", mutate: (r) => { r.payload.objective = "OUTCOME_SALES"; }, code: "CAMPAIGN_CONFIGURATION_BINDING_MISMATCH" },
  { name: "ACTIVE status", mutate: (r) => { r.payload.status = "ACTIVE"; }, code: "NON_DELIVERING_STATE_REQUIRED" },
  { name: "wrong special_ad_categories", mutate: (r) => { r.payload.special_ad_categories = ["CREDIT"]; }, code: "CAMPAIGN_CONFIGURATION_BINDING_MISMATCH" },
  { name: "is_adset_budget_sharing_enabled true", mutate: (r) => { r.payload.is_adset_budget_sharing_enabled = true; }, code: "CAMPAIGN_ADSET_BUDGET_SHARING_INVALID" },
  { name: "missing is_adset_budget_sharing_enabled", mutate: (r) => { delete r.payload.is_adset_budget_sharing_enabled; }, code: "CAMPAIGN_ADSET_BUDGET_SHARING_INVALID" },
  { name: "unauthorized daily_budget", mutate: (r) => { r.payload.daily_budget = 5000; }, code: "CAMPAIGN_PAYLOAD_FIELD_NOT_APPROVED" },
  { name: "unauthorized lifetime_budget", mutate: (r) => { r.payload.lifetime_budget = 50000; }, code: "CAMPAIGN_PAYLOAD_FIELD_NOT_APPROVED" },
  { name: "wrong Ad Account", mutate: (r) => { r.connection.adAccountId = "999999999999999"; }, code: "CAMPAIGN_AUTHORITY_BINDING_MISMATCH" },
  { name: "wrong Ads Output binding", mutate: (r) => { r.adsOutput.id = "different-ads-output"; }, code: "CAMPAIGN_AUTHORITY_BINDING_MISMATCH" },
  { name: "wrong Approval binding", mutate: (r) => { r.planApproval.approvalId = "different-plan-approval"; }, code: "CAMPAIGN_AUTHORITY_BINDING_MISMATCH" },
  { name: "wrong Brain binding", mutate: (r) => { r.activeBrain.versionId = "different-brain"; }, code: "CAMPAIGN_AUTHORITY_BINDING_MISMATCH" },
];

for (const [index, scenario] of failCases.entries()) {
  test(`Campaign required FAIL-CLOSED: ${scenario.name}`, () => {
    const request = validRequest(100 + index);
    scenario.mutate(request);
    rebind(request);
    assert.throws(
      () => assertMetaExecutionRequest(request, NOW),
      (error) => error instanceof MetaExecutionContractError && error.code === scenario.code,
    );
  });
}

test("Campaign required FAIL-CLOSED: reused authorization with a different idempotency key", async () => {
  const fixture = await journalFixture();
  try {
    const first = validRequest(300);
    const firstTransport = new OfflineCampaignTransport(first);
    await new GenericMetaWriteExecutionCore(firstTransport, fixture.journal, () => NOW).execute(first);
    const second = structuredClone(first);
    second.executionAuthorization.idempotencyKey = "campaign-create-idempotency-300-second";
    second.executionAuthorization.authorizationDigestSha256 = computeMetaExecutionAuthorizationDigest(second.executionAuthorization);
    const secondTransport = new OfflineCampaignTransport(second);
    await assert.rejects(
      () => new GenericMetaWriteExecutionCore(secondTransport, fixture.journal, () => NOW).execute(second),
      (error) => error instanceof MetaExecutionJournalError && error.code === "AUTHORIZATION_ALREADY_CLAIMED",
    );
    assert.equal(secondTransport.commands.length, 0);
  } finally { await fixture.close(); }
});

test("Campaign required FAIL-CLOSED: reused idempotency with a different authorization", async () => {
  const fixture = await journalFixture();
  try {
    const first = validRequest(301);
    await new GenericMetaWriteExecutionCore(new OfflineCampaignTransport(first), fixture.journal, () => NOW).execute(first);
    const second = structuredClone(first);
    second.executionAuthorization.authorizationId = "campaign-create-authorization-301-second";
    second.executionAuthorization.authorizationDigestSha256 = computeMetaExecutionAuthorizationDigest(second.executionAuthorization);
    const transport = new OfflineCampaignTransport(second);
    await assert.rejects(
      () => new GenericMetaWriteExecutionCore(transport, fixture.journal, () => NOW).execute(second),
      (error) => error instanceof MetaExecutionJournalError && error.code === "IDEMPOTENCY_ALREADY_CLAIMED",
    );
    assert.equal(transport.commands.length, 0);
  } finally { await fixture.close(); }
});

test("Campaign required FAIL-CLOSED: an automatic retry attempt cannot issue a second POST", async () => {
  const fixture = await journalFixture();
  try {
    const request = validRequest(302);
    const transport = new OfflineCampaignTransport(request);
    transport.createError = new MetaWriteTransportError({ code: "META_CAMPAIGN_NETWORK_AMBIGUOUS", outcome: "UNCERTAIN" });
    const core = new GenericMetaWriteExecutionCore(transport, fixture.journal, () => NOW);
    const receipt = await core.execute(request);
    assert.equal(receipt.executionState, "UNCERTAIN");
    await assert.rejects(() => core.execute(request), (error) => error instanceof MetaExecutionJournalError && error.code === "IDEMPOTENCY_ALREADY_CLAIMED");
    assert.equal(transport.commands.length, 1);
  } finally { await fixture.close(); }
});

test("Campaign required FAIL-CLOSED: internal Campaign ID cannot be accepted as metaCampaignId", async () => {
  const fixture = await journalFixture();
  try {
    const request = validRequest(303);
    const transport = new OfflineCampaignTransport(request);
    transport.createBody = { id: request.campaignBinding?.internalCampaignId ?? "" };
    const receipt = await new GenericMetaWriteExecutionCore(transport, fixture.journal, () => NOW).execute(request);
    assert.equal(receipt.executionState, "UNCERTAIN");
    assert.equal(receipt.metaObjectId, null);
    assert.equal(transport.commands.length, 1);
  } finally { await fixture.close(); }
});

test("Campaign layered GET verifier accepts exact semantics and fails closed on unknown or changed representation", () => {
  const request = validRequest(400);
  const exact = observed(request);
  assert.equal(verifyMetaExecutionReadBack(request, META_CAMPAIGN_ID, exact), true);
  const changedName = structuredClone(exact); changedName.name = "Provider changed the Campaign";
  const changedBudgetMode = structuredClone(exact); changedBudgetMode.is_adset_budget_sharing_enabled = true;
  const unknown = structuredClone(exact); unknown.unknown_semantic_field = "not-allowlisted";
  assert.equal(verifyMetaExecutionReadBack(request, META_CAMPAIGN_ID, changedName), false);
  assert.equal(verifyMetaExecutionReadBack(request, META_CAMPAIGN_ID, changedBudgetMode), false);
  assert.equal(verifyMetaExecutionReadBack(request, META_CAMPAIGN_ID, unknown), false);
});

test("live Campaign transport wiring uses scoped secret retrieval, exact endpoint, one POST and independent GET", async () => {
  const materialized = materializeCampaignCreate(approvedConfiguration(500));
  const connection = readyConnection(materialized);
  const request = buildCampaignExecutionRequest(materialized, connection, authorization(materialized, 500), NOW);
  const reference = connection.credentialReference!;
  const secrets = new ScopedEnvironmentMetaSecretStore(new Map([[reference, {
    workspaceId: "workspace-500", connectionId: connection.connectionId, environmentName: "ISOLATED_META_TOKEN",
  }]]), { ISOLATED_META_TOKEN: "SYNTHETIC_SAFE_TOKEN_FOR_ZERO_NETWORK_TEST" });
  const calls: Array<{ url: URL; method: string; body: string | null; authorization: string | null }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    calls.push({
      url,
      method: String(init?.method),
      body: init?.body instanceof URLSearchParams ? init.body.toString() : null,
      authorization: new Headers(init?.headers).get("authorization"),
    });
    if (calls.length === 1) return new Response(JSON.stringify({ id: META_CAMPAIGN_ID }), { status: 200, headers: { "x-fb-request-id": "create-request-500" } });
    return new Response(JSON.stringify(observed(request)), { status: 200, headers: { "x-fb-request-id": "read-request-500" } });
  };
  const fixture = await journalFixture();
  try {
    const executor = createLiveCampaignExecutor({
      transport: {
        workspaceId: "workspace-500", connectionId: connection.connectionId, credentialReference: reference,
        graphVersion: connection.graphVersion, adAccountId: connection.adAccountId,
      },
      secrets,
      journal: fixture.journal,
      fetchImpl: fakeFetch,
      now: () => NOW,
    });
    const receipt = await executor.execute(request);
    assert.equal(receipt.executionState, "VERIFIED");
    assert.equal(receipt.metaObjectId, META_CAMPAIGN_ID);
    assert.equal(receipt.internalCampaignId, request.campaignBinding?.internalCampaignId);
    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.method, "POST");
    assert.equal(calls[0]?.url.href, `https://graph.facebook.com/v26.0/act_${ACCOUNT_ID}/campaigns`);
    assert.match(calls[0]?.body ?? "", /is_adset_budget_sharing_enabled=false/);
    assert.doesNotMatch(calls[0]?.body ?? "", /daily_budget|lifetime_budget|buying_type/);
    assert.equal(calls[1]?.method, "GET");
    assert.equal(calls[1]?.url.pathname, `/v26.0/${META_CAMPAIGN_ID}`);
    assert.match(calls[1]?.url.searchParams.get("fields") ?? "", /is_adset_budget_sharing_enabled/);
    assert.ok(calls.every((call) => !call.url.href.includes("SYNTHETIC_SAFE_TOKEN") && !String(call.body).includes("SYNTHETIC_SAFE_TOKEN")));
  } finally { await fixture.close(); }
});

test("definitive Meta rejection persists only sanitized Campaign error evidence", async () => {
  const materialized = materializeCampaignCreate(approvedConfiguration(501));
  const connection = readyConnection(materialized);
  const request = buildCampaignExecutionRequest(materialized, connection, authorization(materialized, 501), NOW);
  const reference = connection.credentialReference!;
  const secrets = new ScopedEnvironmentMetaSecretStore(new Map([[reference, {
    workspaceId: "workspace-501", connectionId: connection.connectionId, environmentName: "ISOLATED_META_TOKEN",
  }]]), { ISOLATED_META_TOKEN: "SYNTHETIC_SAFE_TOKEN_FOR_ZERO_NETWORK_TEST" });
  const fakeFetch: typeof fetch = async () => new Response(JSON.stringify({ error: {
    message: "Invalid parameter", type: "OAuthException", code: 100, error_subcode: 4834011, fbtrace_id: "safe-trace-501",
  } }), { status: 400, headers: { "x-fb-request-id": "rejected-request-501" } });
  const fixture = await journalFixture();
  try {
    const executor = createLiveCampaignExecutor({
      transport: { workspaceId: "workspace-501", connectionId: connection.connectionId, credentialReference: reference, graphVersion: connection.graphVersion, adAccountId: connection.adAccountId },
      secrets, journal: fixture.journal, fetchImpl: fakeFetch, now: () => NOW,
    });
    const receipt = await executor.execute(request);
    assert.equal(receipt.executionState, "FAILED");
    assert.equal(receipt.platformError?.httpStatus, 400);
    assert.equal(receipt.platformError?.code, 100);
    assert.equal(receipt.platformError?.errorSubcode, 4834011);
    assert.ok(!JSON.stringify(receipt).includes("SYNTHETIC_SAFE_TOKEN"));
  } finally { await fixture.close(); }
});
