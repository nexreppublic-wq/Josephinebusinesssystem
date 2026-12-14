import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { PreviewOwnerAuth } from "../../apps/dashboard/preview-owner-auth.js";
import { ownerPasswordCodes, ownerPasswordMarkup, ownerPasswordMessage } from "../../apps/dashboard/public/owner-password.js";
import { createCloudLicenseGateway } from "../../deploy/railway/license-gateway.js";
import { CloudOwnerStore } from "../../deploy/railway/owner-store.js";

// Synthetic values only. HTTP stays on 127.0.0.1; the Host header carries the configured public host.
const ORIGIN = "https://student.local";
const HOST = "student.local";
const EMAIL = "owner@example.test";
const USERNAME = "synthetic-owner";
const OLD_PASSWORD = "old synthetic passphrase 2026";
const NEW_PASSWORD = "brand new synthetic passphrase 7";
const binding = { projectId: "project-1", environmentId: "environment-1", serviceId: "service-1", installationId: "synthetic-installation" };

type Reply = { status: number; headers: IncomingHttpHeaders; body: string };
function call(port: number, path: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<Reply>((resolve, reject) => {
    const request = httpRequest({ host: "127.0.0.1", port, path, method: options.method ?? "GET", headers: { host: HOST, ...options.headers } }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      response.on("end", () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks).toString("utf8") }));
    });
    request.on("error", reject);
    request.end(options.body);
  });
}
const setCookie = (reply: Reply, name: string) => (reply.headers["set-cookie"] ?? []).find((value) => value.startsWith(name + "="))?.split(";")[0];

const license = {
  assertReady() {}, assertDispatchReady() {}, assertIdentity() { return { id: binding.installationId }; },
  enableBusinessExecution() {}, pauseBusinessExecution() {}, maintenanceDue() { return false; },
  status() { return { active: false, state: "INACTIVE" }; },
} as unknown as Parameters<typeof createCloudLicenseGateway>[0]["license"];

async function ownerDirectory() {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "nexrep-owner-password-")));
  const store = await CloudOwnerStore.open({ directory, binding, expectedEmail: EMAIL, create: true });
  await store.claim(USERNAME, OLD_PASSWORD, OLD_PASSWORD, () => {});
  return { directory, store };
}

async function startGateway(store: CloudOwnerStore | null, authConfig: Awaited<ReturnType<CloudOwnerStore["authConfig"]>>, clock: { at: number }, onFatal?: () => void) {
  let businessRequests = 0;
  const gateway = createCloudLicenseGateway({
    license, now: () => clock.at,
    ...(onFatal ? { onFatal } : {}),
    ...(authConfig ? { authConfig } : {}),
    ...(store ? { ownerSetup: { store, expectedEmail: EMAIL, publicOrigin: ORIGIN } } : {}),
    runLicenseOperation: (work) => work(),
    validateStorage: async () => {},
    startBusiness: async () => ({ health: async () => {}, stop: async () => {}, handleRequest(_request, response) { businessRequests++; response.writeHead(200); response.end("SYNTHETIC_BUSINESS"); } }),
  });
  await new Promise<void>((resolve) => gateway.server.listen(0, "127.0.0.1", resolve));
  const address = gateway.server.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  // One CSRF session per 10 synthetic minutes, like a browser tab (the gateway limits new CSRF sessions per minute).
  let cached: { cookie: string; token: string; at: number } | undefined;
  const csrf = async () => {
    if (cached && clock.at - cached.at < 10 * 60_000) return cached;
    const reply = await call(port, "/api/cloud-license/session");
    assert.equal(reply.status, 200);
    cached = { cookie: setCookie(reply, "__Host-cloud_csrf")!, token: JSON.parse(reply.body).csrf as string, at: clock.at };
    return cached;
  };
  const login = async (password: string) => {
    const c = await csrf();
    const reply = await call(port, "/auth/login", {
      method: "POST", body: new URLSearchParams({ username: USERNAME, password }).toString(),
      headers: { origin: ORIGIN, cookie: c.cookie, "x-csrf-token": c.token, "content-type": "application/x-www-form-urlencoded" },
    });
    return { reply, session: setCookie(reply, "preview_session") };
  };
  const change = async (session: string | undefined, body: Record<string, unknown>, headers: Record<string, string | undefined> = {}) => {
    const c = await csrf();
    const base: Record<string, string | undefined> = { origin: ORIGIN, cookie: [c.cookie, session].filter(Boolean).join("; "), "x-csrf-token": c.token, "content-type": "application/json", ...headers };
    return call(port, "/api/owner-account/password", { method: "POST", body: JSON.stringify(body), headers: Object.fromEntries(Object.entries(base).filter(([, v]) => v !== undefined)) as Record<string, string> });
  };
  return { gateway, port, csrf, login, change, businessRequests: () => businessRequests };
}

const code = (reply: Reply) => JSON.parse(reply.body).code;

test("Settings password change keeps every gate, refuses weak or wrong input, locks out guesses and ends every session", async () => {
  const { directory, store } = await ownerDirectory();
  const clock = { at: Date.now() };
  const g = await startGateway(store, await store.authConfig(ORIGIN), clock);
  const recordFile = join(directory, "cloud-owner.json");
  const original = await readFile(recordFile, "utf8");
  try {
    const first = await g.login(OLD_PASSWORD);
    assert.equal(first.reply.status, 303);
    assert.ok(first.session);
    const status = await call(g.port, "/api/owner-account/password", { headers: { cookie: first.session! } });
    assert.deepEqual(JSON.parse(status.body), { supported: true, minimumLength: 16, maximumLength: 128 });

    const good = { currentPassword: OLD_PASSWORD, newPassword: NEW_PASSWORD, confirmation: NEW_PASSWORD };
    // Host, Origin, cross-site, CSRF and session gates refuse before any password work.
    const wrongHost = await g.change(first.session, good, { host: "wrong.student.local" });
    assert.equal(wrongHost.status, 421);
    assert.equal((await g.change(first.session, good, { origin: undefined })).status, 403);
    const foreign = await g.change(first.session, good, { origin: "https://attacker.example" });
    assert.equal(foreign.status, 403);
    assert.equal(code(foreign), "CLOUD_ORIGIN_REJECTED");
    const crossSite = await g.change(first.session, good, { "sec-fetch-site": "cross-site" });
    assert.equal(code(crossSite), "CLOUD_ORIGIN_REJECTED");
    const noCsrf = await g.change(first.session, good, { "x-csrf-token": undefined });
    assert.equal(code(noCsrf), "CLOUD_CSRF_REJECTED");
    const badCsrf = await g.change(first.session, good, { "x-csrf-token": "0".repeat(64) });
    assert.equal(code(badCsrf), "CLOUD_CSRF_REJECTED");
    const noSession = await g.change(undefined, good);
    assert.equal(noSession.status, 401);
    const extraField = await g.change(first.session, { ...good, username: "other-owner" });
    assert.equal(code(extraField), "CLOUD_REQUEST_FIELDS_INVALID");
    assert.equal(await readFile(recordFile, "utf8"), original);

    // Strength rules (the current password is correct, so these never count as guesses).
    const weak: Array<[string, string, string]> = [
      ["short", "short", "OWNER_NEW_PASSWORD_LENGTH_INVALID"],
      [NEW_PASSWORD, NEW_PASSWORD + "x", "OWNER_NEW_PASSWORD_CONFIRMATION_MISMATCH"],
      [OLD_PASSWORD, OLD_PASSWORD, "OWNER_NEW_PASSWORD_SAME_AS_CURRENT"],
      ["my Synthetic-Owner passphrase", "my Synthetic-Owner passphrase", "OWNER_NEW_PASSWORD_CONTAINS_USERNAME"],
      ["abababababababab", "abababababababab", "OWNER_NEW_PASSWORD_TOO_SIMPLE"],
    ];
    for (const [newPassword, confirmation, expected] of weak) {
      const reply = await g.change(first.session, { currentPassword: OLD_PASSWORD, newPassword, confirmation });
      assert.equal(reply.status, 400, expected);
      assert.equal(code(reply), expected);
    }
    assert.equal(await readFile(recordFile, "utf8"), original);

    // Five wrong current passwords lock this session and this address for 15 minutes, even for the right one.
    clock.at += 16 * 60_000;
    for (let attempt = 0; attempt < 5; attempt++) {
      const reply = await g.change(first.session, { ...good, currentPassword: "wrong synthetic password " + attempt });
      assert.equal(reply.status, 403);
      assert.equal(code(reply), "OWNER_CURRENT_PASSWORD_INVALID");
    }
    const locked = await g.change(first.session, good);
    assert.equal(locked.status, 429);
    assert.equal(code(locked), "OWNER_PASSWORD_CHANGE_LIMIT_WAIT");
    const other = await g.login(OLD_PASSWORD);
    assert.equal(code(await g.change(other.session, good)), "OWNER_PASSWORD_CHANGE_LIMIT_WAIT");
    assert.equal(await readFile(recordFile, "utf8"), original);

    // After the window: the change succeeds, and every Owner session ends (this device and the other one).
    clock.at += 16 * 60_000;
    const a = await g.login(OLD_PASSWORD), b = await g.login(OLD_PASSWORD);
    const changed = await g.change(a.session, good);
    assert.equal(changed.status, 200);
    assert.deepEqual(JSON.parse(changed.body), { changed: true, signInAgain: true });
    assert.match(String(setCookie(changed, "preview_session")), /^preview_session=$/);
    for (const session of [a.session, b.session, first.session, other.session]) {
      assert.equal((await call(g.port, "/api/cloud-license/status", { headers: { cookie: session! } })).status, 401);
    }
    assert.equal((await g.login(OLD_PASSWORD)).reply.status, 401);
    assert.equal((await g.login(NEW_PASSWORD)).reply.status, 303);

    // Only `encoded` changed: same keys, binding, mailbox and username (an older release still reads it).
    const before = JSON.parse(original), after = JSON.parse(await readFile(recordFile, "utf8"));
    assert.deepEqual(Object.keys(after).sort(), Object.keys(before).sort());
    assert.notEqual(after.encoded, before.encoded);
    assert.deepEqual({ ...after, encoded: null }, { ...before, encoded: null });
    assert.ok(!JSON.stringify(after).includes(NEW_PASSWORD) && !JSON.stringify(after).includes(OLD_PASSWORD));
    assert.equal(g.businessRequests(), 0);
  } finally {
    await g.gateway.stop();
  }

  // Restart: a fresh store and gateway accept only the new password.
  const reopened = await CloudOwnerStore.open({ directory, binding, expectedEmail: EMAIL, create: false });
  const restarted = await startGateway(reopened, await reopened.authConfig(ORIGIN), { at: Date.now() });
  try {
    assert.equal((await restarted.login(OLD_PASSWORD)).reply.status, 401);
    assert.equal((await restarted.login(NEW_PASSWORD)).reply.status, 303);
  } finally {
    await restarted.gateway.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test("Owner credentials from Railway variables cannot be changed in Settings", async () => {
  const { directory, store } = await ownerDirectory();
  const authConfig = await store.authConfig(ORIGIN);
  const g = await startGateway(null, authConfig, { at: Date.now() });
  try {
    const { session } = await g.login(OLD_PASSWORD);
    const status = await call(g.port, "/api/owner-account/password", { headers: { cookie: session! } });
    assert.equal(JSON.parse(status.body).supported, false);
    const reply = await g.change(session, { currentPassword: OLD_PASSWORD, newPassword: NEW_PASSWORD, confirmation: NEW_PASSWORD });
    assert.equal(code(reply), "OWNER_PASSWORD_CHANGE_NOT_SUPPORTED");
    assert.equal((await g.login(OLD_PASSWORD)).reply.status, 303);
  } finally {
    await g.gateway.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test("An interrupted earlier claim or change blocks a password change until the existing recovery", async () => {
  const { directory, store } = await ownerDirectory();
  try {
    const original = await readFile(join(directory, "cloud-owner.json"), "utf8");
    await writeFile(join(directory, "cloud-owner-claim.lock"), "{}");
    await assert.rejects(store.changePassword(OLD_PASSWORD, NEW_PASSWORD, NEW_PASSWORD, ORIGIN, () => {}), /OWNER_PASSWORD_CHANGE_RECOVERY_REQUIRED/);
    assert.equal(await readFile(join(directory, "cloud-owner.json"), "utf8"), original);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

// Fault injection: what happens when a step fails after the new record is on disk.
type FaultCase = { inject: (store: CloudOwnerStore) => () => void };
async function assertFailsClosedAfterDisk({ inject }: FaultCase) {
  const { directory, store } = await ownerDirectory();
  const recordFile = join(directory, "cloud-owner.json");
  const original = await readFile(recordFile, "utf8");
  let fatalCalls = 0;
  const g = await startGateway(store, await store.authConfig(ORIGIN), { at: Date.now() }, () => { fatalCalls++; });
  const good = { currentPassword: OLD_PASSWORD, newPassword: NEW_PASSWORD, confirmation: NEW_PASSWORD };
  let restore = () => {};
  try {
    const a = await g.login(OLD_PASSWORD), b = await g.login(OLD_PASSWORD);
    restore = inject(store);
    const reply = await g.change(a.session, good);
    restore(); restore = () => {};
    assert.equal(reply.status, 503);
    assert.equal(code(reply), "OWNER_PASSWORD_CHANGE_COMMIT_UNCERTAIN");
    assert.match(String(setCookie(reply, "preview_session")), /^preview_session=$/);
    // Every existing session ends: this device and the other one.
    for (const session of [a.session, b.session]) {
      assert.equal((await call(g.port, "/api/cloud-license/status", { headers: { cookie: session! } })).status, 401);
    }
    // No password signs in until a restart: neither the old one nor the new one, and no session cookie is issued.
    for (const password of [OLD_PASSWORD, NEW_PASSWORD]) {
      const attempt = await g.login(password);
      assert.equal(attempt.reply.status, 503);
      assert.equal(code(attempt.reply), "OWNER_CREDENTIAL_RESTART_REQUIRED");
      assert.equal(attempt.session, undefined);
    }
    // The existing fatal path runs once (production: the process stops; restart policy is NEVER); health reports it.
    assert.equal(fatalCalls, 1);
    assert.equal((await call(g.port, "/healthz")).status, 503);
    assert.equal(g.businessRequests(), 0);
    // The new record is on disk, complete, with no temp file or lock left behind.
    const after = JSON.parse(await readFile(recordFile, "utf8"));
    assert.notEqual(after.encoded, JSON.parse(original).encoded);
    assert.equal(await store.recoveryRequired(), false);
  } finally {
    restore();
    await g.gateway.stop();
  }
  // After the restart the record on disk decides: only the new password works.
  const reopened = await CloudOwnerStore.open({ directory, binding, expectedEmail: EMAIL, create: false });
  const restarted = await startGateway(reopened, await reopened.authConfig(ORIGIN), { at: Date.now() });
  try {
    assert.equal((await restarted.login(OLD_PASSWORD)).reply.status, 401);
    assert.equal((await restarted.login(NEW_PASSWORD)).reply.status, 303);
  } finally {
    await restarted.gateway.stop();
    await rm(directory, { recursive: true, force: true });
  }
}

test("Fault: the record is saved but the in-memory switch fails, so every session ends and no password signs in until restart", async () => {
  await assertFailsClosedAfterDisk({
    inject: () => {
      const original = PreviewOwnerAuth.prototype.replaceCredential;
      PreviewOwnerAuth.prototype.replaceCredential = function () { throw new Error("SYNTHETIC_MEMORY_SWITCH_FAILURE"); };
      return () => { PreviewOwnerAuth.prototype.replaceCredential = original; };
    },
  });
});

test("Fault: the directory sync after the rename fails, so every session ends and no password signs in until restart", async () => {
  await assertFailsClosedAfterDisk({
    inject: (store) => {
      const target = store as unknown as { syncCommittedDirectory: () => Promise<void> };
      target.syncCommittedDirectory = async () => { throw Object.assign(new Error("EIO: synthetic directory sync failure"), { code: "EIO" }); };
      return () => { delete (target as { syncCommittedDirectory?: unknown }).syncCommittedDirectory; };
    },
  });
});

test("Fault before anything is written: the change fails completely, the record and every session stay as they were", async () => {
  const { directory, store } = await ownerDirectory();
  const recordFile = join(directory, "cloud-owner.json");
  const original = await readFile(recordFile, "utf8");
  let fatalCalls = 0;
  const g = await startGateway(store, await store.authConfig(ORIGIN), { at: Date.now() }, () => { fatalCalls++; });
  const check = PreviewOwnerAuth.prototype.assertReplaceable;
  try {
    const a = await g.login(OLD_PASSWORD);
    PreviewOwnerAuth.prototype.assertReplaceable = function () { throw new Error("OWNER_CREDENTIAL_BINDING_MISMATCH"); };
    const reply = await g.change(a.session, { currentPassword: OLD_PASSWORD, newPassword: NEW_PASSWORD, confirmation: NEW_PASSWORD });
    PreviewOwnerAuth.prototype.assertReplaceable = check;
    assert.equal(reply.status, 400);
    assert.equal(code(reply), "OWNER_CREDENTIAL_BINDING_MISMATCH");
    assert.equal(await readFile(recordFile, "utf8"), original);
    assert.equal(await store.recoveryRequired(), false);
    assert.equal((await call(g.port, "/api/cloud-license/status", { headers: { cookie: a.session! } })).status, 200);
    assert.equal((await g.login(OLD_PASSWORD)).reply.status, 303);
    assert.equal((await g.login(NEW_PASSWORD)).reply.status, 401);
    assert.equal(fatalCalls, 0);
  } finally {
    PreviewOwnerAuth.prototype.assertReplaceable = check;
    await g.gateway.stop();
    await rm(directory, { recursive: true, force: true });
  }
});

test("Every password change code has fixed Chinese and English text, and the form uses no inline script", () => {
  const backendCodes = [
    "OWNER_CURRENT_PASSWORD_INVALID", "OWNER_NEW_PASSWORD_LENGTH_INVALID", "OWNER_NEW_PASSWORD_CONFIRMATION_MISMATCH",
    "OWNER_NEW_PASSWORD_SAME_AS_CURRENT", "OWNER_NEW_PASSWORD_CONTAINS_USERNAME", "OWNER_NEW_PASSWORD_TOO_SIMPLE",
    "OWNER_PASSWORD_CHANGE_LIMIT_WAIT", "CLOUD_RATE_LIMIT_WAIT", "OWNER_PASSWORD_CHANGE_IN_PROGRESS", "OWNER_PASSWORD_CHANGE_NOT_SUPPORTED",
    "OWNER_PASSWORD_CHANGE_RECOVERY_REQUIRED", "OWNER_PASSWORD_CHANGE_NOT_COMMITTED", "OWNER_RECORD_CHANGED_DURING_PASSWORD_CHANGE",
    "OWNER_PASSWORD_CHANGE_COMMIT_UNCERTAIN", "OWNER_CREDENTIAL_RESTART_REQUIRED", "OWNER_CREDENTIAL_BINDING_MISMATCH",
    "CLOUD_CSRF_REJECTED", "CLOUD_ORIGIN_REJECTED",
  ];
  for (const value of backendCodes) {
    assert.ok(ownerPasswordCodes().includes(value), value);
    assert.match(ownerPasswordMessage(value, "zh"), /[一-鿿]/, value);
    assert.doesNotMatch(ownerPasswordMessage(value, "en"), /[一-鿿]|Fixed code/, value);
  }
  assert.match(ownerPasswordMessage("SOMETHING_NEW", "zh"), /SOMETHING_NEW/);
  assert.match(ownerPasswordMessage("<img src=x>", "en"), /UNKNOWN$/);
  for (const language of ["zh", "en"]) {
    const form = ownerPasswordMarkup({ supported: true }, language);
    assert.equal(form.match(/type="password"/g)?.length, 3);
    assert.match(form, /autocomplete="current-password"/);
    assert.doesNotMatch(form, /<script|\son[a-z]+=/i);
    assert.doesNotMatch(ownerPasswordMarkup({ supported: false }, language), /<form/);
  }
});
