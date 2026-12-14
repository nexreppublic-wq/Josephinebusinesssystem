// Zero-dependency check for this employee. Run from the repository root after editing or copying:
//   node --test extensions/<folder>/tests/sample-employee.test.mjs
import assert from "node:assert/strict";
import { readdir, readFile, stat } from "node:fs/promises";
import { basename, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import settings from "../api/settings.js";
import { bookingReport, chat, normalizeSettings, profile } from "../api/employee-logic.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const folder = basename(root.replace(/[\\/]$/, ""));
async function files(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return (await Promise.all(entries.map(entry => entry.isDirectory() ? files(join(directory, entry.name)) : [join(directory, entry.name)]))).flat();
}

test("settings have no invalid value", () => {
  const { problems } = normalizeSettings(settings);
  assert.deepEqual(problems, [], `fix these settings: ${problems.join(", ")}`);
});

test("folder name, extension id, employee file and settings.employeeId all match (change them together when copying)", async () => {
  const manifest = JSON.parse(await readFile(join(root, "extension.json"), "utf8"));
  assert.equal(manifest.id, folder, "extension.json id must equal the folder name");
  assert.deepEqual(manifest.capabilities, ["booking.read"], "read-only: booking.read only");
  assert.equal(manifest.employees.length, 1);
  const employee = JSON.parse(await readFile(join(root, manifest.employees[0]), "utf8"));
  assert.equal(employee.id, settings.employeeId, "employees/*.json id must equal settings.employeeId");
  assert.equal(manifest.employees[0], `employees/${employee.id}.json`, "employee file name must equal its id");
  assert.deepEqual(employee.tools, ["booking.read"]);
  const page = await readFile(join(root, "pages", "employee.js"), "utf8");
  assert.match(page, new RegExp(`const EXTENSION = "${folder}";`), "pages/employee.js EXTENSION must equal the folder name");
  const html = await readFile(join(root, "pages", "index.html"), "utf8");
  for (const asset of manifest.pages.filter(name => !name.endsWith(".html")).map(name => basename(name))) {
    assert.ok(html.includes(`/extensions/${folder}/${asset}`), `pages/index.html must load /extensions/${folder}/${asset}`);
  }
});

test("every file stays under the host limits; nothing external, no inline script, no secret", async () => {
  for (const file of await files(root)) {
    const { size } = await stat(file);
    assert.ok(size <= (file.endsWith("extension.json") ? 16_384 : 262_144), `${file} is ${size} bytes`);
    const text = await readFile(file, "utf8");
    assert.doesNotMatch(text, /https?:\/\/(?!www\.w3\.org)/, `${file} must not load external URLs`);
    assert.doesNotMatch(text, /sk-[A-Za-z0-9]{8,}|api[_-]?key\s*[:=]/i, `${file} must not contain an API key`);
    if (file.endsWith(".js") || file.endsWith(".html")) assert.doesNotMatch(text, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/, file);
    if (file.endsWith(".html")) assert.doesNotMatch(text, /<script(?![^>]*\bsrc=)[^>]*>/i, "no inline script");
  }
});

test("answers come from the FAQ, the report reads bookings only, and nothing is written", () => {
  const { settings: ready } = normalizeSettings(settings);
  const known = chat(ready, { message: ready.faq[0].keywords[0], language: "zh" });
  assert.equal(known.matched, true);
  assert.equal(known.aiUsed, false);
  assert.equal(chat(ready, { message: "完全不相干的问题 xyz" }).matched, false);
  assert.throws(() => chat(ready, { message: "" }), /SAMPLE_EMPLOYEE_MESSAGE_INVALID/);
  assert.throws(() => chat(ready, { message: "hi", extra: 1 }), /SAMPLE_EMPLOYEE_FIELDS_INVALID/);
  const now = new Date("2030-01-01T00:00:00Z");
  const report = bookingReport(ready, [
    { status: "CONFIRMED", serviceName: "Synthetic consult", contactName: "Private Person", notes: "private", startsAt: "2030-01-02T02:00:00Z", endsAt: "2030-01-02T03:00:00Z", timezone: "Asia/Singapore" },
    { status: "CANCELLED", serviceName: "Cancelled one", startsAt: "2030-01-02T04:00:00Z", endsAt: "2030-01-02T05:00:00Z", timezone: "Asia/Singapore" },
    { status: "CONFIRMED", serviceName: "Too late", startsAt: "2030-03-01T04:00:00Z", endsAt: "2030-03-01T05:00:00Z", timezone: "Asia/Singapore" },
  ], now, { language: "en" });
  assert.equal(report.total, 1);
  assert.match(report.text, /10:00–11:00 · Synthetic consult/);
  assert.doesNotMatch(report.text, /Private Person|private/, "no contact names or notes in the report");
  assert.equal(report.writePerformed, false);
  assert.deepEqual(profile(ready).employees.map(item => item.id), [ready.employeeId]);
});
