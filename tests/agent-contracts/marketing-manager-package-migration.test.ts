import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { getMarketingInputContract, MarketingInputContractRegistryV1Schema } from "../../agents/marketing-manager/input-schema/input-contract-registry.js";
import { MarketingManagerTaskInputV1Schema } from "../../agents/marketing-manager/input-schema/v1/marketing-manager-task.schema.js";
import { getMarketingOutputContract, MarketingOutputContractRegistryV1Schema } from "../../agents/marketing-manager/output-schema/output-contract-registry.js";
import {
  AiEmployeeTaskBriefPayloadV1Schema,
  ContentDirectionPayloadV1Schema,
  KpiPlanPayloadV1Schema,
  MarketingStrategyActionPlanPayloadV1Schema,
} from "../../agents/marketing-manager/output-schema/v1/document-contracts.schema.js";
import { AgentPackageLoader } from "../../core/agent-packages/agent-package-loader.js";
import { assertCompanyNeutralPackage, CompanyDataLeakError } from "../../core/agent-packages/company-neutral-validator.js";
import { AgentInstructionComposer } from "../../core/agent-packages/instruction-composer.js";
import { validateAgentPackageProvenance } from "../../core/agent-packages/provenance-validator.js";
import { assertAgentActionAllowed, RoleBoundaryError } from "../../core/agent-runtime/role-policy.js";
import { assertNoSecrets } from "../../core/agent-runtime/secret-guard.js";
import { PortableRelativePathSchema } from "../../schemas/common/v1/common.schema.js";
import { campaignBrief } from "../fixtures/phase-04.js";

const projectRoot = fileURLToPath(new URL("../../", import.meta.url));
const packagePath = "agents/marketing-manager";
const packageRoot = resolve(projectRoot, packagePath);

test("Required Package Component Test", async () => {
  const loaded = await new AgentPackageLoader(projectRoot).load(packagePath);
  assert.equal(loaded.readyForRuntime, true);
  assert.equal(Object.values(loaded.slots).every((files) => files.length > 0), true);
});

test("Source Mapping Test", async () => {
  const loaded = await new AgentPackageLoader(projectRoot).load(packagePath);
  const record = await validateAgentPackageProvenance(packageRoot, loaded.manifest);
  assert.equal(record.sourceFiles.length, 56);
  assert.equal(new Set(record.sourceFiles.map((file) => file.targetPath)).size, 56);
  assert.equal(record.excludedFiles.length, 1);
});

test("Company-neutral Test", async () => {
  const loaded = await new AgentPackageLoader(projectRoot).load(packagePath);
  const externalCompanyIdentifier = ["Private", "Company", "Identifier"].join("-");
  assert.doesNotThrow(() => assertCompanyNeutralPackage(loaded, [externalCompanyIdentifier]));
  const firstSlot = Object.keys(loaded.slots)[0] as keyof typeof loaded.slots;
  const contaminated = structuredClone(loaded);
  const firstFile = contaminated.slots[firstSlot][0];
  assert.ok(firstFile);
  firstFile.content += externalCompanyIdentifier;
  assert.throws(() => assertCompanyNeutralPackage(contaminated, [externalCompanyIdentifier]), CompanyDataLeakError);
});

test("No Credentials Test", async () => {
  const loaded = await new AgentPackageLoader(projectRoot).load(packagePath);
  const record = await validateAgentPackageProvenance(packageRoot, loaded.manifest);
  for (const source of record.sourceFiles) {
    const content = await readFile(resolve(packageRoot, source.targetPath), "utf8");
    assert.doesNotThrow(() => assertNoSecrets(content, source.targetPath));
  }
});

test("No NexRep Business Data Test", async () => {
  const loaded = await new AgentPackageLoader(projectRoot).load(packagePath);
  const record = await validateAgentPackageProvenance(packageRoot, loaded.manifest);
  const prohibitedIdentifier = ["Nex", "Rep"].join("").toLocaleLowerCase();
  for (const source of record.sourceFiles) {
    const content = await readFile(resolve(packageRoot, source.targetPath), "utf8");
    assert.equal(content.toLocaleLowerCase().includes(prohibitedIdentifier), false, source.targetPath);
  }
});

test("Role Boundary Test", async () => {
  const loaded = await new AgentPackageLoader(projectRoot).load(packagePath);
  assert.doesNotThrow(() => assertAgentActionAllowed("marketing-manager", "specialist-task-brief"));
  for (const action of ["final-creative-production", "meta-ads-launch", "sales-follow-up"] as const) {
    assert.throws(() => assertAgentActionAllowed("marketing-manager", action), RoleBoundaryError);
  }
  assert.equal(loaded.manifest.forbiddenCapabilities.includes("customer-contact"), true);
});

test("Input Contract Test", async () => {
  const valid = {
    phase: "MARKETING",
    taskType: "campaign-brief",
    request: "Create a company-grounded campaign brief.",
    confirmedTaskFacts: {},
  };
  assert.equal(MarketingManagerTaskInputV1Schema.safeParse(valid).success, true);
  assert.equal(MarketingManagerTaskInputV1Schema.safeParse({ ...valid, request: "" }).success, false);
  assert.equal(getMarketingInputContract("kpi-plan").version, "1.0.0");
  const registry = MarketingInputContractRegistryV1Schema.parse(JSON.parse(
    await readFile(resolve(packageRoot, "input-schema/input-contract-registry.v1.json"), "utf8"),
  ) as unknown);
  assert.equal(registry.contracts.length, 2);
});

test("Output Contract Test", async () => {
  assert.equal(getMarketingOutputContract("campaign-brief").schema.safeParse(campaignBrief()).success, true);
  const templates = {
    strategy: await readFile(resolve(packageRoot, "output-schema/source/templates/MARKETING-STRATEGY-ACTION-PLAN-TEMPLATE.md"), "utf8"),
    kpi: await readFile(resolve(packageRoot, "output-schema/source/templates/KPI-PLAN-TEMPLATE.md"), "utf8"),
    content: await readFile(resolve(packageRoot, "output-schema/source/templates/CONTENT-DIRECTION-TEMPLATE.md"), "utf8"),
    brief: await readFile(resolve(packageRoot, "output-schema/source/templates/AI-EMPLOYEE-TASK-BRIEF-TEMPLATE.md"), "utf8"),
  };
  assert.equal(MarketingStrategyActionPlanPayloadV1Schema.safeParse({ contractVersion: "1.0.0", document: templates.strategy }).success, true);
  assert.equal(KpiPlanPayloadV1Schema.safeParse({ contractVersion: "1.0.0", document: templates.kpi }).success, true);
  assert.equal(ContentDirectionPayloadV1Schema.safeParse({ contractVersion: "1.0.0", document: templates.content }).success, true);
  assert.equal(AiEmployeeTaskBriefPayloadV1Schema.safeParse({ contractVersion: "1.0.0", document: templates.brief }).success, true);
  const registry = MarketingOutputContractRegistryV1Schema.parse(JSON.parse(
    await readFile(resolve(packageRoot, "output-schema/output-contract-registry.v1.json"), "utf8"),
  ) as unknown);
  assert.deepEqual(registry.contracts.map((contract) => contract.outputType), [
    "campaign-brief", "marketing-strategy-action-plan", "kpi-plan", "content-direction",
    "ai-employee-task-brief", "marketing-content-pack", "weekly-marketing-manager-report",
  ]);
});

test("Approval Contract Test", async () => {
  const loaded = await new AgentPackageLoader(projectRoot).load(packagePath);
  assert.equal(loaded.manifest.approvalRequirements.length >= 5, true);
  const approval = await readFile(resolve(packageRoot, "approval-rules/source/core/APPROVAL-GATE.md"), "utf8");
  assert.equal(approval.includes("Only an authorized human"), true);
  assert.equal(approval.includes("AI must never infer approval"), true);
});

test("Handoff Contract Test", async () => {
  const loaded = await new AgentPackageLoader(projectRoot).load(packagePath);
  assert.deepEqual(loaded.manifest.handoffRoutes.map((route) => route.toAgentId), [
    "brand-ambassador", "ads-specialist", "sales-consultant",
  ]);
  assert.equal(loaded.manifest.handoffRoutes[2]?.status, "COMPATIBILITY_ONLY");
});

test("Skill Loading Test", async () => {
  const loaded = await new AgentPackageLoader(projectRoot).load(packagePath);
  const paths = new Set(loaded.slots.skills.map((file) => file.path));
  assert.equal(paths.has("skills/source/marketing-strategy-action-plan/SKILL.md"), true);
  assert.equal(paths.has("skills/source/campaign-content-pack-generator/SKILL.md"), true);
  assert.equal(paths.has("skills/source/campaign-content-pack-generator/scripts/validate_campaign_brief.py"), true);
});

test("Package Loader Test", async () => {
  const loaded = await new AgentPackageLoader(projectRoot).load(packagePath);
  assert.equal(loaded.manifest.agentId, "marketing-manager");
  assert.equal(loaded.provenance?.eligibleSourceFiles, 56);
});

test("Package Version / Provenance Test", async () => {
  const loaded = await new AgentPackageLoader(projectRoot).load(packagePath);
  assert.equal(loaded.manifest.packageVersion, "1.0.0");
  assert.equal(loaded.manifest.source?.masterVersion, "1.0");
  assert.equal(loaded.manifest.source?.status, "STABLE MASTER");
  assert.equal(loaded.provenance?.aggregateSha256, "3190eff6357053db6dbbf9eb0d85e0d7fd45512f8cbf12157636cd578e3b2b2c");
});

test("Student Master Portability Test", async () => {
  const loaded = await new AgentPackageLoader(projectRoot).load(packagePath);
  for (const path of [
    loaded.packagePath,
    loaded.manifest.migration?.provenancePath,
    loaded.manifest.migration?.instructionCompositionPath,
    ...Object.values(loaded.slots).flat().map((file) => file.path),
  ]) {
    if (path !== undefined) assert.equal(PortableRelativePathSchema.safeParse(path).success, true);
  }
});

test("Deterministic Instruction Composition Test", async () => {
  const loaded = await new AgentPackageLoader(projectRoot).load(packagePath);
  const first = new AgentInstructionComposer().compose(loaded);
  const second = new AgentInstructionComposer().compose(loaded);
  assert.equal(first.includedFiles.length, 13);
  assert.equal(first.content, second.content);
  assert.equal(first.packageVersion, "1.0.0");
});
