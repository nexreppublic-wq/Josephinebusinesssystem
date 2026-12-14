import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { studentMetaAdsWriteHttp } from "../../apps/dashboard/student-meta-ads-write-http.js";
import { currentStudentMetaAdsBinding } from "../../integrations/meta-ads/student-controlled-write-vault.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";

function responseCapture() {
  let status = 0; let body = "";
  return {
    response: {
      writeHead(value: number) { status = value; },
      end(value?: unknown) { body += value === undefined ? "" : String(value); },
    } as never,
    result: () => ({ status, body }),
  };
}

test("Student U4b route is Business-Owner reachable, starts OFF, and exposes six-object settings without network", async () => {
  const database = await createTestDatabase();
  const root = await mkdtemp(join(process.cwd(), ".student-u4b-route-"));
  try {
    await activateSyntheticPortableCompanyBrain(database, randomUUID());
    const brain = await currentStudentMetaAdsBinding(database);
    assert.ok(brain);
    let operations = 0;
    const vault = {
      binding: brain,
      async status() { return { configured: true, state: "READ_ONLY" as const, activeBrainVerified: true }; },
      async readConfiguration() { return { state: "READ_ONLY" as const, connectionId: "meta-test", referenceId: "ref-test",
        adAccountId: "123456", businessId: "654321", graphApiVersion: "v23.0", expectedCurrency: "MYR" }; },
      async withToken() { assert.fail("GET settings must not read a token or call Meta"); },
    };
    const route = studentMetaAdsWriteHttp({ database, root, publicOrigin: "https://student.example.test",
      ownerActor: "student-workspace-owner", encryptedReadManager: async () => ({ vault } as never),
      runOperation: async work => { operations += 1; return work(); } });

    const settings = responseCapture();
    assert.equal(await route({ method: "GET", headers: {} } as never, settings.response,
      new URL("https://student.example.test/owner/meta-ads-settings")), true);
    assert.equal(settings.result().status, 200);
    for (const required of ["Ad Account ID", "Landing Page URL", "Pixel ID", "年龄下限", "地点", "Custom Audience",
      "每日预算", "禁用词", "命名模板", "6个外部写入"]) assert.match(settings.result().body, new RegExp(required));

    const write = responseCapture();
    assert.equal(await route({ method: "GET", headers: {} } as never, write.response,
      new URL("https://student.example.test/owner/meta-ads-write")), true);
    assert.equal(write.result().status, 200);
    assert.match(write.result().body, /Status: <strong>OFF<\/strong>/);
    assert.match(write.result().body, /ENABLE PAUSED META ADS WRITE/);
    assert.match(write.result().body, /Emergency OFF now/);
    assert.equal(operations, 2);
  } finally {
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
});
