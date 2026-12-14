// Zero-dependency check for the virtual office settings. Run from the repository root after editing:
//   node --test extensions/virtual-office/tests/office-config.test.mjs
import assert from "node:assert/strict";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import settings from "../pages/office-config.js";
import { buildOffice, normalizeConfig } from "../pages/office-model.js";

const root = fileURLToPath(new URL("../", import.meta.url));
async function files(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return (await Promise.all(entries.map(entry => entry.isDirectory() ? files(join(directory, entry.name)) : [join(directory, entry.name)]))).flat();
}

test("office-config.js has no invalid value (a wrong value would fall back to a default)", () => {
  const { warnings, config } = normalizeConfig(settings);
  assert.deepEqual(warnings, [], `fix these settings: ${warnings.join(", ")}`);
  assert.ok(config.rooms.length > 0);
  assert.ok(config.rooms.some(room => room.welcome), "one room welcomes new employees");
});

test("everyone in the settings gets a seat even before the system answers", () => {
  const { config } = normalizeConfig(settings);
  const office = buildOffice(config, { home: null, extensions: null }, "zh");
  const seats = office.people.map(person => `${person.seat.x},${person.seat.y}`);
  assert.equal(new Set(seats).size, seats.length, "no two people share a seat");
});

test("every file stays under the 256 KB host limit (extension.json 16 KB); manifest is unchanged in shape", async () => {
  for (const file of await files(root)) {
    const { size } = await stat(file);
    assert.ok(size <= (file.endsWith("extension.json") ? 16_384 : 262_144), `${file} is ${size} bytes`);
  }
  const manifest = JSON.parse(await readFile(join(root, "extension.json"), "utf8"));
  assert.deepEqual(Object.keys(manifest).sort(), ["api", "capabilities", "displayName", "employees", "format", "id", "pages"]);
  assert.equal(manifest.id, "virtual-office");
  assert.deepEqual(manifest.capabilities, []);
});

test("pages never load outside code or send anything but GET", async () => {
  for (const file of (await files(join(root, "pages")))) {
    const text = await readFile(file, "utf8");
    assert.doesNotMatch(text, /https?:\/\/(?!www\.w3\.org)/, `${file} must not load external URLs`);
    assert.doesNotMatch(text, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function/, `${file} must not inject markup or code`);
    assert.doesNotMatch(text, /method:\s*["'](?:POST|PUT|PATCH|DELETE)/i, `${file} is read-only`);
    if (file.endsWith(".html")) assert.doesNotMatch(text, /<script(?![^>]*\bsrc=)[^>]*>/i, "no inline script");
  }
});
