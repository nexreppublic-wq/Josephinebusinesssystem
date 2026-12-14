import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { AdsSetupPackagePayloadV1Schema } from "../../agents/ads-specialist/output-schema/v1/ads-setup-package.schema.js";
import { DashboardDataService } from "../../apps/dashboard/dashboard-data.service.js";
import { AgentInstructionComposer } from "../../core/agent-packages/instruction-composer.js";
import { AgentPackageLoader } from "../../core/agent-packages/agent-package-loader.js";
import { loadAdsCapabilityWrapper } from "../../core/agent-runtime/capabilities/ads-specialist-capability-wrapper.js";
import { assertAgentActionAllowed, RoleBoundaryError } from "../../core/agent-runtime/role-policy.js";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import { applyDevelopmentMigrations, applyPortableSeed } from "../../database/dev/migration-runner.js";
import { AgentRegistryV1Schema } from "../../schemas/agent/v1/agent-registry.schema.js";

const projectRoot = fileURLToPath(new URL("../../", import.meta.url));

test("Ads Registry, Seed, Manifest, Runtime, and documentation publish one capability truth", async () => {
  const [registryText, seed, manifestText, readme, testsReadme] = await Promise.all([
    readFile(new URL("../../config/agent-registry.json", import.meta.url), "utf8"),
    readFile(new URL("../../database/seed/0001_agent_registry.sql", import.meta.url), "utf8"),
    readFile(new URL("../../agents/ads-specialist/manifest/manifest.json", import.meta.url), "utf8"),
    readFile(new URL("../../agents/ads-specialist/README.md", import.meta.url), "utf8"),
    readFile(new URL("../../agents/ads-specialist/tests/README.md", import.meta.url), "utf8"),
  ]);
  const registry = AgentRegistryV1Schema.parse(JSON.parse(registryText) as unknown);
  const manifest = JSON.parse(manifestText) as { packageVersion: string; status: string; implementationStatus: string; capabilities: string[]; forbiddenCapabilities: string[] };
  const ads = registry.agents.find((agent) => agent.agentId === "ads-specialist");
  assert.ok(ads);
  assert.equal(ads.packageVersion, "1.0.0");
  assert.equal(ads.status, "LIVE");
  assert.ok(ads.installedAt);
  assert.equal(manifest.packageVersion, ads.packageVersion);
  assert.equal(manifest.status, ads.status);
  assert.equal(manifest.implementationStatus, "READY");
  assert.deepEqual(ads.capabilities, manifest.capabilities);
  assert.match(seed, /'ads-specialist',\s*'1\.0\.0',\s*'AI Ads Specialist',\s*'1\.0\.0',\s*'1\.0\.0',\s*'agents\/ads-specialist',\s*'LIVE'/s);
  for (const capability of ["meta-write", "meta-create", "meta-launch"]) assert.ok(manifest.forbiddenCapabilities.includes(capability));
  assert.doesNotMatch(`${readme}\n${testsReadme}`, /SCAFFOLD_ONLY|Phase 01 package state|未来 Agent Package 合同/);
  assert.match(readme, /Real Meta OAuth\/READ final certification 尚未完成/);
  assert.match(`${readme}\n${testsReadme}`, /Meta WRITE、CREATE、LAUNCH.*未实现/);
});

test("Student first run keeps installed Ads package blocked on the explicit OpenAI connection gate", async () => {
  const database = await PGliteDatabase.memory();
  const environmentNames = ["AI_PROVIDER_API_KEY", "OPENAI_API_KEY"] as const;
  const previous = new Map(environmentNames.map((name) => [name, process.env[name]]));
  for (const name of environmentNames) delete process.env[name];
  try {
    await applyDevelopmentMigrations(database);
    await applyPortableSeed(database);
    const service = new DashboardDataService(database);
    const employee = (await service.employees()).find((item) => item.agentId === "ads-specialist");
    assert.ok(employee);
    assert.equal(employee.registryStatus, "LIVE");
    assert.equal(employee.packageVersion, "1.0.0");
    assert.equal(employee.implementationStatus, "READY");
    assert.equal(employee.readiness.companyBrain, "WAITING_FOR_IMPORT");
    assert.equal(employee.readiness.provider, "NOT_CONNECTED");
    assert.equal(employee.state, "OPENAI_NOT_CONNECTED");
    const center = await service.adsCenter();
    assert.equal(center.employee.state, "OPENAI_NOT_CONNECTED");
    // Dashboard-layer state, not the Ads package manifest: READ comes from /api/meta/connection,
    // and without a configured student controlled write the server reports NOT_CONFIGURED.
    assert.deepEqual(center.metaExecution, { readSource: "/api/meta/connection", controlledWrite: "NOT_CONFIGURED", launch: "NOT_OPEN" });
  } finally {
    for (const name of environmentNames) {
      const value = previous.get(name);
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await database.close();
  }
});

test("Ads package is runtime-ready with frozen-source provenance", async () => {
  const loaded = await new AgentPackageLoader(projectRoot).load("agents/ads-specialist");
  assert.equal(loaded.readyForRuntime, true);
  assert.equal(loaded.manifest.packageVersion, "1.0.0");
  assert.equal(loaded.manifest.source?.status, "FROZEN_IMMUTABLE_BASELINE");
  assert.equal(loaded.provenance?.eligibleSourceFiles, 40);
  assert.equal(loaded.provenance?.excludedSourceFiles, 82);
});

test("Ads instructions compose deterministically and preserve the Dashboard boundary", async () => {
  const loaded = await new AgentPackageLoader(projectRoot).load("agents/ads-specialist");
  const first = new AgentInstructionComposer().compose(loaded);
  const second = new AgentInstructionComposer().compose(loaded);
  assert.equal(first.content, second.content);
  assert.match(first.content, /ANALYZE \+ RECOMMEND \+ PREPARE/);
  assert.match(first.content, /Human Ads Launch Approval/);
  assert.match(first.content, /Meta WRITE and LAUNCH are not/);
});

test("Capability Wrapper separates evidence from executable availability", async () => {
  const wrapper = await loadAdsCapabilityWrapper();
  for (const category of ["READ", "ANALYZE", "RECOMMEND", "PREPARE", "WRITE", "LAUNCH", "MONITOR", "OPTIMIZE"]) {
    assert.equal(wrapper.manifest.capabilities.some((item) => item.category === category), true);
  }
  for (const item of wrapper.manifest.capabilities.filter((capability) => ["WRITE", "LAUNCH"].includes(capability.category))) {
    assert.equal(item.executable, false);
  }
  assert.equal(wrapper.manifest.capabilities.find((item) => item.name === "meta-read")?.dashboardRuntimeStatus, "PENDING_RUNTIME_CONFIGURATION");
  assert.equal(wrapper.manifest.capabilities.find((item) => item.name === "meta-write")?.dashboardRuntimeStatus, "NOT_IMPLEMENTED");
  assert.equal(wrapper.manifest.capabilities.find((item) => item.name === "meta-launch")?.dashboardRuntimeStatus, "NOT_IMPLEMENTED");
  assert.equal(wrapper.publicToolAllowlist.allowed.some((item) => item.executable && /write|create|launch|sandbox|diagnostic/i.test(`${item.tool} ${item.mode}`)), false);
  for (const excluded of ["diagnostic-exports", "sandbox-executors", "controlled-write-runtime", "development-tools", "meta-write", "meta-create", "meta-launch"]) {
    assert.equal(wrapper.publicToolAllowlist.excluded.includes(excluded), true);
  }
});

test("Ads role allows preparation and rejects strategy, creative, launch, and Sales ownership", () => {
  for (const action of ["ads-setup", "audience-targeting", "budget-recommendation", "placement", "bidding-logic", "optimization-logic"] as const) {
    assert.doesNotThrow(() => assertAgentActionAllowed("ads-specialist", action));
  }
  for (const action of ["campaign-strategy-ownership", "final-creative-production", "meta-ads-launch", "sales-follow-up"] as const) {
    assert.throws(() => assertAgentActionAllowed("ads-specialist", action), RoleBoundaryError);
  }
});

test("Ads output contract fails closed on spend, WRITE, or missing approval stop", () => {
  const fixture = createValidAdsOutput();
  assert.equal(AdsSetupPackagePayloadV1Schema.safeParse(fixture).success, true);
  assert.equal(AdsSetupPackagePayloadV1Schema.safeParse({ ...fixture, launchPreparation: { ...fixture.launchPreparation, realAdsCreated: true } }).success, false);
  assert.equal(AdsSetupPackagePayloadV1Schema.safeParse({ ...fixture, budget: { ...fixture.budget, spendAuthorized: true } }).success, false);
  assert.equal(AdsSetupPackagePayloadV1Schema.safeParse({ ...fixture, capabilityBoundary: { ...fixture.capabilityBoundary, metaWrite: "AVAILABLE" } }).success, false);
});

test("Ads package contains no Sandbox executor, diagnostic export, credential, or production identifier", async () => {
  const files = await new AgentPackageLoader(projectRoot).load("agents/ads-specialist");
  const joined = Object.values(files.slots).flat().map((file) => `${file.path}\n${file.content}`).join("\n");
  assert.doesNotMatch(joined, /sandbox-(?:campaign|adset).*executor|execution-receipt|authorization-r\d/i);
  assert.doesNotMatch(joined, /(?:sk-[A-Za-z0-9]|OPENAI_API_KEY\s*=|ACCESS_TOKEN\s*=|C:\\Users\\)/i);
  const manifest = await readFile(new URL("../../agents/ads-specialist/manifest/manifest.json", import.meta.url), "utf8");
  assert.doesNotMatch(manifest, /NexRep|Student Owner|ad_account_id|page_id/i);
});

function createValidAdsOutput() {
  const recommendation = { recommendation: "Prepare the approved setup.", rationale: "Uses approved evidence.", requiresHumanDecision: true };
  return {
    contractVersion: "1.0.0" as const,
    sourceChecks: { companyBrain: "checked" as const, approvedCampaignBrief: "checked" as const, approvedCampaignBriefOutputId: "00000000-0000-4000-8000-000000000001", approvedCreativePackage: "checked" as const, approvedCreativePackageOutputId: "00000000-0000-4000-8000-000000000002", agentPackageVersion: "1.0.0" as const },
    adsSetup: { campaignObjective: "Approved objective", proposedStructure: ["One campaign"], destinationRecommendation: recommendation, trackingAndMeasurementPlan: ["Verify tracking"], namingConvention: "Campaign | Audience | Creative" },
    audienceAndTargeting: { approvedAudienceTranslation: "Approved audience only", segments: [recommendation], exclusions: [], strategicChangesEscalated: true as const },
    budget: { currency: "USD", recommendedDailyMinimum: 10, recommendedDailyMaximum: 20, durationDays: 7, allocationRationale: "Recommendation only", spendAuthorized: false as const },
    placements: { recommendations: [recommendation], finalSelectionRequiresHumanApproval: true as const },
    biddingAndOptimization: { deliveryObjective: "Approved KPI", biddingRecommendation: recommendation, optimizationLogic: ["Review evidence"], automaticChangesAuthorized: false as const },
    launchPreparation: { readiness: "READY_FOR_HUMAN_REVIEW" as const, checklist: [{ item: "Inputs", status: "READY" as const, note: "Approved", fieldKey:null, reasonCode:null, evidenceReference:null }], metaWrite: "NOT_EXECUTED" as const, realAdsCreated: false as const, realBudgetSpent: false as const },
    monitoringAndKpi: { approvedBusinessKpiPreserved: true as const, primaryKpi: "Approved KPI", diagnosticMetrics: ["Delivery"], reportingCadence: "Daily", measurementLimitations: [] },
    optimizationRecommendations: [recommendation],
    capabilityBoundary: { dashboardAgentRuntime: "LIVE" as const, metaRead: "NOT_REQUESTED" as const, metaWrite: "NOT_ENABLED" as const, metaLaunch: "NOT_ENABLED" as const },
    approvalGate: { type: "HUMAN_ADS_LAUNCH_APPROVAL" as const, status: "REQUIRED" as const, stopBeforeExecution: true as const },
  };
}
