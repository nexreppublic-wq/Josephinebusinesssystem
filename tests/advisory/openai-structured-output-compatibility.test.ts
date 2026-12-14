import assert from "node:assert/strict";
import test from "node:test";

import { z } from "zod";

import {
  auditOpenAIStructuredOutputSchema,
  OpenAIStructuredSchemaCompatibilityError,
  toOpenAIStrictJsonSchema,
} from "../../core/advisory/providers/openai-structured-output-schema.js";
import { OwnerStrategyAnswerV1Schema } from "../../schemas/advisory/v1/owner-strategy-answer.schema.js";
import {
  BrandDirectionContributionV1Schema,
} from "../../schemas/advisory/v1/strategy-contribution.schema.js";
import { AdsEvidenceProviderOutputV1Schema } from "../../schemas/advisory/v1/ads-evidence-provider-output.schema.js";
import { MarketingSynthesisProviderOutputV1Schema } from "../../schemas/advisory/v1/marketing-synthesis-provider-output.schema.js";

const providerSchemas = {
  ads: AdsEvidenceProviderOutputV1Schema,
  brand: BrandDirectionContributionV1Schema,
  marketing: MarketingSynthesisProviderOutputV1Schema,
};

test("all Owner Strategy provider schemas satisfy the OpenAI strict JSON Schema subset", () => {
  for (const [name, schema] of Object.entries(providerSchemas)) {
    const converted = toOpenAIStrictJsonSchema(schema);
    const audit = auditOpenAIStructuredOutputSchema(converted);
    assert.deepEqual(audit.issues, [], name);
    assert.equal(converted.type, "object", name);
    assert.equal(Object.hasOwn(converted, "$schema"), false, name);
    assert.ok(audit.objectPropertyCount <= 5_000, name);
    assert.ok(audit.maximumNestingDepth <= 10, name);
    assert.ok(audit.enumValueCount <= 1_000, name);
  }
});

test("Marketing provider schema excludes every system-owned attribution and provenance field", () => {
  const providerShape = MarketingSynthesisProviderOutputV1Schema.shape;
  const answerShape = MarketingSynthesisProviderOutputV1Schema.shape.answer.shape;
  for (const field of [
    "agentId",
    "contributionType",
    "contributionId",
    "sessionId",
    "runId",
    "agentPackageVersion",
    "contributors",
  ]) {
    assert.equal(Object.hasOwn(providerShape, field), false, field);
  }
  for (const field of [
    "sessionId",
    "contributors",
    "synthesisInputDigestSha256",
    "sourceReferences",
    "metaEvidence",
    "companyBrainVersion",
    "generatedAt",
    "campaignMutationExecuted",
    "taskMutationExecuted",
    "approvalCreated",
    "metaActionsExecuted",
  ]) {
    assert.equal(Object.hasOwn(answerShape, field), false, field);
  }
});

test("compatibility guard rejects arbitrary dictionaries before a provider call", () => {
  const incompatible = z.object({
    metadata: z.record(z.string(), z.unknown()),
  }).strict();
  assert.throws(
    () => toOpenAIStrictJsonSchema(incompatible),
    (error: unknown) => {
      assert.ok(error instanceof OpenAIStructuredSchemaCompatibilityError);
      assert.equal(
        error.audit.issues.some((issue) => issue.code === "ADDITIONAL_PROPERTIES_MUST_BE_FALSE"),
        true,
      );
      return true;
    },
  );
});

test("advisory output metadata is closed and cannot weaken provenance with arbitrary keys", () => {
  const source = {
    sourceType: "OWNER_MESSAGE",
    sourceReference: "message-reference",
    provenance: "OWNER_SUBMITTED",
    sourceDigestSha256: "a".repeat(64),
    capturedAt: "2026-09-24T00:00:00.000Z",
    metadata: { injected: "not allowed" },
  };
  const sourceSchema = OwnerStrategyAnswerV1Schema.shape.sourceReferences.element;
  assert.equal(sourceSchema.safeParse(source).success, false);
  assert.equal(sourceSchema.safeParse({ ...source, metadata: {} }).success, true);
});
