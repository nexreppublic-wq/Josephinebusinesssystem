import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { extname, join, relative, resolve } from "node:path";

import { assertPortableConfiguration, validatePortableConfiguration } from "../../../master-template-candidate/v1.0/internal/runtime/configuration-guard.mjs";
import { projectRoot } from "./fixtures.mjs";

async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await walk(path));
    if (entry.isFile()) files.push(path);
  }
  return files;
}

test("Candidate contains no real company name, personal machine path or secret-shaped value", async () => {
  const root = resolve(projectRoot, "master-template-candidate/v1.0");
  const files = (await walk(root)).filter((path) => [".md", ".json", ".mjs"].includes(extname(path)));
  const findings = [];
  for (const file of files) {
    const content = await readFile(file, "utf8");
    if (/NexRep/i.test(content)) findings.push(`${relative(root, file)}: real company token`);
    if (/[A-Za-z]:\\Users\\|[A-Za-z]:\/Users\/|\/Users\/[^<]|\/home\/[^<]/.test(content)) findings.push(`${relative(root, file)}: personal path`);
    if (/\bsk-[A-Za-z0-9_-]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}/.test(content)) findings.push(`${relative(root, file)}: secret-shaped value`);
  }
  assert.deepEqual(findings, []);
});

test("Student placeholders are empty and automated Production remains disabled", async () => {
  const setup = JSON.parse(await readFile(resolve(projectRoot, "master-template-candidate/v1.0/student-facing/company-setup.template.json"), "utf8"));
  const adapters = JSON.parse(await readFile(resolve(projectRoot, "master-template-candidate/v1.0/student-facing/adapter-preferences.template.json"), "utf8"));
  assert.equal(setup.company_namespace, null);
  assert.equal(setup.company_display_name, null);
  assert.equal(setup.company_brain_snapshot_id, null);
  assert.equal(adapters.production.preferred_adapter, null);
  assert.equal(adapters.production.automated_api_enabled, false);
});

test("Configuration Guard rejects secrets and machine-specific absolute paths", () => {
  assert.equal(validatePortableConfiguration({ company_namespace: "portable-company" }).valid, true);
  assert.throws(() => assertPortableConfiguration({ api_key: "not-allowed-value" }), /secret material/i);
  assert.throws(() => assertPortableConfiguration({ asset_location: "C:\\Users\\Person\\private.mp4" }), /machine-specific/i);
});

test("Candidate contains no Final Student ZIP or built AI Employee artifact", async () => {
  const root = resolve(projectRoot, "master-template-candidate/v1.0");
  const files = await walk(root);
  assert.equal(files.some((path) => extname(path).toLowerCase() === ".zip"), false);
  assert.equal(files.some((path) => /ai.employee.build|ai_employee_build/i.test(path)), false);
});
