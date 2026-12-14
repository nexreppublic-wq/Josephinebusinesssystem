import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, relative, resolve } from "node:path";
import test from "node:test";

import type { BookingPort } from "../../deploy/railway/classroom/contracts.js";
import { ClassroomExtensionHost } from "../../deploy/railway/classroom/host.js";
import { loadExtensionRegistry, loadExtensionReport } from "../../deploy/railway/classroom/registry.js";
// @ts-expect-error plain ES module from the extension's pages (no type declarations, by design)
import settings from "../../extensions/virtual-office/pages/office-config.js";
// @ts-expect-error plain ES module from the extension's pages (no type declarations, by design)
import { buildOffice, normalizeConfig, recentActivity } from "../../extensions/virtual-office/pages/office-model.js";
// @ts-expect-error build verifier is a plain .mjs module
import { allowedChange } from "../../tools/cloud-build/source-build.mjs";

// Official demo extensions "virtual-office" (read-only CSS 3D office) and "sample-employee".
// Synthetic data only; HTTP only on 127.0.0.1.
const repoRoot = resolve(import.meta.dirname, "../..");
const files = (directory: string): string[] => readdirSync(directory, { withFileTypes: true })
  .flatMap(entry => entry.isDirectory() ? files(join(directory, entry.name)) : [join(directory, entry.name)]);
const bookingUnused: BookingPort = {
  list: async () => [], get: async () => { throw new Error("BOOKING_NOT_USED"); },
  create: async () => { throw new Error("BOOKING_NOT_USED"); }, update: async () => { throw new Error("BOOKING_NOT_USED"); },
  cancel: async () => { throw new Error("BOOKING_NOT_USED"); },
};

test("both official extensions load at startup next to booking (the offline EXTENSIONS_OK check)", async () => {
  const report = await loadExtensionReport(repoRoot);
  assert.deepEqual(report.disabled, [], "no extension is disabled");
  const office = report.extensions.find(entry => entry.definition.id === "virtual-office");
  assert.ok(office);
  assert.deepEqual(office.definition.capabilities, []);
  assert.deepEqual(office.employees, []);
  const sample = report.extensions.find(entry => entry.definition.id === "sample-employee");
  assert.ok(sample);
  assert.deepEqual(sample.definition.capabilities, ["booking.read"]);
  assert.deepEqual(sample.employees.map(employee => [employee.id, employee.tools]), [["sample-helper", ["booking.read"]]]);
  const registry = await loadExtensionRegistry(repoRoot);
  assert.deepEqual(registry.map(entry => entry.definition.id).sort(), ["booking", "sample-employee", "virtual-office"]);
  assert.ok(registry.some(entry => entry.employees.some(employee => employee.id === "booking-assistant")));
});

test("every file of both extensions is a path students may change, stays under the host limits and never says NexRep", () => {
  for (const extension of ["virtual-office", "sample-employee"]) {
    for (const file of files(join(repoRoot, "extensions", extension))) {
      const path = relative(repoRoot, file).replace(/\\/g, "/");
      assert.equal(allowedChange(path, {}), true, `${path} must be an allowed student extension path`);
      assert.ok(statSync(file).size <= (path.endsWith("extension.json") ? 16_384 : 262_144), path);
      assert.doesNotMatch(readFileSync(file, "utf8"), /nexrep/i, `${path} must not mention NexRep`);
    }
  }
});

test("the host serves the office pages and a read-only API; every other method is refused", async () => {
  const host = await ClassroomExtensionHost.open(repoRoot, bookingUnused, { run: work => work() });
  assert.deepEqual(host.list().extensions.find(entry => entry.id === "virtual-office"),
    { id: "virtual-office", displayName: "3D 虚拟办公室 / Virtual Office", status: "ACTIVE", page: "/extensions/virtual-office/", employees: [] });
  const server = createServer((request, response) => { void host.handle(request, response).then(handled => { if (!handled) { response.writeHead(599); response.end(); } }); });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const html = await fetch(`${base}/extensions/virtual-office/`);
    assert.equal(html.status, 200);
    assert.match(String(html.headers.get("content-type")), /^text\/html/);
    const page = await html.text();
    for (const asset of ["office.css", "office.js"]) assert.ok(page.includes(`/extensions/virtual-office/${asset}`), asset);
    for (const [asset, type] of [["office.js", /^text\/javascript/], ["office-model.js", /^text\/javascript/],
      ["office-config.js", /^text\/javascript/], ["office.css", /^text\/css/]] as const) {
      const response = await fetch(`${base}/extensions/virtual-office/${asset}`);
      assert.equal(response.status, 200, asset);
      assert.match(String(response.headers.get("content-type")), type, asset);
    }
    assert.equal((await fetch(`${base}/extensions/virtual-office/`, { method: "POST" })).status, 405);
    assert.equal((await fetch(`${base}/extensions/virtual-office/office-config.json`)).status, 404, "only declared pages are served");
    const api = await fetch(`${base}/api/extensions/virtual-office/`);
    assert.deepEqual(await api.json(), { extension: "virtual-office", mode: "READ_ONLY", statusSource: "/api/home" });
    const write = await fetch(`${base}/api/extensions/virtual-office/`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
    assert.equal(write.status, 405);
    // The office reads extension employee names through this convention; the sample employee answers it.
    const profile = await fetch(`${base}/api/extensions/sample-employee/profile`);
    assert.equal(profile.status, 200);
    const profileBody: any = await profile.json();
    assert.deepEqual(profileBody.employees.map((item: { id: string }) => item.id), ["sample-helper"]);
    assert.equal((await fetch(`${base}/api/extensions/booking/profile`)).status, 404, "extensions without a profile still work (fallback names)");
  } finally {
    await new Promise<void>(done => server.close(() => done()));
  }
});

test("the shipped settings are valid; wrong values fall back to defaults with a warning", () => {
  assert.deepEqual(normalizeConfig(settings).warnings, []);
  const { config, warnings } = normalizeConfig({
    version: 2, language: "fr", brand: { name: { zh: "<script>x</script>", en: "https://evil.example" } },
    theme: { amber: "red", floor: "#123456", unknownKey: "#000000" },
    rooms: [
      { id: "a", kind: "brain", area: { x: 0, y: 0, w: 4, h: 4 }, sign: "<b>" },
      { id: "b", kind: "spaceship", area: { x: 2, y: 2, w: 4, h: 4 } },
      { id: "c", area: { x: 12, y: 8, w: 4, h: 4 } },
      { id: "d", kind: "sales", welcome: true, area: { x: 6, y: 0, w: 4, h: 3 } },
    ],
    people: [
      { id: "x", agentId: "marketing-manager", room: "a", seat: { x: 9, y: 9 }, status: "sleeping", character: { body: "#00FF00", accessory: "laser" } },
      { id: "x", agentId: "ads-specialist" },
      { id: "y", agentId: "marketing-manager" },
      { id: "z", room: "nowhere", name: { zh: "小 Z" } },
    ],
  });
  assert.equal(config.language, "zh");
  assert.equal(config.brand.name.zh, "我的 AI 总部");
  assert.equal(config.theme.amber, "#F5B547");
  assert.equal(config.theme.floor, "#123456");
  assert.deepEqual(config.rooms.map((room: { id: string }) => room.id), ["a", "d"], "overlapping and out-of-floor rooms are dropped");
  assert.equal(config.rooms[0].sign, "A");
  assert.deepEqual(config.people.map((person: { id: string }) => person.id), ["x", "z"]);
  assert.equal(config.people[0].seat, null);
  assert.equal(config.people[0].status, "standby");
  assert.equal(config.people[0].character.accessory, "none");
  assert.equal(config.people[1].name.en, "小 Z", "a missing language falls back to the other");
  for (const expected of ["version", "language", "brand.name.zh", "brand.name.en", "theme.amber", "theme.unknownKey", "rooms[0].sign",
    "rooms[1].area", "rooms[2].area", "people[0].seat", "people[0].status", "people[0].character.accessory", "people[1].id", "people[2].agentId", "people[3].room"]) {
    assert.ok(warnings.includes(expected), expected);
  }
  assert.deepEqual(normalizeConfig(null).warnings, ["config"]);
  assert.equal(normalizeConfig({}).config.rooms[0].welcome, true, "with no rooms there is one default office");
});

test("the roster builds itself from the system and every extension; settings only style it", () => {
  const { config } = normalizeConfig(settings);
  const home = { counts: { openTasks: 2, pendingApprovals: 1 },
    recent: [{ eventType: "TASK_COMPLETED", occurredAt: "2026-11-06 09:30:00.123+00", agentId: "marketing-manager", agentName: "Marketing Manager", campaignName: "Synthetic" }],
    employees: [
      { agentId: "marketing-manager", displayName: "Marketing Manager", state: "LIVE", tasks: 3, outputs: 2, readiness: { companyBrain: "ACTIVE" } },
      { agentId: "brand-ambassador", displayName: "Brand Ambassador", state: "LIVE" },
      { agentId: "ads-specialist", displayName: "Ads Specialist", state: "PENDING_MIGRATION" },
      { agentId: "sales-consultant", displayName: "Sales Consultant", state: "SOMETHING_NEW" },
      { agentId: "new-core-hire", displayName: "New Core Hire", state: "LIVE" } ] };
  const extensions = { extensions: [{ id: "booking", employees: ["booking-assistant"] }, { id: "sample-employee", employees: ["sample-helper"] },
    { id: "student-made", employees: ["copy-writer"] }, { id: "virtual-office", employees: [] }] };
  const profiles = new Map([["sample-employee", { employees: [{ id: "sample-helper", displayName: { zh: "小帮手", en: "Helper" }, role: { zh: "范本", en: "Sample" } }] }]]);
  const office = buildOffice(config, { home, extensions, profiles }, "zh");
  const byId = new Map<string, any>(office.people.map((person: any) => [person.id, person]));
  assert.equal(byId.get("marketing-manager").name, "Mika", "settings rename a system employee");
  assert.equal(byId.get("marketing-manager").room, "marketing");
  assert.deepEqual(byId.get("marketing-manager").status, { key: "LIVE", tone: "live", label: "已上岗" });
  assert.equal(byId.get("marketing-manager").taskCount, 3);
  assert.equal(byId.get("sales-consultant").status.key, "UNKNOWN", "unknown states never look live");
  assert.equal(byId.get("new-core-hire").name, "New Core Hire", "an employee missing from the settings still appears, with the system name");
  assert.equal(byId.get("new-core-hire").room, "extensions", "new people sit in the welcome room");
  assert.equal(byId.get("sample-helper").name, "小帮手", "extension profile names are used");
  assert.equal(byId.get("sample-helper").status.key, "EXTENSION_ACTIVE");
  assert.equal(byId.get("copy-writer").name, "Copy Writer", "no profile: a readable name from the id");
  assert.equal(byId.get("booking-assistant").name, "Bea");
  assert.equal(byId.get("sage").status.key, "BRAIN_ACTIVE");
  assert.equal(byId.get("owner").human, true);
  assert.equal(byId.get("atlas").status.key, "CONFIG_PLANNED");
  const seats = office.people.map((person: any) => `${person.seat.x},${person.seat.y}`);
  assert.equal(new Set(seats).size, seats.length, "no two people share a seat");
  assert.equal(office.stats.ai, office.people.length - 1, "the Owner is not counted as an AI employee");
  assert.equal(office.stats.openTasks, 2);
  assert.equal(office.recent[0].who, "Mika");
  assert.equal(office.recent[0].what, "任务完成");
  assert.equal(office.recent[0].time.toISOString(), "2026-11-06T09:30:00.123Z");
  assert.equal(recentActivity(home, office.people, "en")[0].what, "task completed");
  // Without /api/extensions (older systems) or without /api/home nothing breaks.
  const noExtensions = buildOffice(config, { home, extensions: null }, "en");
  assert.equal(new Map<string, any>(noExtensions.people.map((person: any) => [person.id, person])).get("booking-assistant").status.key, "UNKNOWN");
  const offline = buildOffice(config, { home: null, extensions: null }, "zh");
  assert.ok(offline.people.filter((person: any) => person.agentId && person.agentId !== "company-brain").every((person: any) => person.status.key === "UNKNOWN"));
  assert.equal(offline.stats.openTasks, null);
});
