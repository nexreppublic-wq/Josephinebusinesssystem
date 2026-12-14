import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { createTestDatabase } from "../helpers/workflow-test-context.js";
import { OwnerMetaAdsReadManager } from "../../integrations/meta-ads/owner-meta-ads-manager.js";
import { OwnerMetaAdsVault } from "../../integrations/meta-ads/owner-meta-ads-vault.js";
import { OwnerMetaAdsControlledWriteError, OwnerMetaAdsControlledWriteManager,
  type ControlledWriteExecutionAnchors } from "../../integrations/meta-ads/owner-controlled-write.js";
import { OfflineMetaReadConnector } from "../../integrations/meta-ads/read-connector.js";
import {
  assertCredentialFree,
  computeMetaExecutionAuthorizationDigest,
  computeMetaExecutionConfigurationDigest,
  type MetaExecutionConfigurationInput,
  type MetaExecutionRequest,
  type MetaWriteConnectionBinding,
} from "../../integrations/meta-ads/write-execution/contracts.js";
import type { MetaExecutionReceipt } from "../../integrations/meta-ads/write-execution/executor.js";

const NOW = new Date("2026-10-27T03:00:00.000Z");
const ORIGIN = "https://owner-controlled-write.example.test";
const ACCOUNT = "30001";
const SECRET = "synthetic-meta-ads-app-secret-only";
const TOKEN = "synthetic-meta-ads-system-user-token-only";

function errorCode(code: string) {
  return (error: unknown) => error instanceof OwnerMetaAdsControlledWriteError && error.code === code;
}

test("U4B REVIEW SYNTHETIC: lowercase eaa SHA is not a Meta token and rejected serialization leaves no daily slot", async () => {
  assert.doesNotThrow(() => assertCredentialFree(`eaa${"a".repeat(61)}`));
  assert.throws(() => assertCredentialFree(`EAA${"A".repeat(20)}`), (error: unknown) =>
    typeof error === "object" && error !== null && "code" in error
      && (error as { code?: string }).code === "CREDENTIAL_EXPOSURE_ATTEMPT");
  const f = await fixture();
  try {
    const request = campaignRequest(await f.controlled.writeConnection(), f.binding.activeVersionId, 71);
    const staged = await f.controlled.stage(request);
    await assert.rejects(f.controlled.approveAndExecute(staged.proposalId, staged.confirmation,
      `EAA${"A".repeat(20)}`), (error: unknown) => typeof error === "object" && error !== null
        && "code" in error && (error as { code?: string }).code === "CREDENTIAL_EXPOSURE_ATTEMPT");
    const slotRoot = join(f.root, "control", "daily-slots", "2026-10-27");
    assert.deepEqual(await readdir(slotRoot), []);
    assert.equal(f.executions(), 0);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

function campaignRequest(connection: MetaWriteConnectionBinding, activeVersionId: string, sequence: number,
  override: { taskId?: string; outputId?: string; idempotencyKey?: string } = {}): MetaExecutionRequest {
  const taskId = override.taskId ?? `owner-meta-task-${sequence}`,
    output = { id: override.outputId ?? `ads-output-${sequence}`, version: "1.0.0" };
  const brain = { versionId: activeVersionId, digestSha256: "b".repeat(64) };
  const approval = { approvalType: "ADS_PLAN_APPROVAL" as const, approvalId: `ads-plan-approval-${sequence}`,
    adsOutputId: output.id, adsOutputVersion: output.version, approvedBy: "owner-reviewer",
    approvedAt: "2026-10-27T02:50:00.000Z", status: "APPROVED" as const };
  const payload = { name: `Campaign ${sequence}`, objective: "OUTCOME_TRAFFIC", special_ad_categories: [],
    status: "PAUSED", is_adset_budget_sharing_enabled: false };
  const configuration: MetaExecutionConfigurationInput = {
    taskId, adsOutput: output, activeBrain: brain,
    connection: { connectionId: connection.connectionId, adAccountId: connection.adAccountId, graphVersion: connection.graphVersion },
    action: "CAMPAIGN_CREATE", objectType: "CAMPAIGN",
    parentObjectIds: { campaignId: null, adSetId: null, creativeId: null }, budgetBoundary: null,
    creativeAsset: null, verifiedVideoBinding: null, verifiedVideoThumbnailBinding: null,
    pageIdentityId: null, copy: null, headline: null, cta: "LEARN_MORE",
    destination: "https://example.test/course", schedule: { startAt: "2026-11-01T00:00:00.000Z", endAt: "2026-11-30T23:59:59.000Z" },
    trackingLimitation: "SYNTHETIC controlled-write contract; PAUSED only; no spend.",
    campaignBinding: { schemaVersion: "1.0.0", internalCampaignId: `internal-campaign-${sequence}`, taskId,
      adsOutput: output, activeBrain: brain, adsPlanApprovalId: approval.approvalId, adAccountId: ACCOUNT,
      campaignName: payload.name, objective: payload.objective, status: "PAUSED", specialAdCategories: [],
      isAdSetBudgetSharingEnabled: false, campaignBudgetUsed: false,
      provenance: { classification: "HUMAN_APPROVED", authority: `owner-campaign-authority-${sequence}`,
        approvedBy: "owner-reviewer", approvedAt: "2026-10-27T02:51:00.000Z", sourceEvidence: "SYNTHETIC" } },
    payload, readBack: { fields: ["name", "objective", "special_ad_categories", "status", "is_adset_budget_sharing_enabled"], expected: payload },
  };
  const configurationDigestSha256 = computeMetaExecutionConfigurationDigest(configuration);
  const authorizationInput = { approvalType: "META_EXECUTION_AUTHORIZATION" as const,
    authorizationId: `owner-meta-authorization-${sequence}`, purpose: "CREATE_NON_DELIVERING" as const,
    taskId, adsOutputId: output.id, adsOutputVersion: output.version, brainVersionId: brain.versionId,
    brainDigestSha256: brain.digestSha256, connectionId: connection.connectionId, adAccountId: connection.adAccountId,
    action: "CAMPAIGN_CREATE" as const, configurationDigestSha256,
    parentObjectIds: configuration.parentObjectIds, idempotencyKey: override.idempotencyKey ?? `owner-meta-idempotency-${sequence}`,
    authorizedBy: "owner-reviewer", authorizedAt: "2026-10-27T02:55:00.000Z",
    notBefore: "2026-10-27T02:56:00.000Z", expiresAt: "2026-10-27T03:06:00.000Z",
    singleUse: true as const, automaticRetryAllowed: false as const };
  return { schemaVersion: "1.0.0", ...configuration, connection, configurationDigestSha256,
    planApproval: approval, executionAuthorization: { ...authorizationInput,
      authorizationDigestSha256: computeMetaExecutionAuthorizationDigest(authorizationInput) } };
}

function receipt(request: MetaExecutionRequest): MetaExecutionReceipt {
  return { schemaVersion: "1.0.0", executionReference: "e".repeat(64), taskId: request.taskId,
    action: request.action as "CAMPAIGN_CREATE", objectType: request.objectType, accountId: request.connection.adAccountId,
    parentObjectId: null, metaObjectId: "90001", configurationDigestSha256: request.configurationDigestSha256,
    authorizationId: request.executionAuthorization.authorizationId,
    authorizationDigestSha256: request.executionAuthorization.authorizationDigestSha256,
    idempotencyKeyHashSha256: createHash("sha256").update(request.executionAuthorization.idempotencyKey).digest("hex"),
    startedAt: NOW.toISOString(), completedAt: NOW.toISOString(), executionState: "VERIFIED",
    requestOutcome: "ACCEPTED", readBackResult: "VERIFIED", errorCategory: null,
    platformRequestId: "synthetic-request", platformTraceId: null, deliveryAuthorized: false,
    spendAuthorized: false, automaticRetryAllowed: false, humanReviewRequired: false, credentialIncluded: false };
}

async function fixture() {
  const database = await createTestDatabase(), root = await mkdtemp(join(process.cwd(), ".owner-meta-write-p24-"));
  const workspaceId = (await database.query<{ id: string }>("SELECT id FROM meta_workspaces WHERE deployment_default=true")).rows[0]!.id;
  const binding = { workspaceId, companyId: randomUUID(), activeVersionId: randomUUID() };
  const vault = new OwnerMetaAdsVault(join(root, "private", "vault.key"), join(root, "private", "vault.json"), ORIGIN, binding, () => NOW);
  const read = new OwnerMetaAdsReadManager(database, vault);
  await read.saveCredentials({ metaAdsAppId: "10001", businessId: "20001", adAccountId: ACCOUNT,
    graphApiVersion: "v26.0", expectedCurrency: "MYR", expectedTimezone: "Asia/Kuala_Lumpur",
    metaAdsAppSecret: SECRET, systemUserAccessToken: TOKEN });
  await read.enableReadOnly(); const saved = await read.status();
  await read.repository.markConnected(workspaceId, saved.connectionId!, NOW.toISOString());
  let executions = 0;
  const fetchImpl: typeof fetch = async (_url, init) => {
    assert.equal(init?.method, "GET"); assert.equal((init?.headers as Record<string, string>).Authorization, `Bearer ${TOKEN}`);
    return Response.json({ data: [{ permission: "ads_read", status: "granted" }, { permission: "ads_management", status: "granted" }] });
  };
  // Shared-engine Owner-compatibility fixture: LEGACY_ALLOWED keeps the historical P24 legacy cases runnable.
  const controlled = new OwnerMetaAdsControlledWriteManager(database, vault, join(root, "control"), "LEGACY_ALLOWED", () => NOW,
    fetchImpl, async request => { executions += 1; return receipt(request); });
  controlled.setU4bControlAvailable(true);
  // These manager-level tests stand in for U4b with permissive fences; exact U4b admission (U4b-FIX2)
  // and U4B_ONLY are covered end to end in u4b-fix2-binding.integration.test.ts.
  controlled.setExactRequestValidator(async () => undefined);
  controlled.setPreExecuteValidator(async () => undefined);
  controlled.setFinalPostAdmissionFence(async () => () => undefined);
  // In-memory stand-in for the U4b database execution anchors (FIX5); the database store and the
  // retargeted / deleted receipt cases are covered in u4b-fix5-execution-anchor.integration.test.ts.
  const executionAnchors = new Map<string, ControlledWriteExecutionAnchors>();
  controlled.setVerifiedExecutionRecorder(async (request, evidence) => {
    const [prefix, action] = request.executionAuthorization.idempotencyKey.split(":") as [string, keyof ControlledWriteExecutionAnchors];
    const current = executionAnchors.get(prefix) ?? {};
    current[action] = { proposalId: evidence.proposalId, requestSha256: evidence.requestSha256,
      idempotencyKey: request.executionAuthorization.idempotencyKey, metaObjectId: evidence.metaObjectId! };
    executionAnchors.set(prefix, current);
  });
  controlled.setExecutionAnchorReader(async prefix => executionAnchors.get(prefix) ?? {});
  await controlled.initialize(); await controlled.verifyAdsManagementPermission();
  await controlled.configure({ maximumDailyMyr: "10.00", maximumWritesPerDay: 3 }, "CONFIGURE META ADS CONTROLLED WRITE");
  await controlled.enable("ENABLE PAUSED META ADS WRITE");
  return { database, root, binding, vault, read, controlled, executions: () => executions };
}

test("P24 SYNTHETIC: each PAUSED write requires exact Owner approval and is single-use audited", async () => {
  const f = await fixture();
  try {
    const request = campaignRequest(await f.controlled.writeConnection(), f.binding.activeVersionId, 1);
    const staged = await f.controlled.stage(request);
    await assert.rejects(f.controlled.approveAndExecute(staged.proposalId, "APPROVE", "preview-owner"), errorCode("OWNER_META_WRITE_APPROVAL_CONFIRMATION_REQUIRED"));
    assert.equal(f.executions(), 0);
    const result = await f.controlled.approveAndExecute(staged.proposalId, staged.confirmation, "preview-owner");
    assert.equal(result.executionState, "VERIFIED"); assert.equal(f.executions(), 1);
    assert.deepEqual(await f.controlled.verifiedLineage(request.taskId, request.adsOutput.id),
      { campaignId: "90001", adSetId: null, adId: null });
    await assert.rejects(f.controlled.approveAndExecute(staged.proposalId, staged.confirmation, "preview-owner"), errorCode("OWNER_META_WRITE_ALREADY_CLAIMED"));
    assert.equal((await f.controlled.status()).writesClaimedToday, 1);
    const audit = await readdir(join(f.root, "control", "audit")); assert.ok(audit.length >= 5);
    const text = (await Promise.all(audit.map(name => readFile(join(f.root, "control", "audit", name), "utf8")))).join("\n");
    assert.doesNotMatch(text, /synthetic-meta-ads-(?:app-secret|system-user-token)/);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("P24 SYNTHETIC: over-budget and non-PAUSED proposals fail before execution", async () => {
  const f = await fixture();
  try {
    const base = campaignRequest(await f.controlled.writeConnection(), f.binding.activeVersionId, 2);
    const overBudget = { ...base, action: "ADSET_CREATE", payload: { status: "PAUSED", daily_budget: 1_001 } } as MetaExecutionRequest;
    await assert.rejects(f.controlled.stage(overBudget), errorCode("OWNER_META_WRITE_DAILY_BUDGET_EXCEEDED"));
    const active = structuredClone(base); active.payload.status = "ACTIVE";
    await assert.rejects(f.controlled.stage(active), errorCode("OWNER_META_WRITE_PAUSED_REQUIRED"));
    assert.equal(f.executions(), 0);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("P24 SYNTHETIC: Emergency OFF blocks a claimed proposal while Meta READ remains available", async () => {
  const f = await fixture();
  try {
    const request = campaignRequest(await f.controlled.writeConnection(), f.binding.activeVersionId, 3);
    const staged = await f.controlled.stage(request); await f.controlled.emergencyOff();
    await assert.rejects(f.controlled.approveAndExecute(staged.proposalId, staged.confirmation, "preview-owner"), errorCode("OWNER_META_WRITE_OFF"));
    assert.equal(f.executions(), 0); const status = await f.controlled.status();
    assert.equal(status.writeCapability, false); assert.equal(status.emergencyOff, true);
    const connection = (await f.read.repository.connection(f.binding.workspaceId))!;
    const read = new OfflineMetaReadConnector(f.vault, async (_url, init) => {
      assert.equal(init?.method, "GET"); return Response.json({ data: [{ id: "80001", name: "READ unaffected" }] });
    });
    assert.equal((await read.read(connection, "campaigns")).length, 1);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("P24 SYNTHETIC: daily external-write count is a hard pre-execution limit", async () => {
  const f = await fixture();
  try {
    await f.controlled.configure({ maximumDailyMyr: "10.00", maximumWritesPerDay: 1 }, "CONFIGURE META ADS CONTROLLED WRITE");
    await f.controlled.enable("ENABLE PAUSED META ADS WRITE");
    const first = await f.controlled.stage(campaignRequest(await f.controlled.writeConnection(), f.binding.activeVersionId, 4));
    await f.controlled.approveAndExecute(first.proposalId, first.confirmation, "preview-owner");
    const second = await f.controlled.stage(campaignRequest(await f.controlled.writeConnection(), f.binding.activeVersionId, 5));
    await assert.rejects(f.controlled.approveAndExecute(second.proposalId, second.confirmation, "preview-owner"), errorCode("OWNER_META_WRITE_DAILY_COUNT_EXCEEDED"));
    assert.equal(f.executions(), 1);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("U4B REVIEW SYNTHETIC: concurrent approvals atomically stop at six writes", async () => {
  const f = await fixture();
  try {
    await f.controlled.configure({ maximumDailyMyr: "10.00", maximumWritesPerDay: 6 }, "CONFIGURE META ADS CONTROLLED WRITE");
    await f.controlled.enable("ENABLE PAUSED META ADS WRITE");
    const connection = await f.controlled.writeConnection();
    const staged = [];
    for (let index = 10; index < 17; index += 1) staged.push(await f.controlled.stage(campaignRequest(connection, f.binding.activeVersionId, index)));
    const results = await Promise.allSettled(staged.map(value => f.controlled.approveAndExecute(value.proposalId, value.confirmation, "preview-owner")));
    assert.equal(results.filter(value => value.status === "fulfilled").length, 6);
    assert.equal(results.filter(value => value.status === "rejected").length, 1);
    assert.equal((await f.controlled.status()).writesClaimedToday, 6); assert.equal(f.executions(), 6);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("U4B REVIEW SYNTHETIC: legacy claims count toward new atomic daily slots without double counting", async () => {
  const f = await fixture();
  try {
    await f.controlled.configure({ maximumDailyMyr: "10.00", maximumWritesPerDay: 6 }, "CONFIGURE META ADS CONTROLLED WRITE");
    await f.controlled.enable("ENABLE PAUSED META ADS WRITE");
    const legacyRoot = join(f.root, "control", "daily-claims", "2026-10-27");
    for (let index = 1; index <= 5; index += 1) {
      const proposalId = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
      await writeFile(join(legacyRoot, `${proposalId}.json`), JSON.stringify({ version: 1, proposalId,
        requestSha256: String(index).repeat(64), approvedBy: "legacy-owner", approvedAt: NOW.toISOString(),
        day: "2026-10-27", dailySequence: index, controlSha256: "a".repeat(64) }));
    }
    assert.equal((await f.controlled.status()).writesClaimedToday, 5);
    const connection = await f.controlled.writeConnection();
    const sixth = await f.controlled.stage(campaignRequest(connection, f.binding.activeVersionId, 17));
    await f.controlled.approveAndExecute(sixth.proposalId, sixth.confirmation, "preview-owner");
    assert.equal((await f.controlled.status()).writesClaimedToday, 6);
    assert.ok((await readdir(join(f.root, "control", "daily-slots", "2026-10-27"))).includes("006.json"));
    const seventh = await f.controlled.stage(campaignRequest(connection, f.binding.activeVersionId, 19));
    await assert.rejects(f.controlled.approveAndExecute(seventh.proposalId, seventh.confirmation, "preview-owner"),
      errorCode("OWNER_META_WRITE_DAILY_COUNT_EXCEEDED"));
    assert.equal(f.executions(), 1);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("U4B REVIEW SYNTHETIC: repeated and concurrent staging returns one stable proposal", async () => {
  const f = await fixture();
  try {
    const request = campaignRequest(await f.controlled.writeConnection(), f.binding.activeVersionId, 18);
    const summary = { language: "zh", accountId: request.connection.adAccountId, names: { campaign: request.payload.name },
      objective: "OUTCOME_LEADS", conversionLocation: "WEBSITE_PIXEL_LEAD", pixel: { id: "1001" },
      locations: [{ latitude: 3.139, longitude: 101.6869, radius: 40 }], age: { min: 25, max: 55 }, genders: [0],
      audiences: { included: [{ id: "2001" }], excluded: [{ id: "2002" }] },
      creative: { id: "3001", actualUrl: request.destination, actualCta: request.cta },
      budget: { dailyMinorUnits: 1000, currency: "MYR", mode: "CAMPAIGN_CBO" }, startAt: request.schedule.startAt,
      status: "PAUSED" };
    const staged = await Promise.all(Array.from({ length: 8 }, () => f.controlled.stage(request, summary)));
    assert.equal(new Set(staged.map(value => value.proposalId)).size, 1);
    const proposals = await f.controlled.proposals(); assert.equal(proposals.length, 1);
    assert.deepEqual(proposals[0]?.immutableSummary, summary); assert.equal(f.executions(), 0);
    await assert.rejects(() => f.controlled.stage(request, { ...summary, language: "en" }),
      errorCode("OWNER_META_WRITE_IDEMPOTENCY_DRIFT"));
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("U4B REVIEW SYNTHETIC: Emergency OFF interleaving after validation stops before POST", async () => {
  const f = await fixture();
  try {
    const staged = await f.controlled.stage(campaignRequest(await f.controlled.writeConnection(), f.binding.activeVersionId, 20));
    f.controlled.setPreExecuteValidator(async () => { await f.controlled.emergencyOff(); });
    await assert.rejects(f.controlled.approveAndExecute(staged.proposalId, staged.confirmation, "preview-owner"),
      errorCode("OWNER_META_WRITE_CONTROL_CHANGED_BEFORE_POST"));
    assert.equal(f.executions(), 0);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("U4B REVIEW SYNTHETIC: credential rotation after Enable but before POST rejects with zero POST", async () => {
  const f = await fixture();
  try {
    const idempotencyPrefix = "f".repeat(64);
    const request = campaignRequest(await f.controlled.writeConnection(), f.binding.activeVersionId, 24,
      { idempotencyKey: `${idempotencyPrefix}:CAMPAIGN_CREATE` });
    const staged = await f.controlled.stage(request);
    f.controlled.setFinalPostAdmissionFence(async () => {
      await f.read.saveCredentials({ metaAdsAppId: "10001", businessId: "20001", adAccountId: ACCOUNT,
        graphApiVersion: "v26.0", expectedCurrency: "MYR", expectedTimezone: "Asia/Kuala_Lumpur",
        metaAdsAppSecret: SECRET, systemUserAccessToken: `${TOKEN}-rotated` });
      await f.read.enableReadOnly();
      return () => undefined;
    });
    await assert.rejects(f.controlled.approveAndExecute(staged.proposalId, staged.confirmation, "preview-owner"),
      errorCode("OWNER_META_WRITE_CREDENTIAL_REVISION_CHANGED"));
    assert.equal(f.executions(), 0);
    const status = await f.controlled.status();
    assert.equal(status.mode, "OFF"); assert.equal(status.emergencyOff, true);
    assert.equal(status.writeCapability, false); assert.equal(status.permissionVerifiedAt, null);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("U4B REVIEW SYNTHETIC: unavailable U4b control blocks old proposals in UI and execution", async () => {
  const f = await fixture();
  try {
    const request = campaignRequest(await f.controlled.writeConnection(), f.binding.activeVersionId, 21,
      { idempotencyKey: `${"c".repeat(64)}:CAMPAIGN_CREATE` });
    const staged = await f.controlled.stage(request);
    f.controlled.setU4bControlAvailable(false);
    const view = (await f.controlled.proposals()).find(value => value.proposalId === staged.proposalId)!;
    assert.equal(view.approvalAvailable, false);
    assert.equal(view.approvalBlockCode, "OWNER_META_U4B_CONTROL_UNAVAILABLE");
    await assert.rejects(f.controlled.approveAndExecute(staged.proposalId, staged.confirmation, "preview-owner"),
      errorCode("OWNER_META_U4B_CONTROL_UNAVAILABLE"));
    assert.equal(f.executions(), 0);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("U4B REVIEW SYNTHETIC: Emergency OFF requested during claim wins before transport", async () => {
  const f = await fixture();
  try {
    const staged = await f.controlled.stage(campaignRequest(await f.controlled.writeConnection(), f.binding.activeVersionId, 22));
    const controlled = f.controlled as unknown as {
      claimDailySlot: (...args: unknown[]) => Promise<unknown>;
      emergencyOff: () => Promise<unknown>;
    };
    const original = controlled.claimDailySlot.bind(f.controlled);
    let off: Promise<unknown> | null = null;
    controlled.claimDailySlot = async (...args: unknown[]) => {
      const claim = await original(...args);
      off = f.controlled.emergencyOff();
      await new Promise<void>(resolve => setImmediate(resolve));
      return claim;
    };
    await assert.rejects(f.controlled.approveAndExecute(staged.proposalId, staged.confirmation, "preview-owner"),
      errorCode("OWNER_META_WRITE_CONTROL_CHANGED_BEFORE_POST"));
    if (off) await off;
    assert.equal(f.executions(), 0);
    assert.equal((await f.controlled.status()).emergencyOff, true);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("U4B REVIEW SYNTHETIC: hard-cap drift during claim is revalidated at transport boundary", async () => {
  const f = await fixture();
  try {
    const request = campaignRequest(await f.controlled.writeConnection(), f.binding.activeVersionId, 23,
      { idempotencyKey: `${"d".repeat(64)}:CAMPAIGN_CREATE` });
    const staged = await f.controlled.stage(request);
    let hardCap = 100, validations = 0;
    f.controlled.setPreExecuteValidator(async () => {
      validations += 1;
      if (hardCap < 100) throw new Error("U4B_BUDGET_THREE_GATE_EXCEEDED");
    });
    const controlled = f.controlled as unknown as { claimDailySlot: (...args: unknown[]) => Promise<unknown> };
    const original = controlled.claimDailySlot.bind(f.controlled);
    controlled.claimDailySlot = async (...args: unknown[]) => {
      const claim = await original(...args); hardCap = 50; return claim;
    };
    await assert.rejects(f.controlled.approveAndExecute(staged.proposalId, staged.confirmation, "preview-owner"),
      errorCode("U4B_BUDGET_THREE_GATE_EXCEEDED"));
    assert.equal(validations, 2); assert.equal(f.executions(), 0);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("U4B REVIEW SYNTHETIC: legacy and bilingual U4b lineages cannot be mixed", async () => {
  const f = await fixture();
  try {
    const connection = await f.controlled.writeConnection(), taskId = "lineage-task", outputId = "lineage-output";
    const legacy = campaignRequest(connection, f.binding.activeVersionId, 30, { taskId, outputId });
    const modern = campaignRequest(connection, f.binding.activeVersionId, 31,
      { taskId, outputId, idempotencyKey: `${"a".repeat(64)}:CAMPAIGN_CREATE` });
    for (const request of [legacy, modern]) {
      const staged = await f.controlled.stage(request);
      await f.controlled.approveAndExecute(staged.proposalId, staged.confirmation, "preview-owner");
    }
    assert.deepEqual(await f.controlled.verifiedLineage(taskId, outputId), { campaignId: "90001", adSetId: null, adId: null });
    assert.deepEqual(await f.controlled.verifiedLineageFor(taskId, outputId, "a".repeat(64)),
      { campaignId: "90001", adSetId: null, adId: null });
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("P24 SYNTHETIC: Student Owner UI exposes only explicit enable, single-use approval and Emergency OFF controls", async () => {
  const http = await readFile(new URL("../../apps/dashboard/owner-meta-ads-write-http.ts", import.meta.url), "utf8");
  const route = await readFile(new URL("../../apps/dashboard/student-meta-ads-write-http.ts", import.meta.url), "utf8");
  assert.match(http, /ENABLE PAUSED META ADS WRITE/);
  assert.match(http, /APPROVE PAUSED META WRITE/);
  assert.match(http, /Emergency OFF now/);
  assert.match(http, /approveAndExecute/);
  assert.doesNotMatch(http, /PUBLISH_ACTIVATE|status[^\n]{0,40}ACTIVE/);
  assert.match(route, /ownerMetaAdsWriteHttp/);
  assert.match(route, /metaAdsAccountSettingsHttp/);
  // U4b-FIX2 + U4B_ONLY: the student route is constructed U4B_ONLY and wired only through the single composition,
  // which enables U4b control together with the exact stage/approval/final-POST validators.
  assert.match(route, /'U4B_ONLY'/);
  // v2.3.3 M1: the single composition receives the Company-partition plan resolver (every Brain of this Company).
  assert.match(route, /composeU4bControlledWrite\(controlled,u4b,plans\)/);
  assert.match(route, /new U4bApprovedPlanResolver\(this\.input\.database,vault,\{companyPartition:true\}\)/);
  assert.doesNotMatch(route, /setU4bControlAvailable|setPreExecuteValidator|setFinalPostAdmissionFence/);
  const composition = await readFile(new URL("../../integrations/meta-ads/u4b-write-composition.ts", import.meta.url), "utf8");
  for (const marker of ["setU4bControlAvailable(true)", "setExactRequestValidator", "setPreExecuteValidator", "setFinalPostAdmissionFence",
    "setLineageResolver", "OWNER_META_WRITE_POLICY_U4B_ONLY_REQUIRED"]) assert.ok(composition.includes(marker), marker);
});
