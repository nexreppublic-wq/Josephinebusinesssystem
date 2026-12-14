import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createDashboardServer } from "../../apps/dashboard/server.js";
import { DashboardBusinessIdentityService } from "../../apps/dashboard/dashboard-business-identity.service.js";
import { readCompanyBrainJson } from "../../apps/dashboard/company-brain-http.js";
// @ts-expect-error Browser module is intentionally shipped as JavaScript without TypeScript declarations.
import { companyBrainMarkup } from "../../apps/dashboard/public/company-brain.js";
import { DeploymentConfigurationService, PortableConfigurationDefaults } from "../../core/deployment-config/configuration.js";
import { digestPortableCompanyBrainPackage } from "../../schemas/company-brain/portable/v1/canonical-json.js";
import type { PortableCompanyBrainPackageV1, PortableJsonValue } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";
import { createSyntheticCompanyBrainFixture } from "../fixtures/portable-company-brain/v1/synthetic-company-brain-package.js";

const syntheticFixture = createSyntheticCompanyBrainFixture();

type MutablePackage = PortableCompanyBrainPackageV1 & Record<string, unknown>;

function setAnswer(value: MutablePackage, moduleId: string, questionId: string, answer: PortableJsonValue) {
  const module = value.modules.find(candidate => candidate.moduleId === moduleId);
  assert.ok(module, `fixture module ${moduleId}`);
  const next = { questionId, question: `Synthetic ${moduleId}.${questionId}`, tier: "core" as const, required: true,
    knowledgeType: "long_term" as const, originalLanguage: "en", originalAnswer: answer,
    structuredAnswer: answer, verification: "HUMAN_ANSWER" as const };
  const current = module.answers.find(candidate => candidate.questionId === questionId);
  if (current) Object.assign(current, next); else module.answers.push(next);
}

function portablePackage(companyId: string, businessName: string, revision: string): MutablePackage {
  const value = structuredClone(syntheticFixture) as MutablePackage;
  value.companyId = companyId;
  value.packageId = randomUUID();
  value.brainRevision = revision;
  setAnswer(value, "foundation", "business_name", businessName);
  setAnswer(value, "foundation", "business_intro", `${businessName} official portable identity.`);
  setAnswer(value, "foundation", "industry", "Professional education");
  setAnswer(value, "brand", "visual_rules", "Use the approved visual system; no explicit HEX palette was supplied.");
  setAnswer(value, "brand", "logo_rules", "Invent a red logo automatically.");
  value.integrity.digest = digestPortableCompanyBrainPackage(value);
  return value;
}

async function withServer(run: (base: string) => Promise<void>) {
  const database = await createTestDatabase();
  await new DeploymentConfigurationService(database).initializeCurrentDeployment();
  const server = createDashboardServer(database);
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as { port: number };
  try { await run(`http://127.0.0.1:${address.port}`); }
  finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await database.close();
  }
}

async function json(base: string, path: string, options: RequestInit = {}) {
  const response = await fetch(`${base}${path}`, { ...options, headers: { "content-type": "application/json", ...(options.headers ?? {}) } });
  return { response, body: await response.json() as Record<string, any> };
}

test("Portable Company Brain HTTP reader preserves UTF-8 when transport chunks split a Chinese code point", async () => {
  const value = portablePackage(randomUUID(), "示例人工智能工作室", "utf8-chunk-regression");
  const body = Buffer.from(JSON.stringify(value), "utf8");
  const marker = Buffer.from("人", "utf8");
  const markerOffset = body.indexOf(marker);
  assert.ok(markerOffset >= 0);

  const splitOffset = markerOffset + 1;
  async function* splitRequest() {
    yield body.subarray(0, splitOffset);
    yield body.subarray(splitOffset);
  }

  const parsed = await readCompanyBrainJson(splitRequest()) as PortableCompanyBrainPackageV1;
  assert.equal(parsed.modules.some(module => JSON.stringify(module).includes("示例人工智能工作室")), true);
  assert.equal(digestPortableCompanyBrainPackage(parsed), value.integrity.digest);

  const legacyDecoded = String(body.subarray(0, splitOffset)) + String(body.subarray(splitOffset));
  assert.match(legacyDecoded, /�/);
  assert.notEqual(digestPortableCompanyBrainPackage(JSON.parse(legacyDecoded)), value.integrity.digest);
});

test("DashboardBusinessIdentityV1 uses the portable default theme and deployment presentation settings cannot override it", async () => {
  const database = await createTestDatabase();
  try {
    const deployment = new DeploymentConfigurationService(database);
    await deployment.initializeCurrentDeployment();
    const neutral = await new DashboardBusinessIdentityService(database, () => "2026-10-02T00:00:00.000Z").get();
    assert.equal(neutral.companyName, "Your Company");
    assert.equal(neutral.visualIdentitySource, "AI_BUSINESS_SYSTEM_DEFAULT");
    assert.equal(neutral.brandThemeStatus, "DEFAULT");
    assert.doesNotMatch(JSON.stringify(neutral), /NexRep|#40c9bb|#f26522/i);

    const snapshot = await deployment.snapshot();
    await deployment.saveHumanConfirmedVisualIdentity({
      logo: "", primaryColor: "#123456", secondaryColor: "#345678", accentColor: "#56789A", fontFamily: "Georgia, serif",
    }, snapshot.revision, "student-owner", "2026-10-02T01:00:00.000Z");
    const confirmed = await new DashboardBusinessIdentityService(database).get();
    assert.equal(confirmed.primaryColor, "#315D62");
    assert.equal(confirmed.visualIdentitySource, "AI_BUSINESS_SYSTEM_DEFAULT");
    assert.equal(confirmed.fontFamily, "Georgia, serif");
    assert.equal(confirmed.provenance.visualIdentityConfirmedBy, "student-owner");

    const afterVisual = await deployment.snapshot();
    const staleGenericWrite = structuredClone(afterVisual.content);
    staleGenericWrite.visualIdentity = { ...staleGenericWrite.visualIdentity!, primaryColor: "#FFFFFF" };
    staleGenericWrite.branding.companyName = "Stale Deployment Name";
    await deployment.save(staleGenericWrite, afterVisual.revision);
    assert.equal((await deployment.get()).visualIdentity?.primaryColor, "#123456", "general Settings cannot replace confirmed visual provenance");
  } finally { await database.close(); }
});

test("Portable V1 import, review, explicit activation, identity projection, replacement guard, and reload are exact", async () => {
  await withServer(async base => {
    const invalid = await json(base, "/api/company-brain/import", { method: "POST", body: "{}" });
    assert.equal(invalid.response.status, 400);
    assert.equal(invalid.body.code, "INVALID_PACKAGE");
    assert.deepEqual(invalid.body.validation, {
      overall: "FAIL", structureValidation: "FAIL", packageIntegrity: "NOT_RUN",
      humanReview: "NOT_AVAILABLE", activationReadiness: "BLOCKED", existingActiveBrain: "UNCHANGED",
    });

    const initial = await json(base, "/api/company-brain/lifecycle");
    const companyId = randomUUID();
    const firstPackage = portablePackage(companyId, "Northstar Learning", "1");
    firstPackage.modules[0]!.title = `  ${firstPackage.modules[0]!.title}  `;
    firstPackage.integrity.digest = digestPortableCompanyBrainPackage(firstPackage);
    const imported = await json(base, "/api/company-brain/import", { method: "POST", body: JSON.stringify(firstPackage) });
    assert.equal(imported.response.status, 201);
    assert.equal(imported.body.lifecycleStage, "VALIDATED");
    assert.equal(imported.body.latestImport.validation.structureValidation, "PASS");
    assert.equal(imported.body.latestImport.validation.packageIntegrity, "PASS");
    assert.equal(imported.body.latestImport.validation.overall, "PASS");
    assert.equal(imported.body.businessIdentity.companyName, "Your Company", "import never auto-activates");
    assert.equal(imported.body.latestImport.identity.companyName, "Northstar Learning");
    assert.doesNotMatch(JSON.stringify(imported.body), /Invent a red logo|fictional inferred logo|mappedKnowledge/);

    const versionId = imported.body.latestImport.companyBrainVersionId;
    const opened = await json(base, "/api/company-brain/review", { method: "POST", body: JSON.stringify({ companyBrainVersionId: versionId }) });
    assert.equal(opened.body.lifecycleStage, "REVIEW_REQUIRED");
    const review = opened.body.latestImport.review;

    const premature = await json(base, "/api/company-brain/activate", { method: "POST", body: JSON.stringify({
      reviewTargetId: review.id, companyId, packageId: firstPackage.packageId, packageDigest: firstPackage.integrity.digest,
      companyBrainVersionId: versionId, draftDigest: review.draftDigest, findingsDigest: review.findingsDigest,
      humanConfirmed: true, replaceActiveConfirmed: false,
    }) });
    assert.equal(premature.response.status, 409);
    assert.equal(premature.body.code, "NO_DECISION");

    const approved = await json(base, `/api/company-brain/review/${review.id}/decision`, { method: "POST", body: JSON.stringify({
      expectedDraftDigest: review.draftDigest, decision: "APPROVED", humanConfirmed: true,
    }) });
    assert.equal(approved.body.lifecycleStage, "HUMAN_CONFIRMED");

    const activated = await json(base, "/api/company-brain/activate", { method: "POST", body: JSON.stringify({
      reviewTargetId: review.id, companyId, packageId: firstPackage.packageId, packageDigest: firstPackage.integrity.digest,
      companyBrainVersionId: versionId, draftDigest: review.draftDigest, findingsDigest: review.findingsDigest,
      humanConfirmed: true, replaceActiveConfirmed: false,
    }) });
    assert.equal(activated.response.status, 200);
    assert.equal(activated.body.lifecycleStage, "ACTIVATED");
    assert.equal(activated.body.businessIdentity.companyName, "Northstar Learning");
    assert.equal(activated.body.businessIdentity.activeBrainVersionId, versionId);
    assert.equal(activated.body.businessIdentity.activeBrainDigest, review.draftDigest);
    assert.ok(activated.body.businessIdentity.activationId);
    assert.notEqual(activated.body.businessIdentity.primaryColor.toLowerCase(), "#ff0000", "free-text visual rules are not parsed");
    assert.equal(initial.body.businessIdentity.visualIdentitySource, "AI_BUSINESS_SYSTEM_DEFAULT");

    const reloaded = await json(base, "/api/business-identity");
    assert.equal(reloaded.body.companyName, "Northstar Learning");
    assert.equal(reloaded.body.activeBrainVersionId, versionId);
    assert.equal(reloaded.body.activationId, activated.body.businessIdentity.activationId);

    const tamperedPackage = portablePackage(companyId, "Tampered Draft", "tampered");
    tamperedPackage.modules[0]!.answers[0]!.structuredAnswer = "Changed after Producer digest";
    const rejected = await json(base, "/api/company-brain/import", { method: "POST", body: JSON.stringify(tamperedPackage) });
    assert.equal(rejected.response.status, 400);
    assert.equal(rejected.body.code, "INTEGRITY_MISMATCH");
    assert.deepEqual(rejected.body.validation, {
      overall: "FAIL", structureValidation: "PASS", packageIntegrity: "FAIL",
      humanReview: "NOT_AVAILABLE", activationReadiness: "BLOCKED", existingActiveBrain: "UNCHANGED",
    });
    assert.equal((await json(base, "/api/business-identity")).body.activeBrainVersionId, versionId,
      "failed DRAFT integrity never changes the ACTIVE Company Brain");

    const secondPackage = portablePackage(companyId, "Northstar Learning V2", "2");
    const secondImported = await json(base, "/api/company-brain/import", { method: "POST", body: JSON.stringify(secondPackage) });
    const secondVersionId = secondImported.body.latestImport.companyBrainVersionId;
    const secondOpened = await json(base, "/api/company-brain/review", { method: "POST", body: JSON.stringify({ companyBrainVersionId: secondVersionId }) });
    const secondReview = secondOpened.body.latestImport.review;
    await json(base, `/api/company-brain/review/${secondReview.id}/decision`, { method: "POST", body: JSON.stringify({
      expectedDraftDigest: secondReview.draftDigest, decision: "APPROVED", humanConfirmed: true,
    }) });
    const replacementBlocked = await json(base, "/api/company-brain/activate", { method: "POST", body: JSON.stringify({
      reviewTargetId: secondReview.id, companyId, packageId: secondPackage.packageId, packageDigest: secondPackage.integrity.digest,
      companyBrainVersionId: secondVersionId, draftDigest: secondReview.draftDigest, findingsDigest: secondReview.findingsDigest,
      humanConfirmed: true, replaceActiveConfirmed: false,
    }) });
    assert.equal(replacementBlocked.response.status, 409);
    assert.equal(replacementBlocked.body.code, "ACTIVE_REPLACEMENT_CONFIRMATION_REQUIRED");
    assert.equal((await json(base, "/api/business-identity")).body.activeBrainVersionId, versionId, "existing ACTIVE version is not silently overwritten");
  });
});

test("visual identity endpoint persists logo/font presentation while semantic theme remains Company Brain controlled", async () => {
  await withServer(async base => {
    const config = await json(base, "/api/config");
    const saved = await json(base, "/api/business-identity/visual", { method: "PUT", body: JSON.stringify({
      expectedRevision: config.body.revision,
      humanConfirmed: true,
      visualIdentity: { logo: "", primaryColor: "#244A52", secondaryColor: "#6A8178", accentColor: "#936B42", fontFamily: "Arial, sans-serif" },
    }) });
    assert.equal(saved.response.status, 200);
    assert.equal(saved.body.businessIdentity.primaryColor, "#315D62");
    assert.equal(saved.body.businessIdentity.visualIdentitySource, "AI_BUSINESS_SYSTEM_DEFAULT");
    const reload = await json(base, "/api/config");
    assert.equal(reload.body.theme.primary, "#315D62");
    assert.equal(reload.body.businessIdentity.fontFamily, "Arial, sans-serif");
    assert.equal(reload.body.branding.companyName, "Your Company");
    assert.doesNotMatch(reload.body.productName, /NexRep/i);
  });
});

test("Company Brain consumer UI is bilingual and employee readiness source remains unchanged", async () => {
  const [enRaw, zhRaw, client, registryRaw] = await Promise.all([
    readFile(new URL("../../apps/dashboard/public/locales/en.json", import.meta.url), "utf8"),
    readFile(new URL("../../apps/dashboard/public/locales/zh.json", import.meta.url), "utf8"),
    readFile(new URL("../../apps/dashboard/public/company-brain.js", import.meta.url), "utf8"),
    readFile(new URL("../../config/agent-registry.json", import.meta.url), "utf8"),
  ]);
  const en = JSON.parse(enRaw) as Record<string, unknown>, zh = JSON.parse(zhRaw) as Record<string, unknown>;
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zh).sort());
  for (const key of ["brain.import.title", "brain.review.confirmTitle", "brain.activate.title", "brain.visual.title", "brain.source.copy",
    "brain.validation.structure", "brain.validation.integrity", "brain.validation.humanReview", "brain.validation.activationReadiness"]) {
    assert.ok(en[key], `English locale ${key}`); assert.ok(zh[key], `Chinese locale ${key}`);
  }
  assert.match(client, /humanConfirmed: true/);
  assert.match(client, /replaceActiveConfirmed/);
  assert.match(client, /error\?\.validation/);
  assert.match(client, /brain\.validation\.currentAttempt/);
  assert.doesNotMatch(client, /visual_rules|logo_rules|OPENAI_API_KEY|META_ACCESS_TOKEN|sk-[A-Za-z0-9_-]{12,}/i);
  const registry = JSON.parse(registryRaw) as { agents: Array<{ agentId: string; status: string }> };
  assert.equal(registry.agents.find(row => row.agentId === "marketing-manager")?.status, "LIVE");
  assert.equal(registry.agents.find(row => row.agentId === "brand-ambassador")?.status, "LIVE");
});

test("Company Brain UI preserves the baseline ACTIVE runtime beside portable lifecycle onboarding in both languages", async () => {
  const [enRaw, zhRaw] = await Promise.all([
    readFile(new URL("../../apps/dashboard/public/locales/en.json", import.meta.url), "utf8"),
    readFile(new URL("../../apps/dashboard/public/locales/zh.json", import.meta.url), "utf8"),
  ]);
  const state = {
    lifecycleStage: "IMPORT",
    latestImport: null,
    businessIdentity: {
      companyName: "Northstar Learning", systemName: "AI Business System", logo: "",
      primaryColor: "#315D62", secondaryColor: "#667C76", accentColor: "#4B7780",
      primarySoft: "#E9EFEF", secondarySoft: "#EEF1F0", onPrimary: "#FFFFFF", onSecondary: "#FFFFFF",
      fontFamily: "system-ui", brandText: "#173A3D", brandSurface: "#F4F7F6",
      activeBrainVersion: 3, activeBrainDigest: "a".repeat(64), visualIdentitySource: "AI_BUSINESS_SYSTEM_DEFAULT",
      brandThemeStatus: "DEFAULT", brandFieldMapping: { sourceRefs: [], explicitColors: [], extractionRule: "EXPLICIT_HEX_ONLY_FROM_FROZEN_V1_VISUAL_FIELDS" },
    },
    versionHistory: [],
    verify: { ready: false, openAI: "NOT_CONNECTED", companyBrain: "ACTIVE", brandTheme: "DEFAULT", employees: {
      "marketing-manager": "NOT_READY", "brand-ambassador": "NOT_READY", "ads-specialist": "NOT_READY", "sales-consultant": "NOT_READY",
    } },
  };
  const activeBrain = {
    displayName: "Northstar Learning", versionStatus: "ACTIVE", versionNumber: 3,
    activatedAt: "2026-10-02T05:00:00.000Z", defaultLocale: "en", defaultTimezone: "Asia/Singapore",
    content: { mission: "Make expert learning portable." },
    entries: [{ category: "offer", title: "Core programme", content: "A structured learning programme." }],
  };
  const render = (dictionary: Record<string, string>, active: typeof activeBrain | null) => companyBrainMarkup(state, {}, {
    t: (key: string) => dictionary[key] ?? key,
    pill: (value: string) => `<span>${value}</span>`,
    fmtDate: (value: string) => value,
    pretty: (value: string) => value.replaceAll("_", " "),
    empty: (key: string) => `<div>${dictionary[key] ?? key}</div>`,
  }, active);
  const en = render(JSON.parse(enRaw) as Record<string, string>, activeBrain);
  const zh = render(JSON.parse(zhRaw) as Record<string, string>, activeBrain);
  const noActive = render(JSON.parse(enRaw) as Record<string, string>, null);

  for (const markup of [en, zh]) {
    assert.match(markup, /Northstar Learning/);
    assert.match(markup, /V3/);
    assert.match(markup, /Asia\/Singapore/);
    assert.match(markup, /Make expert learning portable\./);
    assert.match(markup, /Core programme/);
    assert.match(markup, /id="brain-package-file"/);
    assert.match(markup, /brain-lifecycle/);
    assert.match(markup, /brain-visual-form/);
  }
  assert.match(en, /Active runtime/);
  assert.match(en, /Active knowledge/);
  assert.match(zh, /当前运行版本/);
  assert.match(zh, /当前知识/);
  assert.doesNotMatch(noActive, /brain-runtime|Make expert learning portable|Core programme/);
  assert.match(noActive, /id="brain-package-file"/);
});

test("Dashboard route and navigation contracts preserve the baseline and expose production Owner modules", async () => {
  const [app, index] = await Promise.all([
    readFile(new URL("../../apps/dashboard/public/app.js", import.meta.url), "utf8"),
    readFile(new URL("../../apps/dashboard/public/index.html", import.meta.url), "utf8"),
  ]);
  const routeSet = [...app.matchAll(/route\s*===\s*["']([^"']+)["']/g)].map(match => match[1]).sort();
  assert.deepEqual([...new Set(routeSet)], [
    "ads-center", "analytics", "approvals", "ask", "asset", "brain", "campaign", "campaign-new", "campaigns", "chat",
    "content-library", "crm", "employee", "extensions", "home", "marketing", "missing-input", "missing-input-validation", "preferences",
    "sales-center", "settings", "task", "tasks", "team", "usage",
  ]);
  const navigation = [...index.matchAll(/href="(#\/[^"]+)"/g)].map(match => match[1]);
  assert.deepEqual([...new Set(navigation)].sort(), [
    "#/ads-center", "#/analytics", "#/approvals", "#/brain", "#/campaigns", "#/chat", "#/content-library",
    "#/crm", "#/extensions", "#/home", "#/marketing", "#/preferences", "#/sales-center", "#/settings", "#/tasks", "#/team", "#/usage",
  ]);
});
