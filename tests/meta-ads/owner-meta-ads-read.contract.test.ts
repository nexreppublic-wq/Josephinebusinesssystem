import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { createTestDatabase } from "../helpers/workflow-test-context.js";
import { OwnerMetaAdsVault } from "../../integrations/meta-ads/owner-meta-ads-vault.js";
import { OwnerMetaAdsReadManager } from "../../integrations/meta-ads/owner-meta-ads-manager.js";
import { OfflineMetaReadConnector } from "../../integrations/meta-ads/read-connector.js";
import { assertMetaCapability } from "../../integrations/meta-ads/performance-service.js";

const origin = "https://owner-meta-read.example.test";
const appSecret = "synthetic-meta-ads-app-secret-only";
const accessToken = "synthetic-meta-ads-system-user-token-only";
const input = { metaAdsAppId: "10001", businessId: "20001", adAccountId: "act_30001", graphApiVersion: "v99.0",
  expectedCurrency: "MYR", expectedTimezone: "Asia/Kuala_Lumpur", metaAdsAppSecret: appSecret, systemUserAccessToken: accessToken };

async function fixture() {
  const database = await createTestDatabase(), root = await mkdtemp(join(process.cwd(), ".owner-meta-ads-"));
  const workspaceId = (await database.query<{ id: string }>("SELECT id FROM meta_workspaces WHERE deployment_default=true")).rows[0]!.id;
  const binding = { workspaceId, companyId: randomUUID(), activeVersionId: randomUUID() };
  const keyPath = join(root, "private", "owner-meta-ads-vault.key"), recordPath = join(root, "private", "owner-meta-ads-vault.json");
  const vault = new OwnerMetaAdsVault(keyPath, recordPath, origin, binding), manager = new OwnerMetaAdsReadManager(database, vault);
  return { database, root, binding, keyPath, recordPath, vault, manager };
}

test("dedicated Meta Ads vault stores no plaintext, remains OFF and never exposes secrets", async () => {
  const f = await fixture();
  try {
    const status = await f.manager.saveCredentials(input);
    assert.equal(status.state, "OFF"); assert.equal(status.writeCapability, false); assert.equal(status.secretValuesReturned, false);
    assert.equal(status.publicIdentifiers?.adAccountId, "30001"); assert.equal(status.boundWorkspaceId, f.binding.workspaceId);
    const record = await readFile(f.recordPath, "utf8"), key = await readFile(f.keyPath);
    assert.equal(key.length, 32); assert.ok(!record.includes(appSecret)); assert.ok(!record.includes(accessToken));
    assert.ok(!record.includes(f.binding.workspaceId)); assert.ok(!record.includes(f.binding.companyId));
    await assert.rejects(f.vault.withToken({ workspaceId: f.binding.workspaceId, connectionId: status.connectionId!, referenceId: status.referenceId! }, async () => true));
    const reference = await f.database.query<{ backend: string }>("SELECT backend FROM meta_credential_references");
    assert.equal(reference.rows[0]?.backend, "SECRET_SERVICE");
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("explicit READ_ONLY permits only exact workspace/connection/reference and fixed-origin GET connector", async () => {
  const f = await fixture();
  try {
    const saved = await f.manager.saveCredentials(input); await f.manager.enableReadOnly();
    const urls: URL[] = [];
    const transport: typeof fetch = async (raw, init) => {
      const url = new URL(String(raw)); urls.push(url); assert.equal(url.origin, "https://graph.facebook.com");
      assert.equal(init?.method, "GET"); assert.equal((init?.headers as Record<string, string>).Authorization, `Bearer ${accessToken}`);
      assert.equal(url.searchParams.has("access_token"), false); return Response.json({ data: [{ id: "40001", name: "Synthetic" }] });
    };
    const connection = (await f.manager.repository.connection(f.binding.workspaceId))!;
    const connector = new OfflineMetaReadConnector(f.vault, transport);
    assert.equal((await connector.read(connection, "campaigns")).length, 1); assert.equal(urls.length, 1);
    await assert.rejects(f.vault.withToken({ workspaceId: randomUUID(), connectionId: saved.connectionId!, referenceId: saved.referenceId! }, async () => true));
    assert.throws(() => assertMetaCapability("ads-specialist", "META_WRITE"));
    await f.manager.disable(); assert.equal((await f.manager.status()).state, "OFF");
    await assert.rejects(connector.read(connection, "campaigns"));
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("vault binding, integrity and idempotent account ownership fail closed", async () => {
  const f = await fixture();
  try {
    const first = await f.manager.saveCredentials(input); const second = await f.manager.saveCredentials(input);
    assert.equal(second.connectionId, first.connectionId); assert.equal(second.referenceId, first.referenceId);
    await assert.rejects(f.manager.saveCredentials({ ...input, adAccountId: "99999" }));
    const other = new OwnerMetaAdsVault(f.keyPath, f.recordPath, origin, { ...f.binding, companyId: randomUUID() });
    await assert.rejects(other.status(), /OWNER_META_ADS_VAULT_INTEGRITY_FAILED|OWNER_META_ADS_BINDING_MISMATCH/);
    const envelope = JSON.parse(await readFile(f.recordPath, "utf8")); envelope.authTag = Buffer.alloc(16).toString("base64");
    await writeFile(f.recordPath, `${JSON.stringify(envelope)}\n`); await assert.rejects(f.vault.status(), /OWNER_META_ADS_VAULT_INTEGRITY_FAILED/);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("Meta READ save failure compensates database state to OFF and a later save can succeed", async () => {
  const f = await fixture();
  try {
    const original = f.vault.save.bind(f.vault);
    const mutable = f.vault as OwnerMetaAdsVault & { save: OwnerMetaAdsVault["save"] };
    mutable.save = async () => { throw new Error("SYNTHETIC_DISK_WRITE_FAILED"); };
    await assert.rejects(f.manager.saveCredentials(input), /SYNTHETIC_DISK_WRITE_FAILED/);
    const failed = await f.manager.repository.connection(f.binding.workspaceId);
    assert.equal(failed?.status, "NOT_CONNECTED");
    assert.equal(failed?.readCapability, false);
    mutable.save = original;
    const saved = await f.manager.saveCredentials(input);
    assert.equal(saved.state, "OFF");
    assert.equal(saved.writeCapability, false);
  } finally { await f.database.close(); await rm(f.root, { recursive: true, force: true }); }
});

test("Meta Ads and WABA credentials use independent vault names and write routes remain absent", async () => {
  const metaVault = await readFile(new URL("../../integrations/meta-ads/owner-meta-ads-vault.ts", import.meta.url), "utf8");
  const wabaVault = await readFile(new URL("../../integrations/whatsapp-cloud/owner-channel-vault.ts", import.meta.url), "utf8");
  const http = await readFile(new URL("../../apps/dashboard/meta-http.ts", import.meta.url), "utf8");
  assert.ok(metaVault.includes("metaAdsAppSecret")); assert.ok(!metaVault.includes("META_APP_SECRET"));
  assert.ok(wabaVault.includes("metaAppSecret")); assert.ok(!wabaVault.includes("metaAdsAppSecret"));
  assert.ok(!http.includes("/api/meta/campaign/create")); assert.ok(!http.includes("/api/meta/ad/create"));
  assert.ok(http.includes("writeCapability:false"));
  assert.match(http, /url\.pathname==='\/api\/meta\/connection'.*ownerMetaAdsManager.*INVALID_INPUT/);
  assert.match(http, /url\.pathname==='\/api\/meta\/oauth\/callback'.*ownerMetaAdsManager.*AUTHORIZATION_NOT_ENABLED/s);
});
