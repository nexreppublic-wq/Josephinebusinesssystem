import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { createDashboardServer } from "../../apps/dashboard/server.js";
import { StudentChannelSetup } from "../../apps/dashboard/student-channel-setup.js";
import { OpenAIProviderConnectionService } from "../../core/provider-connection/openai-provider-connection.service.js";
import { OwnerMetaAdsControlledWriteManager } from "../../integrations/meta-ads/owner-controlled-write.js";
import { currentStudentMetaAdsBinding } from "../../integrations/meta-ads/student-controlled-write-vault.js";
import { canonicalJson } from "../../integrations/meta-ads/write-execution/contracts.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";

const publicOrigin = "https://student-optional.example.test";

async function listen(server: ReturnType<typeof createDashboardServer>) {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}

async function close(server: ReturnType<typeof createDashboardServer>) {
  await new Promise<void>(resolve => server.close(() => resolve()));
}

function cloudConfiguration(database: Awaited<ReturnType<typeof createTestDatabase>>) {
  return { db: database, gate: {
    async run<T>(work: () => Promise<T>) { return work(); },
    license: { assertReady() {} },
  } } as never;
}

test("corrupt OpenAI Vault disables employee provider but Owner repair UI still starts", async () => {
  const database = await createTestDatabase();
  const environment: Record<string, string | undefined> = {};
  const credentialId = randomUUID();
  try {
    await database.query(`INSERT INTO openai_provider_connections(
      singleton,status,credential_source,credential_id,ciphertext,nonce,auth_tag,
      key_fingerprint_sha256,masked_hint,model_policy,updated_at
    ) VALUES(true,'CONNECTED','LOCAL_ENCRYPTED_VAULT',$1,'AAAA','AAAA','AAAA',$2,'sk-...0000','SYSTEM_ROUTING',$3)`,
    [credentialId, "0".repeat(64), new Date().toISOString()]);
    const provider = new OpenAIProviderConnectionService(database, {
      environment,
      keyProvider: async () => randomBytes(32),
      fetchImplementation: async () => { assert.fail("No Provider network expected"); },
    });
    assert.equal(await provider.hydrateRuntimeEnvironment(), false);
    assert.equal((await provider.status()).status, "UNKNOWN");
    assert.equal(environment.AI_PROVIDER_API_KEY, undefined);

    const server = createDashboardServer(database, undefined, {
      productionMode: true,
      ownerAuthorized: () => true,
      cloudConfiguration: cloudConfiguration(database),
      openAIProviderConnection: provider,
    });
    try {
      const base = await listen(server);
      const response = await fetch(`${base}/`, { headers: { host: "student-optional.example.test" } });
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type") ?? "", /text\/html/);
    } finally { await close(server); }
  } finally { await database.close(); }
});

test("corrupt Meta controlled-write control or proposal remains OFF while main system starts", async t => {
  for (const failure of ["control", "proposal"] as const) {
    await t.test(failure, async () => {
      const database = await createTestDatabase();
      const root = await mkdtemp(join(process.cwd(), ".optional-meta-write-"));
      const vaultRoot = join(root, "channel-vault-v1");
      const controlledRoot = join(root, "meta-ads-controlled-write-v1");
      const setup = new StudentChannelSetup(database, vaultRoot, publicOrigin, work => work(), controlledRoot);
      try {
        await activateSyntheticPortableCompanyBrain(database, randomUUID());
        const binding = await currentStudentMetaAdsBinding(database);
        assert.ok(binding);
        const bindingHash = createHash("sha256").update(canonicalJson({ version: 1,
          workspaceId: binding.workspaceId, companyId: binding.companyId,
          activeVersionId: binding.activeVersionId })).digest("hex");
        const boundControlledRoot = join(controlledRoot, "bindings", bindingHash);
        if (failure === "control") {
          await mkdir(boundControlledRoot, { recursive: true });
          await writeFile(join(boundControlledRoot, "control.json"), "{corrupt-control\n", "utf8");
        } else {
          await new OwnerMetaAdsControlledWriteManager(database, {} as never, boundControlledRoot, "U4B_ONLY").initialize();
          const proposalId = randomUUID();
          const proposalRoot = join(boundControlledRoot, "proposals", proposalId);
          await mkdir(proposalRoot, { recursive: true });
          await writeFile(join(proposalRoot, "proposal.json"), "{corrupt-proposal\n", "utf8");
        }
        await setup.initialize();
        const server = createDashboardServer(database, undefined, {
          productionMode: true,
          ownerAuthorized: () => true,
          cloudConfiguration: cloudConfiguration(database),
          studentChannelSetup: setup,
          studentMetaAdsWriteRoot: controlledRoot,
        });
        try {
          const base = await listen(server);
          const headers = { host: "student-optional.example.test" };
          const home = await fetch(`${base}/`, { headers });
          assert.equal(home.status, 200);
          const write = await fetch(`${base}/owner/meta-ads-write`, { headers });
          assert.equal(write.status, 409);
          assert.match(await write.text(), /Controlled write remains OFF/);
          const repair = await fetch(`${base}/owner/channel-setup`, { headers });
          assert.equal(repair.status, 200);
        } finally { await close(server); }
      } finally {
        await setup.stop();
        await database.close();
        await rm(root, { recursive: true, force: true });
      }
    });
  }
});

test("missing static extensions return 404 and only extensionless routes use SPA fallback", async () => {
  const database = await createTestDatabase();
  const server = createDashboardServer(database, undefined, {
    productionMode: true,
    ownerAuthorized: () => true,
    cloudConfiguration: cloudConfiguration(database),
  });
  try {
    const base = await listen(server);
    const headers = { host: "student-optional.example.test" };
    for (const path of ["/missing.js", "/missing.css", "/missing.svg", "/assets/missing.js"]) {
      const response = await fetch(`${base}${path}`, { headers });
      assert.equal(response.status, 404, path);
      assert.match(response.headers.get("content-type") ?? "", /application\/json/);
    }
    const route = await fetch(`${base}/sales-center`, { headers });
    assert.equal(route.status, 200);
    assert.match(route.headers.get("content-type") ?? "", /text\/html/);
  } finally {
    await close(server);
    await database.close();
  }
});
