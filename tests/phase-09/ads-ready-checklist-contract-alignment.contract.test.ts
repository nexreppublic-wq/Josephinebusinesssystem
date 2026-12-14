import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { z } from "zod";

import {
  AdsChecklistItemV1Schema,
  AdsSetupPackagePayloadV1Schema,
} from "../../agents/ads-specialist/output-schema/v1/ads-setup-package.schema.js";
import {
  AdsHumanInputAuthorityError,
  assertProviderDidNotRepeatResolvedAdsInputs,
  composeProviderRequestBoundary,
} from "../../core/agent-runtime/provider-request-boundary.js";
import type { AgentRuntimeContextV1 } from "../../core/context-builder/context.schema.js";

type JsonSchema = Record<string, any>;

function assertOpenAiStructuredOutputSubset(schema: JsonSchema, path = "root", root = true): void {
  for (const unsupported of ["if", "then", "else", "allOf", "dependentRequired", "dependentSchemas", "oneOf"]) {
    assert.equal(Object.hasOwn(schema, unsupported), false, `${path} contains unsupported ${unsupported}`);
  }
  if (root) {
    assert.equal(schema.type, "object");
    assert.equal(Object.hasOwn(schema, "anyOf"), false, "Root schema must not be anyOf");
  }
  if (schema.type === "object") {
    const properties = schema.properties as JsonSchema | undefined;
    assert.ok(properties && typeof properties === "object" && !Array.isArray(properties), `${path} object properties missing`);
    assert.equal(schema.additionalProperties, false, `${path} must reject additional properties`);
    assert.deepEqual(
      [...(schema.required as string[] ?? [])].sort(),
      Object.keys(properties).sort(),
      `${path} must require every object property`,
    );
    for (const [key, child] of Object.entries(properties)) {
      assertOpenAiStructuredOutputSubset(child as JsonSchema, `${path}.properties.${key}`, false);
    }
  }
  if (schema.items && typeof schema.items === "object") {
    assertOpenAiStructuredOutputSubset(schema.items as JsonSchema, `${path}.items`, false);
  }
  if (Array.isArray(schema.anyOf)) {
    assert.ok(!root, "anyOf is allowed only below the root object");
    assert.ok(schema.anyOf.length > 0, `${path}.anyOf must not be empty`);
    schema.anyOf.forEach((branch: JsonSchema, index: number) =>
      assertOpenAiStructuredOutputSubset(branch, `${path}.anyOf[${index}]`, false));
  }
}

function providerSchemaAccepts(schema: JsonSchema, value: unknown): boolean {
  if (Array.isArray(schema.anyOf)) return schema.anyOf.some((branch: JsonSchema) => providerSchemaAccepts(branch, value));
  if (Object.hasOwn(schema, "const") && value !== schema.const) return false;
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) return false;
  if (schema.type === "null") return value === null;
  if (schema.type === "boolean") return typeof value === "boolean";
  if (schema.type === "string") {
    if (typeof value !== "string") return false;
    if (typeof schema.minLength === "number" && value.length < schema.minLength) return false;
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength) return false;
    if (typeof schema.pattern === "string" && !new RegExp(schema.pattern).test(value)) return false;
    return true;
  }
  if (schema.type === "number" || schema.type === "integer") {
    return typeof value === "number" && Number.isFinite(value)
      && (schema.type !== "integer" || Number.isInteger(value));
  }
  if (schema.type === "array") {
    return Array.isArray(value)
      && (typeof schema.minItems !== "number" || value.length >= schema.minItems)
      && (typeof schema.maxItems !== "number" || value.length <= schema.maxItems)
      && value.every((item) => providerSchemaAccepts(schema.items, item));
  }
  if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const record = value as Record<string, unknown>;
    const properties = schema.properties as JsonSchema;
    if ((schema.required as string[] ?? []).some((key) => !Object.hasOwn(record, key))) return false;
    if (schema.additionalProperties === false && Object.keys(record).some((key) => !Object.hasOwn(properties, key))) return false;
    return Object.entries(properties).every(([key, child]) =>
      !Object.hasOwn(record, key) || providerSchemaAccepts(child as JsonSchema, record[key]));
  }
  return true;
}

function checklistProviderSchema(): JsonSchema {
  const root = z.toJSONSchema(AdsSetupPackagePayloadV1Schema) as JsonSchema;
  assertOpenAiStructuredOutputSubset(root);
  const item = root.properties.launchPreparation.properties.checklist.items as JsonSchema;
  assert.ok(Array.isArray(item.anyOf));
  assert.equal(item.anyOf.length, 3);
  return item;
}

test("Ads Provider schema is a root object with three nested anyOf checklist variants", () => {
  const itemSchema = checklistProviderSchema();
  const sourceOutputId = randomUUID();
  const ready = { item: "Inputs", note: "Confirmed.", status: "READY",
    fieldKey: null, reasonCode: null, evidenceReference: null } as const;
  const missing = { item: "Destination", note: "Human input required.", status: "BLOCKED",
    fieldKey: "cta_destination", reasonCode: "MISSING_REQUIRED_INPUT", evidenceReference: null } as const;
  const conflict = { item: "Tracking", note: "Approved sources disagree.", status: "BLOCKED",
    fieldKey: "tracking_configuration", reasonCode: "NEW_SEMANTIC_CONFLICT",
    evidenceReference: { sourceOutputId, sourcePath: "measurement.current" } } as const;
  const candidates: ReadonlyArray<[string, unknown, boolean]> = [
    ["valid READY", ready, true],
    ["READY with fieldKey", { ...ready, fieldKey: "cta_destination" }, false],
    ["READY with reasonCode", { ...ready, reasonCode: "MISSING_REQUIRED_INPUT" }, false],
    ["READY with evidenceReference", { ...ready, evidenceReference: conflict.evidenceReference }, false],
    ["valid missing input", missing, true],
    ["missing input without normalized field", { ...missing, fieldKey: null }, false],
    ["missing input with evidence", { ...missing, evidenceReference: conflict.evidenceReference }, false],
    ["valid new conflict", conflict, true],
    ["new conflict without evidence", { ...conflict, evidenceReference: null }, false],
  ];
  for (const [name, candidate, accepted] of candidates) {
    assert.equal(providerSchemaAccepts(itemSchema, candidate), accepted, `${name}: Provider schema`);
    assert.equal(AdsChecklistItemV1Schema.safeParse(candidate).success, accepted, `${name}: Domain schema`);
  }
});

test("Ads Provider instructions state the exact READY, missing and conflict metadata contract", () => {
  const text = composeProviderRequestBoundary({
    agentId: "ads-specialist",
    deployment: { workingLanguage: "en", languageSource: "DEFAULT", businessCurrency: "USD",
      adsCurrency: "USD", adsCurrencySource: "BUSINESS_CONFIGURATION", currencyMismatch: false,
      providerBillingCurrency: "USD" },
    task: { currentEffectiveAdsTaskInput: { sourceTaskId: randomUUID(), authorityDigest: "a".repeat(64),
      allowedUnresolvedFields: [] } },
  } as unknown as AgentRuntimeContextV1);
  assert.match(text, /For every READY checklist item, fieldKey MUST be null, reasonCode MUST be null, and evidenceReference MUST be null/);
  assert.match(text, /reasonCode=MISSING_REQUIRED_INPUT, and evidenceReference=null/);
  assert.match(text, /reasonCode=NEW_SEMANTIC_CONFLICT, and evidenceReference citing its approved source output\/path/);
});

test("new conflict evidence remains fail-closed for invalid or superseded source references", () => {
  const fieldKey = "tracking_configuration" as const;
  const sourceOutputId = randomUUID();
  const currentReference = { sourceOutputId, sourcePath: "measurement.current" };
  const baseContext: any = {
    agentId: "ads-specialist",
    task: {
      authorizedHumanResolutions: { entries: [{ field: fieldKey, state: "RESOLVED_BY_HUMAN" }] },
      currentEffectiveAdsTaskInput: { authorityEvidenceId: randomUUID(), authorityDigest: "b".repeat(64),
        allowedUnresolvedFields: [], historicalEvidenceReferences: [] },
    },
    approvedUpstreamOutputs: [{ id: sourceOutputId, payload: { measurement: { current: "confirmed" } } }],
  };
  const candidate = { item: "Tracking conflict", note: "Current approved sources disagree.", fieldKey,
    reasonCode: "NEW_SEMANTIC_CONFLICT" as const, evidenceReference: currentReference };
  assert.throws(() => assertProviderDidNotRepeatResolvedAdsInputs(baseContext, [{ ...candidate,
    evidenceReference: { sourceOutputId: randomUUID(), sourcePath: "measurement.current" } }]),
  (error) => error instanceof AdsHumanInputAuthorityError && error.code === "INVALID_CONFLICT_EVIDENCE");

  const supersededContext = structuredClone(baseContext);
  supersededContext.task.currentEffectiveAdsTaskInput.historicalEvidenceReferences = [
    { field: fieldKey, ...currentReference, superseded: true },
  ];
  assert.throws(() => assertProviderDidNotRepeatResolvedAdsInputs(supersededContext, [candidate]),
  (error) => error instanceof AdsHumanInputAuthorityError && error.code === "RESOLVED_FIELD_REPORTED_MISSING");
});
