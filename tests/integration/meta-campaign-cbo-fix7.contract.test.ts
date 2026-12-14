import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { ScopedEnvironmentMetaSecretStore } from "../../integrations/meta-ads/credentials.js";
import {
  FileMetaExecutionJournal,
  assertCampaignCreatePayload,
  buildCampaignExecutionRequest,
  campaignConfigurationMatches,
  computeMetaExecutionAuthorizationDigest,
  createLiveCampaignExecutor,
  materializeCampaignCreate,
  type HumanApprovedCampaignConfiguration,
  type JsonObject,
  type MaterializedCampaignCreate,
  type MetaExecutionAuthorization,
  type MetaWriteConnectionBinding,
} from "../../integrations/meta-ads/write-execution/index.js";

// U4b-FIX7 SYNTHETIC (zero network): Meta rejected the Owner's CBO Campaign (HTTP 400, code 100, subcode 4834002) because
// the POST paired daily_budget with is_adset_budget_sharing_enabled=true (an ABO-only parameter). CBO now sends the
// Campaign daily_budget only; ABO (P27R) is unchanged; Meta's error_user_title / error_user_msg are kept, token-filtered.

const NOW = new Date("2026-10-04T02:00:00.000Z");
const ACCOUNT_ID = "9876543210123456";
const META_CAMPAIGN_ID = "23860000000000777";

function cboConfiguration(sharing = false): HumanApprovedCampaignConfiguration {
  return {
    binding: {
      schemaVersion: "1.0.0", internalCampaignId: "internal-campaign-cbo", taskId: "ads-task-cbo",
      adsOutput: { id: "ads-output-cbo", version: "1.0.0" }, activeBrain: { versionId: "active-brain-cbo", digestSha256: "b".repeat(64) },
      adsPlanApprovalId: "ads-plan-approval-cbo", adAccountId: ACCOUNT_ID, campaignName: "20261106_KL_ZH_WEBSITE_Campaign",
      objective: "OUTCOME_LEADS", status: "PAUSED", specialAdCategories: [], isAdSetBudgetSharingEnabled: sharing,
      campaignBudgetUsed: true,
      provenance: { classification: "HUMAN_APPROVED", authority: "human-cbo-approval", approvedBy: "human-owner",
        approvedAt: "2026-10-04T01:00:00.000Z", sourceEvidence: "synthetic:cbo" },
    },
    connection: { connectionId: "owner-meta-account-synthetic", adAccountId: ACCOUNT_ID, graphVersion: "v26.0" },
    planApproval: { approvalType: "ADS_PLAN_APPROVAL", approvalId: "ads-plan-approval-cbo", adsOutputId: "ads-output-cbo",
      adsOutputVersion: "1.0.0", approvedBy: "human-owner", approvedAt: "2026-10-04T00:30:00.000Z", status: "APPROVED" },
    campaignContext: { cta: "LEARN_MORE", destination: "https://example.test/lead",
      schedule: { startAt: "2026-10-05T00:00:00.000Z", endAt: "2026-10-31T23:59:59.000Z" },
      trackingLimitation: "Campaign CREATE only; PAUSED.", dailyBudgetMinorUnits: 1_000 },
  };
}

function readyConnection(materialized: MaterializedCampaignCreate): MetaWriteConnectionBinding {
  return { ...structuredClone(materialized.configuration.connection), status: "CONNECTED", scopes: ["ads_read", "ads_management"],
    readCapability: true, writeCapability: true, credentialReference: "campaign-secret-reference-cbo",
    writePermissionVerifiedAt: "2026-10-04T01:30:00.000Z" };
}

function authorization(materialized: MaterializedCampaignCreate): MetaExecutionAuthorization {
  const input = {
    approvalType: "META_EXECUTION_AUTHORIZATION" as const, authorizationId: "campaign-create-authorization-cbo",
    purpose: "CREATE_NON_DELIVERING" as const, taskId: materialized.configuration.binding.taskId,
    adsOutputId: materialized.configuration.binding.adsOutput.id, adsOutputVersion: materialized.configuration.binding.adsOutput.version,
    brainVersionId: materialized.configuration.binding.activeBrain.versionId,
    brainDigestSha256: materialized.configuration.binding.activeBrain.digestSha256,
    connectionId: materialized.configuration.connection.connectionId, adAccountId: materialized.configuration.connection.adAccountId,
    action: "CAMPAIGN_CREATE" as const, configurationDigestSha256: materialized.configurationDigestSha256,
    parentObjectIds: { campaignId: null, adSetId: null, creativeId: null }, idempotencyKey: "campaign-create-idempotency-cbo",
    authorizedBy: "human-owner", authorizedAt: "2026-10-04T01:50:00.000Z", notBefore: "2026-10-04T01:55:00.000Z",
    expiresAt: "2026-10-04T02:05:00.000Z", singleUse: true as const, automaticRetryAllowed: false as const,
  };
  return { ...input, authorizationDigestSha256: computeMetaExecutionAuthorizationDigest(input) };
}

async function run(fakeFetch: typeof fetch) {
  const materialized = materializeCampaignCreate(cboConfiguration());
  const connection = readyConnection(materialized);
  const request = buildCampaignExecutionRequest(materialized, connection, authorization(materialized), NOW);
  const reference = connection.credentialReference!;
  const secrets = new ScopedEnvironmentMetaSecretStore(new Map([[reference, {
    workspaceId: "workspace-cbo", connectionId: connection.connectionId, environmentName: "ISOLATED_META_TOKEN",
  }]]), { ISOLATED_META_TOKEN: "SYNTHETIC_SAFE_TOKEN_FOR_ZERO_NETWORK_TEST" });
  const root = await mkdtemp(path.join(tmpdir(), "meta-campaign-cbo-fix7-"));
  try {
    const executor = createLiveCampaignExecutor({
      transport: { workspaceId: "workspace-cbo", connectionId: connection.connectionId, credentialReference: reference,
        graphVersion: connection.graphVersion, adAccountId: connection.adAccountId },
      secrets, journal: new FileMetaExecutionJournal(root), fetchImpl: fakeFetch, now: () => NOW,
    });
    return { request, receipt: await executor.execute(request) };
  } finally { await rm(root, { recursive: true, force: true }); }
}

test("U4B-FIX7 SYNTHETIC: the CBO Campaign POST carries daily_budget only; read-back asks for and verifies daily_budget", async () => {
  const calls: Array<{ url: URL; method: string; body: string | null }> = [];
  const { request, receipt } = await run(async (input, init) => {
    const url = new URL(String(input));
    calls.push({ url, method: String(init?.method), body: init?.body instanceof URLSearchParams ? init.body.toString() : null });
    if (calls.length === 1) return new Response(JSON.stringify({ id: META_CAMPAIGN_ID }), { status: 200 });
    return new Response(JSON.stringify({ id: META_CAMPAIGN_ID, account_id: `act_${ACCOUNT_ID}`, name: "20261106_KL_ZH_WEBSITE_Campaign",
      objective: "OUTCOME_LEADS", special_ad_categories: [], status: "PAUSED", effective_status: "PAUSED", daily_budget: "1000",
      bid_strategy: "LOWEST_COST_WITHOUT_CAP" }),
    { status: 200 });
  });
  assert.deepEqual(request.payload, { name: "20261106_KL_ZH_WEBSITE_Campaign", objective: "OUTCOME_LEADS",
    special_ad_categories: [], status: "PAUSED", daily_budget: 1_000, bid_strategy: "LOWEST_COST_WITHOUT_CAP" });
  assert.equal(calls[0]?.method, "POST");
  assert.doesNotMatch(calls[0]?.body ?? "", /is_adset_budget_sharing_enabled/);
  assert.match(calls[0]?.body ?? "", /daily_budget=1000/);
  // CBO-BID: the CBO Campaign states the uncapped strategy explicitly and reads it back.
  assert.match(calls[0]?.body ?? "", /bid_strategy=LOWEST_COST_WITHOUT_CAP/);
  assert.equal(calls[1]?.method, "GET");
  const fields = calls[1]?.url.searchParams.get("fields") ?? "";
  assert.doesNotMatch(fields, /is_adset_budget_sharing_enabled/);
  assert.match(fields, /daily_budget/);
  assert.match(fields, /bid_strategy/);
  assert.equal(receipt.executionState, "VERIFIED");
  assert.equal(receipt.metaObjectId, META_CAMPAIGN_ID);
});

test("U4B-FIX7 SYNTHETIC: the contract forbids the budget-sharing parameter on CBO and keeps the ABO rules unchanged", () => {
  const cbo: JsonObject = { name: "C", objective: "OUTCOME_LEADS", special_ad_categories: [], status: "PAUSED", daily_budget: 1_000,
    bid_strategy: "LOWEST_COST_WITHOUT_CAP" };
  assert.doesNotThrow(() => assertCampaignCreatePayload(cbo));
  assert.throws(() => assertCampaignCreatePayload({ ...cbo, is_adset_budget_sharing_enabled: true }),
    (error: unknown) => (error as { code?: string }).code === "CAMPAIGN_CBO_BUDGET_SHARING_PARAMETER_FORBIDDEN");
  assert.throws(() => assertCampaignCreatePayload({ ...cbo, is_adset_budget_sharing_enabled: false }),
    (error: unknown) => (error as { code?: string }).code === "CAMPAIGN_PAYLOAD_FIELD_NOT_APPROVED");
  const abo: JsonObject = { name: "A", objective: "OUTCOME_TRAFFIC", special_ad_categories: [], status: "PAUSED", is_adset_budget_sharing_enabled: false };
  assert.doesNotThrow(() => assertCampaignCreatePayload(abo));
  const { is_adset_budget_sharing_enabled: _flag, ...missing } = abo;
  assert.throws(() => assertCampaignCreatePayload(missing),
    (error: unknown) => (error as { code?: string }).code === "CAMPAIGN_ADSET_BUDGET_SHARING_INVALID");
  // A pre-FIX7 binding (sharing true with CBO) never materializes.
  assert.throws(() => materializeCampaignCreate(cboConfiguration(true)),
    (error: unknown) => (error as { code?: string }).code === "CAMPAIGN_NON_DELIVERING_BUDGET_BOUNDARY_INVALID");
  // CBO read-back: exact daily_budget, and an unrequested budget-sharing field is not accepted.
  const observed = { ...cbo, id: "1", account_id: ACCOUNT_ID, effective_status: "PAUSED", daily_budget: "1000" };
  assert.equal(campaignConfigurationMatches(cbo, observed), true);
  assert.equal(campaignConfigurationMatches(cbo, { ...observed, daily_budget: "999" }), false);
  assert.equal(campaignConfigurationMatches(cbo, { ...observed, is_adset_budget_sharing_enabled: false }), false);
  assert.equal(campaignConfigurationMatches({ ...cbo, is_adset_budget_sharing_enabled: true }, observed), false);
});

test("U4B-FIX7 SYNTHETIC: a Meta 400 is FAILED/REJECTED and keeps error_user_title / error_user_msg, token-filtered", async () => {
  const { receipt } = await run(async () => new Response(JSON.stringify({ error: {
    message: "Invalid parameter", type: "OAuthException", code: 100, error_subcode: 4834002, fbtrace_id: "safe-trace",
    error_user_title: "Synthetic title", error_user_msg: "Synthetic user message about the rejected parameter.",
  } }), { status: 400 }));
  assert.equal(receipt.executionState, "FAILED");
  assert.equal(receipt.requestOutcome, "REJECTED");
  assert.equal(receipt.errorCategory, "PLATFORM_WRITE_REJECTED");
  assert.equal(receipt.metaObjectId, null);
  assert.deepEqual(receipt.platformError, { httpStatus: 400, code: 100, errorSubcode: 4834002, type: "OAuthException",
    message: "Invalid parameter", userTitle: "Synthetic title", userMessage: "Synthetic user message about the rejected parameter." });
  const leaked = await run(async () => new Response(JSON.stringify({ error: {
    message: "Invalid parameter", type: "OAuthException", code: 100, error_subcode: 4834002,
    error_user_title: "x".repeat(600), error_user_msg: "retry with access_token=abc",
  } }), { status: 400 }));
  assert.equal(leaked.receipt.platformError?.userTitle?.length, 500);
  assert.equal(leaked.receipt.platformError?.userMessage, null);
  assert.ok(!JSON.stringify(leaked.receipt).includes("SYNTHETIC_SAFE_TOKEN"));
});
