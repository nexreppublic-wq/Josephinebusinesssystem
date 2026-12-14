import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

// @ts-expect-error Browser module is intentionally shipped as JavaScript without TypeScript declarations.
import { brainErrorText } from "../../apps/dashboard/public/company-brain.js";
import { createDashboardServer } from "../../apps/dashboard/server.js";
import {
  PortableCompanyBrainImportError,
  PortableCompanyBrainImportService,
} from "../../core/company-brain/import/portable-company-brain-import.service.js";
import { StudentCloudConfigurationContract } from "../../core/deployment-config/student-cloud-contract.js";
import { CloudUpgradeCoordinator } from "../../core/student-update/cloud-coordination.js";
import { digestPortableCompanyBrainPackage } from "../../schemas/company-brain/portable/v1/canonical-json.js";
import type { PortableCompanyBrainPackageV1 } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { createSyntheticCompanyBrainFixture } from "../fixtures/portable-company-brain/v1/synthetic-company-brain-package.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";

const root = new URL("../../", import.meta.url);
const read = (path: string) => readFile(new URL(path, root), "utf8");

/** Every code the Company Brain import banner can receive: the import service's
 * error-code union, the mapper's codes and the Dashboard Company Brain HTTP codes. */
async function importErrorCodes(): Promise<string[]> {
  const service = await read("core/company-brain/import/portable-company-brain-import.service.ts");
  const union = /export type PortableCompanyBrainImportErrorCode =([\s\S]*?);/.exec(service);
  assert.ok(union, "import error-code union must stay discoverable");
  const codes = [...union[1]!.matchAll(/"([A-Z_]+)"/g)].map((match) => match[1]!);
  const mapper = await read("core/company-brain/import/portable-company-brain-mapper.ts");
  const mapping = /readonly code: ((?:"[A-Z_]+"\s*\|?\s*)+),/.exec(mapper);
  assert.ok(mapping, "mapping error codes must stay discoverable");
  codes.push(...[...mapping[1]!.matchAll(/"([A-Z_]+)"/g)].map((match) => match[1]!));
  const http = await read("apps/dashboard/company-brain-http.ts");
  codes.push(...[...http.matchAll(/new DashboardCompanyBrainError\("([A-Z_]+)"/g)].map((match) => match[1]!), "COMPANY_BRAIN_REQUEST_FAILED");
  return [...new Set(codes)].sort();
}

function fixtureMissing(questionIds: readonly string[]) {
  const value = createSyntheticCompanyBrainFixture() as PortableCompanyBrainPackageV1;
  const foundation = value.modules.find((module) => module.moduleId === "foundation")!;
  const present = new Set(foundation.answers.map((answer) => answer.questionId));
  for (const questionId of ["business_name", "business_intro", "industry"]) {
    if (present.has(questionId) || questionIds.includes(questionId)) continue;
    foundation.answers.push({ questionId, question: `Synthetic ${questionId}`, tier: "core", required: true,
      knowledgeType: "long_term", originalLanguage: "en", originalAnswer: `Synthetic ${questionId}`,
      structuredAnswer: `Synthetic ${questionId}`, verification: "HUMAN_ANSWER" });
  }
  foundation.answers = foundation.answers.filter((answer) => !questionIds.includes(answer.questionId));
  value.integrity.digest = digestPortableCompanyBrainPackage(value);
  return value;
}

test("every Company Brain import error code has a zh and en translation", async () => {
  const codes = await importErrorCodes();
  for (const required of ["MAPPING_REQUIRED_FIELD_MISSING", "UNKNOWN_QUESTION_ID", "PACKAGE_ID_CONFLICT", "BRAIN_REVISION_CONFLICT"]) {
    assert.ok(codes.includes(required), `${required} is discovered`);
  }
  const zh = JSON.parse(await read("apps/dashboard/public/locales/zh.json")) as Record<string, string>;
  const en = JSON.parse(await read("apps/dashboard/public/locales/en.json")) as Record<string, string>;
  for (const code of codes) {
    const key = `brain.error.${code}`;
    assert.equal(typeof zh[key], "string", `zh missing ${key}`);
    assert.equal(typeof en[key], "string", `en missing ${key}`);
    assert.ok(zh[key]!.trim() && en[key]!.trim(), `${key} is not empty`);
    assert.match(zh[key]!, /[一-鿿]/u, `zh ${key} is Chinese`);
    assert.notEqual(zh[key], en[key], `${key} is translated`);
  }
  for (const key of ["brain.error.missingFields", "brain.error.field", "brain.error.maximumLength"]) {
    assert.ok(zh[key] && en[key], key);
  }
});

test("MAPPING_REQUIRED_FIELD_MISSING carries the exact missing field list and writes no Company root", async () => {
  const database = await createTestDatabase();
  try {
    await assert.rejects(new PortableCompanyBrainImportService(database).stage(fixtureMissing(["business_intro", "industry"])), (error: unknown) => {
      assert.ok(error instanceof PortableCompanyBrainImportError);
      assert.equal(error.code, "MAPPING_REQUIRED_FIELD_MISSING");
      assert.deepEqual(error.fields, ["foundation.business_intro", "foundation.industry"]);
      assert.equal(error.field, null);
      return true;
    });
    await assert.rejects(new PortableCompanyBrainImportService(database).stage(fixtureMissing(["business_name"])), (error: unknown) => {
      assert.ok(error instanceof PortableCompanyBrainImportError);
      assert.equal(error.code, "MAPPING_REQUIRED_FIELD_MISSING");
      assert.deepEqual(error.fields, ["foundation.business_name"]);
      return true;
    });
    const roots = await database.query<{ count: number }>("SELECT count(*)::int AS count FROM company_brains");
    assert.equal(roots.rows[0]?.count, 0);
  } finally { await database.close(); }
});

test("import HTTP returns the field list; banner shows Chinese text, code and field names (same format as field-constraint)", async () => {
  const database = await createTestDatabase();
  try {
    const cloudConfiguration = new StudentCloudConfigurationContract(database, new CloudUpgradeCoordinator({ assertReady() {} }));
    const server = createDashboardServer(database, undefined, { productionMode: true, ownerAuthorized: () => true, cloudConfiguration });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const { port } = server.address() as { port: number };
      const response = await fetch(`http://127.0.0.1:${port}/api/company-brain/import`, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(fixtureMissing(["business_intro", "industry"])),
      });
      assert.equal(response.status, 400);
      const body = await response.json() as Record<string, unknown>;
      assert.equal(body.code, "MAPPING_REQUIRED_FIELD_MISSING");
      assert.deepEqual(body.fields, ["foundation.business_intro", "foundation.industry"]);

      const zh = JSON.parse(await read("apps/dashboard/public/locales/zh.json")) as Record<string, string>;
      const en = JSON.parse(await read("apps/dashboard/public/locales/en.json")) as Record<string, string>;
      const zhText = brainErrorText(body, (key: string) => zh[key] ?? key);
      assert.equal(zhText, `${zh["brain.error.MAPPING_REQUIRED_FIELD_MISSING"]} · MAPPING_REQUIRED_FIELD_MISSING · 缺少字段: foundation.business_intro, foundation.industry`);
      assert.match(brainErrorText(body, (key: string) => en[key] ?? key), /Missing fields: foundation\.business_intro, foundation\.industry$/);
    } finally { await new Promise<void>((resolve) => server.close(() => resolve())); }
  } finally { await database.close(); }
});

test("banner keeps the field-constraint format and drops unsafe field entries", async () => {
  const zh = JSON.parse(await read("apps/dashboard/public/locales/zh.json")) as Record<string, string>;
  const t = (key: string) => zh[key] ?? key;
  assert.equal(brainErrorText({ code: "MAPPING_FIELD_CONSTRAINT_FAILED", field: "foundation.business_name", maximumLength: 200 }, t),
    `${zh["brain.error.MAPPING_FIELD_CONSTRAINT_FAILED"]} · MAPPING_FIELD_CONSTRAINT_FAILED · 字段: foundation.business_name · 最多字符数: 200`);
  assert.equal(brainErrorText({ code: "MAPPING_REQUIRED_FIELD_MISSING", fields: ["foundation.industry", "<img src=x>", 7, "a b"] }, t),
    `${zh["brain.error.MAPPING_REQUIRED_FIELD_MISSING"]} · MAPPING_REQUIRED_FIELD_MISSING · 缺少字段: foundation.industry`);
  assert.equal(brainErrorText({ code: "PACKAGE_ID_CONFLICT" }, t), `${zh["brain.error.PACKAGE_ID_CONFLICT"]} · PACKAGE_ID_CONFLICT`);
  assert.equal(brainErrorText(null, t), `${zh["brain.error.COMPANY_BRAIN_REQUEST_FAILED"]} · COMPANY_BRAIN_REQUEST_FAILED`);
  // The shared Dashboard request helper must pass the field details through to this banner.
  const app = await read("apps/dashboard/public/app.js");
  assert.match(app, /error\.field = data\.field; error\.maximumLength = data\.maximumLength; error\.fields = data\.fields;/);
});
