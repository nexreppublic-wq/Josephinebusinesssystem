import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { StudentChannelSetup } from "../../apps/dashboard/student-channel-setup.js";
import { OwnerChannelBindingService, type OwnerMetaOwnershipVerifier } from "../../integrations/whatsapp-cloud/owner-binding.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";

// v2.3.3 C: re-saving WABA credentials (for example a new App Secret) must keep the Connection ID of the
// existing binding; a Vault already orphaned by an older page is adopted only when everything matches.
// Synthetic only: local PGlite, stubbed Meta ownership check, fake WhatsApp transport, no network.
const origin = "https://binding-reuse.example.test";
const ids = { metaAppId: "10001", businessAccountId: "20001", wabaId: "30001", phoneNumberId: "40001" };
const secrets = { metaAppSecret: "synthetic-old-app-secret-123456", accessToken: "synthetic-token-123456",
  webhookVerifyToken: "synthetic-verify-123456" };

async function fixture() {
  const root = await mkdtemp(join(process.cwd(), ".binding-reuse-"));
  const database = await createTestDatabase();
  const companyId = randomUUID();
  await activateSyntheticPortableCompanyBrain(database, companyId);
  const setup = new StudentChannelSetup(database, root, origin);
  const verifier: OwnerMetaOwnershipVerifier = { async verify(input) {
    return { appId: input.metaAppId, businessAccountId: input.businessAccountId, wabaId: input.wabaId, phoneNumberId: input.phoneNumberId };
  } };
  // Meta ownership is stubbed (the real check calls Graph); everything else is the production code path.
  (setup.wabaManager as unknown as { bindingVerifier: OwnerMetaOwnershipVerifier }).bindingVerifier = verifier;
  const firstId = randomUUID();
  const form = { ...ids, graphApiVersion: "v99.0", webhookPublicUrl: `${origin}/webhooks/whatsapp`, ...secrets };
  await setup.saveWabaCredentials({ ...form, connectionId: firstId });
  assert.equal((await setup.wabaManager.createOwnerBinding()).outcome, "CREATED");
  const service = new OwnerChannelBindingService(database, setup.wabaVault, verifier);
  return { root, database, setup, service, firstId, form,
    rows: async () => (await database.query<{ id: string }>("SELECT id::text FROM whatsapp_channel_connections")).rows.map(row => row.id),
    close: async () => { await setup.stop(); await database.close(); await rm(root, { recursive: true, force: true }); } };
}

test("a new App Secret re-saved through the setup page keeps the Connection ID; step 2 and step 3 succeed", async () => {
  const f = await fixture();
  try {
    // The setup page posts a fresh random Connection ID with every save.
    await f.setup.saveWabaCredentials({ ...f.form, connectionId: randomUUID(), metaAppSecret: "synthetic-new-app-secret-654321" });
    assert.equal((await f.setup.wabaVault.status()).connectionId, f.firstId, "the existing ID is kept");
    assert.equal((await f.setup.wabaVault.configuration()).config.metaAppSecret, "synthetic-new-app-secret-654321");
    assert.equal((await f.setup.wabaManager.createOwnerBinding()).outcome, "EXACT_MATCH", "step 2");
    await f.setup.wabaManager.enableReceiveOnly();
    assert.equal((await f.setup.wabaVault.status()).state, "RECEIVE_ONLY", "step 3");
    assert.deepEqual(await f.rows(), [f.firstId]);
  } finally { await f.close(); }
});

test("a Vault already orphaned by an older page (new random ID) is ADOPTED, then Receive Only starts", async () => {
  const f = await fixture();
  try {
    const orphanId = randomUUID();
    await f.setup.wabaVault.save({ ...f.form, connectionId: orphanId, metaAppSecret: "synthetic-new-app-secret-654321" });
    assert.deepEqual(await f.service.bind(), { connectionId: f.firstId, outcome: "ADOPTED", state: "CONNECTED", transportMode: "PURE_CLOUD" });
    const status = await f.setup.wabaVault.status();
    assert.equal(status.connectionId, f.firstId, "the Vault now uses the existing binding's ID");
    assert.equal(status.state, "OFF");
    assert.equal((await f.setup.wabaVault.configuration()).config.metaAppSecret, "synthetic-new-app-secret-654321", "only the ID changed");
    assert.equal((await f.service.bind()).outcome, "EXACT_MATCH", "a second step 2 is an exact match");
    await f.setup.wabaManager.enableReceiveOnly();
    assert.equal((await f.setup.wabaVault.status()).state, "RECEIVE_ONLY");
    assert.deepEqual(await f.rows(), [f.firstId], "no second binding row");
  } finally { await f.close(); }
});

test("any identity difference, or a reply policy that is not OFF, stays a CONFLICT and changes nothing", async () => {
  for (const change of [{ phoneNumberId: "40002" }, { metaAppId: "10002" }, { businessAccountId: "20002" }]) {
    const f = await fixture();
    try {
      const orphanId = randomUUID();
      await f.setup.wabaVault.save({ ...f.form, ...change, connectionId: orphanId });
      await assert.rejects(f.service.bind(), /OWNER_CHANNEL_BINDING_CONFLICT/, JSON.stringify(change));
      assert.equal((await f.setup.wabaVault.status()).connectionId, orphanId, "the Vault is untouched");
      assert.deepEqual(await f.rows(), [f.firstId]);
    } finally { await f.close(); }
  }
  const f = await fixture();
  try {
    await f.database.query("UPDATE whatsapp_reply_policies SET mode='HUMAN_APPROVAL' WHERE connection_id=$1", [f.firstId]);
    const orphanId = randomUUID();
    await f.setup.wabaVault.save({ ...f.form, connectionId: orphanId });
    await assert.rejects(f.service.bind(), /OWNER_CHANNEL_BINDING_CONFLICT/);
    assert.equal((await f.setup.wabaVault.status()).connectionId, orphanId);
  } finally { await f.close(); }
});

test("a running channel is refused: no re-save, no binding, no re-key", async () => {
  const f = await fixture();
  try {
    await f.setup.wabaManager.enableReceiveOnly();
    await assert.rejects(f.setup.saveWabaCredentials({ ...f.form, connectionId: randomUUID() }), /OWNER_CHANNEL_ACTIVE_CONFIGURATION_IMMUTABLE/);
    await assert.rejects(f.setup.wabaManager.createOwnerBinding(), /OWNER_CHANNEL_BINDING_REQUIRES_OFF/);
    const loaded = await f.setup.wabaVault.configuration();
    await assert.rejects(f.setup.wabaVault.adoptConnectionId({ connectionId: loaded.connectionId, ...loaded.revision }, randomUUID()),
      /OWNER_CHANNEL_BINDING_REQUIRES_OFF/);
    assert.equal((await f.setup.wabaVault.status()).connectionId, f.firstId);
  } finally { await f.close(); }
});

// Reviewer 2 (P1): save / rotate / adopt share one Vault write lock, and adopt re-checks the exact record
// version (credentialId + plaintextSha256) it verified before writing.
test("a save that lands while step 2 is between ownership check and adopt refuses ADOPTED and changes nothing", async () => {
  const f = await fixture();
  try {
    const orphanId = randomUUID();
    await f.setup.wabaVault.save({ ...f.form, connectionId: orphanId });
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let verifying!: () => void;
    const started = new Promise<void>(resolve => { verifying = resolve; });
    const slowVerifier: OwnerMetaOwnershipVerifier = { async verify(input) {
      verifying(); await gate;
      return { appId: input.metaAppId, businessAccountId: input.businessAccountId, wabaId: input.wabaId, phoneNumberId: input.phoneNumberId };
    } };
    const binding = new OwnerChannelBindingService(f.database, f.setup.wabaVault, slowVerifier).bind();
    await started;
    // The Owner re-saves (another App Secret, same Connection ID) while step 2 is still verifying the previous
    // record. Checking the Connection ID alone would miss this; the record version check must not.
    await f.setup.wabaVault.save({ ...f.form, connectionId: orphanId, metaAppSecret: "synthetic-concurrent-secret-777777" });
    release();
    await assert.rejects(binding, /OWNER_CHANNEL_VAULT_CHANGED/);
    const after = await f.setup.wabaVault.configuration();
    assert.equal(after.connectionId, orphanId, "the concurrently saved, unverified record is not re-keyed");
    assert.equal(after.config.metaAppSecret, "synthetic-concurrent-secret-777777");
    assert.deepEqual(await f.rows(), [f.firstId]);
    assert.equal((await f.database.query<{ url: string }>("SELECT webhook_public_url AS url FROM whatsapp_channel_connections WHERE id=$1",
      [f.firstId])).rows[0]?.url, `${origin}/webhooks/whatsapp`, "the database transaction rolled back");
  } finally { await f.close(); }
});

test("save and adopt started together are serialized by the Vault lock in either order", async () => {
  const f = await fixture();
  try {
    const orphanId = randomUUID();
    await f.setup.wabaVault.save({ ...f.form, connectionId: orphanId });
    const stale = await f.setup.wabaVault.configuration();
    // save first, adopt queued right behind it with the version it read before: refused.
    const saving = f.setup.wabaVault.save({ ...f.form, connectionId: orphanId, metaAppSecret: "synthetic-racing-secret-888888" });
    const adopting = f.setup.wabaVault.adoptConnectionId({ connectionId: stale.connectionId, ...stale.revision }, f.firstId);
    const [saved, adopted] = await Promise.allSettled([saving, adopting]);
    assert.equal(saved.status, "fulfilled");
    assert.equal(adopted.status, "rejected");
    assert.match(String((adopted as PromiseRejectedResult).reason), /OWNER_CHANNEL_VAULT_CHANGED/);
    assert.equal((await f.setup.wabaVault.status()).connectionId, orphanId);
    // adopt first with the current version, then a re-save through the setup page: the adopted ID is kept.
    const current = await f.setup.wabaVault.configuration();
    const adoptFirst = f.setup.wabaVault.adoptConnectionId({ connectionId: current.connectionId, ...current.revision }, f.firstId);
    const resave = f.setup.saveWabaCredentials({ ...f.form, connectionId: randomUUID(), metaAppSecret: "synthetic-after-adopt-999999" });
    await Promise.all([adoptFirst, resave]);
    const final = await f.setup.wabaVault.configuration();
    assert.equal(final.connectionId, f.firstId);
    assert.equal(final.config.metaAppSecret, "synthetic-after-adopt-999999");
  } finally { await f.close(); }
});

// W6 (codeC): the site restarts after the re-save and before step 2. The re-saved record is OFF and keeps the
// Connection ID, so the binding row still holds the old webhook URL; the restart must not lock the channel.
const newOrigin = "https://binding-reuse-new.example.test";
function restarted(f: Awaited<ReturnType<typeof fixture>>, at: string) {
  const setup = new StudentChannelSetup(f.database, f.root, at);
  (setup.wabaManager as unknown as { bindingVerifier: OwnerMetaOwnershipVerifier }).bindingVerifier =
    (f.setup.wabaManager as unknown as { bindingVerifier: OwnerMetaOwnershipVerifier }).bindingVerifier;
  return setup;
}

test("W6: new domain, re-save, restart before step 2: not locked; step 2 reconfigures and step 3 starts", async () => {
  const f = await fixture();
  let moved: StudentChannelSetup | undefined, again: StudentChannelSetup | undefined;
  try {
    await f.setup.stop();
    moved = restarted(f, newOrigin);
    await moved.initialize();
    assert.equal((await moved.wabaStatus()).unavailableCode, "OWNER_CHANNEL_DOMAIN_CHANGED_RECONFIGURE_REQUIRED", "the new site asks for a re-save");
    await moved.saveWabaCredentials({ ...f.form, connectionId: randomUUID(), webhookPublicUrl: `${newOrigin}/webhooks/whatsapp` });
    assert.equal((await moved.wabaVault.status()).connectionId, f.firstId);
    await moved.stop();

    again = restarted(f, newOrigin); // the restart between the re-save and step 2
    await again.initialize();
    const after = await again.wabaStatus();
    assert.equal(after.unavailableCode, null, "the channel is not locked");
    assert.equal(after.status.state, "OFF");
    assert.equal(again.channel(), undefined, "nothing runs before step 2");
    await assert.rejects(again.wabaManager.enableReceiveOnly(), /OWNER_CHANNEL_BINDING_MISMATCH/, "step 3 still needs step 2");
    assert.equal((await again.wabaMutate(() => again!.wabaManager.createOwnerBinding())).outcome, "RECONFIGURED", "step 2");
    await again.wabaMutate(() => again!.wabaManager.enableReceiveOnly());
    assert.equal((await again.wabaVault.status()).state, "RECEIVE_ONLY", "step 3");
    assert.deepEqual(await f.rows(), [f.firstId]);
    assert.equal((await f.database.query<{ url: string }>("SELECT webhook_public_url AS url FROM whatsapp_channel_connections WHERE id=$1",
      [f.firstId])).rows[0]?.url, `${newOrigin}/webhooks/whatsapp`);
  } finally { await moved?.stop(); await again?.stop(); await f.close(); }
});

test("W6: a new App Secret, restart before step 2: not locked; step 2 is an exact match", async () => {
  const f = await fixture();
  let again: StudentChannelSetup | undefined;
  try {
    await f.setup.saveWabaCredentials({ ...f.form, connectionId: randomUUID(), metaAppSecret: "synthetic-new-app-secret-654321" });
    await f.setup.stop();
    again = restarted(f, origin);
    await again.initialize();
    assert.equal((await again.wabaStatus()).unavailableCode, null);
    assert.equal((await again.wabaMutate(() => again!.wabaManager.createOwnerBinding())).outcome, "EXACT_MATCH");
  } finally { await again?.stop(); await f.close(); }
});

test("W6: after a restart, an identity mismatch or a binding from another company still locks the channel", async () => {
  for (const [column, value] of [["waba_id", "39999"], ["meta_app_id", "19999"], ["company_id", randomUUID()]] as const) {
    const f = await fixture();
    let again: StudentChannelSetup | undefined;
    try {
      await f.setup.stop();
      await f.database.query(`UPDATE whatsapp_channel_connections SET ${column}=$2,webhook_public_url=$3 WHERE id=$1`,
        [f.firstId, value, "https://elsewhere.example.test/webhooks/whatsapp"]);
      again = restarted(f, origin);
      await again.initialize();
      assert.equal((await again.wabaStatus()).unavailableCode, "OWNER_CHANNEL_SUPPORT_REVIEW_REQUIRED", column);
      await assert.rejects(again.saveWabaCredentials(f.form), /OWNER_CHANNEL_SUPPORT_REVIEW_REQUIRED/, column);
      await assert.rejects(again.wabaMutate(async () => undefined), /OWNER_CHANNEL_SUPPORT_REVIEW_REQUIRED/, column);
    } finally { await again?.stop(); await f.close(); }
  }
});
