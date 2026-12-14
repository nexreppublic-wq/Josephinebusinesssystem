import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { PortableCompanyBrainImportService, PortableCompanyBrainImportError } from "../../core/company-brain/import/portable-company-brain-import.service.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import { SqlCompanyBrainService } from "../../core/company-brain/services/sql-company-brain.service.js";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import { applyDevelopmentMigrations } from "../../database/dev/migration-runner.js";
import {
  digestPortableCompanyBrainPackage,
  verifyPortableCompanyBrainPackageDigest,
} from "../../schemas/company-brain/portable/v1/canonical-json.js";
import {
  PortableCompanyBrainPackageV1Schema,
  type PortableCompanyBrainPackageV1,
} from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { detectPortableCompanyBrainSecurityFindings } from "../../core/company-brain/import/portable-company-brain-security.js";
import { createSyntheticCompanyBrainFixture } from "../fixtures/portable-company-brain/v1/synthetic-company-brain-package.js";

const syntheticFixture = createSyntheticCompanyBrainFixture();

const NOW = "2026-10-01T08:00:00.000Z";
const LUHN_COLLIDING_UUIDS = [
  "02543217-6493-49d3-b746-e50cd1af1d7f",
  "df718946-4201-486e-b58e-f1a99c06b344",
  "8dc0a7a8-4938-4499-9776-6e9512be2db7",
] as const;

type MutablePackage = PortableCompanyBrainPackageV1 & Record<string, unknown>;

async function database() {
  const value = await PGliteDatabase.memory();
  await applyDevelopmentMigrations(value);
  return value;
}

function rehash(value: MutablePackage): MutablePackage {
  value.integrity.digest = digestPortableCompanyBrainPackage(value);
  return value;
}

function addAnswer(
  value: MutablePackage,
  moduleId: string,
  questionId: string,
  structuredAnswer: PortableCompanyBrainPackageV1["modules"][number]["answers"][number]["structuredAnswer"],
  knowledgeType: "long_term" | "operating" = "long_term",
) {
  const module = value.modules.find((entry) => entry.moduleId === moduleId);
  assert.ok(module, `missing module ${moduleId}`);
  module.answers.push({
    questionId,
    question: `Synthetic fixture prompt for ${moduleId}.${questionId}`,
    tier: "core",
    required: true,
    knowledgeType,
    originalLanguage: "en",
    originalAnswer: structuredAnswer,
    structuredAnswer,
    verification: "HUMAN_ANSWER",
  });
}

function validPackage(): MutablePackage {
  const value = structuredClone(syntheticFixture) as MutablePackage;
  addAnswer(value, "foundation", "business_intro", "A generic learning studio for small teams.");
  addAnswer(value, "foundation", "industry", "Professional education");
  return rehash(value);
}

function service(db: PGliteDatabase) {
  return new PortableCompanyBrainImportService(db, { now: () => NOW });
}

async function rejectsWith(
  promise: Promise<unknown>,
  code: PortableCompanyBrainImportError["code"],
) {
  await assert.rejects(promise, (error: unknown) =>
    error instanceof PortableCompanyBrainImportError && error.code === code);
}

test("valid frozen package creates one DRAFT and immutable import provenance", async () => {
  const db = await database();
  try {
    const value = validPackage();
    assert.equal(value.producerSchemaVersion, "1.1");
    const result = await service(db).stage(value);
    assert.equal(result.outcome, "DRAFT_CREATED");
    assert.equal(result.versionStatus, "DRAFT");
    assert.equal(result.mapping.processedQuestionCount, 22);
    const stored = await db.query<{ status: string; activatedAt: Date | null }>(
      `SELECT status, activated_at AS "activatedAt" FROM company_brain_versions WHERE id=$1`,
      [result.companyBrainVersionId],
    );
    assert.deepEqual(stored.rows, [{ status: "DRAFT", activatedAt: null }]);
    const imports = await db.query<{ stageStatus: string; packageDigest: string }>(
      `SELECT stage_status AS "stageStatus", package_digest AS "packageDigest"
       FROM portable_company_brain_imports WHERE package_id=$1`,
      [result.packageId],
    );
    assert.deepEqual(imports.rows, [{ stageStatus: "DRAFT_STAGED", packageDigest: result.packageDigest }]);
  } finally { await db.close(); }
});

test("checksum verification covers the exact Producer JSON before schema normalization", async () => {
  const db = await database();
  try {
    const value = validPackage();
    value.modules[0]!.title = `  ${value.modules[0]!.title}  `;
    rehash(value);

    const normalized = PortableCompanyBrainPackageV1Schema.parse(value);
    assert.notEqual(normalized.modules[0]!.title, value.modules[0]!.title,
      "the semantic schema intentionally normalizes display strings");
    assert.equal(verifyPortableCompanyBrainPackageDigest(value), true,
      "the Producer digest covers the exact unmodified JSON value");
    assert.equal(verifyPortableCompanyBrainPackageDigest(normalized), false,
      "hashing schema-normalized data would violate the package integrity contract");

    const result = await service(db).stage(value);
    assert.equal(result.outcome, "DRAFT_CREATED");
    assert.equal(result.packageDigest, value.integrity.digest);
    const stored = await db.query<{ sourceSnapshot: MutablePackage }>(
      `SELECT source_snapshot AS "sourceSnapshot" FROM portable_company_brain_imports WHERE package_id=$1`,
      [value.packageId],
    );
    assert.equal(stored.rows[0]?.sourceSnapshot.modules[0]?.title, value.modules[0]!.title,
      "immutable provenance preserves the exact Producer representation");
  } finally { await db.close(); }
});

test("invalid contract version fails closed without creating a draft", async () => {
  const db = await database();
  try {
    const value = validPackage();
    value.contractVersion = "2.0.0" as "1.0.0";
    await rejectsWith(service(db).stage(value), "INVALID_PACKAGE");
    assert.equal((await db.query<{ count: number }>("SELECT count(*)::int AS count FROM company_brain_versions")).rows[0]?.count, 0);
  } finally { await db.close(); }
});

test("former producer schema 1.1.0 fails closed without normalization", async () => {
  const db = await database();
  try {
    const value = validPackage();
    value.producerSchemaVersion = "1.1.0";
    rehash(value);
    await rejectsWith(service(db).stage(value), "UNSUPPORTED_PRODUCER_SCHEMA");
  } finally { await db.close(); }
});

test("undeclared producer schema fails closed", async () => {
  const db = await database();
  try {
    const value = validPackage();
    value.producerSchemaVersion = "9.9.9";
    rehash(value);
    await rejectsWith(service(db).stage(value), "UNSUPPORTED_PRODUCER_SCHEMA");
  } finally { await db.close(); }
});

test("empty producer schema fails frozen structural validation", async () => {
  const db = await database();
  try {
    const value = validPackage();
    value.producerSchemaVersion = "";
    rehash(value);
    await rejectsWith(service(db).stage(value), "INVALID_PACKAGE");
  } finally { await db.close(); }
});

test("structurally invalid package fails before mapping", async () => {
  const db = await database();
  try {
    const value = validPackage();
    value.modules = [];
    rehash(value);
    await rejectsWith(service(db).stage(value), "INVALID_PACKAGE");
  } finally { await db.close(); }
});

test("secretsIncluded true fails the frozen package schema", async () => {
  const db = await database();
  try {
    const value = validPackage();
    value.secretsIncluded = true as false;
    rehash(value);
    await rejectsWith(service(db).stage(value), "INVALID_PACKAGE");
  } finally { await db.close(); }
});

test("non-HUMAN_CONFIRMED package fails the frozen lifecycle boundary", async () => {
  const db = await database();
  try {
    const value = validPackage();
    value.status = "DRAFT" as "HUMAN_CONFIRMED";
    rehash(value);
    await rejectsWith(service(db).stage(value), "INVALID_PACKAGE");
  } finally { await db.close(); }
});

test("digest mismatch fails before any storage mutation", async () => {
  const db = await database();
  try {
    const value = validPackage();
    value.modules[0]!.answers[0]!.structuredAnswer = "Tampered after signing";
    await rejectsWith(service(db).stage(value), "INTEGRITY_MISMATCH");
    assert.equal((await db.query<{ count: number }>("SELECT count(*)::int AS count FROM portable_company_brain_imports")).rows[0]?.count, 0);
  } finally { await db.close(); }
});

test("same packageId and digest is idempotent and creates no new Brain version", async () => {
  const db = await database();
  try {
    const value = validPackage();
    const first = await service(db).stage(value);
    const second = await service(db).stage(structuredClone(value));
    assert.equal(second.outcome, "IDEMPOTENT");
    assert.equal(second.companyBrainVersionId, first.companyBrainVersionId);
    assert.equal((await db.query<{ count: number }>("SELECT count(*)::int AS count FROM company_brain_versions")).rows[0]?.count, 1);
    assert.equal((await db.query<{ count: number }>("SELECT count(*)::int AS count FROM portable_company_brain_imports")).rows[0]?.count, 1);
  } finally { await db.close(); }
});

test("same packageId with a different digest is a conflict", async () => {
  const db = await database();
  try {
    const value = validPackage();
    await service(db).stage(value);
    const conflict = structuredClone(value);
    conflict.modules[1]!.answers[0]!.structuredAnswer = ["Different buyer"];
    rehash(conflict);
    await rejectsWith(service(db).stage(conflict), "PACKAGE_ID_CONFLICT");
    assert.equal((await db.query<{ count: number }>("SELECT count(*)::int AS count FROM company_brain_versions")).rows[0]?.count, 1);
  } finally { await db.close(); }
});

test("same companyId and brainRevision with a different digest is a conflict", async () => {
  const db = await database();
  try {
    const value = validPackage();
    await service(db).stage(value);
    const conflict = structuredClone(value);
    conflict.packageId = randomUUID();
    conflict.modules[1]!.answers[0]!.structuredAnswer = ["Different buyer"];
    rehash(conflict);
    await rejectsWith(service(db).stage(conflict), "BRAIN_REVISION_CONFLICT");
  } finally { await db.close(); }
});

test("unknown moduleId + questionId fails according to the frozen mapping contract", async () => {
  const db = await database();
  try {
    const value = validPackage();
    addAnswer(value, "foundation", "unknown_contract_question", "Unknown knowledge");
    rehash(value);
    await rejectsWith(service(db).stage(value), "UNKNOWN_QUESTION_ID");
  } finally { await db.close(); }
});

test("actual secrets are rejected while knowledge about secrets remains valid", async () => {
  const secretDb = await database();
  try {
    const value = validPackage();
    value.modules[0]!.answers.find((answer) => answer.questionId === "business_intro")!.structuredAnswer =
      ["sk", "proj", "abcdefghijklmnopqrstuvwxyz123456"].join("-");
    rehash(value);
    await rejectsWith(service(secretDb).stage(value), "SECURITY_VIOLATION");
  } finally { await secretDb.close(); }

  const policyDb = await database();
  try {
    const value = validPackage();
    addAnswer(value, "permissions", "private_info", "Never share payment card numbers, API keys, or passwords with employees or customers.");
    rehash(value);
    const result = await service(policyDb).stage(value);
    assert.equal(result.outcome, "DRAFT_CREATED");
    assert.equal(result.mapping.restrictedKnowledge.some((entry) => entry.sourceRef === "permissions.private_info"), true);
  } finally { await policyDb.close(); }
});

test("schema-validated UUID identities cannot become payment-card false positives", () => {
  for (const identifier of LUHN_COLLIDING_UUIDS) {
    for (const field of ["packageId", "companyId"] as const) {
      const value = validPackage();
      value[field] = identifier;
      assert.equal(PortableCompanyBrainPackageV1Schema.safeParse(value).success, true);
      assert.equal(
        detectPortableCompanyBrainSecurityFindings(value)
          .some((finding) => finding.code === "PAYMENT_CARD_NUMBER" && finding.path === `$.${field}`),
        false,
      );
    }
  }
});

test("Luhn-colliding Portable identifiers pass schema, integrity and security to create a DRAFT", async () => {
  const db = await database();
  try {
    const value = validPackage();
    value.packageId = LUHN_COLLIDING_UUIDS[0];
    value.companyId = LUHN_COLLIDING_UUIDS[1];
    rehash(value);
    assert.equal(PortableCompanyBrainPackageV1Schema.safeParse(value).success, true);
    assert.equal(verifyPortableCompanyBrainPackageDigest(value), true);
    assert.deepEqual(detectPortableCompanyBrainSecurityFindings(value), []);
    const result = await service(db).stage(value);
    assert.equal(result.outcome, "DRAFT_CREATED");
    assert.equal(result.versionStatus, "DRAFT");
    assert.equal(result.packageId, value.packageId);
    assert.equal(result.companyBrainId, value.companyId);
  } finally { await db.close(); }
});

test("a verified Luhn-colliding SHA-256 digest remains typed integrity metadata", async () => {
  const db = await database();
  try {
    const value = validPackage();
    value.brainRevision = "luhn-digest-656";
    rehash(value);
    assert.equal(value.integrity.digest, "79a2803abadf91a248d96342c9789d6ab4fc67ca304d9360982993572563d914");
    assert.equal(PortableCompanyBrainPackageV1Schema.safeParse(value).success, true);
    assert.equal(verifyPortableCompanyBrainPackageDigest(value), true);
    assert.deepEqual(detectPortableCompanyBrainSecurityFindings(value), []);
    const result = await service(db).stage(value);
    assert.equal(result.outcome, "DRAFT_CREATED");
    assert.equal(result.versionStatus, "DRAFT");
  } finally { await db.close(); }
});

test("actual payment-card values in Human business answers still fail closed", async () => {
  for (const answerField of ["originalAnswer", "structuredAnswer"] as const) {
    const db = await database();
    try {
      const value = validPackage();
      const answer = value.modules[0]!.answers.find((entry) => entry.questionId === "business_intro")!;
      answer[answerField] = "Synthetic test card 4111 1111 1111 1111";
      rehash(value);
      const findings = detectPortableCompanyBrainSecurityFindings(value);
      assert.equal(findings.some((finding) =>
        finding.code === "PAYMENT_CARD_NUMBER" && finding.path.endsWith(`.${answerField}`)), true);
      await rejectsWith(service(db).stage(value), "SECURITY_VIOLATION");
      assert.equal((await db.query<{ count: number }>(
        "SELECT count(*)::int AS count FROM company_brain_versions",
      )).rows[0]?.count, 0);
    } finally { await db.close(); }
  }
});

test("UNMAPPED knowledge is preserved in provenance and flagged for Human Review", async () => {
  const db = await database();
  try {
    const value = validPackage();
    addAnswer(value, "foundation", "legal_name", "Generic Learning Studio Pte. Ltd.");
    rehash(value);
    const result = await service(db).stage(value);
    assert.equal(result.mapping.unmappedKnowledge.some((entry) => entry.sourceRef === "foundation.legal_name"), true);
    const stored = await db.query<{ mappingResult: { unmappedKnowledge: Array<{ sourceRef: string }> } }>(
      `SELECT mapping_result AS "mappingResult" FROM portable_company_brain_imports WHERE package_id=$1`,
      [value.packageId],
    );
    assert.equal(stored.rows[0]?.mappingResult.unmappedKnowledge.some((entry) => entry.sourceRef === "foundation.legal_name"), true);
  } finally { await db.close(); }
});

test("conflicting canonical sources are preserved and flagged without silent overwrite", async () => {
  const db = await database();
  try {
    const value = validPackage();
    addAnswer(value, "permissions", "ask_human", "Never ask a human about missing information.");
    rehash(value);
    const result = await service(db).stage(value);
    const conflict = result.findings.find((finding) => finding.code === "SOURCE_CONFLICT");
    assert.deepEqual(conflict?.sourceRefs, ["package.permissions.askHuman", "permissions.ask_human"]);
    assert.equal(result.versionStatus, "DRAFT");
  } finally { await db.close(); }
});

test("import creates a DRAFT without changing the existing ACTIVE Brain", async () => {
  const db = await database();
  try {
    const value = validPackage();
    const root = CompanyBrainV1ForTest(value.companyId);
    await new SqlCompanyBrainService(db).create(root);
    const runtime = new CompanyBrainRuntimeService(db, { now: () => NOW });
    const oldDraft = await runtime.createDraft(value.companyId, oldContent());
    const oldActive = await runtime.activate(value.companyId, oldDraft.versionNumber);

    value.packageId = randomUUID();
    value.brainRevision = "2";
    rehash(value);
    const staged = await service(db).stage(value);
    const active = await runtime.getActive(value.companyId);
    assert.equal(staged.versionStatus, "DRAFT");
    assert.equal(active.id, oldActive.id);
    assert.equal(active.content.identity.name, "Existing Active Company");
  } finally { await db.close(); }
});

test("import never auto-activates a package", async () => {
  const db = await database();
  try {
    await service(db).stage(validPackage());
    const statuses = await db.query<{ status: string; count: number }>(
      "SELECT status, count(*)::int AS count FROM company_brain_versions GROUP BY status",
    );
    assert.deepEqual(statuses.rows, [{ status: "DRAFT", count: 1 }]);
  } finally { await db.close(); }
});

test("runtime-owned fields cannot be controlled by a Portable Package", async () => {
  const db = await database();
  try {
    const value = validPackage();
    value.runtimeVersion = 999;
    await rejectsWith(service(db).stage(value), "INVALID_PACKAGE");
  } finally { await db.close(); }
});

function CompanyBrainV1ForTest(id: string) {
  return {
    schemaVersion: "1.0.0" as const,
    id,
    displayName: "Existing Active Company",
    defaultLocale: "en",
    defaultTimezone: "UTC",
    entries: [],
    metadata: {},
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function oldContent() {
  return {
    identity: { name: "Existing Active Company", description: "Existing active knowledge." },
    industry: "Existing industry",
    markets: [], productsAndServices: [], targetCustomers: [], customerProblems: [], desiredResults: [],
    commonObjections: [], sellingPoints: [], evidenceAndProof: [], faq: [],
    brandVoice: { tone: [], preferredLanguage: [], prohibitedLanguage: [] },
    languages: ["en"], marketingPlatforms: [], businessGoals: [], callsToAction: [], restrictions: [], pendingInformation: [],
  };
}
