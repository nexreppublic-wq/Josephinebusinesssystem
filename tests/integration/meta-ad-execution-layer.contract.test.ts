import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { ScopedEnvironmentMetaSecretStore } from "../../integrations/meta-ads/credentials.js";
import {
  AdExecutionLayerError,
  FileMetaExecutionJournal,
  GenericMetaWriteExecutionCore,
  MetaExecutionContractError,
  MetaExecutionJournalError,
  MetaWriteTransportError,
  assertAdCreatePayload,
  assertMetaExecutionRequest,
  buildAdExecutionRequest,
  computeMetaExecutionAuthorizationDigest,
  createLiveAdExecutor,
  materializeAdCreate,
  serializeAdCreatePayload,
  type HumanApprovedAdConfiguration,
  type JsonObject,
  type MaterializedAdCreate,
  type MetaExecutionAuthorization,
  type MetaExecutionRequest,
  type MetaTransportCommand,
  type MetaTransportResponse,
  type MetaWriteConnectionBinding,
  type MetaWriteTransport,
} from "../../integrations/meta-ads/write-execution/index.js";

const NOW = new Date("2026-10-04T12:00:00.000Z");
const ACCOUNT_ID = "9876543210123456";
const CAMPAIGN_ID = "52566612927609";
const ADSET_ID = "52566689252209";
const CREATIVE_ID = ["146046", "8562670848"].join("");
const AD_ID = "52566700000001";

function configuration(sequence = 1): HumanApprovedAdConfiguration {
  return {
    schemaVersion: "1.0.0",
    internalAdId: `internal-ad-${sequence}`,
    taskId: `ads-task-${sequence}`,
    adsOutput: { id: `ads-output-${sequence}`, version: "1.0.0" },
    activeBrain: { versionId: `active-brain-${sequence}`, digestSha256: "b".repeat(64) },
    adsPlanApprovalId: `ads-plan-approval-${sequence}`,
    adAccountId: ACCOUNT_ID,
    realCampaignId: CAMPAIGN_ID,
    realAdSetId: ADSET_ID,
    realCreativeId: CREATIVE_ID,
    adName: `Certification Ad ${sequence}`,
    status: "PAUSED",
    provenance: {
      classification: "HUMAN_APPROVED",
      authority: `human-ad-final-${sequence}`,
      approvedBy: "human-owner",
      approvedAt: "2026-10-04T11:30:00.000Z",
      sourceEvidence: "04_EVIDENCE/human-ad-final-approval.json",
    },
    connection: { connectionId: "student-meta-account-synthetic", adAccountId: ACCOUNT_ID, graphVersion: "v26.0" },
    planApproval: {
      approvalType: "ADS_PLAN_APPROVAL",
      approvalId: `ads-plan-approval-${sequence}`,
      adsOutputId: `ads-output-${sequence}`,
      adsOutputVersion: "1.0.0",
      approvedBy: "human-owner",
      approvedAt: "2026-10-04T11:00:00.000Z",
      status: "APPROVED",
    },
    adContext: {
      cta: "LEARN_MORE",
      destination: "https://student.example.com/workshop",
      schedule: { startAt: "2026-10-04T13:00:00.000Z", endAt: "2026-10-06T13:00:00.000Z" },
      trackingLimitation: "Ad CREATE only; PAUSED; no Publish, Activate or Spend.",
    },
  };
}

function materialized(sequence = 1): MaterializedAdCreate {
  return materializeAdCreate(configuration(sequence));
}

function connection(value: MaterializedAdCreate): MetaWriteConnectionBinding {
  return {
    ...structuredClone(value.configuration.connection),
    status: "CONNECTED",
    scopes: ["ads_read", "ads_management"],
    readCapability: true,
    writeCapability: true,
    credentialReference: "ad-secret-reference-01",
    writePermissionVerifiedAt: "2026-10-04T11:45:00.000Z",
  };
}

function authorization(value: MaterializedAdCreate, sequence = 1): MetaExecutionAuthorization {
  const input = {
    approvalType: "META_EXECUTION_AUTHORIZATION" as const,
    authorizationId: `ad-create-authorization-${sequence}`,
    purpose: "CREATE_NON_DELIVERING" as const,
    taskId: value.configuration.taskId,
    adsOutputId: value.configuration.adsOutput.id,
    adsOutputVersion: value.configuration.adsOutput.version,
    brainVersionId: value.configuration.activeBrain.versionId,
    brainDigestSha256: value.configuration.activeBrain.digestSha256,
    connectionId: value.configuration.connection.connectionId,
    adAccountId: value.configuration.adAccountId,
    action: "AD_CREATE" as const,
    configurationDigestSha256: value.configurationDigestSha256,
    parentObjectIds: structuredClone(value.configurationInput.parentObjectIds),
    idempotencyKey: `ad-create-idempotency-${sequence}`,
    authorizedBy: "human-owner",
    authorizedAt: "2026-10-04T11:59:00.000Z",
    notBefore: "2026-10-04T12:00:00.000Z",
    expiresAt: "2026-10-04T12:10:00.000Z",
    singleUse: true as const,
    automaticRetryAllowed: false as const,
  };
  return { ...input, authorizationDigestSha256: computeMetaExecutionAuthorizationDigest(input) };
}

function validRequest(sequence = 1): MetaExecutionRequest {
  const value = materialized(sequence);
  return buildAdExecutionRequest(value, connection(value), authorization(value, sequence), NOW);
}

function observed(request: MetaExecutionRequest): JsonObject {
  return {
    id: AD_ID,
    account_id: ACCOUNT_ID,
    campaign_id: CAMPAIGN_ID,
    adset_id: ADSET_ID,
    creative: { id: CREATIVE_ID },
    name: request.payload.name!,
    status: "PAUSED",
    effective_status: "ADSET_PAUSED",
  };
}

class OfflineAdTransport implements MetaWriteTransport {
  readonly commands: MetaTransportCommand[] = [];
  createError: Error | null = null;
  readBody: JsonObject;
  constructor(private readonly request: MetaExecutionRequest) { this.readBody = observed(request); }
  async create(command: MetaTransportCommand): Promise<MetaTransportResponse> {
    this.commands.push(structuredClone(command));
    if (this.createError) throw this.createError;
    return { httpStatus: 200, body: { id: AD_ID }, requestId: "request-create", traceId: null };
  }
  async readBack(command: MetaTransportCommand): Promise<MetaTransportResponse> {
    this.commands.push(structuredClone(command));
    return { httpStatus: 200, body: structuredClone(this.readBody), requestId: "request-get", traceId: null };
  }
}

async function journalFixture() {
  const root = await mkdtemp(path.join(tmpdir(), "meta-ad-layer-"));
  return { root, journal: new FileMetaExecutionJournal(root), close: () => rm(root, { recursive: true, force: true }) };
}

test("Ad materializer emits only the exact approved PAUSED payload", () => {
  const value = materialized(1);
  assert.deepEqual(value.payload, {
    name: "Certification Ad 1",
    adset_id: ADSET_ID,
    creative: { creative_id: CREATIVE_ID },
    status: "PAUSED",
  });
  assert.deepEqual(value.readBack, { fields: ["name", "creative", "status"], expected: { name: "Certification Ad 1", status: "PAUSED" } });
  assert.match(value.configurationDigestSha256, /^[a-f0-9]{64}$/);
});

test("Ad payload validator rejects unapproved tracking fields", () => {
  const payload = structuredClone(materialized(2).payload);
  payload.tracking_specs = [];
  assert.throws(() => assertAdCreatePayload(payload), (error) => error instanceof MetaExecutionContractError && error.code === "AD_PAYLOAD_FIELD_NOT_APPROVED");
});

test("Ad payload validator rejects ACTIVE status", () => {
  const payload = structuredClone(materialized(3).payload);
  payload.status = "ACTIVE";
  assert.throws(() => assertAdCreatePayload(payload), (error) => error instanceof MetaExecutionContractError && error.code === "NON_DELIVERING_STATE_REQUIRED");
});

test("Ad payload validator rejects malformed creative binding", () => {
  const payload = structuredClone(materialized(4).payload);
  payload.creative = { id: CREATIVE_ID };
  assert.throws(() => assertAdCreatePayload(payload), (error) => error instanceof MetaExecutionContractError && error.code === "AD_CREATIVE_BINDING_INVALID");
});

test("Ad materializer rejects non-Human-approved provenance", () => {
  const value = configuration(5);
  value.provenance.classification = "HUMAN_APPROVED";
  value.status = "ACTIVE" as "PAUSED";
  assert.throws(() => materializeAdCreate(value), (error) => error instanceof AdExecutionLayerError && error.code === "AD_HUMAN_APPROVAL_REQUIRED");
});

test("Ad builder rejects connection drift", () => {
  const value = materialized(6);
  const wrong = connection(value);
  wrong.adAccountId = "1111111111111111";
  assert.throws(() => buildAdExecutionRequest(value, wrong, authorization(value, 6), NOW),
    (error) => error instanceof AdExecutionLayerError && error.code === "AD_CONNECTION_BINDING_MISMATCH");
});

test("Ad request is exact-bound to Ad Set, Creative, authorization and PAUSED state", () => {
  const request = validRequest(7);
  assert.doesNotThrow(() => assertMetaExecutionRequest(request, NOW));
  assert.deepEqual(request.parentObjectIds, { campaignId: CAMPAIGN_ID, adSetId: ADSET_ID, creativeId: CREATIVE_ID });
  assert.equal(request.executionAuthorization.configurationDigestSha256, request.configurationDigestSha256);
  assert.equal(request.executionAuthorization.automaticRetryAllowed, false);
});

test("wrong Ad Set parent binding fails closed", () => {
  const request = validRequest(8);
  request.parentObjectIds.adSetId = "1111111111111111";
  assert.throws(() => assertMetaExecutionRequest(request, NOW),
    (error) => error instanceof MetaExecutionContractError && ["CONFIGURATION_DIGEST_MISMATCH", "PARENT_BINDING_INVALID"].includes(error.code));
});

test("serializer includes only name, adset_id, creative and PAUSED status", () => {
  const form = serializeAdCreatePayload(materialized(9).payload);
  assert.deepEqual([...form.keys()], ["name", "adset_id", "creative", "status"]);
  assert.equal(form.get("creative"), `{"creative_id":"${CREATIVE_ID}"}`);
  assert.equal(form.get("status"), "PAUSED");
});

test("Generic core performs one Ad POST plus independent GET and verifies the real ID", async () => {
  const request = validRequest(10);
  const transport = new OfflineAdTransport(request);
  const fixture = await journalFixture();
  try {
    const receipt = await new GenericMetaWriteExecutionCore(transport, fixture.journal, () => NOW).execute(request);
    assert.equal(receipt.executionState, "VERIFIED");
    assert.equal(receipt.metaObjectId, AD_ID);
    assert.equal(receipt.readBackResult, "VERIFIED");
    assert.equal(transport.commands.length, 2);
  } finally { await fixture.close(); }
});

test("unsafe provider status makes read-back UNVERIFIED", async () => {
  const request = validRequest(11);
  const transport = new OfflineAdTransport(request);
  transport.readBody.status = "ACTIVE";
  transport.readBody.effective_status = "ACTIVE";
  const fixture = await journalFixture();
  try {
    const receipt = await new GenericMetaWriteExecutionCore(transport, fixture.journal, () => NOW).execute(request);
    assert.equal(receipt.executionState, "UNVERIFIED");
    assert.equal(receipt.readBackResult, "MISMATCH");
  } finally { await fixture.close(); }
});

test("ambiguous Ad write consumes idempotency and never retries", async () => {
  const request = validRequest(12);
  const transport = new OfflineAdTransport(request);
  transport.createError = new MetaWriteTransportError({ code: "META_AD_NETWORK_AMBIGUOUS", outcome: "UNCERTAIN" });
  const fixture = await journalFixture();
  try {
    const core = new GenericMetaWriteExecutionCore(transport, fixture.journal, () => NOW);
    const receipt = await core.execute(request);
    assert.equal(receipt.executionState, "UNCERTAIN");
    assert.equal(receipt.automaticRetryAllowed, false);
    await assert.rejects(() => core.execute(request), (error) => error instanceof MetaExecutionJournalError && error.code === "IDEMPOTENCY_ALREADY_CLAIMED");
    assert.equal(transport.commands.length, 1);
  } finally { await fixture.close(); }
});

test("live Ad transport is wired to exact /ads POST and independent GET", async () => {
  const value = materialized(13);
  const ready = connection(value);
  const request = buildAdExecutionRequest(value, ready, authorization(value, 13), NOW);
  const reference = ready.credentialReference!;
  const secrets = new ScopedEnvironmentMetaSecretStore(new Map([[reference, {
    workspaceId: "workspace-ad-13", connectionId: ready.connectionId, environmentName: "ISOLATED_META_TOKEN",
  }]]), { ISOLATED_META_TOKEN: "SYNTHETIC_SAFE_TOKEN_FOR_ZERO_NETWORK_TEST" });
  const calls: Array<{ url: URL; method: string; body: string | null }> = [];
  const fakeFetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, method: String(init?.method), body: init?.body instanceof URLSearchParams ? init.body.toString() : null });
    if (calls.length === 1) return new Response(JSON.stringify({ id: AD_ID }), { status: 200 });
    return new Response(JSON.stringify(observed(request)), { status: 200 });
  };
  const fixture = await journalFixture();
  try {
    const receipt = await createLiveAdExecutor({
      transport: { workspaceId: "workspace-ad-13", connectionId: ready.connectionId, credentialReference: reference, graphVersion: "v26.0", adAccountId: ACCOUNT_ID },
      secrets, journal: fixture.journal, fetchImpl: fakeFetch, now: () => NOW,
    }).execute(request);
    assert.equal(receipt.executionState, "VERIFIED");
    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.method, "POST");
    assert.equal(calls[0]?.url.href, `https://graph.facebook.com/v26.0/act_${ACCOUNT_ID}/ads`);
    assert.match(calls[0]?.body ?? "", /adset_id=52566689252209/);
    assert.match(calls[0]?.body ?? "", /status=PAUSED/);
    assert.equal(calls[1]?.method, "GET");
    assert.equal(calls[1]?.url.pathname, `/v26.0/${AD_ID}`);
  } finally { await fixture.close(); }
});
