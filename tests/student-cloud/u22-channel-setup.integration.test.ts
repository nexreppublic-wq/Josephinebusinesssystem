import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request as httpRequest } from "node:http";
import { join } from "node:path";
import test from "node:test";

import { createDashboardServer } from "../../apps/dashboard/server.js";
import { StudentChannelSetup } from "../../apps/dashboard/student-channel-setup.js";
import { createProductionPreviewServer } from "../../apps/dashboard/production-server.js";
import { PreviewOwnerAuth, cloudOwnerScryptV1 } from "../../apps/dashboard/preview-owner-auth.js";
import { AssetService } from "../../core/assets/asset-service.js";
import { LocalPrivateFilesystemAdapter } from "../../integrations/storage/local-filesystem.adapter.js";
import { OwnerMetaAdsReadManager } from "../../integrations/meta-ads/owner-meta-ads-manager.js";
import { OwnerMetaAdsVault } from "../../integrations/meta-ads/owner-meta-ads-vault.js";
import { currentStudentMetaAdsBinding } from "../../integrations/meta-ads/student-controlled-write-vault.js";
import { OwnerChannelVault } from "../../integrations/whatsapp-cloud/owner-channel-vault.js";
import { OwnerChannelBindingService } from "../../integrations/whatsapp-cloud/owner-binding.js";
import { BookingService } from "../../deploy/railway/classroom/booking.js";
import { initializeFreshClassroomBookingBaseline } from "../../deploy/railway/classroom/baseline.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";

const firstOrigin = "https://student-old.example.test";
const nextOrigin = "https://student-new.example.test";
const wabaSecrets = {
  metaAppSecret: "synthetic-student-meta-secret-12345",
  accessToken: "synthetic-student-waba-token-12345",
  webhookVerifyToken: "synthetic-student-verify-token-12345",
};
const metaSecrets = {
  metaAdsAppSecret: "synthetic-student-ads-secret-12345",
  systemUserAccessToken: "synthetic-student-ads-token-12345",
};

test("U22 domain change stays fail-closed until an explicit re-save; no automatic migration occurs", async () => {
  const database = await createTestDatabase();
  const root = await mkdtemp(join(process.cwd(), ".u22-vault-"));
  try {
    await activateSyntheticPortableCompanyBrain(database, randomUUID());
    const binding = await currentStudentMetaAdsBinding(database);
    assert.ok(binding);

    const vaultRoot = join(root, "channel-vault-v1");
    const wabaKey = join(vaultRoot, "waba.key");
    const wabaRecord = join(vaultRoot, "waba.json");
    const connectionId = randomUUID();
    const firstWaba = new OwnerChannelVault(wabaKey, wabaRecord, firstOrigin);
    await firstWaba.save({ connectionId, metaAppId: "10001", businessAccountId: "20001",
      wabaId: "30001", phoneNumberId: "40001", graphApiVersion: "v99.0",
      webhookPublicUrl: `${firstOrigin}/webhooks/whatsapp`, ...wabaSecrets });
    assert.equal((await firstWaba.status()).state, "OFF");
    const wabaBytes = await readFile(wabaRecord, "utf8");
    for (const secret of Object.values(wabaSecrets)) assert.equal(wabaBytes.includes(secret), false);
    const originalWabaBytes = await readFile(wabaRecord, "utf8");

    const metaKey = join(vaultRoot, "meta-ads.key");
    const metaRecord = join(vaultRoot, "meta-ads.json");
    const firstMeta = new OwnerMetaAdsVault(metaKey, metaRecord, firstOrigin, binding!);
    const manager = new OwnerMetaAdsReadManager(database, firstMeta);
    await manager.saveCredentials({ metaAdsAppId: "50001", businessId: "60001", adAccountId: "act_70001",
      graphApiVersion: "v99.0", expectedCurrency: "MYR", expectedTimezone: "Asia/Kuala_Lumpur", ...metaSecrets });
    assert.equal((await manager.status()).state, "OFF");
    const metaBytes = await readFile(metaRecord, "utf8");
    for (const secret of Object.values(metaSecrets)) assert.equal(metaBytes.includes(secret), false);
    const originalMetaBytes = await readFile(metaRecord, "utf8");

    const setup = new StudentChannelSetup(database, vaultRoot, nextOrigin);
    await setup.initialize();
    assert.equal((await setup.wabaStatus()).unavailableCode, "OWNER_CHANNEL_DOMAIN_CHANGED_RECONFIGURE_REQUIRED");
    assert.equal((await setup.metaStatus()).unavailableCode, "OWNER_META_ADS_DOMAIN_CHANGED_RECONFIGURE_REQUIRED");
    await assert.rejects(setup.emergencyDisableWaba(), /OWNER_CHANNEL_DOMAIN_CHANGED_RECONFIGURE_REQUIRED/);
    await assert.rejects(setup.wabaMutate(() => setup.wabaManager.enableReceiveOnly()),
      /OWNER_CHANNEL_DOMAIN_CHANGED_RECONFIGURE_REQUIRED/);
    assert.equal(await readFile(wabaRecord, "utf8"), originalWabaBytes);
    assert.equal(await readFile(metaRecord, "utf8"), originalMetaBytes);

    await assert.rejects(setup.wabaVault.migrateToCurrentOrigin(),
      /OWNER_CHANNEL_AUTOMATIC_DOMAIN_MIGRATION_DISABLED/);
    const changedMetaVault = new OwnerMetaAdsVault(metaKey, metaRecord, nextOrigin, binding!);
    await assert.rejects(changedMetaVault.migrateToCurrentOrigin(),
      /OWNER_META_ADS_AUTOMATIC_DOMAIN_MIGRATION_DISABLED/);
    assert.equal(await readFile(wabaRecord, "utf8"), originalWabaBytes);
    assert.equal(await readFile(metaRecord, "utf8"), originalMetaBytes);

    await setup.saveWabaCredentials({ connectionId: randomUUID(), metaAppId: "10001", businessAccountId: "20001",
      wabaId: "30001", phoneNumberId: "40001", graphApiVersion: "v99.0",
      webhookPublicUrl: `${nextOrigin}/webhooks/whatsapp`, ...wabaSecrets });
    const reconfiguredWaba = await setup.wabaVault.configuration();
    assert.equal(reconfiguredWaba.connectionId, connectionId);
    assert.equal(reconfiguredWaba.state, "OFF");
    assert.equal(reconfiguredWaba.config.webhookPublicUrl, `${nextOrigin}/webhooks/whatsapp`);

    await setup.saveMetaCredentials({ metaAdsAppId: "50001", businessId: "60001", adAccountId: "act_70001",
      graphApiVersion: "v99.0", expectedCurrency: "MYR", expectedTimezone: "Asia/Kuala_Lumpur", ...metaSecrets });
    assert.equal((await setup.metaStatus()).unavailableCode, null);
    assert.equal((await setup.metaStatus()).status.state, "OFF");
    await setup.stop();
  } finally {
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("U22 initialization leaves an existing v2.2 private-config payload untouched", async () => {
  const database = await createTestDatabase();
  const root = await mkdtemp(join(process.cwd(), ".u22-v22-volume-"));
  try {
    const privateRoot = join(root, "private-config");
    const sentinel = join(privateRoot, "legacy-v22-sentinel.json");
    await mkdir(privateRoot, { recursive: true });
    await writeFile(sentinel, '{"format":2,"preserve":true}\n');
    const setup = new StudentChannelSetup(database, join(privateRoot, "channel-vault-v1"), nextOrigin,
      work => work(), join(privateRoot, "meta-ads-controlled-write-v1"));
    await setup.initialize();
    assert.equal(await readFile(sentinel, "utf8"), '{"format":2,"preserve":true}\n');
    await assert.rejects(setup.metaManager(), /OWNER_META_ADS_ACTIVE_BRAIN_REQUIRED/);
    await setup.stop();
  } finally {
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("U22 isolates corrupt Vaults and binding mismatches from Student Cloud startup", async t => {
  async function prepared() {
    const database = await createTestDatabase();
    const root = await mkdtemp(join(process.cwd(), ".u22-isolation-"));
    const brain = await activateSyntheticPortableCompanyBrain(database, randomUUID());
    const vaultRoot = join(root, "channel-vault-v1");
    const vault = new OwnerChannelVault(join(vaultRoot, "waba.key"), join(vaultRoot, "waba.json"), nextOrigin);
    const input = { connectionId: randomUUID(), metaAppId: "10001", businessAccountId: "20001", wabaId: "30001",
      phoneNumberId: "40001", graphApiVersion: "v99.0", webhookPublicUrl: `${nextOrigin}/webhooks/whatsapp`, ...wabaSecrets };
    await vault.save(input);
    return { database, root, brain, vaultRoot, vault, input };
  }
  async function closes(f: Awaited<ReturnType<typeof prepared>>) {
    await f.database.close();
    await rm(f.root, { recursive: true, force: true });
  }
  async function assertIsolated(f: Awaited<ReturnType<typeof prepared>>) {
    const setup = new StudentChannelSetup(f.database, f.vaultRoot, nextOrigin);
    await setup.initialize();
    assert.equal((await setup.wabaStatus()).unavailableCode, "OWNER_CHANNEL_SUPPORT_REVIEW_REQUIRED");
    await assert.rejects(setup.emergencyDisableWaba(), /OWNER_CHANNEL_SUPPORT_REVIEW_REQUIRED/);
    await assert.rejects(setup.saveWabaCredentials(f.input), /OWNER_CHANNEL_SUPPORT_REVIEW_REQUIRED/);
    await setup.stop();
  }

  await t.test("corrupt JSON", async () => {
    const f = await prepared();
    try { await writeFile(join(f.vaultRoot, "waba.json"), "{not-json\n"); await assertIsolated(f); }
    finally { await closes(f); }
  });
  await t.test("wrong key or AAD", async () => {
    const f = await prepared();
    try { await writeFile(join(f.vaultRoot, "waba.key"), randomBytes(32)); await assertIsolated(f); }
    finally { await closes(f); }
  });
  await t.test("symbolic or multi-link record", async () => {
    const linkedRecord = join(process.cwd(), "node_modules", "typescript", "package.json");
    const vault = new OwnerChannelVault(join(process.cwd(), "node_modules", "typescript", "synthetic.key"), linkedRecord, nextOrigin);
    // A junction-backed dependency tree rejects at the ancestor boundary;
    // an ordinary copied dependency tree reaches the foreign JSON record and
    // rejects its strict Vault envelope. Both outcomes are fail-closed.
    await assert.rejects(vault.status(), /OWNER_CHANNEL_VAULT_(?:DIRECTORY|RECORD)_INVALID/);
  });
  await t.test("database binding mismatch", async () => {
    const f = await prepared();
    try {
      await new OwnerChannelBindingService(f.database, f.vault, { async verify() {
        return { appId: f.input.metaAppId, businessAccountId: f.input.businessAccountId,
          wabaId: f.input.wabaId, phoneNumberId: f.input.phoneNumberId };
      } }).bind();
      // An identity mismatch (here the WABA ID) stays isolated. A row that differs only in the webhook URL of an
      // OFF record is the re-save-before-step-2 state (W6): not locked, step 2 re-verifies and reconfigures it
      // (tests/whatsapp-channel/student-binding-reuse.integration.test.ts).
      await f.database.query("UPDATE whatsapp_channel_connections SET waba_id=$2,webhook_public_url=$3 WHERE id=$1",
        [f.input.connectionId, "39999", `${firstOrigin}/webhooks/whatsapp`]);
      await assertIsolated(f);
    } finally { await closes(f); }
  });
  await t.test("binding from an old active Brain", async () => {
    const f = await prepared();
    try {
      await new OwnerChannelBindingService(f.database, f.vault, { async verify() {
        return { appId: f.input.metaAppId, businessAccountId: f.input.businessAccountId,
          wabaId: f.input.wabaId, phoneNumberId: f.input.phoneNumberId };
      } }).bind();
      await f.database.query("UPDATE whatsapp_channel_connections SET company_id=$2 WHERE id=$1",
        [f.input.connectionId, randomUUID()]);
      await assertIsolated(f);
    } finally { await closes(f); }
  });
});

test("U22 isolates a corrupt Meta vault while the main composition remains startable", async () => {
  const database = await createTestDatabase();
  const root = await mkdtemp(join(process.cwd(), ".u22-meta-isolation-"));
  try {
    await activateSyntheticPortableCompanyBrain(database, randomUUID());
    const binding = await currentStudentMetaAdsBinding(database);
    assert.ok(binding);
    const vaultRoot = join(root, "channel-vault-v1");
    const manager = new OwnerMetaAdsReadManager(database,
      new OwnerMetaAdsVault(join(vaultRoot, "meta-ads.key"), join(vaultRoot, "meta-ads.json"), nextOrigin, binding!));
    await manager.saveCredentials({ metaAdsAppId: "50001", businessId: "60001", adAccountId: "70001",
      graphApiVersion: "v99.0", expectedCurrency: "MYR", expectedTimezone: "Asia/Kuala_Lumpur", ...metaSecrets });
    await writeFile(join(vaultRoot, "meta-ads.json"), "{broken-json\n");
    const setup = new StudentChannelSetup(database, vaultRoot, nextOrigin);
    await setup.initialize();
    assert.equal((await setup.metaStatus()).unavailableCode, "OWNER_META_ADS_RECONFIGURATION_REQUIRED");
    assert.equal((await setup.wabaStatus()).unavailableCode, null);
    await assert.rejects(setup.metaManager(), /Meta read operation could not be completed/);
    await setup.stop();
  } finally {
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("U22 isolates an enabled WABA runtime failure while core health, Dashboard, Booking, and four employees stay available", async () => {
  const database = await createTestDatabase();
  const root = await mkdtemp(join(process.cwd(), ".u22-waba-readiness-"));
  const vaultRoot = join(root, "channel-vault-v1");
  const vault = new OwnerChannelVault(join(vaultRoot, "waba.key"), join(vaultRoot, "waba.json"), nextOrigin);
  const input = { connectionId: randomUUID(), metaAppId: "10001", businessAccountId: "20001", wabaId: "30001",
    phoneNumberId: "40001", graphApiVersion: "v99.0", webhookPublicUrl: `${nextOrigin}/webhooks/whatsapp`, ...wabaSecrets };
  await activateSyntheticPortableCompanyBrain(database, randomUUID());
  await vault.save(input);
  await new OwnerChannelBindingService(database, vault, { async verify() {
    return { appId: input.metaAppId, businessAccountId: input.businessAccountId,
      wabaId: input.wabaId, phoneNumberId: input.phoneNumberId };
  } }).bind();
  await vault.setState("CONTROLLED_AI", "60123456789");
  const encryptedBeforeFailure = await readFile(join(vaultRoot, "waba.json"), "utf8");

  const setup = new StudentChannelSetup(database, vaultRoot, nextOrigin);
  await setup.initialize();
  assert.equal((await setup.wabaStatus()).unavailableCode,
    "OWNER_CHANNEL_RUNTIME_START_FAILED_EMERGENCY_OFF_AVAILABLE");
  assert.equal(setup.channel(), undefined);
  await assert.rejects(setup.wabaMutate(() => setup.wabaManager.enableReceiveOnly()),
    /OWNER_CHANNEL_RUNTIME_START_FAILED_EMERGENCY_OFF_AVAILABLE/);
  await assert.rejects(setup.saveWabaCredentials(input),
    /OWNER_CHANNEL_RUNTIME_START_FAILED_EMERGENCY_OFF_AVAILABLE/);
  assert.equal(await readFile(join(vaultRoot, "waba.json"), "utf8"), encryptedBeforeFailure);

  const auth = new PreviewOwnerAuth({ username: "synthetic-owner", passwordSalt: Buffer.alloc(16),
    passwordHash: Buffer.alloc(64), scrypt: cloudOwnerScryptV1, publicOrigin: nextOrigin });
  const healthServer = createProductionPreviewServer(database, auth,
    new AssetService(database, new LocalPrivateFilesystemAdapter(join(root, "assets"))),
    undefined, undefined, undefined, undefined, undefined, undefined, setup,
    { liveness: async () => undefined, readiness: async () => undefined });
  const dashboardServer = createDashboardServer(database, undefined, {
    productionMode: true,
    ownerAuthorized: () => true,
    cloudConfiguration: { db: database, gate: {
      hasReadOnlyOperation: true,
      async run<T>(work: () => Promise<T>) { return work(); },
      async runReadOnly<T>(_queryId: string, work: () => Promise<T>) { return work(); },
      license: { assertReady() {} },
    } } as never,
    studentChannelSetup: setup,
  });
  const webhookServer = createServer((request, response) => { void setup.handleWebhook(request, response); });
  try {
    for (const server of [healthServer, dashboardServer, webhookServer]) {
      await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
    }
    const healthAddress = healthServer.address(); assert.ok(healthAddress && typeof healthAddress === "object");
    const healthBase = `http://127.0.0.1:${healthAddress.port}`;
    assert.equal((await fetch(`${healthBase}/livez`)).status, 200);
    assert.equal((await fetch(`${healthBase}/healthz`)).status, 200);

    const dashboardAddress = dashboardServer.address(); assert.ok(dashboardAddress && typeof dashboardAddress === "object");
    const dashboardBase = `http://127.0.0.1:${dashboardAddress.port}`;
    assert.equal((await fetch(`${dashboardBase}/`)).status, 200);
    const channelPage = await fetch(`${dashboardBase}/owner/channel-setup`);
    assert.equal(channelPage.status, 200);
    const channelHtml = await channelPage.text();
    assert.match(channelHtml, /OWNER_CHANNEL_RUNTIME_START_FAILED_EMERGENCY_OFF_AVAILABLE/);
    assert.match(channelHtml, /main system remains available/);
    assert.match(channelHtml, /Emergency OFF/);
    for (const employee of ["marketing-manager", "brand-ambassador", "ads-specialist", "sales-consultant"]) {
      assert.equal((await fetch(`${dashboardBase}/api/employees/${employee}`)).status, 200, employee);
    }
    await initializeFreshClassroomBookingBaseline(database);
    const booking = new BookingService(database, () => undefined);
    const created = await booking.create({ requestId: randomUUID(), serviceName: "Synthetic consultation",
      contactName: "Synthetic student", startsAt: "2030-01-01T01:00:00Z", endsAt: "2030-01-01T02:00:00Z",
      timezone: "Asia/Singapore", notes: "synthetic", ownerConfirmed: true });
    assert.equal((await booking.get(created.id)).id, created.id);

    const webhookAddress = webhookServer.address(); assert.ok(webhookAddress && typeof webhookAddress === "object");
    const webhook = await fetch(`http://127.0.0.1:${webhookAddress.port}/webhooks/whatsapp`, { method: "POST" });
    assert.equal(webhook.status, 409);
    assert.deepEqual(await webhook.json(), { code: "OWNER_CHANNEL_RUNTIME_START_FAILED_EMERGENCY_OFF_AVAILABLE" });

    const disabledResponse = await new Promise<{ status: number; location: string | undefined }>((resolve, reject) => {
      const body = "action=disable";
      const outgoing = httpRequest({ hostname: "127.0.0.1", port: dashboardAddress.port,
        path: "/owner/channel-setup", method: "POST", headers: { host: "student-new.example.test",
          origin: nextOrigin, "sec-fetch-site": "same-origin", "content-type": "application/x-www-form-urlencoded",
          "content-length": Buffer.byteLength(body) } }, incoming => {
        incoming.resume();
        incoming.once("end", () => resolve({ status: incoming.statusCode ?? 0,
          location: typeof incoming.headers.location === "string" ? incoming.headers.location : undefined }));
      });
      outgoing.once("error", reject);
      outgoing.end(body);
    });
    assert.equal(disabledResponse.status, 303);
    assert.equal(disabledResponse.location, "/owner/channel-setup?result=OWNER_CHANNEL_DISABLED");
    const disabled = await setup.wabaStatus();
    assert.equal(disabled.unavailableCode, null);
    assert.equal(disabled.status.state, "OFF");
  } finally {
    for (const server of [healthServer, dashboardServer, webhookServer]) {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
    await setup.stop();
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("U22 page is behind Owner auth and License, saves encrypted credentials, and stays OFF", async () => {
  const database = await createTestDatabase();
  const root = await mkdtemp(join(process.cwd(), ".u22-http-"));
  let authorized = false;
  let licensed = false;
  const setup = new StudentChannelSetup(database, join(root, "channel-vault-v1"), nextOrigin);
  const cloudConfiguration = { db: database, gate: {
    async run<T>(work: () => Promise<T>) { return work(); },
    license: { assertReady() {
      if (!licensed) throw new Error("SYNTHETIC_LICENSE_BLOCKED");
    } },
  } };
  const server = createDashboardServer(database, undefined, {
    productionMode: true,
    ownerAuthorized: () => authorized,
    cloudConfiguration: cloudConfiguration as never,
    studentChannelSetup: setup,
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const url = `http://127.0.0.1:${address.port}/owner/channel-setup`;
    const headers = { host: "student-new.example.test" };

    let response = await fetch(url, { headers });
    assert.equal(response.status, 403);
    assert.equal((await response.json() as { code: string }).code, "CLOUD_OWNER_AUTH_REQUIRED");

    authorized = true;
    response = await fetch(url, { headers });
    assert.equal(response.status, 403);
    assert.equal((await response.json() as { code: string }).code, "STUDENT_LICENSE_REQUIRED");

    licensed = true;
    response = await fetch(url, { headers });
    assert.equal(response.status, 200);
    const page = await response.text();
    assert.match(page, /Meta Ads READ setup/);
    assert.match(page, /Controlled Meta Ads Write/);
    assert.match(page, /Connection identity is created automatically/);
    assert.doesNotMatch(page, /name="connectionId" required/);

    const form = new URLSearchParams({ action: "save", connectionId: randomUUID(), metaAppId: "10001",
      businessAccountId: "20001", wabaId: "30001", phoneNumberId: "40001", graphApiVersion: "v99.0",
      webhookPublicUrl: `${nextOrigin}/webhooks/whatsapp`, ...wabaSecrets });
    const post = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const body = form.toString();
      const outgoing = httpRequest({ hostname: "127.0.0.1", port: address.port, path: "/owner/channel-setup",
        method: "POST", headers: { host: "student-new.example.test", origin: nextOrigin,
          "sec-fetch-site": "same-origin", "content-type": "application/x-www-form-urlencoded",
          "content-length": Buffer.byteLength(body) } }, incoming => {
        const chunks: Buffer[] = [];
        incoming.on("data", chunk => chunks.push(Buffer.from(chunk)));
        incoming.once("end", () => resolve({ status: incoming.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
      });
      outgoing.once("error", reject);
      outgoing.end(body);
    });
    assert.equal(post.status, 303, post.body);
    assert.equal((await setup.wabaVault.status()).state, "OFF");
    const record = await readFile(join(root, "channel-vault-v1", "waba.json"), "utf8");
    for (const secret of Object.values(wabaSecrets)) {
      assert.equal(record.includes(secret), false);
      assert.equal(post.body.includes(secret), false);
    }
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await setup.stop();
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
});
