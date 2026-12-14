import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import type { Server } from "node:http";
import test from "node:test";

import { createDashboardServer } from "../../apps/dashboard/server.js";
import { DashboardBusinessIdentityService } from "../../apps/dashboard/dashboard-business-identity.service.js";
import { resolveCompanyBrainBrandTheme } from "../../core/company-brain/theme/company-brain-brand-theme.service.js";
import { OpenAIProviderConnectionService } from "../../core/provider-connection/openai-provider-connection.service.js";
import { digestPortableCompanyBrainPackage } from "../../schemas/company-brain/portable/v1/canonical-json.js";
import type { PortableCompanyBrainPackageV1, PortableJsonValue } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";
import { createSyntheticCompanyBrainFixture } from "../fixtures/portable-company-brain/v1/synthetic-company-brain-package.js";

const syntheticFixture = createSyntheticCompanyBrainFixture();

type MutablePackage = PortableCompanyBrainPackageV1 & Record<string, unknown>;

function setAnswer(value: MutablePackage, moduleId: string, questionId: string, answer: PortableJsonValue) {
  const module = value.modules.find(candidate => candidate.moduleId === moduleId);
  assert.ok(module, `fixture module ${moduleId}`);
  const current = module.answers.find(candidate => candidate.questionId === questionId);
  const next = {
    questionId, question: `Synthetic ${moduleId}.${questionId}`, tier: "core" as const, required: true,
    knowledgeType: "long_term" as const, originalLanguage: "en", originalAnswer: answer,
    structuredAnswer: answer, verification: "HUMAN_ANSWER" as const,
  };
  if (current) Object.assign(current, next); else module.answers.push(next);
}

function packageWithTheme(companyId: string, revision: string, companyName: string, visualRules: PortableJsonValue): MutablePackage {
  const value = structuredClone(syntheticFixture) as MutablePackage;
  value.companyId = companyId;
  value.packageId = randomUUID();
  value.brainRevision = revision;
  setAnswer(value, "foundation", "business_name", companyName);
  setAnswer(value, "foundation", "business_intro", `${companyName} authoritative portable identity.`);
  setAnswer(value, "foundation", "industry", "Professional education");
  setAnswer(value, "brand", "visual_rules", visualRules);
  value.modules[0]!.title = `  ${value.modules[0]!.title}  `;
  value.integrity.digest = digestPortableCompanyBrainPackage(value);
  return value;
}

async function start(database: Awaited<ReturnType<typeof createTestDatabase>>, openAI?: OpenAIProviderConnectionService) {
  const server = createDashboardServer(database, undefined, openAI ? { openAIProviderConnection: openAI } : undefined);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return { server, base: `http://127.0.0.1:${address.port}` };
}

async function stop(server: Server) {
  await new Promise<void>(resolve => server.close(() => resolve()));
}

async function json(base: string, path: string, options: RequestInit = {}) {
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers ?? {}) },
  });
  return { response, body: await response.json() as Record<string, any> };
}

async function importReviewActivate(base: string, value: MutablePackage, replaceActiveConfirmed: boolean) {
  const imported = await json(base, "/api/company-brain/import", { method: "POST", body: JSON.stringify(value) });
  assert.equal(imported.response.status, 201);
  const versionId = imported.body.latestImport.companyBrainVersionId as string;
  const opened = await json(base, "/api/company-brain/review", {
    method: "POST", body: JSON.stringify({ companyBrainVersionId: versionId }),
  });
  const review = opened.body.latestImport.review;
  const confirmed = await json(base, `/api/company-brain/review/${review.id}/decision`, {
    method: "POST", body: JSON.stringify({
      expectedDraftDigest: review.draftDigest, decision: "APPROVED", humanConfirmed: true,
    }),
  });
  assert.equal(confirmed.body.lifecycleStage, "HUMAN_CONFIRMED");
  const activated = await json(base, "/api/company-brain/activate", {
    method: "POST", body: JSON.stringify({
      reviewTargetId: review.id, companyId: value.companyId, packageId: value.packageId,
      packageDigest: value.integrity.digest, companyBrainVersionId: versionId,
      draftDigest: review.draftDigest, findingsDigest: review.findingsDigest,
      humanConfirmed: true, replaceActiveConfirmed,
    }),
  });
  return { versionId, activated, review };
}

function contrast(left: string, right: string) {
  const luminance = (hex: string) => {
    const channels = [1, 3, 5].map(index => Number.parseInt(hex.slice(index, index + 2), 16) / 255)
      .map(value => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
    return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
  };
  const high = Math.max(luminance(left), luminance(right));
  const low = Math.min(luminance(left), luminance(right));
  return (high + 0.05) / (low + 0.05);
}

test("brand color extraction is deterministic, frozen-field-only, portable, and accessible", () => {
  const companyId = randomUUID();
  const explicit = packageWithTheme(companyId, "1", "Theme Company", {
    palette: "Primary #40c9bb, secondary #F26522, accent #FF7A00, neutral #FFFFFF",
  });
  const active = resolveCompanyBrainBrandTheme(explicit, { activeBrainVersionId: randomUUID(), activeBrainVersion: 1 });
  assert.equal(active.status, "ACTIVE");
  assert.deepEqual(active.explicitColors, ["#40C9BB", "#F26522", "#FF7A00", "#FFFFFF"]);
  assert.deepEqual([active.primaryColor, active.secondaryColor, active.accentColor], ["#40C9BB", "#F26522", "#FF7A00"]);
  assert.deepEqual(active.sourceRefs, ["brand.visual_rules"]);
  assert.ok(contrast(active.primaryColor, active.onPrimary) >= 4.5);
  assert.ok(contrast(active.secondaryColor, active.onSecondary) >= 4.5);

  const absent = packageWithTheme(companyId, "2", "No Palette", "Use the approved design system without explicit HEX colors.");
  assert.equal(resolveCompanyBrainBrandTheme(absent, { activeBrainVersionId: randomUUID(), activeBrainVersion: 2 }).status, "DEFAULT");
  const invalid = packageWithTheme(companyId, "3", "Invalid Palette", "Use #123, rgb(1,2,3), and not-a-color.");
  assert.equal(resolveCompanyBrainBrandTheme(invalid, { activeBrainVersionId: randomUUID(), activeBrainVersion: 3 }).status, "DEFAULT");
  const neutralOnly = packageWithTheme(companyId, "4", "Neutral Palette", "Use #FFFFFF, #111111 and #EEEEEE.");
  assert.equal(resolveCompanyBrainBrandTheme(neutralOnly, { activeBrainVersionId: randomUUID(), activeBrainVersion: 4 }).status, "DEFAULT");

  const forbiddenSource = packageWithTheme(companyId, "5", "Wrong Field", "No colors here.");
  setAnswer(forbiddenSource, "brand", "logo_rules", "Try #00FF00 from a logo rule.");
  forbiddenSource.integrity.digest = digestPortableCompanyBrainPackage(forbiddenSource);
  assert.equal(resolveCompanyBrainBrandTheme(forbiddenSource, { activeBrainVersionId: randomUUID(), activeBrainVersion: 5 }).status, "DEFAULT");
});

test("import, review and failed replacement never change theme; activate and reviewed restore update atomically and survive restart", async () => {
  const database = await createTestDatabase();
  let running = await start(database);
  try {
    const companyId = randomUUID();
    const v1 = packageWithTheme(companyId, "1", "Company V1", "Use #40C9BB, #F26522 and #FF7A00.");
    const initial = await json(running.base, "/api/business-identity");
    assert.equal(initial.body.brandThemeStatus, "DEFAULT");

    const imported = await json(running.base, "/api/company-brain/import", { method: "POST", body: JSON.stringify(v1) });
    assert.equal(imported.body.businessIdentity.brandThemeStatus, "DEFAULT", "import cannot alter the live theme");
    const v1Id = imported.body.latestImport.companyBrainVersionId as string;
    const opened = await json(running.base, "/api/company-brain/review", { method: "POST", body: JSON.stringify({ companyBrainVersionId: v1Id }) });
    assert.equal(opened.body.businessIdentity.brandThemeStatus, "DEFAULT", "review cannot alter the live theme");
    const v1Review = opened.body.latestImport.review;
    await json(running.base, `/api/company-brain/review/${v1Review.id}/decision`, { method: "POST", body: JSON.stringify({
      expectedDraftDigest: v1Review.draftDigest, decision: "APPROVED", humanConfirmed: true,
    }) });
    const v1Activated = await json(running.base, "/api/company-brain/activate", { method: "POST", body: JSON.stringify({
      reviewTargetId: v1Review.id, companyId, packageId: v1.packageId, packageDigest: v1.integrity.digest,
      companyBrainVersionId: v1Id, draftDigest: v1Review.draftDigest, findingsDigest: v1Review.findingsDigest,
      humanConfirmed: true, replaceActiveConfirmed: false,
    }) });
    assert.equal(v1Activated.body.businessIdentity.primaryColor, "#40C9BB");
    assert.equal(v1Activated.body.businessIdentity.brandThemeStatus, "ACTIVE");

    const v2 = packageWithTheme(companyId, "2", "Company V2", "Use #3255AA, #AA3366 and #C97819.");
    const importedV2 = await json(running.base, "/api/company-brain/import", { method: "POST", body: JSON.stringify(v2) });
    const v2Id = importedV2.body.latestImport.companyBrainVersionId as string;
    assert.equal(importedV2.body.businessIdentity.primaryColor, "#40C9BB");
    const openedV2 = await json(running.base, "/api/company-brain/review", { method: "POST", body: JSON.stringify({ companyBrainVersionId: v2Id }) });
    const v2Review = openedV2.body.latestImport.review;
    await json(running.base, `/api/company-brain/review/${v2Review.id}/decision`, { method: "POST", body: JSON.stringify({
      expectedDraftDigest: v2Review.draftDigest, decision: "APPROVED", humanConfirmed: true,
    }) });
    const rejectedReplacement = await json(running.base, "/api/company-brain/activate", { method: "POST", body: JSON.stringify({
      reviewTargetId: v2Review.id, companyId, packageId: v2.packageId, packageDigest: v2.integrity.digest,
      companyBrainVersionId: v2Id, draftDigest: v2Review.draftDigest, findingsDigest: v2Review.findingsDigest,
      humanConfirmed: true, replaceActiveConfirmed: false,
    }) });
    assert.equal(rejectedReplacement.response.status, 409);
    assert.equal((await json(running.base, "/api/business-identity")).body.primaryColor, "#40C9BB");

    const v2Activated = await json(running.base, "/api/company-brain/activate", { method: "POST", body: JSON.stringify({
      reviewTargetId: v2Review.id, companyId, packageId: v2.packageId, packageDigest: v2.integrity.digest,
      companyBrainVersionId: v2Id, draftDigest: v2Review.draftDigest, findingsDigest: v2Review.findingsDigest,
      humanConfirmed: true, replaceActiveConfirmed: true,
    }) });
    assert.equal(v2Activated.body.businessIdentity.primaryColor, "#3255AA");

    const restoreOpened = await json(running.base, `/api/company-brain/versions/${v1Id}/restore-review`, { method: "POST", body: "{}" });
    assert.equal(restoreOpened.response.status, 201);
    assert.equal(restoreOpened.body.businessIdentity.activeBrainVersionId, v2Id);
    assert.equal(restoreOpened.body.businessIdentity.primaryColor, "#3255AA");
    const restore = restoreOpened.body.versionHistory.find((row: any) => row.versionId === v1Id).restore;
    const restoreApproved = await json(running.base, `/api/company-brain/restore/${restore.id}/decision`, { method: "POST", body: JSON.stringify({
      expectedSourceBrainDigest: restore.sourceBrainDigest, decision: "APPROVED", humanConfirmed: true,
    }) });
    assert.equal(restoreApproved.body.businessIdentity.activeBrainVersionId, v2Id, "confirmation is not activation");
    const restored = await json(running.base, `/api/company-brain/restore/${restore.id}/activate`, {
      method: "POST", body: JSON.stringify({ humanConfirmed: true }),
    });
    assert.equal(restored.body.businessIdentity.activeBrainVersionId, v1Id);
    assert.equal(restored.body.businessIdentity.primaryColor, "#40C9BB");
    const activeRows = await database.query<{ id: string }>("SELECT id FROM company_brain_versions WHERE status='ACTIVE'");
    assert.deepEqual(activeRows.rows.map(row => row.id), [v1Id]);

    await stop(running.server);
    running = await start(database);
    const afterRestart = await json(running.base, "/api/company-brain/lifecycle");
    assert.equal(afterRestart.body.businessIdentity.activeBrainVersionId, v1Id);
    assert.equal(afterRestart.body.businessIdentity.primaryColor, "#40C9BB");
    assert.equal(afterRestart.body.versionHistory.find((row: any) => row.versionId === v1Id).versionStatus, "ACTIVE");
  } finally {
    await stop(running.server).catch(() => undefined);
    await database.close();
  }
});

test("Verify remains fail-closed before OpenAI and becomes ready immediately after a secured connection", async () => {
  const database = await createTestDatabase();
  const environment: Record<string, string | undefined> = {};
  const vaultKey = randomBytes(32);
  const openAI = new OpenAIProviderConnectionService(database, {
    environment,
    keyProvider: async () => vaultKey,
    fetchImplementation: async () => new Response(JSON.stringify({
      id: "resp_company_brain_p0_connection", model: "gpt-5.6-sol",
      usage: { input_tokens: 2, output_tokens: 1, total_tokens: 3 }, output_text: "OK",
    }), { status: 200 }),
  });
  const running = await start(database, openAI);
  try {
    const companyId = randomUUID();
    const value = packageWithTheme(companyId, "1", "Ready Company", "Use #40C9BB and #F26522.");
    const activated = await importReviewActivate(running.base, value, false);
    assert.equal(activated.activated.response.status, 200);
    const before = await json(running.base, "/api/company-brain/lifecycle");
    assert.equal(before.body.verify.openAI, "NOT_CONNECTED");
    assert.equal(before.body.verify.companyBrain, "ACTIVE");
    assert.equal(before.body.verify.ready, false);
    assert.ok(Object.values(before.body.verify.employees).every(value => value === "NOT_READY"));

    await openAI.saveCredential(["sk", "proj", "synthetic-company-brain-p0-never-network-123456789"].join("-"));
    await openAI.testConnection();
    const after = await json(running.base, "/api/company-brain/lifecycle");
    assert.equal(after.body.verify.openAI, "CONNECTED");
    assert.equal(after.body.verify.companyBrain, "ACTIVE");
    assert.equal(after.body.verify.brandTheme, "ACTIVE");
    assert.equal(after.body.verify.ready, true, JSON.stringify(after.body.verify));
    assert.deepEqual(Object.values(after.body.verify.employees), ["READY", "READY", "READY", "READY"]);
    assert.ok(!JSON.stringify(after.body).includes("synthetic-company-brain-p0-never-network"));
  } finally {
    await stop(running.server);
    await database.close();
  }
});

test("restore evidence tables are append-only and rejected restores cannot alter ACTIVE state", async () => {
  const database = await createTestDatabase();
  const running = await start(database);
  try {
    const companyId = randomUUID();
    const v1 = packageWithTheme(companyId, "1", "One", "Use #40C9BB and #F26522.");
    const one = await importReviewActivate(running.base, v1, false);
    const v2 = packageWithTheme(companyId, "2", "Two", "Use #3255AA and #AA3366.");
    const two = await importReviewActivate(running.base, v2, true);
    assert.equal(two.activated.response.status, 200);
    const opened = await json(running.base, `/api/company-brain/versions/${one.versionId}/restore-review`, { method: "POST", body: "{}" });
    const restore = opened.body.versionHistory.find((row: any) => row.versionId === one.versionId).restore;
    await json(running.base, `/api/company-brain/restore/${restore.id}/decision`, { method: "POST", body: JSON.stringify({
      expectedSourceBrainDigest: restore.sourceBrainDigest, decision: "REJECTED", humanConfirmed: true,
    }) });
    const blocked = await json(running.base, `/api/company-brain/restore/${restore.id}/activate`, { method: "POST", body: JSON.stringify({ humanConfirmed: true }) });
    assert.equal(blocked.response.status, 409);
    assert.equal(blocked.body.code, "RESTORE_NOT_APPROVED");
    assert.equal((await new DashboardBusinessIdentityService(database).get()).activeBrainVersionId, two.versionId);
    await assert.rejects(() => database.query("UPDATE portable_company_brain_restore_decisions SET decision='APPROVED' WHERE restore_target_id=$1", [restore.id]), /immutable/i);
  } finally {
    await stop(running.server);
    await database.close();
  }
});
