import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import type { ProviderFetch } from "../../core/agent-runtime/providers/openai-responses-provider.adapter.js";
import { OpenAIProviderError } from "../../core/agent-runtime/providers/openai-responses-provider.adapter.js";
import { providerSafeRuntimeContext } from "../../core/agent-runtime/runtime.js";
import { individualDiscussionFailureCode, individualDiscussionFailureDiagnostics, ConfiguredIndividualAgentDiscussionService } from "../../core/collaboration/individual-agent-discussion.service.js";
import { resolveInteractionMode } from "../../core/collaboration/interaction-mode.js";
import { safeExecutionTrace } from "../../core/collaboration/safe-execution-trace.js";
import { PortableCompanyBrainActivationService } from "../../core/company-brain/activation/portable-company-brain-activation.service.js";
import { discussionBrainDemand } from "../../core/company-brain/discussion-brain-demand.js";
import { PortableCompanyBrainImportService } from "../../core/company-brain/import/portable-company-brain-import.service.js";
import { PortableCompanyBrainRoleProjectionService } from "../../core/company-brain/projection/portable-company-brain-role-projection.service.js";
import { PortableCompanyBrainReviewService } from "../../core/company-brain/review/portable-company-brain-review.service.js";
import type { AuthorizedCompanyBrainReviewer, CompanyBrainReviewerAuthorizationPort } from "../../core/company-brain/review/portable-company-brain-reviewer-authorization.js";
import { AiTeamOrchestratorService } from "../../core/orchestrator/services/ai-team-orchestrator.service.js";
import { conservativeRequestTokens } from "../../core/usage/task-cost-guard.js";
import { PortableCompanyBrainPackageV1Schema } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";

const expectedLargeBrainSha256 = "b0081932642b9287e4b0b04d06a860467799734b6dc26a046a1130c244ef883b";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

class OfflineOwnerAuthorization implements CompanyBrainReviewerAuthorizationPort {
  constructor(readonly workspaceId: string) {}
  async authorize(value: unknown): Promise<AuthorizedCompanyBrainReviewer | null> {
    return value === "student-e2e02-offline-owner"
      ? { workspaceId: this.workspaceId, reviewerId: "student-e2e02-offline-owner", authority: "WORKSPACE_OWNER" }
      : null;
  }
}

const employeePrompts = [
  ["marketing-manager", "marketing", "请根据公司大脑，用三点概括我们的目标客户和这30天最适合主推的课程，每点不超过50字，仅提供文字建议。"],
  ["brand-ambassador", "brand", "请根据公司大脑，用三点概括我们的品牌语气和适合的内容方向，仅提供文字建议。"],
  ["ads-specialist", "ads", "请根据公司大脑，用三点概括适合的广告受众与衡量指标，仅提供文字建议。"],
  ["sales-consultant", "sales", "请根据公司大脑，用三点概括目标客户的常见问题与咨询要点，仅提供文字建议。"],
] as const;
const roleSafetyModule = { marketing: "emp_marketing", brand: "emp_brand", ads: "emp_ads", sales: "emp_sales" } as const;

test("all four employee workspaces use the exact 178-answer Brain with complete guardrails through Stub Provider", async () => {
  const brainPath = process.env.NEXREP_E2E02_LARGE_BRAIN_PATH;
  assert.ok(brainPath, "NEXREP_E2E02_LARGE_BRAIN_PATH is required");
  const bytes = await readFile(brainPath);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), expectedLargeBrainSha256);
  const portableBrain = PortableCompanyBrainPackageV1Schema.parse(JSON.parse(bytes.toString("utf8")));
  assert.equal(portableBrain.modules.reduce((count, module) => count + module.answers.length, 0), 178);

  const database = await createTestDatabase();
  try {
    const workspaceId = (await database.query<{ id: string }>(
      "SELECT id FROM meta_workspaces WHERE deployment_default=true",
    )).rows[0]!.id;
    const authorization = new OfflineOwnerAuthorization(workspaceId);
    const draft = await new PortableCompanyBrainImportService(database).stage(portableBrain);
    const reviewService = new PortableCompanyBrainReviewService(database, authorization);
    const review = await reviewService.openReview(draft.companyBrainVersionId, "student-e2e02-offline-owner");
    await reviewService.recordDecision({
      reviewTargetId: review.id,
      expectedDraftDigest: review.draftDigest,
      decision: "APPROVED",
    }, "student-e2e02-offline-owner");
    await new PortableCompanyBrainActivationService(database, authorization).activate({
      reviewTargetId: review.id,
      companyId: review.companyId,
      packageId: review.packageId,
      packageDigest: review.packageDigest,
      companyBrainVersionId: review.companyBrainVersionId,
      draftDigest: review.draftDigest,
      findingsDigest: review.findingsDigest,
    }, "student-e2e02-offline-owner");

    const fullProjections = await new PortableCompanyBrainRoleProjectionService(database).project(portableBrain.companyId);

    let providerCalls = 0;
    const requestUpperBounds: number[] = [];
    let stubAssertionFailure: unknown = null;
    const stubProvider: ProviderFetch = async (_input, init) => {
      providerCalls += 1;
      const body = JSON.parse(String(init?.body)) as {
        model: string;
        instructions: string;
        input: string;
        text: { format: { schema: Record<string, unknown> } };
      };
      const input = JSON.parse(body.input) as {
        task: unknown;
        context: {
          conversation: { primaryAgentId: (typeof employeePrompts)[number][0] };
          activeCompanyBrainRoleProjection: {
            knowledge: Array<{ source: { moduleId: string; sourceRef: string } }>;
            safetyGuardrails: Array<{ source: { moduleId: string; sourceRef: string } }>;
            safetyGuardrailsComplete: boolean;
            safetyGuardrailBytes: number;
            businessKnowledgeBytes: number;
            unresolvedSafetySourceRefs: Array<{ sourceRef: string }>;
            restrictedBoundaries: Array<{ source: { moduleId: string; sourceRef: string } }>;
          };
        };
      };
      const projection = input.context.activeCompanyBrainRoleProjection;
      try {
      const employee = employeePrompts.find(([agentId]) => agentId === input.context.conversation.primaryAgentId);
      assert.ok(employee);
      const role = employee[1];
      const fullProjection = fullProjections[role];
      const safetyModules = new Set(["permissions", "claims", roleSafetyModule[role]]);
      const expectedConfirmed = fullProjection.knowledge
        .filter((item) => safetyModules.has(item.source.moduleId) && item.state === "CONFIRMED" && item.mapping !== "RESTRICTED")
        .map((item) => item.source.sourceRef).sort();
      const expectedUnresolved = fullProjection.knowledge
        .filter((item) => safetyModules.has(item.source.moduleId) && (item.state !== "CONFIRMED" || item.mapping === "RESTRICTED"))
        .map((item) => item.source.sourceRef).sort();
      const expectedBoundaries = fullProjection.restrictedBoundaries
        .filter((item) => safetyModules.has(item.source.moduleId))
        .map((item) => item.source.sourceRef).sort();
      assert.equal(projection.safetyGuardrailsComplete, true);
      assert.deepEqual(projection.safetyGuardrails.map((item) => item.source.sourceRef).sort(), expectedConfirmed);
      assert.deepEqual(projection.unresolvedSafetySourceRefs.map((item) => item.sourceRef).sort(), expectedUnresolved);
      assert.deepEqual(projection.restrictedBoundaries
        .filter((item) => safetyModules.has(item.source.moduleId))
        .map((item) => item.source.sourceRef).sort(), expectedBoundaries);
      assert.ok(projection.businessKnowledgeBytes <= 12_000);
      assert.ok(projection.safetyGuardrailBytes <= 64 * 1024);
      assert.ok(projection.knowledge.length <= 12);
      const allowedGroundingSourceRefs = [...projection.knowledge, ...projection.safetyGuardrails]
        .map((item) => item.source.sourceRef).sort();
      const groundingSchema = (body.text.format.schema as any).properties.groundingSourceRefs;
      assert.deepEqual(groundingSchema.items.enum, allowedGroundingSourceRefs);
      assert.equal(groundingSchema.maxItems, Math.min(50, allowedGroundingSourceRefs.length));
      const requestUpperBoundTokens = conservativeRequestTokens(JSON.stringify({
        instructions: body.instructions,
        task: input.task,
        context: input.context,
        schema: body.text.format.schema,
      }));
      assert.ok(requestUpperBoundTokens <= 192_000);
      requestUpperBounds.push(requestUpperBoundTokens);
      } catch (error) {
        stubAssertionFailure ??= error;
      }
      return new Response(JSON.stringify({
        id: `resp_student_e2e02_offline_stub_${providerCalls}`,
        status: "completed",
        model: body.model,
        service_tier: "default",
        usage: { input_tokens: 1_000, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 }, output_tokens: 24, total_tokens: 1_024 },
        output_text: JSON.stringify({
          reply: "Offline Stub Provider response.",
          requiresHuman: false,
          groundingSourceRefs: ((body.text.format.schema as any).properties.groundingSourceRefs.items.enum ?? []).slice(0, 1),
          discussionStatus: "DISCUSSION",
        }),
      }), { status: 200, headers: { "content-type": "application/json" } });
    };

    const discussion = new ConfiguredIndividualAgentDiscussionService(database, {
      AI_MODEL_PROVIDER: "openai",
      AI_MODEL_NAME: "gpt-6-luna",
      AI_PROVIDER_API_KEY: "offline-stub-provider-key",
    }, stubProvider);
    const orchestrator = new AiTeamOrchestratorService(database, null, undefined, undefined, discussion);
    for (const [agentId, , message] of employeePrompts) {
      const result = await orchestrator.ask({ message, conversationType: "EMPLOYEE_WORKSPACE", workspaceAgentId: agentId, uiLanguage: "zh" });
      assert.equal(result.decision.workspaceAgentId, agentId);
      assert.equal(result.decision.workflowState, "DISCUSSION_OPEN", JSON.stringify({ agentId, providerCalls, stubAssertionFailure: stubAssertionFailure instanceof Error ? stubAssertionFailure.message : stubAssertionFailure, response: result.response, decision: result.decision }));
      assert.equal(result.execution, null);
    }
    assert.equal(providerCalls, 4, "each employee workspace must reach the injected offline Stub Provider exactly once");
    assert.equal(requestUpperBounds.length, 4);
    assert.ifError(stubAssertionFailure);

    let rejectedCalls = 0;
    const rejectedStub: ProviderFetch = async (_input, init) => {
      rejectedCalls += 1;
      const body = JSON.parse(String(init?.body)) as { model: string };
      return new Response(JSON.stringify({
        id: "resp_student_e2e02_offline_rejected",
        status: "completed",
        model: body.model,
        service_tier: "default",
        usage: { input_tokens: 1_000, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 }, output_tokens: 24, total_tokens: 1_024 },
        output_text: JSON.stringify({
          reply: "Offline Stub Provider rejected response.",
          requiresHuman: false,
          groundingSourceRefs: ["synthetic.not-allowed"],
          discussionStatus: "DISCUSSION",
        }),
      }), { status: 200, headers: { "content-type": "application/json" } });
    };
    const rejectedDiscussion = new ConfiguredIndividualAgentDiscussionService(database, {
      AI_MODEL_PROVIDER: "openai",
      AI_MODEL_NAME: "gpt-6-luna",
      AI_PROVIDER_API_KEY: "offline-stub-provider-key",
    }, rejectedStub);
    let rejectedFailure: unknown;
    try {
      await rejectedDiscussion.discuss({ conversationId: randomUUID(), requestMessageId: randomUUID(),
        primaryAgentId: "marketing-manager", participantAgentIds: [], humanMessage: employeePrompts[0][2], uiLanguage: "zh" });
    } catch (error) {
      rejectedFailure = error;
    }
    assert.equal(individualDiscussionFailureCode(rejectedFailure), "UNGROUNDED_DISCUSSION_SOURCE");
    const rejectedDiagnostics = individualDiscussionFailureDiagnostics(rejectedFailure);
    assert.equal(rejectedDiagnostics.stage, "POST_RESPONSE_VALIDATION");
    assert.equal(rejectedDiagnostics.httpAttempted, true);
    assert.equal(rejectedDiagnostics.providerHttpStatus, 200);
    assert.equal(typeof rejectedDiagnostics.providerModel, "string");
    assert.equal(rejectedCalls, 1);
  } finally {
    await database.close();
  }
});

test("formal execution keeps full Brain local and sends only a bounded role projection", () => {
  const knowledge = Array.from({ length: 178 }, (_, index) => ({
    state: "CONFIRMED", mapping: "DIRECT", value: `marketing ${"x".repeat(1560)} ${index}`,
    source: { sourceRef: `marketing.fact.${index}` },
  }));
  const projection = { binding: { companyId: uuid(1) }, projectionDigest: "a".repeat(64), employeeId: "marketing-manager", knowledge, restrictedBoundaries: [] };
  const context: any = { schemaVersion: "1.0.0", agentId: "marketing-manager",
    companyBrain: { id: uuid(2), versionId: uuid(3), versionNumber: 1, activeDigest: "b".repeat(64), projectionDigest: "a".repeat(64),
      runtimeBinding: { bindingGateVersion: "1.0.0", agentId: "marketing-manager", role: "marketing",
        companyBrain: { companyId: uuid(1), runtimeVersion: 1, activeBrainVersionId: uuid(3), activeBrainDigest: "b".repeat(64), packageId: uuid(4), packageDigest: "c".repeat(64), brainRevision: "1", contractVersion: "1.0.0" },
        projectionDigest: "a".repeat(64), projection, bindingDigest: "d".repeat(64) } },
    agentPackage: { packageVersion: "1.0.0", packagePath: "agents/marketing-manager" }, campaign: { id: uuid(5), name: "test", objective: "test" },
    task: { id: uuid(6), title: "marketing plan", input: {} }, approvedUpstreamOutputs: [], revision: { previousOutput: null, humanFeedback: null } };
  const before = JSON.stringify(context);
  assert.ok(Buffer.byteLength(before) > 280_000);
  const safe: any = providerSafeRuntimeContext(context);
  const after = JSON.stringify(safe);
  assert.ok(Buffer.byteLength(after) < 50_000);
  assert.ok(safe.companyBrain.runtimeBinding.projection.knowledge.length <= 12);
  assert.equal(safe.companyBrain.runtimeBinding.projection.omittedFactsAreUnknown, true);
  assert.equal(JSON.stringify(context), before, "authorization context must not be mutated");
  assert.equal(safe.companyBrain.runtimeBinding.projectionDigest, "a".repeat(64));
});

test("negated publish and send language never authorizes execution or approval", () => {
  for (const message of ["仅作内部讨论，不要发布，也不要发送给客户", "不要发布", "do not publish or send this to customers"]) {
    assert.notEqual(resolveInteractionMode(message), "EXECUTION");
    assert.equal(discussionBrainDemand(message).requiresHumanApproval, false);
  }
  assert.equal(resolveInteractionMode("现在执行并发布这个方案"), "EXECUTION");
  assert.equal(discussionBrainDemand("发布并发送给客户").requiresHumanApproval, true);
});

test("fixed diagnostic trace records stage and transport facts without raw error data", async () => {
  const root = await mkdtemp(join(tmpdir(), "nexrep-safe-trace-"));
  const previous = process.env.NEXREP_DIAGNOSTIC_ROOT;
  process.env.NEXREP_DIAGNOSTIC_ROOT = root;
  try {
    const secret = "never-persist-this";
    const error = Object.assign(new Error(secret), { code: "SYSTEM_ERROR", raw: secret });
    const result = await safeExecutionTrace({ requestId: uuid(20), employee: "marketing-manager", taskId: null,
      workflowState: "DISCUSSION_PROVIDER_FAILED", error, httpStatus: 201, failureStage: "CONTEXT_ASSEMBLY", httpAttempted: false, providerHttpStatus: null });
    assert.equal(result.saved, true);
    const raw = await readFile(join(root, "ai-first-errors.jsonl"), "utf8");
    assert.doesNotMatch(raw, /never-persist-this|stack|raw/);
    const record = JSON.parse(raw.trim());
    assert.equal(record.failureStage, "CONTEXT_ASSEMBLY");
    assert.equal(record.httpAttempted, false);
    assert.equal(record.failureCode, "SYSTEM_ERROR");
    assert.deepEqual(Object.keys(record).sort(), ["at", "employee", "failureCode", "failureStage", "httpAttempted", "httpStatus", "kind", "providerHttpStatus", "requestId", "schema", "taskId", "workflowState"].sort());
  } finally {
    if (previous === undefined) delete process.env.NEXREP_DIAGNOSTIC_ROOT; else process.env.NEXREP_DIAGNOSTIC_ROOT = previous;
    await rm(root, { recursive: true, force: true });
  }
});

test("discussion diagnostics distinguish local preflight from attempted Provider HTTP", () => {
  const local = Object.assign(new Error("opaque"), { discussionFailureStage: "CONTEXT_ASSEMBLY" });
  assert.deepEqual(individualDiscussionFailureDiagnostics(local), { stage: "CONTEXT_ASSEMBLY", httpAttempted: false, providerHttpStatus: null, providerModel: null });
  const postResponse = Object.assign(new Error("UNGROUNDED_DISCUSSION_SOURCE"), { discussionFailureStage: "POST_RESPONSE_VALIDATION" });
  Object.defineProperties(postResponse, {
    discussionHttpAttempted: { value: true, enumerable: false },
    discussionProviderHttpStatus: { value: 200, enumerable: false },
    discussionProviderModel: { value: "gpt-5.6-terra", enumerable: false },
  });
  assert.deepEqual(individualDiscussionFailureDiagnostics(postResponse), {
    stage: "POST_RESPONSE_VALIDATION", httpAttempted: true, providerHttpStatus: 200, providerModel: "gpt-5.6-terra",
  });
  const provider = new OpenAIProviderError("INVALID_API_KEY");
  provider.transportDiagnostics = { failureStage: "HTTP_RESPONSE", provider: "openai", model: "gpt-6-luna", httpRequestAttempted: true, httpStatus: 401,
    networkErrorCode: null, causeCode: null, errorName: null, errorType: null, causeName: null, causeType: null, timeout: false, retryCount: 0, requestDurationMs: 10,
    providerErrorCategory: "AUTHENTICATION", sanitizedErrorMessage: "Authentication failed", providerErrorCode: null, providerErrorType: null,
    providerErrorParam: null, providerRequestId: null, sanitizedProviderMessage: null };
  assert.deepEqual(individualDiscussionFailureDiagnostics(provider), { stage: "HTTP_RESPONSE", httpAttempted: true, providerHttpStatus: 401, providerModel: "gpt-6-luna" });
});
