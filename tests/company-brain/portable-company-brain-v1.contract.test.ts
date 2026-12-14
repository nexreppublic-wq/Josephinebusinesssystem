import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  PortableCompanyBrainPackageV1Schema,
  canonicalizeJson,
  digestPortableCompanyBrainPackage,
  verifyPortableCompanyBrainPackageDigest,
  type PortableCompanyBrainPackageV1,
  type PortableJsonValue,
} from "../../schemas/index.js";
import { createSyntheticCompanyBrainFixture } from "../fixtures/portable-company-brain/v1/synthetic-company-brain-package.js";

type MappingGroup = {
  questionIds: string[];
  mapping: string;
  targets: string[];
  roles: string[];
};
type MappingSpec = {
  mappingKey: string;
  allowedMappings: string[];
  unknownQuestionPolicy: string;
  duplicateMappingPolicy: string;
  conflictPolicy: string;
  modules: Array<{ moduleId: string; groups: MappingGroup[] }>;
};
type RoleSpec = {
  strategy: string;
  prohibitedStrategies: string[];
  requiredSourceBinding: string[];
  authorityRules: { packageReadyMustNotImplyLive: boolean };
  roles: Record<string, { employeeId: string; allowModules: string[]; restrictedQuestionRefs: string[] }>;
};
type SalesSpec = {
  inventionPolicy: string;
  facts: Array<{
    factType: string;
    requiredForReadiness: boolean;
    mapping: string;
    sourceRefs: string[];
  }>;
};
type LifecycleSpec = {
  runtimeAuthority: string;
  runtimeVersionAuthority: string;
  portablePackageMaySetRuntimeVersion: boolean;
  autoActivate: boolean;
  lifecycle: string[];
  humanReviewBinding: { required: string[]; approvalMustMatchExactDraftDigest: boolean };
  freshnessReview: { requiredForKnowledgeType: string[]; staleOrUnconfirmedResult: string };
  idempotencyRules: Array<{ condition: string; result: string }>;
  activeBrainRules: { importMayOverwriteActive: boolean; activationRequiresApprovedReviewBinding: boolean };
};
type ContractManifest = {
  contractVersion: string;
  status: string;
  algorithm: string;
  artifacts: Array<{ path: string; sha256: string }>;
};

async function json<T>(relative: string): Promise<T> {
  return JSON.parse(await readFile(new URL(relative, import.meta.url), "utf8")) as T;
}

const contractBase = "../../schemas/company-brain/portable/v1/";

function mappingIndex(spec: MappingSpec) {
  const index = new Map<string, MappingGroup>();
  for (const module of spec.modules) {
    for (const group of module.groups) {
      for (const questionId of group.questionIds) {
        const key = `${module.moduleId}.${questionId}`;
        assert.equal(index.has(key), false, `duplicate mapping for ${key}`);
        assert.equal(spec.allowedMappings.includes(group.mapping), true, `unsupported mapping ${group.mapping}`);
        assert.equal(group.targets.length > 0, true, `mapping ${key} has no target`);
        index.set(key, group);
      }
    }
  }
  return index;
}

test("runtime-generated synthetic package validates and its declared digest is independently reproducible", () => {
  const packageValue = PortableCompanyBrainPackageV1Schema.parse(createSyntheticCompanyBrainFixture());
  assert.equal(packageValue.contractVersion, "1.0.0");
  assert.equal(packageValue.status, "HUMAN_CONFIRMED");
  assert.equal(packageValue.verification.coreCompletion, 100);
  assert.equal(packageValue.secretsIncluded, false);
  assert.equal(packageValue.modules.length, 20);
  assert.equal(verifyPortableCompanyBrainPackageDigest(packageValue), true);
  assert.equal(digestPortableCompanyBrainPackage(packageValue), packageValue.integrity.digest);
});

test("canonical JSON is key-order independent and integrity excludes the complete integrity object", () => {
  assert.equal(
    canonicalizeJson({ z: [3, { b: true, a: "value" }], a: 1 }),
    canonicalizeJson({ a: 1, z: [3, { a: "value", b: true }] }),
  );

  const packageValue = PortableCompanyBrainPackageV1Schema.parse(createSyntheticCompanyBrainFixture());
  const changedDeclaration = structuredClone(packageValue);
  changedDeclaration.integrity.digest = "f".repeat(64);
  assert.equal(digestPortableCompanyBrainPackage(changedDeclaration), packageValue.integrity.digest);
  assert.equal(verifyPortableCompanyBrainPackageDigest(changedDeclaration), false);

  const changedKnowledge = structuredClone(packageValue);
  changedKnowledge.modules[0]!.answers[0]!.structuredAnswer = "Changed synthetic business name";
  assert.notEqual(digestPortableCompanyBrainPackage(changedKnowledge), packageValue.integrity.digest);
});

test("package identity and strict schema reject duplicate mapping keys and runtime-owned fields", () => {
  const original = PortableCompanyBrainPackageV1Schema.parse(createSyntheticCompanyBrainFixture());
  const duplicate = structuredClone(original);
  duplicate.modules[0]!.answers.push(structuredClone(duplicate.modules[0]!.answers[0]!));
  assert.equal(PortableCompanyBrainPackageV1Schema.safeParse(duplicate).success, false);

  const withRuntimeVersion = { ...original, runtimeVersion: 99 };
  assert.equal(PortableCompanyBrainPackageV1Schema.safeParse(withRuntimeVersion).success, false);
  assert.notEqual(original.companyId, original.packageId);
});

test("language-neutral JSON Schema freezes the approved envelope and excludes runtimeVersion", async () => {
  const schema = await json<{
    additionalProperties: boolean;
    required: string[];
    properties: Record<string, unknown>;
    xContractRules?: unknown;
    "x-contractRules": { autoActivate: boolean; runtimeVersionAuthority: string };
  }>(`${contractBase}portable-company-brain-package.schema.json`);
  assert.equal(schema.additionalProperties, false);
  for (const field of [
    "contractVersion", "producerSchemaVersion", "brainRevision", "companyId", "packageId",
    "status", "confirmedAt", "modules", "verification", "secretsIncluded", "integrity",
  ]) assert.equal(schema.required.includes(field), true, `missing required field ${field}`);
  assert.equal(Object.hasOwn(schema.properties, "runtimeVersion"), false);
  assert.equal(schema["x-contractRules"].autoActivate, false);
  assert.equal(schema["x-contractRules"].runtimeVersionAuthority, "STUDENT_CONSUMER_ONLY");
});

test("mapping specification covers exactly the approved 20 modules and 178 question identities", async () => {
  const spec = await json<MappingSpec>(`${contractBase}mapping-spec.v1.json`);
  const index = mappingIndex(spec);
  assert.equal(spec.mappingKey, "moduleId+questionId");
  assert.equal(spec.modules.length, 20);
  assert.equal(index.size, 178);
  assert.equal(spec.unknownQuestionPolicy, "FAIL_VALIDATION");
  assert.equal(spec.duplicateMappingPolicy, "FAIL_VALIDATION");
  assert.equal(spec.conflictPolicy, "FLAG_HUMAN_REVIEW_NO_SILENT_OVERWRITE");

  const packageValue = PortableCompanyBrainPackageV1Schema.parse(createSyntheticCompanyBrainFixture());
  for (const module of packageValue.modules) {
    for (const answer of module.answers) {
      assert.equal(index.has(`${module.moduleId}.${answer.questionId}`), true);
    }
  }
});

test("role projection freezes four deterministic allowlists and cannot imply runtime LIVE", async () => {
  const mapping = await json<MappingSpec>(`${contractBase}mapping-spec.v1.json`);
  const roles = await json<RoleSpec>(`${contractBase}role-projection-spec.v1.json`);
  const index = mappingIndex(mapping);
  const moduleIds = new Set(mapping.modules.map((module) => module.moduleId));
  assert.equal(roles.strategy, "DETERMINISTIC_ALLOWLIST");
  assert.deepEqual(Object.keys(roles.roles).sort(), ["ads", "brand", "marketing", "sales"]);
  assert.equal(roles.authorityRules.packageReadyMustNotImplyLive, true);
  assert.equal(roles.prohibitedStrategies.includes("VECTOR_DB"), true);
  assert.equal(roles.prohibitedStrategies.includes("SEMANTIC_RAG"), true);

  for (const role of Object.values(roles.roles)) {
    for (const moduleId of role.allowModules) assert.equal(moduleIds.has(moduleId), true);
    for (const reference of role.restrictedQuestionRefs) assert.equal(index.has(reference), true);
  }
  for (const binding of ["runtimeVersion", "activeBrainVersionId", "activeBrainDigest", "moduleId", "questionId"])
    assert.equal(roles.requiredSourceBinding.includes(binding), true);
});

test("Sales mapping covers all 18 package fact types and all four readiness-blocking facts", async () => {
  const mapping = await json<MappingSpec>(`${contractBase}mapping-spec.v1.json`);
  const sales = await json<SalesSpec>(`${contractBase}sales-fact-mapping-spec.v1.json`);
  const index = mappingIndex(mapping);
  const types = new Set(sales.facts.map((fact) => fact.factType));
  assert.equal(types.size, 18);
  assert.equal(sales.inventionPolicy, "NEVER_CREATE_A_FACT_WITHOUT_A_LISTED_CONFIRMED_SOURCE");
  assert.deepEqual(
    sales.facts.filter((fact) => fact.requiredForReadiness).map((fact) => fact.factType).sort(),
    ["CONVERSION_ACTION", "FOLLOW_UP_POLICY", "QUALIFICATION_CRITERIA", "SALES_PROCESS"],
  );
  for (const fact of sales.facts) {
    assert.equal(fact.sourceRefs.length > 0, true, `${fact.factType} lacks sources`);
    for (const reference of fact.sourceRefs) assert.equal(index.has(reference), true, `${fact.factType}: ${reference}`);
  }
});

test("lifecycle contract prohibits auto-activation and freezes review, freshness and idempotency rules", async () => {
  const lifecycle = await json<LifecycleSpec>(`${contractBase}lifecycle-contract.v1.json`);
  assert.equal(lifecycle.runtimeAuthority, "company_brain_versions");
  assert.equal(lifecycle.runtimeVersionAuthority, "STUDENT_CONSUMER");
  assert.equal(lifecycle.portablePackageMaySetRuntimeVersion, false);
  assert.equal(lifecycle.autoActivate, false);
  assert.deepEqual(lifecycle.lifecycle, ["PACKAGE", "VALIDATE", "DRAFT", "HUMAN_REVIEW", "ACTIVATE", "VERSION_ARCHIVE", "ROLE_PROJECTION"]);
  assert.deepEqual(lifecycle.humanReviewBinding.required, ["packageId", "packageDigest", "draftDigest", "reviewer", "decision", "reviewedAt"]);
  assert.equal(lifecycle.humanReviewBinding.approvalMustMatchExactDraftDigest, true);
  assert.deepEqual(lifecycle.freshnessReview.requiredForKnowledgeType, ["operating"]);
  assert.equal(lifecycle.freshnessReview.staleOrUnconfirmedResult, "ASK_HUMAN");
  assert.equal(lifecycle.activeBrainRules.importMayOverwriteActive, false);
  assert.equal(lifecycle.activeBrainRules.activationRequiresApprovedReviewBinding, true);
  assert.deepEqual(lifecycle.idempotencyRules.map((rule) => rule.result), [
    "IDEMPOTENT_NO_NEW_BRAIN_VERSION", "CONFLICT_FAIL", "CONFLICT_FAIL", "CREATE_NEW_DRAFT_ONLY",
  ]);
});

test("frozen contract and runtime-generated synthetic fixture contain no production-company payload", async () => {
  const paths = [
    `${contractBase}README.md`,
    `${contractBase}portable-company-brain-package.schema.json`,
    `${contractBase}mapping-spec.v1.json`,
    `${contractBase}role-projection-spec.v1.json`,
    `${contractBase}sales-fact-mapping-spec.v1.json`,
    `${contractBase}lifecycle-contract.v1.json`,
    `${contractBase}contract-manifest.v1.json`,
  ];
  const boundary = await json<{
    leakagePolicy: { businessDataPatterns: Array<{ pattern: string; flags: string }> };
  }>("../../template/student-master-system/packaging-boundary.v1.json");
  const forbidden = boundary.leakagePolicy.businessDataPatterns.map(
    (item) => new RegExp(item.pattern, item.flags),
  );
  for (const path of paths) {
    const content = await readFile(new URL(path, import.meta.url), "utf8");
    for (const pattern of forbidden) assert.equal(pattern.test(content), false, `${path} matched ${pattern}`);
  }
  const generatedFixture = JSON.stringify(createSyntheticCompanyBrainFixture());
  for (const pattern of forbidden) assert.equal(pattern.test(generatedFixture), false, `generated fixture matched ${pattern}`);
});

test("frozen manifest pins every normative artifact by SHA-256", async () => {
  const manifest = await json<ContractManifest>(`${contractBase}contract-manifest.v1.json`);
  assert.equal(manifest.contractVersion, "1.0.0");
  assert.equal(manifest.status, "FROZEN");
  assert.equal(manifest.algorithm, "SHA-256");
  assert.equal(manifest.artifacts.length, 9);
  for (const artifact of manifest.artifacts) {
    const bytes = await readFile(new URL(`${contractBase}${artifact.path}`, import.meta.url));
    assert.equal(createHash("sha256").update(bytes).digest("hex"), artifact.sha256, artifact.path);
  }
});

test("contract registry exposes the frozen portable package without replacing the active runtime schema", async () => {
  const registry = await import("../../schemas/registry.js");
  assert.equal(registry.contractSchemas["portable-company-brain-package@1.0.0"], PortableCompanyBrainPackageV1Schema);
  assert.notEqual(registry.contractSchemas["portable-company-brain-package@1.0.0"], registry.contractSchemas["company-brain-version@1.0.0"]);
});

// Compile-time assertion that canonicalization accepts only JSON-compatible contract values.
const _jsonValueContract: PortableJsonValue = { contract: "v1", deterministic: true };
const _packageTypeContract: PortableCompanyBrainPackageV1 | undefined = undefined;
void _jsonValueContract;
void _packageTypeContract;
