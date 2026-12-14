import assert from "node:assert/strict";
import { randomBytes, scryptSync } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import test from "node:test";

import { AssetService } from "../../core/assets/asset-service.js";
import { LocalPrivateFilesystemAdapter } from "../../integrations/storage/local-filesystem.adapter.js";
import { createProductionPreviewServer, verifyProductionDatabase, productionStoragePaths } from "../../apps/dashboard/production-server.js";
import { PreviewOwnerAuth, loadPreviewOwnerAuthConfig } from "../../apps/dashboard/preview-owner-auth.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";

const ownerHost = "student.example.com";
function ownerAuth() {
  const salt = randomBytes(16).toString("hex");
  const hash = scryptSync("offline-test-password", Buffer.from(salt, "hex"), 64).toString("hex");
  return new PreviewOwnerAuth(loadPreviewOwnerAuthConfig({
    PREVIEW_OWNER_USERNAME: "test-owner",
    PREVIEW_OWNER_PASSWORD_SCRYPT: `scrypt$${salt}$${hash}`,
    PREVIEW_PUBLIC_ORIGIN: `https://${ownerHost}`,
  }));
}

async function call(port: number, path: string, method = "GET", cookie = "", body = "") {
  return new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>((done, reject) => {
    const req = httpRequest({ hostname: "127.0.0.1", port, path, method, headers: {
      Host: ownerHost, ...(cookie ? { Cookie: cookie } : {}), ...(body ? { "Content-Type": "application/x-www-form-urlencoded", "Content-Length": Buffer.byteLength(body) } : {}),
    } }, res => {
      const chunks: Buffer[] = [];
      res.on("data", chunk => chunks.push(Buffer.from(chunk)));
      res.on("end", () => done({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    req.end(body);
  });
}

test("production preview gates business pages and APIs behind owner session; health remains minimal", async () => {
  const db = await createTestDatabase();
  const root = await mkdtemp(join(tmpdir(), "preview-production-test-"));
  const storage = new LocalPrivateFilesystemAdapter(root);
  const auth = ownerAuth();
  const server = createProductionPreviewServer(db, auth, new AssetService(db, storage));
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const address = server.address(); assert.ok(address && typeof address !== "string");
  const port = address.port;
  try {
    assert.deepEqual(await verifyProductionDatabase(db, storage), { migrationCount: 34, assetCount: 0 });
    assert.equal((await call(port, "/healthz")).status, 200);
    assert.equal((await call(port, "/")).status, 303);
    for (const path of ["/api/campaigns", "/api/approvals", "/api/company-brain", "/api/meta/session", "/api/provider/openai", "/api/assets/session", "/api/settings", "/api/cleanup/preview"]) {
      assert.equal((await call(port, path)).status, 401, path);
    }
    assert.equal((await call(port, "/auth/login", "POST", "", "username=test-owner&password=incorrect")).status, 401);
    const login = await call(port, "/auth/login", "POST", "", "username=test-owner&password=offline-test-password");
    assert.equal(login.status, 303);
    const header = login.headers["set-cookie"];
    assert.ok(Array.isArray(header));
    assert.match(header[0]!, /HttpOnly; Secure; SameSite=Strict/);
    const cookie = header[0]!.split(";")[0]!;
    assert.equal((await call(port, "/", "GET", cookie)).status, 200);
    assert.equal((await call(port, "/api/campaigns", "GET", cookie)).status, 200);
    assert.equal((await call(port, "/api/assets/session", "GET", cookie)).status, 200);
    const openAIStatus = await call(port, "/api/provider/openai", "GET", cookie);
    assert.equal(openAIStatus.status, 200);
    assert.equal(JSON.parse(openAIStatus.body).status, "NOT_CONNECTED");
    assert.doesNotMatch(openAIStatus.body, /OPENAI_API_KEY|AI_PROVIDER_API_KEY|Bearer /);
    const systemStatus = await call(port, "/api/system", "GET", cookie);
    assert.equal(systemStatus.status, 200);
    assert.equal(JSON.parse(systemStatus.body).databaseStatus, "CONNECTED");
    assert.doesNotMatch(systemStatus.body, /sk-(?:proj-)?[A-Za-z0-9_-]{12,}|EAA[A-Za-z0-9]{20,}|Bearer\s+\S+|"maskedCredential":"[^"]+"/i);
    const metaSession = await call(port, "/api/meta/session", "GET", cookie);
    assert.equal(metaSession.status, 200);
    assert.match(JSON.stringify(metaSession.headers["set-cookie"]), /Secure/);
    for (const path of ["/api/security/status", "/api/cleanup/preview", "/api/missing-input-validation", "/app.js.map", "/assets.d.ts"]) {
      assert.equal((await call(port, path, "GET", cookie)).status, 404, path);
    }
    assert.equal((await call(port, "/auth/logout", "POST", cookie)).status, 303);
    assert.equal((await call(port, "/api/campaigns", "GET", cookie)).status, 401);
  } finally {
    await new Promise<void>(done => server.close(() => done()));
    await db.close();
    assert.ok(root.startsWith(`${tmpdir()}${sep}preview-production-test-`));
    await rm(root, { recursive: true, force: true });
  }
});

test("production storage refuses empty or local development database paths", () => {
  assert.throws(() => productionStoragePaths({}), /absolute paths/);
  assert.throws(() => loadPreviewOwnerAuthConfig({ PREVIEW_OWNER_USERNAME: "owner", PREVIEW_PUBLIC_ORIGIN: "http://student.example.com" }), /incomplete/);
});
