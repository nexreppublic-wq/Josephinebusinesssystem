import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { ScopedEnvironmentMetaSecretStore } from "../../integrations/meta-ads/credentials.js";
import {
  AdSetExecutionLayerError,
  FileMetaExecutionJournal,
  GenericMetaWriteExecutionCore,
  MetaExecutionContractError,
  MetaExecutionJournalError,
  MetaWriteTransportError,
  assertMetaExecutionRequest,
  buildAdSetExecutionRequest,
  computeMetaExecutionAuthorizationDigest,
  computeMetaExecutionConfigurationDigest,
  createLiveAdSetExecutor,
  materializeCurrencyMinorUnits,
  materializeAdSetCreate,
  verifyMetaExecutionReadBack,
  type AdSetConfigurationDraft,
  type AdSetFieldAuthority,
  type AdSetHumanDecision,
  type JsonObject,
  type JsonValue,
  type MaterializedAdSetCreate,
  type MetaExecutionAuthorization,
  type MetaExecutionRequest,
  type MetaTransportCommand,
  type MetaTransportResponse,
  type MetaWriteConnectionBinding,
  type MetaWriteTransport,
} from "../../integrations/meta-ads/write-execution/index.js";

const NOW = new Date("2026-10-04T04:00:00.000Z");
const ACCOUNT_ID = "9876543210123456";
const REAL_CAMPAIGN_ID = "52566612927609";
const META_ADSET_ID = "23860000000000002";

const authority = (label: string): AdSetFieldAuthority => ({
  classification: "HUMAN_APPROVED",
  authority: `human-adset-${label}`,
  approvedBy: "human-owner",
  approvedAt: "2026-10-04T03:30:00.000Z",
  sourceEvidence: `04_EVIDENCE/human-adset-${label}.json`,
});

const approved = <T extends JsonValue>(value: T, label: string): AdSetHumanDecision<T> => ({
  state: "APPROVED", value, authority: authority(label),
});
const omitted = <T extends JsonValue>(label: string): AdSetHumanDecision<T> => ({
  state: "APPROVED_OMISSION", value: null, authority: authority(label),
});
const missing = <T extends JsonValue>(field: string): AdSetHumanDecision<T> => ({
  state: "MISSING_HUMAN_INPUT", value: null, field,
});

function draft(sequence = 1): AdSetConfigurationDraft {
  return {
    schemaVersion: "1.0.0",
    internalAdSetId: `internal-adset-${sequence}`,
    realCampaignId: REAL_CAMPAIGN_ID,
    taskId: `ads-task-${sequence}`,
    adsOutput: { id: `ads-output-${sequence}`, version: "1.0.0" },
    activeBrain: { versionId: `active-brain-${sequence}`, digestSha256: "b".repeat(64) },
    adsPlanApprovalId: `ads-plan-approval-${sequence}`,
    adAccountId: ACCOUNT_ID,
    adSetName: `Malaysia 18-65 Facebook Traffic ${sequence}`,
    optimizationGoal: "LINK_CLICKS",
    billingEvent: "IMPRESSIONS",
    bidStrategy: "LOWEST_COST_WITHOUT_CAP",
    bidAmount: omitted("bid-amount"),
    destinationType: "WEBSITE",
    baseTargeting: { countries: ["MY"], ageMin: 18, ageMax: 65, publisherPlatforms: ["facebook"] },
    budgetBoundary: { currency: "MYR", maximumDailyMinorUnits: 5000, maximumLifetimeMinorUnits: 30000, spendAuthorized: false },
    decisions: {
      budgetType: approved("DAILY", "budget-type"),
      budgetMinorUnits: approved(3000, "budget-amount"),
      startTime: approved("2026-10-05T10:00:00+08:00", "schedule-start"),
      endTime: approved("2026-10-07T10:00:00+08:00", "schedule-end"),
      targetingAutomation: approved("DISABLED", "targeting-automation"),
      attributionSpec: omitted("attribution"),
      facebookPositions: approved(["feed", "video_feeds"], "facebook-positions"),
      devicePlatforms: approved(["mobile", "desktop"], "device-platforms"),
      promotedObject: omitted("promoted-object"),
    },
    status: "PAUSED",
    provenance: {
      classification: "HUMAN_APPROVED",
      authority: `human-adset-final-${sequence}`,
      approvedBy: "human-owner",
      approvedAt: "2026-10-04T03:30:00.000Z",
      sourceEvidence: "04_EVIDENCE/human-adset-final-approval.json",
    },
    connection: { connectionId: "student-meta-account-synthetic", adAccountId: ACCOUNT_ID, graphVersion: "v26.0" },
    planApproval: {
      approvalType: "ADS_PLAN_APPROVAL",
      approvalId: `ads-plan-approval-${sequence}`,
      adsOutputId: `ads-output-${sequence}`,
      adsOutputVersion: "1.0.0",
      approvedBy: "human-owner",
      approvedAt: "2026-10-04T03:00:00.000Z",
      status: "APPROVED",
    },
    campaignContext: {
      cta: "LEARN_MORE",
      destination: "https://student.example.com/workshop",
      trackingLimitation: "Ad Set CREATE only; PAUSED; no Ad, Publish, Activate or Spend.",
    },
  };
}

function incompleteDraft(): AdSetConfigurationDraft {
  const value = draft(10);
  value.decisions.budgetType = missing("budgetType");
  value.decisions.budgetMinorUnits = missing("budgetMinorUnits");
  value.decisions.startTime = missing("startTime");
  value.decisions.endTime = missing("endTime");
  value.decisions.targetingAutomation = missing("targetingAutomation");
  value.decisions.attributionSpec = missing("attributionSpec");
  value.decisions.facebookPositions = missing("facebookPositions");
  value.decisions.devicePlatforms = missing("devicePlatforms");
  value.decisions.promotedObject = missing("promotedObject");
  return value;
}

function materialized(sequence = 1): MaterializedAdSetCreate {
  const result = materializeAdSetCreate(draft(sequence), NOW);
  assert.equal(result.state, "READY");
  return result as MaterializedAdSetCreate;
}

function readyConnection(value: MaterializedAdSetCreate): MetaWriteConnectionBinding {
  return {
    ...structuredClone(value.configuration.connection),
    status: "CONNECTED",
    scopes: ["ads_read", "ads_management"],
    readCapability: true,
    writeCapability: true,
    credentialReference: "adset-secret-reference-01",
    writePermissionVerifiedAt: "2026-10-04T03:45:00.000Z",
  };
}

function authorization(value: MaterializedAdSetCreate, sequence = 1): MetaExecutionAuthorization {
  const input = {
    approvalType: "META_EXECUTION_AUTHORIZATION" as const,
    authorizationId: `adset-create-authorization-${sequence}`,
    purpose: "CREATE_NON_DELIVERING" as const,
    taskId: value.binding.taskId,
    adsOutputId: value.binding.adsOutput.id,
    adsOutputVersion: value.binding.adsOutput.version,
    brainVersionId: value.binding.activeBrain.versionId,
    brainDigestSha256: value.binding.activeBrain.digestSha256,
    connectionId: value.configuration.connection.connectionId,
    adAccountId: value.binding.adAccountId,
    action: "ADSET_CREATE" as const,
    configurationDigestSha256: value.configurationDigestSha256,
    parentObjectIds: { campaignId: value.binding.realCampaignId, adSetId: null, creativeId: null },
    idempotencyKey: `adset-create-idempotency-${sequence}`,
    authorizedBy: "human-owner",
    authorizedAt: "2026-10-04T03:50:00.000Z",
    notBefore: "2026-10-04T03:55:00.000Z",
    expiresAt: "2026-10-04T04:05:00.000Z",
    singleUse: true as const,
    automaticRetryAllowed: false as const,
  };
  return { ...input, authorizationDigestSha256: computeMetaExecutionAuthorizationDigest(input) };
}

function validRequest(sequence = 1): MetaExecutionRequest {
  const value = materialized(sequence);
  return buildAdSetExecutionRequest(value, readyConnection(value), authorization(value, sequence), NOW);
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
  request.executionAuthorization.parentObjectIds = structuredClone(request.parentObjectIds);
  request.executionAuthorization.authorizationDigestSha256 = computeMetaExecutionAuthorizationDigest(request.executionAuthorization);
  return request;
}

function observed(request: MetaExecutionRequest, id = META_ADSET_ID): JsonObject {
  const expected = structuredClone(request.readBack.expected);
  if (typeof expected.daily_budget === "number") expected.daily_budget = String(expected.daily_budget);
  if (typeof expected.lifetime_budget === "number") expected.lifetime_budget = String(expected.lifetime_budget);
  return { ...expected, id, account_id: request.connection.adAccountId, campaign_id: request.parentObjectIds.campaignId, effective_status: "ADSET_PAUSED" };
}

class OfflineAdSetTransport implements MetaWriteTransport {
  readonly commands: MetaTransportCommand[] = [];
  createBody: JsonObject = { id: META_ADSET_ID };
  readBody: JsonObject;
  createError: Error | null = null;
  constructor(private readonly request: MetaExecutionRequest) { this.readBody = observed(request); }
  async create(command: MetaTransportCommand): Promise<MetaTransportResponse> {
    this.commands.push(structuredClone(command));
    if (this.createError) throw this.createError;
    return { httpStatus: 200, body: structuredClone(this.createBody), requestId: "offline-adset-create", traceId: null };
  }
  async readBack(command: MetaTransportCommand): Promise<MetaTransportResponse> {
    this.commands.push(structuredClone(command));
    return { httpStatus: 200, body: structuredClone(this.readBody), requestId: "offline-adset-get", traceId: null };
  }
}

async function journalFixture(): Promise<{ journal: FileMetaExecutionJournal; close(): Promise<void> }> {
  const root = await mkdtemp(path.join(tmpdir(), "meta-adset-execution-"));
  return { journal: new FileMetaExecutionJournal(root), close: () => rm(root, { recursive: true, force: true }) };
}

test("Ad Set incomplete Human decisions remain explicit and cannot produce an executable payload", () => {
  const result = materializeAdSetCreate(incompleteDraft(), NOW);
  assert.equal(result.state, "NOT_READY");
  if (result.state !== "NOT_READY") return;
  assert.equal(result.reason, "MISSING_HUMAN_INPUT");
  assert.equal(result.executable, false);
  assert.equal(result.payload, null);
  assert.deepEqual(result.missingFields, [
    "attributionSpec", "budgetMinorUnits", "budgetType", "devicePlatforms", "endTime",
    "facebookPositions", "promotedObject", "startTime", "targetingAutomation",
  ]);
});

test("Ad Set materializer produces only the exact fully approved PAUSED payload", () => {
  const value = materialized(20);
  assert.deepEqual(value.payload, {
    name: "Malaysia 18-65 Facebook Traffic 20",
    campaign_id: REAL_CAMPAIGN_ID,
    daily_budget: 3000,
    start_time: "2026-10-05T10:00:00+08:00",
    end_time: "2026-10-07T10:00:00+08:00",
    targeting: {
      geo_locations: { countries: ["MY"] }, age_min: 18, age_max: 65,
      publisher_platforms: ["facebook"], facebook_positions: ["feed", "video_feeds"],
      device_platforms: ["mobile", "desktop"], targeting_automation: { advantage_audience: 0 },
    },
    optimization_goal: "LINK_CLICKS",
    billing_event: "IMPRESSIONS",
    bid_strategy: "LOWEST_COST_WITHOUT_CAP",
    destination_type: "WEBSITE",
    status: "PAUSED",
  });
});

test("Human-approved MYR 10.00 deterministically materializes to 1000 minor units and the exact Batch 02 payload", () => {
  const value = draft(23);
  value.internalAdSetId = "internal-adset-e50f3200-20261004-certification";
  value.taskId = "e50f3200-feaa-49d4-89c2-70008a51e25d";
  value.adsOutput = { id: "337f4aee-8e67-439e-8aa3-13c100a2489f", version: "1.0.0" };
  value.activeBrain = { versionId: "7a5a4154-5870-4168-9f3e-66cff2c00a15",
    digestSha256: "d550a215c943a06899f5e0612c62fae18b3be3104fb91063bde64b11f7185def" };
  value.adsPlanApprovalId = "370a84a7-8b66-4cea-a5c5-4f1d476d7a55";
  value.planApproval = { approvalType: "ADS_PLAN_APPROVAL", approvalId: value.adsPlanApprovalId,
    adsOutputId: value.adsOutput.id, adsOutputVersion: value.adsOutput.version,
    approvedBy: "human-owner", approvedAt: "2026-10-03T03:27:42.831Z", status: "APPROVED" };
  value.adSetName = "Malaysia 18-65 Facebook Traffic Certification";
  value.decisions.budgetType = approved("DAILY", "batch-02-budget-type");
  value.decisions.budgetMinorUnits = approved(materializeCurrencyMinorUnits("MYR", "10.00"), "batch-02-budget");
  value.decisions.startTime = approved("2026-10-04T18:00:00+08:00", "batch-02-start");
  value.decisions.endTime = approved("2026-10-06T18:00:00+08:00", "batch-02-end");
  value.decisions.targetingAutomation = approved("DISABLED", "batch-02-advantage-audience");
  value.decisions.attributionSpec = omitted("batch-02-attribution");
  value.decisions.facebookPositions = approved(["feed"], "batch-02-facebook-placement");
  value.decisions.devicePlatforms = approved(["mobile"], "batch-02-device-placement");
  value.decisions.promotedObject = omitted("batch-02-promoted-object");
  const result = materializeAdSetCreate(value, NOW);
  assert.equal(result.state, "READY");
  if (result.state !== "READY") return;
  assert.deepEqual(result.payload, {
    name: "Malaysia 18-65 Facebook Traffic Certification",
    campaign_id: REAL_CAMPAIGN_ID,
    daily_budget: 1000,
    start_time: "2026-10-04T18:00:00+08:00",
    end_time: "2026-10-06T18:00:00+08:00",
    targeting: {
      geo_locations: { countries: ["MY"] }, age_min: 18, age_max: 65,
      publisher_platforms: ["facebook"], facebook_positions: ["feed"], device_platforms: ["mobile"],
      targeting_automation: { advantage_audience: 0 },
    },
    optimization_goal: "LINK_CLICKS",
    billing_event: "IMPRESSIONS",
    bid_strategy: "LOWEST_COST_WITHOUT_CAP",
    destination_type: "WEBSITE",
    status: "PAUSED",
  });
  assert.equal("attribution_spec" in result.payload, false);
  assert.equal("promoted_object" in result.payload, false);
  assert.equal("bid_amount" in result.payload, false);
});

test("currency minor-unit materialization rejects imprecise, inferred, or unsupported inputs", () => {
  assert.equal(materializeCurrencyMinorUnits("MYR", "10.00"), 1000);
  assert.throws(() => materializeCurrencyMinorUnits("MYR", "10"),
    (error) => error instanceof AdSetExecutionLayerError && error.code === "ADSET_CURRENCY_MINOR_UNIT_INPUT_INVALID");
  assert.throws(() => materializeCurrencyMinorUnits("USD", "10.00"),
    (error) => error instanceof AdSetExecutionLayerError && error.code === "ADSET_CURRENCY_MINOR_UNIT_INPUT_INVALID");
});

test("expired approved schedule returns NOT_READY rather than silently replacing timestamps", () => {
  const value = draft(21);
  value.decisions.startTime = approved("2026-10-03T10:00:00+08:00", "expired-start");
  value.decisions.endTime = approved("2026-10-04T10:00:00+08:00", "expired-end");
  const result = materializeAdSetCreate(value, NOW);
  assert.equal(result.state, "NOT_READY");
  if (result.state === "NOT_READY") assert.deepEqual(result.missingFields, ["endTime", "startTime"]);
});

test("budget above approved boundary fails closed", () => {
  const value = draft(22);
  value.decisions.budgetMinorUnits = approved(5001, "over-budget");
  assert.throws(() => materializeAdSetCreate(value, NOW), (error) => error instanceof AdSetExecutionLayerError && error.code === "ADSET_BUDGET_BOUNDARY_EXCEEDED");
});

const requestFailures: Array<{ name: string; mutate(request: MetaExecutionRequest): void; code: string }> = [
  { name: "ACTIVE status", mutate: (r) => { r.payload.status = "ACTIVE"; }, code: "NON_DELIVERING_STATE_REQUIRED" },
  { name: "wrong real Campaign", mutate: (r) => { r.payload.campaign_id = "999999999999999"; }, code: "PARENT_BINDING_INVALID" },
  { name: "wrong optimization", mutate: (r) => { r.payload.optimization_goal = "REACH"; }, code: "ADSET_CONFIGURATION_BINDING_MISMATCH" },
  { name: "wrong billing event", mutate: (r) => { r.payload.billing_event = "CLICKS"; }, code: "ADSET_CONFIGURATION_BINDING_MISMATCH" },
  { name: "unauthorized targeting expansion", mutate: (r) => { (r.payload.targeting as JsonObject).targeting_automation = { advantage_audience: 1 }; }, code: "ADSET_CONFIGURATION_BINDING_MISMATCH" },
  { name: "unauthorized placement", mutate: (r) => { (r.payload.targeting as JsonObject).publisher_platforms = ["facebook", "instagram"]; }, code: "ADSET_CONFIGURATION_BINDING_MISMATCH" },
  { name: "unknown delivery drift", mutate: (r) => { r.payload.unknown_delivery_setting = true; }, code: "ADSET_PAYLOAD_FIELD_NOT_APPROVED" },
  { name: "internal Campaign ID as provider Campaign", mutate: (r) => { r.parentObjectIds.campaignId = "internal-campaign-1"; }, code: "PARENT_BINDING_INVALID" },
];

for (const [index, scenario] of requestFailures.entries()) {
  test(`Ad Set FAIL-CLOSED: ${scenario.name}`, () => {
    const request = validRequest(100 + index);
    scenario.mutate(request);
    rebind(request);
    assert.throws(() => assertMetaExecutionRequest(request, NOW), (error) => error instanceof MetaExecutionContractError && error.code === scenario.code);
  });
}

test("Ad Set layered read-back accepts reviewed scalar normalization and rejects semantic drift", () => {
  const request = validRequest(200);
  const exact = observed(request);
  assert.equal(verifyMetaExecutionReadBack(request, META_ADSET_ID, exact), true);
  const wrongCampaign = structuredClone(exact); wrongCampaign.campaign_id = "999999999999999";
  const wrongTargeting = structuredClone(exact); (wrongTargeting.targeting as JsonObject).age_max = 64;
  const wrongPlacement = structuredClone(exact); (wrongPlacement.targeting as JsonObject).facebook_positions = ["right_hand_column"];
  const unknown = structuredClone(exact); unknown.provider_new_delivery_field = "UNKNOWN";
  assert.equal(verifyMetaExecutionReadBack(request, META_ADSET_ID, wrongCampaign), false);
  assert.equal(verifyMetaExecutionReadBack(request, META_ADSET_ID, wrongTargeting), false);
  assert.equal(verifyMetaExecutionReadBack(request, META_ADSET_ID, wrongPlacement), false);
  assert.equal(verifyMetaExecutionReadBack(request, META_ADSET_ID, unknown), false);
});

test("Ad Set successful execution persists real metaAdSetId and internal binding separately", async () => {
  const fixture = await journalFixture();
  try {
    const request = validRequest(300);
    const receipt = await new GenericMetaWriteExecutionCore(new OfflineAdSetTransport(request), fixture.journal, () => NOW).execute(request);
    assert.equal(receipt.executionState, "VERIFIED");
    assert.equal(receipt.metaObjectId, META_ADSET_ID);
    assert.equal(receipt.internalAdSetId, "internal-adset-300");
    assert.notEqual(receipt.metaObjectId, receipt.internalAdSetId);
  } finally { await fixture.close(); }
});

test("reused authorization is rejected before a second POST", async () => {
  const fixture = await journalFixture();
  try {
    const first = validRequest(301);
    await new GenericMetaWriteExecutionCore(new OfflineAdSetTransport(first), fixture.journal, () => NOW).execute(first);
    const second = structuredClone(first);
    second.executionAuthorization.idempotencyKey = "adset-create-idempotency-301-second";
    second.executionAuthorization.authorizationDigestSha256 = computeMetaExecutionAuthorizationDigest(second.executionAuthorization);
    const transport = new OfflineAdSetTransport(second);
    await assert.rejects(() => new GenericMetaWriteExecutionCore(transport, fixture.journal, () => NOW).execute(second),
      (error) => error instanceof MetaExecutionJournalError && error.code === "AUTHORIZATION_ALREADY_CLAIMED");
    assert.equal(transport.commands.length, 0);
  } finally { await fixture.close(); }
});

test("reused idempotency is rejected before a second POST", async () => {
  const fixture = await journalFixture();
  try {
    const first = validRequest(302);
    await new GenericMetaWriteExecutionCore(new OfflineAdSetTransport(first), fixture.journal, () => NOW).execute(first);
    const second = structuredClone(first);
    second.executionAuthorization.authorizationId = "adset-create-authorization-302-second";
    second.executionAuthorization.authorizationDigestSha256 = computeMetaExecutionAuthorizationDigest(second.executionAuthorization);
    const transport = new OfflineAdSetTransport(second);
    await assert.rejects(() => new GenericMetaWriteExecutionCore(transport, fixture.journal, () => NOW).execute(second),
      (error) => error instanceof MetaExecutionJournalError && error.code === "IDEMPOTENCY_ALREADY_CLAIMED");
    assert.equal(transport.commands.length, 0);
  } finally { await fixture.close(); }
});

test("ambiguous write result is UNKNOWN and cannot be automatically retried", async () => {
  const fixture = await journalFixture();
  try {
    const request = validRequest(303);
    const transport = new OfflineAdSetTransport(request);
    transport.createError = new MetaWriteTransportError({ code: "META_ADSET_NETWORK_AMBIGUOUS", outcome: "UNCERTAIN" });
    const core = new GenericMetaWriteExecutionCore(transport, fixture.journal, () => NOW);
    const receipt = await core.execute(request);
    assert.equal(receipt.executionState, "UNCERTAIN");
    assert.equal(receipt.requestOutcome, "UNKNOWN");
    await assert.rejects(() => core.execute(request), (error) => error instanceof MetaExecutionJournalError && error.code === "IDEMPOTENCY_ALREADY_CLAIMED");
    assert.equal(transport.commands.length, 1);
  } finally { await fixture.close(); }
});

test("internal Ad Set ID cannot be accepted as Meta Ad Set ID", async () => {
  const fixture = await journalFixture();
  try {
    const request = validRequest(304);
    const transport = new OfflineAdSetTransport(request);
    transport.createBody = { id: request.adSetBinding?.internalAdSetId ?? "" };
    const receipt = await new GenericMetaWriteExecutionCore(transport, fixture.journal, () => NOW).execute(request);
    assert.equal(receipt.executionState, "UNCERTAIN");
    assert.equal(receipt.metaObjectId, null);
    assert.equal(transport.commands.length, 1);
  } finally { await fixture.close(); }
});

test("live Ad Set transport is safely wired to the exact endpoint with one POST and independent GET", async () => {
  const value = materialized(400);
  const connection = readyConnection(value);
  const request = buildAdSetExecutionRequest(value, connection, authorization(value, 400), NOW);
  const reference = connection.credentialReference!;
  const secrets = new ScopedEnvironmentMetaSecretStore(new Map([[reference, {
    workspaceId: "workspace-400", connectionId: connection.connectionId, environmentName: "ISOLATED_META_TOKEN",
  }]]), { ISOLATED_META_TOKEN: "SYNTHETIC_SAFE_TOKEN_FOR_ZERO_NETWORK_TEST" });
  const calls: Array<{ url: URL; method: string; body: string | null }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, method: String(init?.method), body: init?.body instanceof URLSearchParams ? init.body.toString() : null });
    if (calls.length === 1) return new Response(JSON.stringify({ id: META_ADSET_ID }), { status: 200 });
    return new Response(JSON.stringify(observed(request)), { status: 200 });
  };
  const fixture = await journalFixture();
  try {
    const executor = createLiveAdSetExecutor({
      transport: {
        workspaceId: "workspace-400", connectionId: connection.connectionId, credentialReference: reference,
        graphVersion: "v26.0", adAccountId: ACCOUNT_ID, executionPrincipalId: "122099934261439586",
      },
      secrets, journal: fixture.journal, fetchImpl: fakeFetch, now: () => NOW,
    });
    const receipt = await executor.execute(request);
    assert.equal(receipt.executionState, "VERIFIED");
    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.method, "POST");
    assert.equal(calls[0]?.url.href, `https://graph.facebook.com/v26.0/act_${ACCOUNT_ID}/adsets`);
    assert.match(calls[0]?.body ?? "", /campaign_id=52566612927609/);
    assert.match(calls[0]?.body ?? "", /status=PAUSED/);
    assert.equal(calls[1]?.method, "GET");
    assert.equal(calls[1]?.url.pathname, `/v26.0/${META_ADSET_ID}`);
  } finally { await fixture.close(); }
});
