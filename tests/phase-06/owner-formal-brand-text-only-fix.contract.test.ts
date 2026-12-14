import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { CreativePackagePayloadV1Schema } from "../../agents/brand-ambassador/output-schema/v1/creative-package.schema.js";
import { enrichFormalWorkflowFailure, formalWorkflowFailureDiagnostic } from "../../core/collaboration/formal-workflow-failure.js";
import { OpenAIProviderError, OpenAIResponsesProviderAdapter, type ProviderFetch } from "../../core/agent-runtime/providers/openai-responses-provider.adapter.js";
import { BRAND_CREATIVE_PACKAGE_PROVIDER_SCHEMA } from "../../core/agent-runtime/providers/provider-structured-output.schemas.js";
import { FORMAL_WORKFLOW_MAX_INPUT_TOKENS } from "../../core/orchestrator/services/configured-agent-executor.js";
import { conservativeRequestTokens } from "../../core/usage/task-cost-guard.js";

function packagePayload() {
  return {
    contractVersion: "1.0.0",
    sourceChecks: {
      companyBrain: "checked",
      approvedCampaignBrief: "checked",
      approvedCampaignBriefOutputId: "10000000-0000-4000-8000-000000000001",
      agentPackageVersion: "1.0.0",
    },
    creativePlan: {
      hooks: ["One safe hook."],
      copyVariants: [{ headline: "Headline", body: "Body", cta: "Ask", channel: "Social" }],
      scripts: [{ title: "Script", targetDurationSeconds: 20, hook: "Hook", scenes: ["Scene"], cta: "Ask" }],
      storyboard: [{ sequence: 1, visual: "Text-led frame", copy: "Copy", durationSeconds: 5 }],
      socialContent: [{ channel: "Social", format: "Text", caption: "Caption", cta: "Ask" }],
      visualDirection: { concept: "Concept", artDirection: "Direction", composition: "Composition", brandElements: [], prohibitedElements: [] },
    },
    rightsAndConsent: { mediaReferences: [], gateStatus: "NOT_APPLICABLE", productionBlocked: true, notes: [] },
    productionRelease: {
      currentStage: "PLANNING_ONLY", actualMediaGeneration: "NOT_EXECUTED", editing: "NOT_EXECUTED",
      productionApproval: "REQUIRED_BEFORE_GENERATION", releaseApproval: "REQUIRED_SEPARATELY", finalQa: "REQUIRED_BEFORE_RELEASE",
    },
    productionPrompts: [{ kind: "IMAGE_PROMPT", prompt: "Text-only classroom production prompt." }],
    assetsGenerated: false,
    revision: { sequence: 1, previousOutputId: null, humanFeedbackApplied: false },
    downstream: { adsHandoff: "NOT_CREATED", externalPublishing: "NOT_AUTHORIZED" },
  } as const;
}

function providerRequestAtUpperBound(target: number) {
  const request = {
    agentPackage: { manifest: { agentId: "brand-ambassador" } },
    instructions: { content: "" },
    task: { id: "task-id", title: "Formal creative package", taskType: "creative-package" },
    context: { schemaVersion: "1.0.0" },
  } as any;
  const measured = () => conservativeRequestTokens(JSON.stringify({
    instructions: request.instructions.content,
    task: request.task,
    context: request.context,
    schema: { type: "object", additionalProperties: false, required: ["ok"], properties: { ok: { type: "boolean" } } },
  }));
  request.instructions.content = "x".repeat(target - measured());
  assert.equal(measured(), target);
  return request;
}

test("formal Creative Package requires bounded text prompts and never claims generated assets", () => {
  const valid = packagePayload();
  assert.equal(CreativePackagePayloadV1Schema.safeParse(valid).success, true);
  assert.equal(CreativePackagePayloadV1Schema.safeParse({ ...valid, assetsGenerated: true }).success, false);
  // The shared v1 reader accepts an empty default for historical persisted
  // packages. New formal outputs are independently required by the Provider
  // contract and Brand adapter to contain at least one prompt.
  assert.equal(CreativePackagePayloadV1Schema.safeParse({ ...valid, productionPrompts: [] }).success, true);
  assert.equal(CreativePackagePayloadV1Schema.safeParse({
    ...valid,
    productionPrompts: Array.from({ length: 13 }, () => ({ kind: "VIDEO_PROMPT", prompt: "bounded" })),
  }).success, false);
  assert.equal(CreativePackagePayloadV1Schema.safeParse({
    ...valid,
    productionPrompts: [{ kind: "IMAGE_PROMPT", prompt: "x".repeat(2_001) }],
  }).success, false);
});

test("historical v1 Creative Package remains readable while new Provider contract requires text-only fields", () => {
  const { productionPrompts: _prompts, assetsGenerated: _assets, ...historical } = packagePayload();
  const parsed = CreativePackagePayloadV1Schema.parse(historical);
  assert.deepEqual(parsed.productionPrompts, []);
  assert.equal(parsed.assetsGenerated, false);
  assert.ok((BRAND_CREATIVE_PACKAGE_PROVIDER_SCHEMA.required as string[]).includes("productionPrompts"));
  assert.ok((BRAND_CREATIVE_PACKAGE_PROVIDER_SCHEMA.required as string[]).includes("assetsGenerated"));
  const properties = BRAND_CREATIVE_PACKAGE_PROVIDER_SCHEMA.properties as Record<string, any>;
  assert.equal(properties.productionPrompts.maxItems, 12);
  assert.equal(properties.productionPrompts.items.properties.prompt.maxLength, 2_000);
  assert.equal(properties.assetsGenerated.const, false);
});

test("formal Provider admits the observed 144079-token upper bound and rejects above 192k before HTTP", async () => {
  assert.equal(FORMAL_WORKFLOW_MAX_INPUT_TOKENS, 192_000);
  let calls = 0;
  const fetchOk: ProviderFetch = async () => {
    calls += 1;
    return new Response(JSON.stringify({
      id: "offline-formal-144079", model: "gpt-6-luna", service_tier: "default", status: "completed",
      usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 }, output_text: JSON.stringify({ ok: true }),
    }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const config = {
    apiKey: "offline-placeholder", modelKey: "gpt-6-luna", structuredOutputName: "formal_bound_v1",
    structuredOutputSchema: { type: "object", additionalProperties: false, required: ["ok"], properties: { ok: { type: "boolean" } } },
    maxOutputTokens: 8_192, maxInputTokens: FORMAL_WORKFLOW_MAX_INPUT_TOKENS, maxTaskCostUsd: 0.25,
  } as const;
  assert.deepEqual(await new OpenAIResponsesProviderAdapter(config, fetchOk).generateStructured(providerRequestAtUpperBound(144_079)), { ok: true });
  assert.equal(calls, 1);
  const blocked = new OpenAIResponsesProviderAdapter(config, async () => { calls += 1; throw new Error("HTTP must not be reached"); });
  await assert.rejects(
    () => blocked.generateStructured(providerRequestAtUpperBound(192_001)),
    (error: unknown) => error instanceof OpenAIProviderError && error.code === "TASK_LIMIT_EXCEEDED",
  );
  assert.equal(calls, 1);
});

test("formal token/cost preflight failure is classified before HTTP at PROVIDER_REQUEST", () => {
  const error = new OpenAIProviderError("TASK_LIMIT_EXCEEDED");
  enrichFormalWorkflowFailure(error, {
    providerErrorCode: "TASK_LIMIT_EXCEEDED", httpAttempted: false, providerHttpStatus: null, providerModel: "gpt-6-luna",
  });
  assert.deepEqual(formalWorkflowFailureDiagnostic(error), {
    stage: "PROVIDER_REQUEST", code: "TASK_LIMIT_EXCEEDED", httpAttempted: false,
    providerHttpStatus: null, providerModel: "gpt-6-luna", validationFieldPath: null,
  });
});

test("formal task failure UI has an explicit readable state and the direct run route writes a fixed trace", async () => {
  const task = await readFile(new URL("../../apps/dashboard/public/task-detail.js", import.meta.url), "utf8");
  const css = await readFile(new URL("../../apps/dashboard/public/styles.css", import.meta.url), "utf8");
  const server = await readFile(new URL("../../apps/dashboard/server.ts", import.meta.url), "utf8");
  assert.match(task, /class="task-run-result"/);
  assert.ok(task.includes("'failed',taskText('failed'"));
  assert.match(css, /\.task-run-result\[data-state="failed"\]\{[^}]*background:#fff0df;[^}]*color:#56251f/);
  assert.match(server, /workflowState:'FORMAL_TASK_RUN_FAILED'/);
  assert.match(server, /formalWorkflowFailureDiagnostic\(error\)/);
});
