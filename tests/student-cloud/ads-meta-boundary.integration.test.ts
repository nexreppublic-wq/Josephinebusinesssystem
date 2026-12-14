import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import test from "node:test";

import { createDashboardServer } from "../../apps/dashboard/server.js";
import { StudentMetaAdsWriteRuntimeRegistry } from "../../apps/dashboard/student-meta-ads-write-http.js";
import { META_BOUNDARY_READ_STATES, metaExecutionBoundary, readMetaConnection } from "../../apps/dashboard/public/ads-meta-boundary.js";
import { currentStudentMetaAdsBinding, type StudentMetaAdsBinding } from "../../integrations/meta-ads/student-controlled-write-vault.js";
import { canonicalJson } from "../../integrations/meta-ads/write-execution/contracts.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";

const ORIGIN = "https://student-ads-boundary.example.test";
const repositoryRoot = resolve(import.meta.dirname, "../..");
type Database = Awaited<ReturnType<typeof createTestDatabase>>;

const exists = (path: string) => access(path).then(() => true, () => false);
function bindingPartition(root: string, binding: StudentMetaAdsBinding) {
  const key = createHash("sha256").update(canonicalJson({ version: 1, workspaceId: binding.workspaceId,
    companyId: binding.companyId, activeVersionId: binding.activeVersionId })).digest("hex");
  return join(root, "bindings", key);
}
// v2.3.3 M1: the Company pointer that names the partition of a Workspace+Company.
async function writeCompanyPointer(root: string, binding: StudentMetaAdsBinding) {
  const key = createHash("sha256").update(canonicalJson({ version: 1, workspaceId: binding.workspaceId,
    companyId: binding.companyId })).digest("hex");
  await mkdir(join(root, "companies"), { recursive: true });
  await writeFile(join(root, "companies", `${key}.json`), `${canonicalJson({ version: 1, workspaceId: binding.workspaceId,
    companyId: binding.companyId, anchorVersionId: binding.activeVersionId })}\n`, "utf8");
}

// Synthetic read vault and Graph stub: no network, no real secret.
function syntheticVault(binding: StudentMetaAdsBinding) {
  return { binding,
    async status() { return { configured: true, state: "READ_ONLY", activeBrainVerified: true }; },
    async readConfiguration() { return { state: "READ_ONLY", connectionId: "00000000-0000-4000-8000-000000000111",
      referenceId: "00000000-0000-4000-8000-000000000222", credentialRevision: "a".repeat(64), adAccountId: "123456",
      businessId: "654321", graphApiVersion: "v23.0", expectedCurrency: "MYR" }; },
    async withToken<T>(_scope: unknown, use: (token: string) => Promise<T>) { return use("synthetic-token-not-a-real-secret"); } };
}
const graphFetch = (async (input: URL | string | Request) => {
  const url = new URL(String(input));
  if (url.pathname.endsWith("/me/permissions")) return Response.json({ data: [{ permission: "ads_management", status: "granted" }] });
  return Response.json({ error: { message: "unexpected synthetic route" } }, { status: 404 });
}) as typeof fetch;

function registryFor(database: Database, root: string, runOperation?: <T>(work: () => Promise<T>) => Promise<T>) {
  return new StudentMetaAdsWriteRuntimeRegistry({ database, root, publicOrigin: ORIGIN, ownerActor: "student-workspace-owner",
    fetchImpl: graphFetch, ...(runOperation ? { runOperation } : {}),
    encryptedReadManager: async () => {
      const binding = await currentStudentMetaAdsBinding(database); assert.ok(binding);
      return { vault: syntheticVault(binding) } as never;
    } });
}

test("ADS-BOUNDARY 1: READ shows the /api/meta/connection status; WRITE needs configured controlled write AND CONNECTED; LAUNCH is never open", () => {
  assert.deepEqual([...META_BOUNDARY_READ_STATES],
    ["CONNECTED", "CONNECTING", "NOT_CONNECTED", "NEEDS_RECONNECT", "PERMISSION_LIMITED", "ERROR"]);
  for (const status of META_BOUNDARY_READ_STATES) {
    for (const controlledWrite of ["CONFIGURED", "NOT_CONFIGURED"] as const) {
      const boundary = metaExecutionBoundary({ status }, { controlledWrite, launch: "NOT_OPEN" });
      assert.equal(boundary.read, status);
      assert.equal(boundary.write, status === "CONNECTED" && controlledWrite === "CONFIGURED"
        ? "CONTROLLED_WRITE_PAUSED_ONLY" : "NOT_CONFIGURED", `${status}/${controlledWrite}`);
      assert.equal(boundary.launch, "NOT_OPEN");
    }
  }
  // Missing or unexpected connection data is shown as unavailable and never unlocks WRITE.
  for (const connection of [null, undefined, "CONNECTED", [], {}, { status: "EXPIRED" }, { status: "connected" }]) {
    assert.deepEqual(metaExecutionBoundary(connection, { controlledWrite: "CONFIGURED" }),
      { read: "UNAVAILABLE", write: "NOT_CONFIGURED", launch: "NOT_OPEN" });
  }
  // Only the exact server value unlocks WRITE; nothing the server sends can open LAUNCH.
  for (const server of [null, undefined, {}, { controlledWrite: true }, { controlledWrite: "configured" }, { write: "CONFIGURED" }]) {
    assert.equal(metaExecutionBoundary({ status: "CONNECTED" }, server).write, "NOT_CONFIGURED");
  }
  assert.equal(metaExecutionBoundary({ status: "CONNECTED" }, { controlledWrite: "CONFIGURED", launch: "OPEN" }).launch, "NOT_OPEN");
});

test("ADS-BOUNDARY 2: the browser reads the Meta session then /api/meta/connection, and any failure means unavailable", async () => {
  const calls: string[] = [];
  const stub = (responses: Record<string, () => Response>) => (async (path: string) => {
    calls.push(path); return responses[path]!();
  }) as unknown as typeof fetch;
  const ok = { "/api/meta/session": () => Response.json({ ok: true }),
    "/api/meta/connection": () => Response.json({ status: "CONNECTED", readCapability: true }) };
  assert.deepEqual(await readMetaConnection(stub(ok)), { status: "CONNECTED", readCapability: true });
  assert.deepEqual(calls, ["/api/meta/session", "/api/meta/connection"]);
  calls.length = 0;
  assert.equal(await readMetaConnection(stub({ ...ok, "/api/meta/session": () => Response.json({}, { status: 403 }) })), null);
  assert.deepEqual(calls, ["/api/meta/session"]);
  assert.equal(await readMetaConnection(stub({ ...ok, "/api/meta/connection": () => Response.json({}, { status: 500 }) })), null);
  assert.equal(await readMetaConnection(stub({ ...ok, "/api/meta/connection": () => Response.json([{ status: "CONNECTED" }]) })), null);
  assert.equal(await readMetaConnection(stub({ ...ok, "/api/meta/connection": () => new Response("not json") })), null);
  assert.equal(await readMetaConnection((async () => { throw new Error("offline"); }) as typeof fetch), null);
});

test("ADS-BOUNDARY 3: controlled write is CONFIGURED only while it can write now, and checking never creates a partition", async () => {
  const database = await createTestDatabase(), root = await mkdtemp(join(process.cwd(), ".student-ads-boundary-"));
  try {
    let operations = 0;
    const registry = registryFor(database, root, async work => { operations += 1; return work(); });
    // No ACTIVE Company Brain: no binding.
    assert.equal(await registry.controlledWriteState(), "NOT_CONFIGURED");

    const companyId = randomUUID();
    await activateSyntheticPortableCompanyBrain(database, companyId);
    const binding = await currentStudentMetaAdsBinding(database); assert.ok(binding);
    // A binding that never opened the write page stays NOT_CONFIGURED, with no files created.
    assert.equal(await registry.controlledWriteState(), "NOT_CONFIGURED");
    assert.equal(await exists(join(root, "bindings")), false);

    const runtime = await registry.runtimeForCurrentBinding(); assert.ok(runtime);
    assert.equal(runtime.root, bindingPartition(root, binding));
    assert.equal(await registry.controlledWriteState(), "NOT_CONFIGURED", "initialized but OFF");
    await runtime.controlled.configure({ maximumDailyMyr: "10.00", maximumWritesPerDay: 6 }, "CONFIGURE META ADS CONTROLLED WRITE");
    assert.equal(await registry.controlledWriteState(), "NOT_CONFIGURED", "limits saved, still OFF");
    await runtime.controlled.verifyAdsManagementPermission();
    assert.equal(await registry.controlledWriteState(), "NOT_CONFIGURED", "permission verified, still OFF");
    await runtime.controlled.enable("ENABLE PAUSED META ADS WRITE");
    assert.equal((await runtime.controlled.status()).writeCapability, true);
    assert.equal(await registry.controlledWriteState(), "CONFIGURED");
    assert.ok(operations > 0, "status reads run inside the same operation lock as the write page");

    await runtime.controlled.emergencyOff();
    assert.equal(await registry.controlledWriteState(), "NOT_CONFIGURED", "Emergency OFF");

    // v2.3.3 M1: a new Brain version of the same Company keeps the Company partition (Emergency OFF stays pressed)
    // and creates no partition of its own.
    await activateSyntheticPortableCompanyBrain(database, companyId, { revision: "2" });
    const next = await currentStudentMetaAdsBinding(database); assert.ok(next);
    assert.notEqual(next.activeVersionId, binding.activeVersionId);
    assert.equal(await registry.controlledWriteState(), "NOT_CONFIGURED", "Emergency OFF is kept for the same Company");
    assert.equal(await exists(bindingPartition(root, next)), false);
    // Another Company of the same Workspace never opened the write page: NOT_CONFIGURED, and checking creates nothing.
    // One Student master holds one Company only, so the other Company comes with another database on the same files.
    const otherDatabase = await createTestDatabase();
    try {
      await otherDatabase.query("UPDATE meta_workspaces SET id=$1 WHERE deployment_default=true", [binding.workspaceId]);
      await activateSyntheticPortableCompanyBrain(otherDatabase, randomUUID(), { packageId: randomUUID(), businessName: "Other Synthetic Company" });
      const other = await currentStudentMetaAdsBinding(otherDatabase); assert.ok(other);
      assert.equal(other.workspaceId, binding.workspaceId); assert.notEqual(other.companyId, companyId);
      assert.equal(await registryFor(otherDatabase, root).controlledWriteState(), "NOT_CONFIGURED");
      assert.equal(await exists(bindingPartition(root, other)), false);
    } finally { await otherDatabase.close(); }
  } finally { await database.close(); await rm(root, { recursive: true, force: true }); }
});

async function listen(server: ReturnType<typeof createDashboardServer>) {
  await new Promise<void>((done, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", done); });
  const address = server.address(); assert.ok(address && typeof address === "object");
  return `http://127.0.0.1:${address.port}`;
}
const cloudConfiguration = (database: Database) => ({ db: database, gate: {
  async run<T>(work: () => Promise<T>) { return work(); }, license: { assertReady() {} } } }) as never;

test("ADS-BOUNDARY 4: /api/ads-center reports NOT_CONFIGURED without a write root, before setup, and when the control file is corrupt", async () => {
  const database = await createTestDatabase(), root = await mkdtemp(join(process.cwd(), ".student-ads-boundary-http-"));
  const center = async (options: { studentMetaAdsWriteRoot?: string }) => {
    const server = createDashboardServer(database, undefined, { productionMode: true, ownerAuthorized: () => true,
      cloudConfiguration: cloudConfiguration(database), ...options });
    try {
      const response = await fetch(`${await listen(server)}/api/ads-center`, { headers: { host: "student-ads-boundary.example.test" } });
      assert.equal(response.status, 200);
      return (await response.json() as { metaExecution: unknown }).metaExecution;
    } finally { await new Promise<void>(done => server.close(() => done())); }
  };
  try {
    await activateSyntheticPortableCompanyBrain(database, randomUUID());
    const expected = { readSource: "/api/meta/connection", controlledWrite: "NOT_CONFIGURED", launch: "NOT_OPEN" };
    assert.deepEqual(await center({}), expected);
    const controlledRoot = join(root, "meta-ads-controlled-write-v1");
    assert.deepEqual(await center({ studentMetaAdsWriteRoot: controlledRoot }), expected);
    assert.equal(await exists(join(controlledRoot, "bindings")), false, "Ads Center never creates the write partition");

    const binding = await currentStudentMetaAdsBinding(database); assert.ok(binding);
    const partition = bindingPartition(controlledRoot, binding);
    await mkdir(partition, { recursive: true });
    await writeFile(join(partition, "binding.json"), `${canonicalJson({ version: 1, workspaceId: binding.workspaceId,
      companyId: binding.companyId, activeVersionId: binding.activeVersionId })}\n`, "utf8");
    await writeFile(join(partition, "control.json"), "{corrupt-control\n", "utf8");
    assert.deepEqual(await center({ studentMetaAdsWriteRoot: controlledRoot }), expected, "no Company pointer: not opened");
    await writeCompanyPointer(controlledRoot, binding);
    assert.deepEqual(await center({ studentMetaAdsWriteRoot: controlledRoot }), expected, "a broken control file fails closed");
  } finally { await database.close(); await rm(root, { recursive: true, force: true }); }
});

test("ADS-BOUNDARY 5: the Ads Center page renders the boundary from real state, with zh/en text for every state", async () => {
  const app = await readFile(join(repositoryRoot, "apps/dashboard/public/app.js"), "utf8");
  const adsCenter = app.slice(app.indexOf("async function adsCenter()"), app.indexOf("\n", app.indexOf("async function adsCenter()")));
  assert.match(adsCenter, /Promise\.all\(\[api\("\/api\/ads-center"\), readMetaConnection\(\)\]\)/);
  assert.match(adsCenter, /metaExecutionBoundary\(connection, data\.metaExecution\)/);
  assert.match(adsCenter, /if \(!guard\(\)\) throw new Error\("STALE_DASHBOARD_ROUTE"\)/);
  for (const part of ["read", "write", "launch"]) {
    assert.match(adsCenter, new RegExp(`data-meta-boundary="${part}" data-state="\\$\\{esc\\(boundary\\.${part}\\)\\}"`));
    assert.match(adsCenter, new RegExp(`t\\(\`ads\\.metaBoundary\\.${part}\\.\\$\\{boundary\\.${part}\\}\`\\)`));
  }
  // The old manifest-driven values are gone from the page.
  assert.doesNotMatch(adsCenter, /metaExecution\.(?:read|write)\b|PENDING_RUNTIME_CONFIGURATION|NOT_IMPLEMENTED/);

  const zh = JSON.parse(await readFile(join(repositoryRoot, "apps/dashboard/public/locales/zh.json"), "utf8")) as Record<string, string>;
  const en = JSON.parse(await readFile(join(repositoryRoot, "apps/dashboard/public/locales/en.json"), "utf8")) as Record<string, string>;
  const keys = ["ads.metaBoundary.title", "ads.metaBoundary.notice", "ads.metaBoundary.prepare",
    ...[...META_BOUNDARY_READ_STATES, "UNAVAILABLE"].map(state => `ads.metaBoundary.read.${state}`),
    "ads.metaBoundary.write.CONTROLLED_WRITE_PAUSED_ONLY", "ads.metaBoundary.write.NOT_CONFIGURED", "ads.metaBoundary.launch.NOT_OPEN"];
  for (const key of keys) {
    assert.equal(typeof zh[key], "string", `zh ${key}`); assert.ok(zh[key]!.trim());
    assert.equal(typeof en[key], "string", `en ${key}`); assert.ok(en[key]!.trim());
  }
  assert.equal(zh["ads.metaBoundary.write.CONTROLLED_WRITE_PAUSED_ONLY"], "受控写入可用（只建PAUSED）");
  assert.equal(zh["ads.metaBoundary.write.NOT_CONFIGURED"], "未设定");
  assert.equal(zh["ads.metaBoundary.launch.NOT_OPEN"], "未开放");
  assert.equal(en["ads.metaBoundary.write.CONTROLLED_WRITE_PAUSED_ONLY"], "Controlled write available (PAUSED only)");
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort());
});
