import assert from "node:assert/strict";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import { extensionAreaMarkup } from "../../apps/dashboard/public/extensions-area.js";
import type { BookingPort } from "../../deploy/railway/classroom/contracts.js";
import { BookingAssistantRuntime } from "../../deploy/railway/classroom/employee-runtime.js";
import { ClassroomExtensionHost } from "../../deploy/railway/classroom/host.js";
import { CORE_BOOKING_ASSISTANT, loadExtensionRegistry, loadExtensionReport } from "../../deploy/railway/classroom/registry.js";

const repoRoot = resolve(import.meta.dirname, "../..");

function write(root: string, relative: string, value: string) {
  const target = join(root, ...relative.split("/"));
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, value);
}

const manifest = (id: string, extra: Record<string, unknown> = {}) => JSON.stringify({
  format: 1, id, displayName: `Synthetic ${id}`, api: "api/index.js", pages: [], capabilities: [], employees: [], ...extra,
});
const okApi = "export const handle = async request => ({ status: 200, body: { ok: true, path: request.path } });\n";
const employee = (id: string) => JSON.stringify({ format: 1, id, displayName: "Synthetic helper", role: "Synthetic role.", brainProfile: "sales",
  brainModules: ["faq"], tools: ["booking.read"], maxOutputTokens: 600, maxTaskCostUSD: 0.01 });

/** A fake app root with the real booking extension plus whatever the test adds. */
function appRoot(build: (extensions: string) => void, withBooking = true) {
  const root = mkdtempSync(join(tmpdir(), "nexrep-extension-area-"));
  mkdirSync(join(root, "extensions"));
  // Extension API files are ES modules, as in the repo (package.json "type": "module").
  writeFileSync(join(root, "package.json"), JSON.stringify({ type: "module" }));
  if (withBooking) cpSync(join(repoRoot, "extensions", "booking"), join(root, "extensions", "booking"), { recursive: true });
  build(join(root, "extensions"));
  return root;
}

function good(extensions: string, id: string, withPage = false) {
  write(extensions, `${id}/extension.json`, manifest(id, withPage ? { pages: ["pages/index.html", "pages/app.js"] } : {}));
  write(extensions, `${id}/api/index.js`, okApi);
  if (withPage) { write(extensions, `${id}/pages/index.html`, `<!doctype html><title>${id}</title><script src="app.js"></script>`); write(extensions, `${id}/pages/app.js`, "void 0;\n"); }
}

const fakeBooking: BookingPort = {
  list: async () => [], get: async () => { throw new Error("NOT_USED"); }, create: async () => { throw new Error("NOT_USED"); },
  update: async () => { throw new Error("NOT_USED"); }, cancel: async () => { throw new Error("NOT_USED"); },
};
const fakeAssistant = { recommend: async () => ({ reply: "synthetic", requiresHuman: true, writePerformed: false, provider: "stub" }) } as unknown as BookingAssistantRuntime;

async function serve(host: ClassroomExtensionHost) {
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void host.handle(request, response).then(handled => { if (!handled) { response.writeHead(599); response.end(); } });
  });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, close: () => new Promise<void>(done => server.close(() => done())) };
}

test("one broken extension is disabled with its code; the others still load", async () => {
  const root = appRoot(extensions => {
    good(extensions, "notes", true);
    write(extensions, "broken-json/extension.json", "{ not json");
    write(extensions, "missing-api/extension.json", manifest("missing-api"));
    write(extensions, "wrong-id/extension.json", manifest("other-id"));
    write(extensions, "too-big/extension.json", manifest("too-big"));
    write(extensions, "too-big/api/index.js", "x".repeat(262_145));
    write(extensions, "bad-path/extension.json", manifest("bad-path", { pages: ["../outside.html"] })); write(extensions, "bad-path/api/index.js", okApi);
    write(extensions, "power-grab/extension.json", manifest("power-grab", { capabilities: ["database.write"] })); write(extensions, "power-grab/api/index.js", okApi);
    write(extensions, "Bad_Name/extension.json", manifest("Bad_Name"));
    write(extensions, "auth/extension.json", manifest("auth"));
    write(extensions, "stray.txt", "a file at the top of extensions/");
    // Two extensions declare the same employee id: the first in name order keeps it.
    good(extensions, "dup-a"); write(extensions, "dup-a/employees/helper.json", employee("synthetic-helper"));
    write(extensions, "dup-a/extension.json", manifest("dup-a", { employees: ["employees/helper.json"] }));
    good(extensions, "dup-b"); write(extensions, "dup-b/employees/helper.json", employee("synthetic-helper"));
    write(extensions, "dup-b/extension.json", manifest("dup-b", { employees: ["employees/helper.json"] }));
  });
  try {
    const report = await loadExtensionReport(root);
    assert.deepEqual(report.extensions.map(item => item.definition.id), ["booking", "dup-a", "notes"]);
    assert.deepEqual(report.disabled, [
      { id: null, code: "EXTENSION_MODULE_INVALID" }, // Bad_Name: not a valid id, so no id is shown
      { id: null, code: "EXTENSION_MODULE_INVALID" }, // auth: reserved name
      { id: "bad-path", code: "EXTENSION_PATH_REJECTED" },
      { id: "broken-json", code: "EXTENSION_MANIFEST_INVALID" },
      { id: "dup-b", code: "EXTENSION_EMPLOYEE_ID_CONFLICT" },
      { id: "missing-api", code: "ENOENT" },
      { id: "power-grab", code: "EXTENSION_CAPABILITY_REJECTED" },
      { id: null, code: "EXTENSION_ROOT_FILE_REJECTED" },
      { id: "too-big", code: "EXTENSION_FILE_INVALID" },
      { id: "wrong-id", code: "EXTENSION_MANIFEST_INVALID" },
    ]);
    // The startup path (production-server) still finds the booking assistant and does not throw.
    const registry = await loadExtensionRegistry(root);
    assert.equal(registry.some(entry => entry.core), false, "the real booking extension provides it");
    assert.ok(registry.flatMap(entry => entry.employees).find(item => item.id === "booking-assistant"));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("more than 16 extensions: the rest are disabled in name order, not a startup failure", async () => {
  const root = appRoot(extensions => { for (let index = 0; index < 18; index += 1) good(extensions, `ext-${String(index).padStart(2, "0")}`); });
  try {
    const report = await loadExtensionReport(root);
    assert.equal(report.extensions.length, 16);
    assert.equal(report.extensions[0]!.definition.id, "booking");
    assert.deepEqual(report.disabled, [{ id: "ext-15", code: "EXTENSION_LIMIT_REACHED" }, { id: "ext-16", code: "EXTENSION_LIMIT_REACHED" },
      { id: "ext-17", code: "EXTENSION_LIMIT_REACHED" }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test("booking is optional: missing or broken, startup still gets the Core booking assistant definition", async () => {
  for (const [name, build] of [
    ["removed", () => undefined],
    ["broken", (extensions: string) => { cpSync(join(repoRoot, "extensions", "booking"), join(extensions, "booking"), { recursive: true }); write(extensions, "booking/extension.json", "{}"); }],
  ] as const) {
    const root = appRoot(extensions => { build(extensions); good(extensions, "notes"); }, false);
    try {
      const registry = await loadExtensionRegistry(root);
      const assistant = registry.flatMap(entry => entry.employees).find(item => item.id === "booking-assistant");
      assert.deepEqual(assistant, CORE_BOOKING_ASSISTANT, name);
      assert.deepEqual(registry.filter(entry => entry.core).map(entry => [entry.directory, entry.definition.api, entry.definition.pages]), [["", "", []]], name);
      // The Core definition is the one the runtime accepts (same id and read-only tool).
      assert.doesNotThrow(() => new BookingAssistantRuntime({} as never, fakeBooking, assistant!, { providerKey: "stub", generate: async () => ({ reply: "", requiresHuman: true }) }));
    } finally { rmSync(root, { recursive: true, force: true }); }
  }
  // No extensions/ folder at all.
  const empty = mkdtempSync(join(tmpdir(), "nexrep-extension-area-"));
  try {
    assert.deepEqual(await loadExtensionReport(empty), { extensions: [], disabled: [] });
    assert.equal((await loadExtensionRegistry(empty)).flatMap(entry => entry.employees)[0]?.id, "booking-assistant");
  } finally { rmSync(empty, { recursive: true, force: true }); }
  // The Core copy matches the official booking extension's employee file.
  const official = (await loadExtensionReport(repoRoot)).extensions.find(item => item.definition.id === "booking")!.employees[0];
  assert.deepEqual(official, CORE_BOOKING_ASSISTANT);
});

test("host: an API module that throws, has no handle or hangs is disabled; the list endpoint and pages work", async () => {
  const root = appRoot(extensions => {
    good(extensions, "notes", true);
    write(extensions, "throws/extension.json", manifest("throws")); write(extensions, "throws/api/index.js", "throw new Error('student bug at load time');\n");
    write(extensions, "no-handle/extension.json", manifest("no-handle")); write(extensions, "no-handle/api/index.js", "export const other = 1;\n");
    write(extensions, "hangs/extension.json", manifest("hangs")); write(extensions, "hangs/api/index.js", "await new Promise(() => {});\nexport const handle = async () => ({ status: 200, body: {} });\n");
    write(extensions, "broken-json/extension.json", "{");
  });
  const host = await ClassroomExtensionHost.open(root, fakeBooking, { run: work => work() }, fakeAssistant, 300);
  const server = await serve(host);
  try {
    const list = await (await fetch(`${server.base}/api/extensions`)).json() as { extensions: Array<{ id: string; page: string | null; status: string }>; disabled: Array<{ id: string; code: string; status: string }> };
    assert.deepEqual(list.extensions.map(item => [item.id, item.status, item.page]), [["booking", "ACTIVE", null], ["notes", "ACTIVE", "/extensions/notes/"]]);
    assert.deepEqual(list.disabled.map(item => [item.id, item.status, item.code]).sort(), [
      ["broken-json", "DISABLED", "EXTENSION_MANIFEST_INVALID"], ["hangs", "DISABLED", "EXTENSION_API_LOAD_TIMEOUT"],
      ["no-handle", "DISABLED", "EXTENSION_API_INVALID"], ["throws", "DISABLED", "EXTENSION_API_LOAD_FAILED"]]);
    assert.doesNotMatch(JSON.stringify(list), /student bug/, "no error text from the extension");
    assert.equal((await fetch(`${server.base}/api/extensions`, { method: "POST" })).status, 405);
    const page = await fetch(`${server.base}/extensions/notes/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<title>notes<\/title>/);
    assert.equal((await fetch(`${server.base}/extensions/throws/`)).status, 404);
    assert.equal((await fetch(`${server.base}/api/extensions/throws/`)).status, 404);
    assert.deepEqual(await (await fetch(`${server.base}/api/extensions/notes/x`)).json(), { ok: true, path: "/x" });
    const assistant = await fetch(`${server.base}/api/extensions/booking/assistant`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: "hi" }) });
    assert.equal(assistant.status, 200, "booking extension active: the assistant answers");
  } finally { await server.close(); rmSync(root, { recursive: true, force: true }); }
});

test("host without the booking extension: starts, and the assistant route says it is unavailable", async () => {
  const root = appRoot(extensions => good(extensions, "notes", true), false);
  const host = await ClassroomExtensionHost.open(root, fakeBooking, { run: work => work() }, fakeAssistant, 300);
  const server = await serve(host);
  try {
    const assistant = await fetch(`${server.base}/api/extensions/booking/assistant`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(assistant.status, 503);
    assert.deepEqual(await assistant.json(), { code: "BOOKING_ASSISTANT_UNAVAILABLE" });
    assert.equal((await fetch(`${server.base}/api/extensions/booking/`)).status, 404);
    const list = await (await fetch(`${server.base}/api/extensions`)).json() as { extensions: Array<{ id: string }> };
    assert.deepEqual(list.extensions.map(item => item.id), ["notes"]);
  } finally { await server.close(); rmSync(root, { recursive: true, force: true }); }
});

test("extension area page: escapes names, links only valid same-site pages, shows codes, cloud-only notice", () => {
  const html = extensionAreaMarkup({
    extensions: [
      { id: "notes", displayName: "<img src=x onerror=alert(1)>", page: "/extensions/notes/", employees: ["a"] },
      { id: "evil", displayName: "Evil", page: "https://attacker.example/", employees: [] },
      { id: "quote", displayName: "Quote", page: "/extensions/quote/\" onclick=\"x", employees: [] },
    ],
    disabled: [{ id: null, code: "EXTENSION_ROOT_FILE_REJECTED" }, { id: "broken", code: "EXTENSION_MANIFEST_INVALID" }],
  }, "zh");
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(html, /href="\/extensions\/notes\/" target="_blank" rel="noopener noreferrer"/);
  assert.doesNotMatch(html, /attacker\.example|onclick/);
  assert.match(html, /EXTENSION_MANIFEST_INVALID/);
  assert.match(html, /已停用/);
  assert.match(html, /名称不合规则/);
  assert.match(extensionAreaMarkup(null, "zh"), /只在云端版本/);
  assert.match(extensionAreaMarkup({ extensions: [], disabled: [] }, "en"), /No extensions yet/);
});
