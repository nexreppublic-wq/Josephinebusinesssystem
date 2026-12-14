import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { GraphOwnerMetaOwnershipVerifier, OwnerChannelBindingService,
  type OwnerMetaOwnershipVerifier } from "../../integrations/whatsapp-cloud/owner-binding.js";
import { OwnerChannelVault } from "../../integrations/whatsapp-cloud/owner-channel-vault.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";

const origin = "https://binding.example.test";
const replacementOrigin = "https://replacement-binding.example.test";
const secretValues = { metaAppSecret: "synthetic-meta-secret-never-echo-123", accessToken: "synthetic-token-never-echo-123",
  webhookVerifyToken: "synthetic-verify-never-echo-123" };

async function fixture(verifier?: OwnerMetaOwnershipVerifier) {
  const root = await mkdtemp(join(process.cwd(), ".owner-binding-"));
  const database = await createTestDatabase();
  const companyId = randomUUID();
  await activateSyntheticPortableCompanyBrain(database, companyId);
  const connectionId = randomUUID();
  const config = { connectionId, metaAppId: "10001", businessAccountId: "20001", wabaId: "30001", phoneNumberId: "40001",
    graphApiVersion: "v99.0", webhookPublicUrl: `${origin}/webhooks/whatsapp`, ...secretValues };
  const vault = new OwnerChannelVault(join(root, "channel.key"), join(root, "channel.json"), origin);
  await vault.save(config);
  const verified: OwnerMetaOwnershipVerifier = verifier ?? { async verify() { return { appId: config.metaAppId,
    businessAccountId: config.businessAccountId, wabaId: config.wabaId, phoneNumberId: config.phoneNumberId }; } };
  return { root, database, companyId, connectionId, config, vault, service: new OwnerChannelBindingService(database, vault, verified,
    () => new Date("2026-10-26T12:00:00.000Z")) };
}

async function close(f: Awaited<ReturnType<typeof fixture>>) { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }

test("verified Owner binding inserts once, stays OFF, and exact rerun is idempotent without writes", async () => {
  const f = await fixture();
  try {
    assert.deepEqual(await f.service.bind(), { connectionId: f.connectionId, outcome: "CREATED", state: "CONNECTED", transportMode: "PURE_CLOUD" });
    const before = (await f.database.query<any>("SELECT * FROM whatsapp_channel_connections WHERE id=$1", [f.connectionId])).rows[0];
    assert.deepEqual(await f.service.bind(), { connectionId: f.connectionId, outcome: "EXACT_MATCH", state: "CONNECTED", transportMode: "PURE_CLOUD" });
    const after = (await f.database.query<any>("SELECT * FROM whatsapp_channel_connections WHERE id=$1", [f.connectionId])).rows[0];
    assert.deepEqual(after, before);
    assert.equal((await f.vault.status()).state, "OFF");
    assert.equal((await f.database.query<any>("SELECT mode FROM whatsapp_reply_policies WHERE connection_id=$1", [f.connectionId])).rows[0]?.mode, "OFF");
    const raw = await readFile(join(f.root, "channel.json"), "utf8");
    for (const secret of Object.values(secretValues)) assert.equal(raw.includes(secret), false);
  } finally { await close(f); }
});

test("explicit domain re-save reconfigures the same verified binding and forces policy OFF", async () => {
  for (const priorMode of ["OFF", "AI_AUTO"] as const) {
    const f = await fixture();
    try {
      await f.service.bind();
      await f.database.query("UPDATE whatsapp_reply_policies SET mode=$2 WHERE connection_id=$1", [f.connectionId, priorMode]);
      const replacement = new OwnerChannelVault(f.vault.keyPath, f.vault.recordPath, replacementOrigin);
      await replacement.save({ ...f.config, webhookPublicUrl: `${replacementOrigin}/webhooks/whatsapp` });
      const service = new OwnerChannelBindingService(f.database, replacement, { async verify() {
        return { appId: f.config.metaAppId, businessAccountId: f.config.businessAccountId,
          wabaId: f.config.wabaId, phoneNumberId: f.config.phoneNumberId };
      } });
      assert.equal((await service.bind()).outcome, "RECONFIGURED");
      const row = (await f.database.query<any>("SELECT webhook_public_url AS url FROM whatsapp_channel_connections WHERE id=$1",
        [f.connectionId])).rows[0];
      assert.equal(row?.url, `${replacementOrigin}/webhooks/whatsapp`);
      assert.equal((await f.database.query<any>("SELECT mode FROM whatsapp_reply_policies WHERE connection_id=$1",
        [f.connectionId])).rows[0]?.mode, "OFF");
      assert.equal((await replacement.status()).state, "OFF");
    } finally { await close(f); }
  }
});

test("binding rejects unverified Meta ownership before any database write", async () => {
  const f = await fixture({ async verify() { throw new Error("OWNER_CHANNEL_META_OWNERSHIP_UNVERIFIED"); } });
  try {
    await assert.rejects(f.service.bind(), /OWNER_CHANNEL_META_OWNERSHIP_UNVERIFIED/);
    assert.equal((await f.database.query<any>("SELECT count(*)::int AS count FROM whatsapp_channel_connections")).rows[0]?.count, 0);
  } finally { await close(f); }
});

test("Graph ownership verifier needs only the two WhatsApp permissions and exact WABA and phone ownership", async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const diagnostics: unknown[] = [];
  const transport = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const parsed = new URL(url);
    const payload = parsed.pathname.endsWith("/debug_token")
      ? { data: { app_id: "10001", is_valid: true,
        scopes: ["whatsapp_business_management", "whatsapp_business_messaging", "public_profile"],
        granular_scopes: [{ scope: "whatsapp_business_management", target_ids: ["30001"] },
          { scope: "whatsapp_business_messaging", target_ids: ["30001"] }] } }
      : url.includes("/phone_numbers") ? { data: [{ id: "40001" }] }
        : { id: "30001", owner_business_info: { id: "20001" } };
    return { ok: true, status: 200, async json() { return payload; } };
  };
  const verifier = new GraphOwnerMetaOwnershipVerifier(transport, event => { diagnostics.push(event); });
  const input = { connectionId: randomUUID(), metaAppId: "10001", businessAccountId: "20001", wabaId: "30001",
    phoneNumberId: "40001", graphApiVersion: "v99.0", webhookPublicUrl: `${origin}/webhooks/whatsapp`, ...secretValues };
  assert.deepEqual(await verifier.verify(input), { appId: "10001", businessAccountId: "20001", wabaId: "30001", phoneNumberId: "40001" });
  assert.equal(calls[0]?.init.method, "GET");
  assert.equal(new URL(calls[0]!.url).searchParams.get("input_token"), input.accessToken);
  assert.deepEqual(calls.map(call => new URL(call.url).pathname), ["/v99.0/debug_token", "/v99.0/30001", "/v99.0/30001/phone_numbers"]);
  for (const call of calls) {
    assert.equal(call.url.includes(input.metaAppSecret), false);
    assert.equal(call.init.body, undefined);
  }
  assert.deepEqual(diagnostics, [
    { stage: "TOKEN_DEBUG", outcome: "PASS", failureCode: null, httpStatus: 200, metaErrorCode: null, metaErrorSubcode: null },
    { stage: "WABA_OWNER", outcome: "PASS", failureCode: null, httpStatus: 200, metaErrorCode: null, metaErrorSubcode: null },
    { stage: "PHONE_LIST", outcome: "PASS", failureCode: null, httpStatus: 200, metaErrorCode: null, metaErrorSubcode: null },
  ]);
  assert.equal(JSON.stringify(diagnostics).includes(input.accessToken), false);
  assert.equal(JSON.stringify(diagnostics).includes(input.metaAppSecret), false);
  const wrong = new GraphOwnerMetaOwnershipVerifier(async (url, init) => {
    void init;
    return { ok: true, status: 200, async json() {
      return new URL(url).pathname.endsWith("/debug_token") ? { data: { app_id: "WRONG", is_valid: true,
        scopes: ["whatsapp_business_management", "whatsapp_business_messaging"],
        granular_scopes: [{ scope: "whatsapp_business_management", target_ids: ["30001"] }] } }
        : url.includes("/phone_numbers") ? { data: [{ id: "40001" }] }
          : { id: "30001", owner_business_info: { id: "20001" } };
    } };
  }, () => undefined);
  await assert.rejects(wrong.verify(input), /OWNER_CHANNEL_META_APP_MISMATCH/);
});

test("without business_management an unreadable owning Business is a recorded fallback, not a rejection", async () => {
  const diagnostics: unknown[] = [];
  const input = { connectionId: randomUUID(), metaAppId: "10001", businessAccountId: "20001", wabaId: "30001",
    phoneNumberId: "40001", graphApiVersion: "v99.0", webhookPublicUrl: `${origin}/webhooks/whatsapp`, ...secretValues };
  const verifier = new GraphOwnerMetaOwnershipVerifier(async url => {
    const path = new URL(url).pathname;
    if (path.endsWith("/debug_token")) return { ok: true, status: 200, async json() { return { data: {
      app_id: "10001", is_valid: true,
      scopes: ["whatsapp_business_management", "whatsapp_business_messaging", "public_profile"],
      granular_scopes: [{ scope: "whatsapp_business_management", target_ids: ["30001"] },
        { scope: "whatsapp_business_messaging", target_ids: ["30001"] }],
    } }; } };
    if (path.endsWith("/phone_numbers")) return { ok: true, status: 200, async json() { return { data: [{ id: "40001" }] }; } };
    return { ok: false, status: 403, async json() { return { error: { code: 200, error_subcode: 2018028,
      message: "redacted by test contract" } }; } };
  }, event => { diagnostics.push(event); });
  assert.deepEqual(await verifier.verify(input), { appId: "10001", businessAccountId: "20001", wabaId: "30001", phoneNumberId: "40001" });
  assert.deepEqual(diagnostics, [
    { stage: "TOKEN_DEBUG", outcome: "PASS", failureCode: null, httpStatus: 200, metaErrorCode: null, metaErrorSubcode: null },
    { stage: "WABA_OWNER", outcome: "FALLBACK", failureCode: "OWNER_CHANNEL_WABA_OWNER_PERMISSION_FALLBACK",
      httpStatus: 403, metaErrorCode: 200, metaErrorSubcode: 2018028 },
    { stage: "PHONE_LIST", outcome: "PASS", failureCode: null, httpStatus: 200, metaErrorCode: null, metaErrorSubcode: null },
  ]);
});

test("all-objects granular scopes omit target_ids and require the exact WABA phone-list proof", async () => {
  const diagnostics: unknown[] = [];
  const calls: string[] = [];
  const input = { connectionId: randomUUID(), metaAppId: "10001", businessAccountId: "20001", wabaId: "30001",
    phoneNumberId: "40001", graphApiVersion: "v99.0", webhookPublicUrl: `${origin}/webhooks/whatsapp`, ...secretValues };
  const verifier = new GraphOwnerMetaOwnershipVerifier(async url => {
    const path = new URL(url).pathname; calls.push(path);
    if (path.endsWith("/debug_token")) return { ok: true, status: 200, async json() { return { data: {
      app_id: "10001", is_valid: true,
      scopes: ["whatsapp_business_management", "whatsapp_business_messaging", "public_profile"],
      granular_scopes: [{ scope: "whatsapp_business_management" },
        { scope: "whatsapp_business_messaging" }],
    } }; } };
    if (path.endsWith("/phone_numbers")) return { ok: true, status: 200, async json() { return { data: [{ id: "40001" }] }; } };
    return { ok: true, status: 200, async json() { return { id: "30001", owner_business_info: { id: "20001" } }; } };
  }, event => { diagnostics.push(event); });
  assert.deepEqual(await verifier.verify(input),
    { appId: "10001", businessAccountId: "20001", wabaId: "30001", phoneNumberId: "40001" });
  assert.ok(calls.some(path => path.endsWith("/30001/phone_numbers")));
  assert.deepEqual(diagnostics, [
    { stage: "TOKEN_DEBUG", outcome: "PASS", failureCode: null, httpStatus: 200, metaErrorCode: null, metaErrorSubcode: null },
    { stage: "WABA_OWNER", outcome: "PASS", failureCode: null, httpStatus: 200, metaErrorCode: null, metaErrorSubcode: null },
    { stage: "PHONE_LIST", outcome: "PASS", failureCode: null, httpStatus: 200, metaErrorCode: null, metaErrorSubcode: null },
  ]);
});

test("ownership remains fail-closed for missing WABA target, wrong phone, and owner errors", async () => {
  const input = { connectionId: randomUUID(), metaAppId: "10001", businessAccountId: "20001", wabaId: "30001",
    phoneNumberId: "40001", graphApiVersion: "v99.0", webhookPublicUrl: `${origin}/webhooks/whatsapp`, ...secretValues };
  const debug = (targetIds: string[]) => ({ data: { app_id: "10001", is_valid: true,
    scopes: ["whatsapp_business_management", "whatsapp_business_messaging"],
    granular_scopes: [{ scope: "whatsapp_business_management", target_ids: targetIds }] } });
  const build = (targetIds: string[], phone = "40001", ownerStatus = 200, ownerCode = 200, phoneStatus = 200) =>
    new GraphOwnerMetaOwnershipVerifier(async url => {
      const path = new URL(url).pathname;
      if (path.endsWith("/debug_token")) return { ok: true, status: 200, async json() { return debug(targetIds); } };
      if (path.endsWith("/phone_numbers")) return phoneStatus >= 200 && phoneStatus < 300
        ? { ok: true, status: phoneStatus, async json() { return { data: [{ id: phone }] }; } }
        : { ok: false, status: phoneStatus, async json() { return { error: { code: 10, error_subcode: 7 } }; } };
      return ownerStatus >= 200 && ownerStatus < 300
        ? { ok: true, status: ownerStatus, async json() { return { id: "30001", owner_business_info: { id: "20001" } }; } }
        : { ok: false, status: ownerStatus, async json() { return { error: { code: ownerCode, error_subcode: 7 } }; } };
    }, () => undefined);
  await assert.rejects(build(["99999"]).verify(input), /OWNER_CHANNEL_META_WABA_SCOPE_MISMATCH/);
  await assert.rejects(build(["30001"], "49999").verify(input), /OWNER_CHANNEL_META_PHONE_MISMATCH/);
  await assert.rejects(build(["30001"], "40001", 500, 1).verify(input), /^Error: OWNER_CHANNEL_META_RETRY_LATER$/);
  await assert.rejects(build(["30001"], "40001", 404, 803).verify(input), /OWNER_CHANNEL_WABA_OWNER_FAILED/);
  await assert.rejects(build(["30001"], "40001", 200, 200, 403).verify(input),
    /OWNER_CHANNEL_REQUIRED_PERMISSION_WHATSAPP_BUSINESS_MANAGEMENT/);
  const missingGranularScope = new GraphOwnerMetaOwnershipVerifier(async url => {
    const path = new URL(url).pathname;
    if (path.endsWith("/debug_token")) return { ok: true, status: 200, async json() { return { data: {
      app_id: "10001", is_valid: true,
      scopes: ["whatsapp_business_management", "whatsapp_business_messaging"], granular_scopes: [],
    } }; } };
    throw new Error("UNEXPECTED_GRAPH_CALL_AFTER_MISSING_GRANULAR_SCOPE");
  }, () => undefined);
  await assert.rejects(missingGranularScope.verify(input), /OWNER_CHANNEL_META_WABA_SCOPE_MISMATCH/);
});

// v2.3.3 W1/W2/W3, all synthetic Meta answers. Every pass still needs: same App, both WhatsApp permissions,
// an exact WABA in target_ids when Meta lists any, and this exact phone ID in this WABA's phone list.
type MetaReply = { status: number; body: unknown } | "NETWORK" | "TIMEOUT";
const metaOk = (body: unknown): MetaReply => ({ status: 200, body });
const metaError = (status: number, code?: number): MetaReply =>
  ({ status, body: code === undefined ? { error: { message: "redacted" } } : { error: { code, error_subcode: 7, message: "redacted" } } });
const metaDebug = (data: Record<string, unknown> = {}) => metaOk({ data: { app_id: "10001", is_valid: true,
  scopes: ["whatsapp_business_management", "whatsapp_business_messaging"],
  granular_scopes: [{ scope: "whatsapp_business_management", target_ids: ["30001"] },
    { scope: "whatsapp_business_messaging", target_ids: ["30001"] }], ...data } });
const metaInput = () => ({ connectionId: randomUUID(), metaAppId: "10001", businessAccountId: "20001", wabaId: "30001",
  phoneNumberId: "40001", graphApiVersion: "v99.0", webhookPublicUrl: `${origin}/webhooks/whatsapp`, ...secretValues });
const DEBUG_PATH = "/v99.0/debug_token";
const OWNER_PATH = "/v99.0/30001";
const PHONES_PATH = "/v99.0/30001/phone_numbers";

function syntheticMeta(replies: { debug?: MetaReply; owner?: MetaReply; phones?: MetaReply } = {}) {
  const calls: string[] = [];
  const diagnostics: Array<Record<string, unknown>> = [];
  const logs: string[] = [];
  const answers: Record<string, MetaReply> = {
    [DEBUG_PATH]: replies.debug ?? metaDebug(),
    [OWNER_PATH]: replies.owner ?? metaOk({ id: "30001", owner_business_info: { id: "20001" } }),
    [PHONES_PATH]: replies.phones ?? metaOk({ data: [{ id: "40001" }] }),
  };
  const verifier = new GraphOwnerMetaOwnershipVerifier(async (url, init) => {
    const path = new URL(url).pathname;
    calls.push(path);
    assert.ok(init.signal instanceof AbortSignal, "every Graph read carries the timeout signal");
    const reply = answers[path];
    assert.ok(reply, `unexpected Graph call ${path}`);
    if (reply === "NETWORK") throw new TypeError("fetch failed");
    if (reply === "TIMEOUT") throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    return { ok: reply.status >= 200 && reply.status < 300, status: reply.status, async json() { return reply.body; } };
  }, event => { diagnostics.push(event as Record<string, unknown>); }, line => { logs.push(line); });
  return { verifier, calls, diagnostics, logs, fallbacks: () => diagnostics.filter(event => event.outcome === "FALLBACK") };
}

const verifiedIds = { appId: "10001", businessAccountId: "20001", wabaId: "30001", phoneNumberId: "40001" };

test("W1: the two WhatsApp permissions pass without business_management and no Business list is read", async () => {
  const meta = syntheticMeta();
  assert.deepEqual(await meta.verifier.verify(metaInput()), verifiedIds);
  assert.deepEqual(meta.calls, [DEBUG_PATH, OWNER_PATH, PHONES_PATH]);
  assert.deepEqual(meta.fallbacks(), []);
  assert.deepEqual(meta.logs, []);
});

test("W1: an owning Business Meta will not show (400/403 with code 10, 100 or 200) passes as a recorded FALLBACK", async () => {
  for (const status of [400, 403]) {
    for (const code of [10, 100, 200]) {
      const meta = syntheticMeta({ owner: metaError(status, code) });
      assert.deepEqual(await meta.verifier.verify(metaInput()), verifiedIds, `${status}/${code}`);
      assert.deepEqual(meta.fallbacks(), [{ stage: "WABA_OWNER", outcome: "FALLBACK",
        failureCode: "OWNER_CHANNEL_WABA_OWNER_PERMISSION_FALLBACK", httpStatus: status, metaErrorCode: code, metaErrorSubcode: 7 }]);
      assert.deepEqual(meta.calls, [DEBUG_PATH, OWNER_PATH, PHONES_PATH]);
    }
  }
  const hidden = syntheticMeta({ owner: metaOk({ id: "30001" }) });
  assert.deepEqual(await hidden.verifier.verify(metaInput()), verifiedIds);
  assert.deepEqual(hidden.fallbacks().map(event => event.failureCode), ["OWNER_CHANNEL_WABA_OWNER_UNAVAILABLE_FALLBACK"]);
  // Other owner-read failures are not a permission answer and are not let through.
  for (const reply of [metaError(400, 190), metaError(401, 190), metaError(404, 803), metaError(403)]) {
    const meta = syntheticMeta({ owner: reply });
    await assert.rejects(meta.verifier.verify(metaInput()), /^Error: OWNER_CHANNEL_WABA_OWNER_FAILED$/);
    assert.deepEqual(meta.fallbacks(), []);
    assert.deepEqual(meta.calls, [DEBUG_PATH, OWNER_PATH]);
  }
});

test("W2: a different owning Business passes as a recorded FALLBACK, and the exact phone list still decides", async () => {
  const meta = syntheticMeta({ owner: metaOk({ id: "30001", owner_business_info: { id: "29999" } }) });
  assert.deepEqual(await meta.verifier.verify(metaInput()), verifiedIds);
  assert.deepEqual(meta.fallbacks(), [{ stage: "WABA_OWNER", outcome: "FALLBACK",
    failureCode: "OWNER_CHANNEL_WABA_OWNER_BUSINESS_DIFFERENT_FALLBACK", httpStatus: 200, metaErrorCode: null, metaErrorSubcode: null }]);
  assert.deepEqual(meta.diagnostics.at(-1), { stage: "PHONE_LIST", outcome: "PASS", failureCode: null, httpStatus: 200,
    metaErrorCode: null, metaErrorSubcode: null });
  const otherBusinessNoPhone = syntheticMeta({ owner: metaOk({ id: "30001", owner_business_info: { id: "29999" } }),
    phones: metaOk({ data: [{ id: "49999" }] }) });
  await assert.rejects(otherBusinessNoPhone.verifier.verify(metaInput()), /OWNER_CHANNEL_META_PHONE_MISMATCH/);
  const otherBusinessOtherWaba = syntheticMeta({ owner: metaOk({ id: "30001", owner_business_info: { id: "29999" } }),
    debug: metaDebug({ granular_scopes: [{ scope: "whatsapp_business_management", target_ids: ["39999"] }] }) });
  await assert.rejects(otherBusinessOtherWaba.verifier.verify(metaInput()), /OWNER_CHANNEL_META_WABA_SCOPE_MISMATCH/);
  assert.deepEqual(otherBusinessOtherWaba.calls, [DEBUG_PATH]);
  // Meta answering for a different WABA ID is not an ownership fallback.
  const otherWabaAnswer = syntheticMeta({ owner: metaOk({ id: "39999", owner_business_info: { id: "29999" } }) });
  await assert.rejects(otherWabaAnswer.verifier.verify(metaInput()), /OWNER_CHANNEL_META_BUSINESS_WABA_MISMATCH/);
  assert.deepEqual(otherWabaAnswer.fallbacks(), []);
});

test("W1: a token for another App is rejected before any WABA read", async () => {
  const meta = syntheticMeta({ debug: metaDebug({ app_id: "10002" }) });
  await assert.rejects(meta.verifier.verify(metaInput()), /^Error: OWNER_CHANNEL_META_APP_MISMATCH$/);
  assert.deepEqual(meta.calls, [DEBUG_PATH]);
  const invalid = syntheticMeta({ debug: metaDebug({ is_valid: false }) });
  await assert.rejects(invalid.verifier.verify(metaInput()), /^Error: OWNER_CHANNEL_TOKEN_DEBUG_INVALID$/);
  assert.deepEqual(invalid.calls, [DEBUG_PATH]);
});

test("W1: a token missing either WhatsApp permission is rejected and names that permission", async () => {
  for (const [granted, missing] of [
    [["whatsapp_business_messaging", "business_management"], "WHATSAPP_BUSINESS_MANAGEMENT"],
    [["whatsapp_business_management", "business_management"], "WHATSAPP_BUSINESS_MESSAGING"],
  ] as const) {
    const meta = syntheticMeta({ debug: metaDebug({ scopes: granted }) });
    await assert.rejects(meta.verifier.verify(metaInput()), new RegExp(`^Error: OWNER_CHANNEL_REQUIRED_PERMISSION_${missing}$`));
    assert.deepEqual(meta.calls, [DEBUG_PATH]);
  }
});

test("W2: target_ids that list another WABA are rejected; matching is exact, never a prefix", async () => {
  for (const targets of [["39999"], ["300011"], ["3000"], [" 30001"], []]) {
    const meta = syntheticMeta({ debug: metaDebug({ granular_scopes: [{ scope: "whatsapp_business_management", target_ids: targets }] }) });
    await assert.rejects(meta.verifier.verify(metaInput()), /^Error: OWNER_CHANNEL_META_WABA_SCOPE_MISMATCH$/, JSON.stringify(targets));
    assert.deepEqual(meta.calls, [DEBUG_PATH]);
  }
  const listed = syntheticMeta({ debug: metaDebug({ granular_scopes: [{ scope: "whatsapp_business_management", target_ids: ["39999", "30001"] }] }) });
  assert.deepEqual(await listed.verifier.verify(metaInput()), verifiedIds);
});

test("W2: no target_ids (applies to all objects) passes only when this WABA's phone list has this exact phone", async () => {
  const allObjects = { granular_scopes: [{ scope: "whatsapp_business_management" }, { scope: "whatsapp_business_messaging" }] };
  const meta = syntheticMeta({ debug: metaDebug(allObjects) });
  assert.deepEqual(await meta.verifier.verify(metaInput()), verifiedIds);
  assert.deepEqual(meta.calls, [DEBUG_PATH, OWNER_PATH, PHONES_PATH]);
  for (const phones of [[{ id: "49999" }], [{ id: "400011" }], [{ id: "4000" }], []]) {
    const missing = syntheticMeta({ debug: metaDebug(allObjects), phones: metaOk({ data: phones }) });
    await assert.rejects(missing.verifier.verify(metaInput()), /^Error: OWNER_CHANNEL_META_PHONE_MISMATCH$/, JSON.stringify(phones));
  }
  const hiddenOwner = syntheticMeta({ debug: metaDebug(allObjects), owner: metaError(403, 200), phones: metaOk({ data: [{ id: "49999" }] }) });
  await assert.rejects(hiddenOwner.verifier.verify(metaInput()), /^Error: OWNER_CHANNEL_META_PHONE_MISMATCH$/);
});

test("W1/W3: the phone list decides; only 400/403 with a permission code is reported as a missing permission", async () => {
  const wrongPhone = syntheticMeta({ phones: metaOk({ data: [{ id: "49999" }, { id: "400011" }] }) });
  await assert.rejects(wrongPhone.verifier.verify(metaInput()), /^Error: OWNER_CHANNEL_META_PHONE_MISMATCH$/);
  for (const reply of [metaError(400, 10), metaError(403, 100), metaError(403, 200)]) {
    const meta = syntheticMeta({ phones: reply });
    await assert.rejects(meta.verifier.verify(metaInput()), /^Error: OWNER_CHANNEL_REQUIRED_PERMISSION_WHATSAPP_BUSINESS_MANAGEMENT$/);
  }
  for (const reply of [metaError(400, 190), metaError(401, 190), metaError(404, 803), metaError(403), metaError(429, 4)]) {
    const meta = syntheticMeta({ phones: reply });
    await assert.rejects(meta.verifier.verify(metaInput()), /^Error: OWNER_CHANNEL_PHONE_LIST_FAILED$/);
  }
});

test("W3: network failure, timeout and Meta 5xx ask to retry later at every stage, with no fallback and no permission claim", async () => {
  const stages = [["debug", "TOKEN_DEBUG", [DEBUG_PATH]], ["owner", "WABA_OWNER", [DEBUG_PATH, OWNER_PATH]],
    ["phones", "PHONE_LIST", [DEBUG_PATH, OWNER_PATH, PHONES_PATH]]] as const;
  for (const [key, stage, expectedCalls] of stages) {
    for (const failure of ["NETWORK", "TIMEOUT", 500, 502, 503] as const) {
      const reply: MetaReply = typeof failure === "number" ? metaError(failure, 2) : failure;
      const meta = syntheticMeta({ [key]: reply });
      const label = `${stage}/${failure}`;
      await assert.rejects(meta.verifier.verify(metaInput()), /^Error: OWNER_CHANNEL_META_RETRY_LATER$/, label);
      assert.deepEqual(meta.calls, expectedCalls, label);
      assert.deepEqual(meta.fallbacks(), [], label);
      assert.equal(JSON.stringify(meta.diagnostics).includes("REQUIRED_PERMISSION"), false, label);
      assert.deepEqual(meta.diagnostics.at(-1), { stage, outcome: "FAIL",
        failureCode: typeof failure === "number" ? `OWNER_CHANNEL_${stage}_META_SERVER_ERROR` : `OWNER_CHANNEL_${stage}_NETWORK_FAILED`,
        httpStatus: typeof failure === "number" ? failure : null, metaErrorCode: typeof failure === "number" ? 2 : null,
        metaErrorSubcode: typeof failure === "number" ? 7 : null }, label);
    }
  }
});

test("W2: every FALLBACK reason reaches the existing ownership diagnostic file with fixed metadata only", async () => {
  const root = await mkdtemp(join(process.cwd(), ".owner-binding-trace-"));
  const previous = process.env.NEXREP_DIAGNOSTIC_ROOT;
  process.env.NEXREP_DIAGNOSTIC_ROOT = join(root, "diagnostics");
  try {
    const answers: Record<string, MetaReply> = { [DEBUG_PATH]: metaDebug(), [PHONES_PATH]: metaOk({ data: [{ id: "40001" }] }) };
    const transport = async (url: string) => {
      const reply = answers[new URL(url).pathname] as { status: number; body: unknown };
      return { ok: reply.status < 300, status: reply.status, async json() { return reply.body; } };
    };
    const logs: string[] = [];
    for (const owner of [metaOk({ id: "30001", owner_business_info: { id: "29999" } }), metaError(403, 200), metaOk({ id: "30001" })]) {
      answers[OWNER_PATH] = owner;
      assert.deepEqual(await new GraphOwnerMetaOwnershipVerifier(transport, undefined, line => { logs.push(line); })
        .verify(metaInput()), verifiedIds);
    }
    // The same reasons also reach the server log, because the student cloud does not switch the file on.
    assert.deepEqual(logs.map(line => JSON.parse(line)), [
      { kind: "OWNER_META_OWNERSHIP_FALLBACK", stage: "WABA_OWNER", outcome: "FALLBACK",
        failureCode: "OWNER_CHANNEL_WABA_OWNER_BUSINESS_DIFFERENT_FALLBACK", httpStatus: 200, metaErrorCode: null, metaErrorSubcode: null },
      { kind: "OWNER_META_OWNERSHIP_FALLBACK", stage: "WABA_OWNER", outcome: "FALLBACK",
        failureCode: "OWNER_CHANNEL_WABA_OWNER_PERMISSION_FALLBACK", httpStatus: 403, metaErrorCode: 200, metaErrorSubcode: 7 },
      { kind: "OWNER_META_OWNERSHIP_FALLBACK", stage: "WABA_OWNER", outcome: "FALLBACK",
        failureCode: "OWNER_CHANNEL_WABA_OWNER_UNAVAILABLE_FALLBACK", httpStatus: 200, metaErrorCode: null, metaErrorSubcode: null },
    ]);
    for (const value of [...Object.values(secretValues), "29999", "30001", "40001", "20001"]) {
      assert.equal(logs.join("\n").includes(value), false);
    }
    const raw = await readFile(join(root, "diagnostics", "owner-meta-ownership.jsonl"), "utf8");
    const events = raw.trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(events.filter(event => event.outcome === "FALLBACK").map(event => [event.stage, event.failureCode]), [
      ["WABA_OWNER", "OWNER_CHANNEL_WABA_OWNER_BUSINESS_DIFFERENT_FALLBACK"],
      ["WABA_OWNER", "OWNER_CHANNEL_WABA_OWNER_PERMISSION_FALLBACK"],
      ["WABA_OWNER", "OWNER_CHANNEL_WABA_OWNER_UNAVAILABLE_FALLBACK"],
    ]);
    for (const event of events) assert.equal(event.kind, "OWNER_META_OWNERSHIP_STAGE");
    for (const secret of Object.values(secretValues)) assert.equal(raw.includes(secret), false);
    for (const identifier of ["29999", "30001", "40001", "20001"]) assert.equal(raw.includes(identifier), false);
  } finally {
    if (previous === undefined) delete process.env.NEXREP_DIAGNOSTIC_ROOT; else process.env.NEXREP_DIAGNOSTIC_ROOT = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test("W2/W3: binding is created after an ownership fallback, and nothing is written when Meta must be retried", async () => {
  const fallback = syntheticMeta({ owner: metaOk({ id: "30001", owner_business_info: { id: "29999" } }) });
  const f = await fixture(fallback.verifier);
  try {
    assert.equal((await f.service.bind()).outcome, "CREATED");
    const row = (await f.database.query<any>(`SELECT business_account_id AS business, waba_id AS waba, phone_number_id AS phone, state
      FROM whatsapp_channel_connections WHERE id=$1`, [f.connectionId])).rows[0];
    assert.deepEqual(row, { business: "20001", waba: "30001", phone: "40001", state: "CONNECTED" });
    assert.equal((await f.vault.status()).state, "OFF");
  } finally { await close(f); }
  const outage = syntheticMeta({ phones: metaError(503, 2) });
  const g = await fixture(outage.verifier);
  try {
    await assert.rejects(g.service.bind(), /^Error: OWNER_CHANNEL_META_RETRY_LATER$/);
    assert.equal((await g.database.query<any>("SELECT count(*)::int AS count FROM whatsapp_channel_connections")).rows[0]?.count, 0);
  } finally { await close(g); }
});

test("binding fails closed when authoritative Owner workspace changes during verification", async () => {
  const f = await fixture();
  try {
    const service = new OwnerChannelBindingService(f.database, f.vault, { async verify() {
      await f.database.query("UPDATE meta_workspaces SET deployment_default=false WHERE deployment_default=true");
      return { appId: f.config.metaAppId, businessAccountId: f.config.businessAccountId,
        wabaId: f.config.wabaId, phoneNumberId: f.config.phoneNumberId };
    } });
    await assert.rejects(service.bind(), /OWNER_CHANNEL_WORKSPACE_SCOPE_MISMATCH/);
    assert.equal((await f.database.query<any>("SELECT count(*)::int AS count FROM whatsapp_channel_connections")).rows[0]?.count, 0);
  } finally { await close(f); }
});

test("binding rejects connection, phone, and company/WABA ownership conflicts without overwrite", async () => {
  for (const conflict of ["connection", "phone", "company-waba"] as const) {
    const f = await fixture();
    try {
      const id = conflict === "connection" ? f.connectionId : randomUUID();
      const phone = conflict === "phone" ? f.config.phoneNumberId : "49999";
      const company = conflict === "company-waba" ? f.companyId : randomUUID();
      const waba = conflict === "company-waba" ? f.config.wabaId : "39999";
      await f.database.query(`INSERT INTO whatsapp_channel_connections(id,company_id,meta_app_id,business_account_id,waba_id,
        phone_number_id,webhook_public_url,state,coexistence_evidence_at,created_at,updated_at,transport_mode,
        cloud_api_confirmed_at,cloud_api_confirmation_reference)
        VALUES($1,$2,'19999','29999',$3,$4,$5,'CONNECTED',NULL,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,'PURE_CLOUD',CURRENT_TIMESTAMP,'CONFLICT')`,
      [id, company, waba, phone, `${origin}/webhooks/whatsapp`]);
      await assert.rejects(f.service.bind(), /OWNER_CHANNEL_BINDING_CONFLICT/);
      assert.equal((await f.database.query<any>("SELECT count(*)::int AS count FROM whatsapp_channel_connections")).rows[0]?.count, 1);
    } finally { await close(f); }
  }
});

test("exact connection is not accepted when its reply policy is missing or not OFF", async () => {
  const f = await fixture();
  try {
    await f.service.bind();
    await f.database.query("UPDATE whatsapp_reply_policies SET mode='AI_AUTO' WHERE connection_id=$1", [f.connectionId]);
    await assert.rejects(f.service.bind(), /OWNER_CHANNEL_BINDING_CONFLICT/);
    assert.equal((await f.database.query<any>("SELECT mode FROM whatsapp_reply_policies WHERE connection_id=$1", [f.connectionId])).rows[0]?.mode,
      "AI_AUTO");
  } finally { await close(f); }
});

test("concurrent verified binding attempts serialize to one INSERT and one exact match", async () => {
  const f = await fixture();
  try {
    const outcomes = await Promise.all([f.service.bind(), f.service.bind()]);
    assert.deepEqual(outcomes.map(value => value.outcome).sort(), ["CREATED", "EXACT_MATCH"]);
    assert.equal((await f.database.query<any>("SELECT count(*)::int AS count FROM whatsapp_channel_connections")).rows[0]?.count, 1);
  } finally { await close(f); }
});

test("binding source is insert-only and never calls legacy configure or overwrite UPSERT", async () => {
  const source = await readFile(new URL("../../integrations/whatsapp-cloud/owner-binding.ts", import.meta.url), "utf8");
  assert.match(source, /INSERT INTO whatsapp_channel_connections/);
  assert.doesNotMatch(source, /ON CONFLICT[^\n]*DO UPDATE/i);
  assert.doesNotMatch(source, /WhatsAppChannelPersistence|\.configure\(/);
});
