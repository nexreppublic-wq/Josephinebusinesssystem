import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { request as httpRequest, type IncomingHttpHeaders } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { createCloudLicenseGateway } from "../../deploy/railway/license-gateway.js";
import { CloudOwnerStore } from "../../deploy/railway/owner-store.js";

// v2.3.3 P3 / P4 / P8. Synthetic values only; HTTP stays on 127.0.0.1 and the Host header carries the public host.
const ORIGIN = "https://student.local";
const HOST = "student.local";
const EMAIL = "owner@example.test";
const USERNAME = "synthetic-owner";
const PASSWORD = "synthetic gateway passphrase 2026";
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
const code = (reply: Reply) => JSON.parse(reply.body).code;

let otpRequests = 0;
const license = {
  assertReady() {}, assertDispatchReady() {}, assertIdentity() { return { id: binding.installationId }; },
  enableBusinessExecution() {}, pauseBusinessExecution() {}, maintenanceDue() { return false; },
  status() { return { active: false, state: "INACTIVE" }; },
  async requestOtp() { otpRequests++; return { challengeId: "synthetic-challenge", expiresIn: 600 }; },
} as unknown as Parameters<typeof createCloudLicenseGateway>[0]["license"];

async function startGateway(clock: { at: number }) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), "nexrep-gateway-restrictions-")));
  const store = await CloudOwnerStore.open({ directory, binding, expectedEmail: EMAIL, create: true });
  await store.claim(USERNAME, PASSWORD, PASSWORD, () => {});
  let businessRequests = 0;
  const gateway = createCloudLicenseGateway({
    license, now: () => clock.at,
    authConfig: (await store.authConfig(ORIGIN))!,
    ownerSetup: { store, expectedEmail: EMAIL, publicOrigin: ORIGIN },
    runLicenseOperation: (work) => work(),
    validateStorage: async () => {},
    startBusiness: async () => ({
      health: async () => {}, stop: async () => {},
      handleRequest(request, response) {
        businessRequests++;
        // Synthetic upload sink: count the bytes and answer once the whole body arrived.
        let bytes = 0;
        request.on("data", (chunk: Buffer) => { bytes += chunk.length; });
        request.on("end", () => { response.writeHead(200, { "content-type": "application/json" }); response.end(JSON.stringify({ bytes })); });
      },
    }),
  });
  await new Promise<void>((resolve) => gateway.server.listen(0, "127.0.0.1", resolve));
  const address = gateway.server.address();
  assert.ok(address && typeof address === "object");
  const port = address.port;
  let cached: { cookie: string; token: string } | undefined;
  // CSRF sessions last 15 minutes on the gateway clock; pass fresh=true after moving the clock.
  const csrf = async (fresh = false) => {
    if (cached && !fresh) return cached;
    const reply = await call(port, "/api/cloud-license/session");
    assert.equal(reply.status, 200);
    cached = { cookie: setCookie(reply, "__Host-cloud_csrf")!, token: JSON.parse(reply.body).csrf as string };
    return cached;
  };
  const login = async () => {
    const c = await csrf();
    const reply = await call(port, "/auth/login", {
      method: "POST", body: new URLSearchParams({ username: USERNAME, password: PASSWORD }).toString(),
      headers: { origin: ORIGIN, cookie: c.cookie, "x-csrf-token": c.token, "content-type": "application/x-www-form-urlencoded" },
    });
    assert.equal(reply.status, 303);
    const session = setCookie(reply, "preview_session");
    assert.ok(session);
    return session!;
  };
  const close = async () => { await gateway.stop(); await rm(directory, { recursive: true, force: true }); };
  return { gateway, port, csrf, login, close, businessRequests: () => businessRequests };
}

test("P4: no site-wide 180-per-minute limit; login, CSRF session, password, License and OTP limits still answer 429", async () => {
  const clock = { at: Date.now() };
  const g = await startGateway(clock);
  try {
    const session = await g.login();
    await g.gateway.startVerifiedBusiness();
    // 250 ordinary requests from one address inside the same minute: none is refused (old limit: the 181st got 429).
    for (let index = 1; index <= 250; index++) {
      const page = await call(g.port, "/auth/login");
      assert.equal(page.status, 200, `login page request ${index}`);
      const business = await call(g.port, "/", { headers: { cookie: session } });
      assert.equal(business.status, 200, `business request ${index}`);
    }
    assert.equal(g.businessRequests(), 250);

    // New CSRF sessions: 20 per minute per address (one was used by the login above).
    clock.at += 61_000;
    for (let index = 1; index <= 20; index++) assert.equal((await call(g.port, "/api/cloud-license/session")).status, 200, `session ${index}`);
    const sessionLimited = await call(g.port, "/api/cloud-license/session");
    assert.equal(sessionLimited.status, 429);
    assert.equal(code(sessionLimited), "CLOUD_RATE_LIMIT_WAIT");

    // Sign-in: 20 per 15 minutes per address (counted before the content-type check; the real login above was one).
    clock.at += 16 * 60_000;
    const c = await g.csrf(true);
    const signIn = () => call(g.port, "/auth/login", { method: "POST", body: "{}",
      headers: { origin: ORIGIN, cookie: c.cookie, "x-csrf-token": c.token, "content-type": "application/json" } });
    for (let index = 1; index <= 20; index++) assert.equal(code(await signIn()), "CLOUD_LOGIN_CONTENT_TYPE_REQUIRED", `sign-in ${index}`);
    const signInLimited = await signIn();
    assert.equal(signInLimited.status, 429);
    assert.equal(code(signInLimited), "CLOUD_RATE_LIMIT_WAIT");

    // Password change: 10 per 15 minutes per address (requests with wrong fields never count as wrong passwords).
    const changePassword = () => call(g.port, "/api/owner-account/password", { method: "POST", body: JSON.stringify({ synthetic: true }),
      headers: { origin: ORIGIN, cookie: `${c.cookie}; ${session}`, "x-csrf-token": c.token, "content-type": "application/json" } });
    for (let index = 1; index <= 10; index++) assert.equal(code(await changePassword()), "CLOUD_REQUEST_FIELDS_INVALID", `password ${index}`);
    const passwordLimited = await changePassword();
    assert.equal(passwordLimited.status, 429);
    assert.equal(code(passwordLimited), "CLOUD_RATE_LIMIT_WAIT");

    // License actions: 12 per minute per Owner session.
    const licenseCall = (path: string, body: string) => call(g.port, path, { method: "POST", body,
      headers: { origin: ORIGIN, cookie: `${c.cookie}; ${session}`, "x-csrf-token": c.token, "content-type": "application/json" } });
    for (let index = 1; index <= 12; index++) assert.equal((await licenseCall("/api/cloud-license/synthetic", "{}")).status, 404, `license ${index}`);
    const licenseLimited = await licenseCall("/api/cloud-license/synthetic", "{}");
    assert.equal(licenseLimited.status, 429);
    assert.equal(code(licenseLimited), "CLOUD_RATE_LIMIT_WAIT");

    // License email code: one request per 60 seconds per Owner session.
    clock.at += 61_000;
    otpRequests = 0;
    assert.equal((await licenseCall("/api/cloud-license/send-otp", JSON.stringify({ email: EMAIL }))).status, 200);
    const otpLimited = await licenseCall("/api/cloud-license/send-otp", JSON.stringify({ email: EMAIL }));
    assert.equal(otpLimited.status, 429);
    assert.equal(code(otpLimited), "OTP_RATE_LIMIT_WAIT");
    assert.equal(otpRequests, 1, "the refused request never reached the License Authority");

    // Host and Origin gates are unchanged.
    assert.equal((await call(g.port, "/", { headers: { host: "wrong.student.local", cookie: session } })).status, 421);
    const foreign = await call(g.port, "/", { method: "POST", headers: { origin: "https://attacker.example", cookie: session } });
    assert.equal(foreign.status, 403);
    assert.equal(code(foreign), "CLOUD_ORIGIN_REJECTED");
  } finally { await g.close(); }
});

test("P8: a successful sign-in opens the Dashboard; without a ready License the Dashboard still sends the Owner to /license", async () => {
  const g = await startGateway({ at: Date.now() });
  try {
    const script = (await call(g.port, "/cloud-license.js")).body;
    const loginHandler = script.slice(script.indexOf("#login"), script.indexOf("}else{"));
    assert.match(loginHandler, /await post\('\/auth\/login'[^;]*;location\.assign\('\/'\);/);
    assert.doesNotMatch(loginHandler, /location\.assign\('\/license'\)/);

    const session = await g.login();
    const notReady = await call(g.port, "/", { headers: { cookie: session } });
    assert.equal(notReady.status, 303);
    assert.equal(notReady.headers.location, "/license");
    assert.equal(g.businessRequests(), 0);

    await g.gateway.startVerifiedBusiness();
    const ready = await call(g.port, "/", { headers: { cookie: session } });
    assert.equal(ready.status, 200);
    assert.equal(g.businessRequests(), 1);
    // Without an Owner session the Dashboard still asks for sign-in.
    const anonymous = await call(g.port, "/");
    assert.equal(anonymous.status, 303);
    assert.equal(anonymous.headers.location, "/auth/login");
  } finally { await g.close(); }
});

/** Sends `chunks` MiB of synthetic bytes, one MiB every `everyMs`, and reports how the request ended. */
function slowUpload(port: number, session: string, chunks: number, everyMs: number) {
  return new Promise<{ status: number; body: string } | { error: string }>((resolve) => {
    const chunk = Buffer.alloc(1024 * 1024, 0x61);
    let settled = false;
    const done = (value: { status: number; body: string } | { error: string }) => { if (!settled) { settled = true; resolve(value); } };
    const request = httpRequest({ host: "127.0.0.1", port, path: "/api/synthetic-upload", method: "POST", headers: {
      host: HOST, origin: ORIGIN, cookie: session, "content-type": "application/octet-stream", "content-length": String(chunk.length * chunks),
    } }, (response) => {
      const parts: Buffer[] = [];
      response.on("data", (part) => parts.push(Buffer.from(part)));
      response.on("end", () => done({ status: response.statusCode ?? 0, body: Buffer.concat(parts).toString("utf8") }));
      response.on("error", (error) => done({ error: error.message }));
    });
    request.on("error", (error) => done({ error: error.message }));
    void (async () => {
      for (let index = 0; index < chunks && !settled && !request.destroyed; index++) {
        request.write(chunk);
        await delay(everyMs);
      }
      if (!settled && !request.destroyed) request.end();
    })();
  });
}

/** Opens a raw connection and sends one header line every 2 seconds without ever finishing the headers. */
function slowHeaders(port: number) {
  return new Promise<{ closedAfterMs: number; reply: string }>((resolve) => {
    const started = Date.now();
    const socket = connect(port, "127.0.0.1");
    let reply = "";
    let timer: NodeJS.Timeout | undefined;
    socket.on("connect", () => {
      socket.write(`GET / HTTP/1.1\r\nHost: ${HOST}\r\n`);
      let line = 0;
      timer = setInterval(() => { if (!socket.destroyed) socket.write(`X-Synthetic-${line++}: slow\r\n`); }, 2_000);
    });
    socket.on("data", (data) => { reply += data.toString("utf8"); });
    socket.on("error", () => {});
    socket.on("close", () => { clearInterval(timer); resolve({ closedAfterMs: Date.now() - started, reply }); });
  });
}

test("P3: a large upload that takes longer than 20 seconds is not cut; slow headers are still cut after 15 seconds", { timeout: 120_000 }, async () => {
  const current = await startGateway({ at: Date.now() });
  // Control: the same gateway with the old 20-second request limit shows the upload below really outlasts it.
  const old = await startGateway({ at: Date.now() });
  try {
    assert.equal(current.gateway.server.requestTimeout, 300_000);
    assert.equal(current.gateway.server.headersTimeout, 15_000);
    assert.equal(current.gateway.server.maxHeadersCount, 50);
    old.gateway.server.requestTimeout = 20_000;
    const [currentSession, oldSession] = await Promise.all([current.login(), old.login()]);
    await Promise.all([current.gateway.startVerifiedBusiness(), old.gateway.startVerifiedBusiness()]);

    // 48 MiB sent over about 34 seconds (Node checks request time limits every 30 seconds).
    const started = Date.now();
    const [upload, oldUpload, headers] = await Promise.all([
      slowUpload(current.port, currentSession, 48, 700),
      slowUpload(old.port, oldSession, 48, 700),
      slowHeaders(current.port),
    ]);
    const elapsed = Date.now() - started;

    assert.ok(elapsed > 20_000, `upload took ${elapsed} ms`);
    assert.ok("status" in upload, JSON.stringify(upload));
    assert.equal(upload.status, 200);
    assert.deepEqual(JSON.parse(upload.body), { bytes: 48 * 1024 * 1024 });

    assert.ok(!("status" in oldUpload) || oldUpload.status !== 200, "the old 20-second limit cut the same upload");

    assert.ok(headers.closedAfterMs >= 15_000, `slow headers closed after ${headers.closedAfterMs} ms`);
    assert.ok(headers.closedAfterMs < 60_000, `slow headers closed after ${headers.closedAfterMs} ms`);
    assert.doesNotMatch(headers.reply, /^HTTP\/1\.1 200/);
  } finally { await Promise.all([current.close(), old.close()]); }
});
