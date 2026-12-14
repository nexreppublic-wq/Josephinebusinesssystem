import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { CreativePackagePayloadV1Schema } from "../../agents/brand-ambassador/output-schema/v1/creative-package.schema.js";
import { AgentInstructionComposer } from "../../core/agent-packages/instruction-composer.js";
import { AgentPackageLoader } from "../../core/agent-packages/agent-package-loader.js";
import { assertAgentActionAllowed, RoleBoundaryError } from "../../core/agent-runtime/role-policy.js";
import { PortableRelativePathSchema } from "../../schemas/common/v1/common.schema.js";

const projectRoot = fileURLToPath(new URL("../../", import.meta.url));
const packagePath = "agents/brand-ambassador";

test("Brand package is runtime-ready and provenance-verified", async () => {
  const loaded = await new AgentPackageLoader(projectRoot).load(packagePath);
  assert.equal(loaded.readyForRuntime, true);
  assert.equal(loaded.manifest.packageVersion, "1.0.0");
  assert.deepEqual(loaded.manifest.source, {
    masterName: "AI-Brand-Ambassador-Master-Template-v1.0",
    masterVersion: "1.0.0",
    status: "FROZEN",
  });
  assert.equal(loaded.provenance?.eligibleSourceFiles, 30);
  assert.equal(loaded.provenance?.excludedSourceFiles, 4);
  assert.equal(loaded.provenance?.aggregateSha256, "c9e9dae6a174c9a644b4300eef4900a67954380aeea16b754c3d91316fdd1aa0");
});

test("Brand instructions compose deterministically from approved source", async () => {
  const loaded = await new AgentPackageLoader(projectRoot).load(packagePath);
  const first = new AgentInstructionComposer().compose(loaded);
  const second = new AgentInstructionComposer().compose(loaded);
  assert.equal(first.content, second.content);
  assert.equal(first.includedFiles.length, 15);
  assert.match(first.content, /ROLE_BOUNDARY/);
  assert.match(first.content, /APPROVAL_GATES/);
  assert.match(first.content, /RIGHTS_DISCLOSURE/);
  assert.match(first.content, /QA_HARD_GATES/);
});

test("Brand role retains creative scope and rejects Marketing, Ads, and Sales ownership", () => {
  for (const action of ["hooks", "copy", "scripts", "storyboard", "visual-direction", "creative-package"] as const) {
    assert.doesNotThrow(() => assertAgentActionAllowed("brand-ambassador", action));
  }
  for (const action of ["campaign-strategy-ownership", "ads-budget-targeting-decision", "meta-ads-launch", "sales-follow-up"] as const) {
    assert.throws(() => assertAgentActionAllowed("brand-ambassador", action), RoleBoundaryError);
  }
});

test("Rights and Production/Release gates fail closed", () => {
  const fixture = {
    contractVersion: "1.0.0",
    sourceChecks: {
      companyBrain: "checked",
      approvedCampaignBrief: "checked",
      approvedCampaignBriefOutputId: "00000000-0000-4000-8000-000000000001",
      agentPackageVersion: "1.0.0",
    },
    creativePlan: {
      hooks: ["Hook"],
      copyVariants: [{ headline: "Headline", body: "Body", cta: "CTA", channel: "Channel" }],
      scripts: [{ title: "Script", targetDurationSeconds: 15, hook: "Hook", scenes: ["Scene"], cta: "CTA" }],
      storyboard: [{ sequence: 1, visual: "Visual", copy: "Copy", durationSeconds: 5 }],
      socialContent: [{ channel: "Channel", format: "Post", caption: "Caption", cta: "CTA" }],
      visualDirection: { concept: "Concept", artDirection: "Direction", composition: "Composition", brandElements: [], prohibitedElements: [] },
    },
    rightsAndConsent: { mediaReferences: [], gateStatus: "NOT_APPLICABLE", productionBlocked: true, notes: [] },
    productionRelease: {
      currentStage: "PLANNING_ONLY", actualMediaGeneration: "NOT_EXECUTED", editing: "NOT_EXECUTED",
      productionApproval: "REQUIRED_BEFORE_GENERATION", releaseApproval: "REQUIRED_SEPARATELY", finalQa: "REQUIRED_BEFORE_RELEASE",
    },
    revision: { sequence: 1, previousOutputId: null, humanFeedbackApplied: false },
    downstream: { adsHandoff: "NOT_CREATED", externalPublishing: "NOT_AUTHORIZED" },
  };
  assert.equal(CreativePackagePayloadV1Schema.safeParse(fixture).success, true);
  assert.equal(CreativePackagePayloadV1Schema.safeParse({
    ...fixture,
    rightsAndConsent: {
      mediaReferences: [{ type: "REAL_IDENTITY", referenceId: "person-1", rightsStatus: "RIGHTS_UNVERIFIED", consentEvidenceRequired: true }],
      gateStatus: "VERIFIED",
      productionBlocked: true,
      notes: [],
    },
  }).success, false);
  assert.equal(CreativePackagePayloadV1Schema.safeParse({
    ...fixture,
    productionRelease: { ...fixture.productionRelease, actualMediaGeneration: "EXECUTED" },
  }).success, false);
});

test("Brand package is portable and contains no credential or absolute-path value", async () => {
  const loaded = await new AgentPackageLoader(projectRoot).load(packagePath);
  for (const path of [loaded.packagePath, ...Object.values(loaded.slots).flat().map((file) => file.path)]) {
    assert.equal(PortableRelativePathSchema.safeParse(path).success, true);
  }
  const manifest = await readFile(new URL("../../agents/brand-ambassador/manifest/manifest.json", import.meta.url), "utf8");
  assert.doesNotMatch(manifest, /(?:sk-[A-Za-z0-9]|C:\\Users\\|OPENAI_API_KEY|AI_PROVIDER_API_KEY)/i);
});
