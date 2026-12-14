import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import test from "node:test";

import type { ModelProviderRequest } from "../../core/agent-runtime/providers/model-provider.adapter.js";
import { AgentPackageLoader } from "../../core/agent-packages/agent-package-loader.js";
import { BrandAmbassadorRuntimeAdapter } from "../../core/agent-runtime/adapters/brand-ambassador-runtime.adapter.js";
import { FakeMarketingAgent } from "../../core/agent-runtime/adapters/fake-marketing-agent.js";
import { ControlledTestProviderAdapter } from "../../core/agent-runtime/providers/controlled-test-provider.adapter.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import { createBaseWorkflow, createTestDatabase } from "../helpers/workflow-test-context.js";
import { companyBrainContent } from "../fixtures/phase-04.js";

const projectRoot = fileURLToPath(new URL("../../", import.meta.url));

function creativePackage(request: ModelProviderRequest) {
  const brief = request.context.approvedUpstreamOutputs.find((item) => item.outputType === "campaign-brief");
  assert.ok(brief);
  const previous = request.context.revision.previousOutput;
  return {
    contractVersion: "1.0.0",
    sourceChecks: {
      companyBrain: "checked",
      approvedCampaignBrief: "checked",
      approvedCampaignBriefOutputId: brief.id,
      agentPackageVersion: "1.0.0",
    },
    creativePlan: {
      hooks: ["A practical AI skill can start with one responsible workflow."],
      copyVariants: [{ headline: "Practical AI, clearly taught", body: "Explore a human-guided introduction to responsible workplace AI.", cta: "Request programme information", channel: "Professional social media" }],
      scripts: [{ title: "Responsible AI introduction", targetDurationSeconds: 20, hook: "Make AI practical, not intimidating.", scenes: ["Introduce the everyday challenge", "Show guided practical learning", "Invite programme enquiries"], cta: "Request programme information" }],
      storyboard: [{ sequence: 1, visual: "Clean text-led opening without people or third-party assets", copy: "Make AI practical", durationSeconds: 5 }],
      socialContent: [{ channel: "Professional social media", format: "Text post", caption: "A practical, beginner-friendly route into responsible workplace AI.", cta: "Request programme information" }],
      visualDirection: { concept: "Clear learning journey", artDirection: "Simple, helpful, responsible", composition: "Text-led modular layout", brandElements: ["Clear hierarchy"], prohibitedElements: ["Unsupported guarantees"] },
    },
    rightsAndConsent: { mediaReferences: [], gateStatus: "NOT_APPLICABLE", productionBlocked: true, notes: ["Planning only; no media supplied or generated."] },
    productionRelease: {
      currentStage: "PLANNING_ONLY", actualMediaGeneration: "NOT_EXECUTED", editing: "NOT_EXECUTED",
      productionApproval: "REQUIRED_BEFORE_GENERATION", releaseApproval: "REQUIRED_SEPARATELY", finalQa: "REQUIRED_BEFORE_RELEASE",
    },
    productionPrompts: [
      { kind: "IMAGE_PROMPT", prompt: "Text-only prompt for a clean classroom scene; no asset is generated." },
      { kind: "VIDEO_PROMPT", prompt: "Text-only prompt for a short practical-learning sequence; no asset is generated." },
    ],
    assetsGenerated: false,
    revision: {
      sequence: previous ? 2 : 1,
      previousOutputId: previous?.id ?? null,
      humanFeedbackApplied: previous !== null,
    },
    downstream: { adsHandoff: "NOT_CREATED", externalPublishing: "NOT_AUTHORIZED" },
  };
}

async function approvedBrandTask() {
  const database = await createTestDatabase();
  const base = await createBaseWorkflow(database);
  const brain = new CompanyBrainRuntimeService(database);
  const draft = await brain.createDraft(base.companyBrainId, companyBrainContent("Brand"));
  await brain.activate(base.companyBrainId, draft.versionNumber);
  const marketing = await base.engine.runAgentTask(base.marketingTaskId, new FakeMarketingAgent());
  const decision = await base.engine.decideApproval(marketing.approvalId, "APPROVED", "human-reviewer");
  assert.ok(decision.handoffId);
  assert.ok(decision.nextTaskId);
  return { database, ...base, marketing, brandTaskId: decision.nextTaskId };
}

test("unapproved Campaign Brief cannot create a Brand Task", async () => {
  const database = await createTestDatabase();
  try {
    const base = await createBaseWorkflow(database);
    await base.engine.runAgentTask(base.marketingTaskId, new FakeMarketingAgent());
    const brandTasks = await database.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM tasks WHERE assigned_agent_id = 'brand-ambassador'",
    );
    assert.equal(brandTasks.rows[0]?.count, 0);
  } finally { await database.close(); }
});

test("controlled Brand Runtime persists output, trace, and pending approval then stops", async () => {
  const context = await approvedBrandTask();
  try {
    let providerCalls = 0;
    const adapter = new BrandAmbassadorRuntimeAdapter(
      context.database,
      new AgentPackageLoader(projectRoot),
      "agents/brand-ambassador",
      new ControlledTestProviderAdapter(request => {
        providerCalls += 1;
        assert.match(request.instructions.content, /bounded productionPrompts only/);
        assert.match(request.instructions.content, /Do not call or imply any image, video, avatar, editing, publishing, or other media-generation tool/);
        return creativePackage(request);
      }),
    );
    const result = await context.engine.runAgentTask(context.brandTaskId, adapter);
    const state = await context.database.query<{ taskStatus: string; approvalStatus: string; upstream: unknown; previous: string | null; feedback: string | null }>(
      `SELECT t.status AS "taskStatus", a.status AS "approvalStatus", x.upstream_output_ids AS upstream,
        x.previous_output_id AS previous, x.human_feedback_approval_id AS feedback
       FROM tasks t JOIN agent_outputs o ON o.task_id=t.id JOIN approvals a ON a.subject_id=o.id
       JOIN agent_run_context_traces x ON x.agent_run_id=o.agent_run_id WHERE o.id=$1`, [result.outputId],
    );
    assert.equal(state.rows[0]?.taskStatus, "AWAITING_APPROVAL");
    assert.equal(state.rows[0]?.approvalStatus, "PENDING");
    assert.deepEqual(state.rows[0]?.upstream, [context.marketing.outputId]);
    assert.equal(state.rows[0]?.previous, null);
    assert.equal(state.rows[0]?.feedback, null);
    assert.equal(providerCalls, 1);
    const output = await context.database.query<{ payload: any }>("SELECT payload FROM agent_outputs WHERE id=$1", [result.outputId]);
    assert.equal(output.rows[0]?.payload.assetsGenerated, false);
    assert.equal(output.rows[0]?.payload.productionPrompts.length, 2);
    assert.equal(output.rows[0]?.payload.productionRelease.actualMediaGeneration, "NOT_EXECUTED");
    const handoffs = await context.database.query<{ count: number }>("SELECT count(*)::int AS count FROM handoffs WHERE campaign_id=$1", [context.campaign.campaignId]);
    assert.equal(handoffs.rows[0]?.count, 1);
  } finally { await context.database.close(); }
});

test("Brand revision preserves v1 and traces prior output plus Human feedback", async () => {
  const context = await approvedBrandTask();
  try {
    const adapter = new BrandAmbassadorRuntimeAdapter(context.database, new AgentPackageLoader(projectRoot), "agents/brand-ambassador", new ControlledTestProviderAdapter(creativePackage));
    const v1 = await context.engine.runAgentTask(context.brandTaskId, adapter);
    await context.engine.decideApproval(v1.approvalId, "REQUEST_REVISION", "human-reviewer", "Use a clearer beginner-focused opening.");
    const v2 = await context.engine.runAgentTask(context.brandTaskId, adapter);
    const outputs = await context.database.query<{ id: string; sequence: number }>(
      `SELECT id, (payload->'revision'->>'sequence')::int AS sequence FROM agent_outputs
       WHERE task_id=$1 ORDER BY created_at, id`, [context.brandTaskId],
    );
    assert.equal(outputs.rows.length, 2);
    assert.deepEqual(new Set(outputs.rows.map((row) => row.sequence)), new Set([1, 2]));
    const trace = await context.database.query<{ previous: string | null; feedback: string | null }>(
      `SELECT previous_output_id AS previous, human_feedback_approval_id AS feedback
       FROM agent_run_context_traces WHERE agent_run_id=$1`, [v2.runId],
    );
    assert.equal(trace.rows[0]?.previous, v1.outputId);
    assert.equal(trace.rows[0]?.feedback, v1.approvalId);
    const approvals = await context.database.query<{ status: string }>(
      `SELECT status FROM approvals a JOIN agent_outputs o ON o.id=a.subject_id
       WHERE o.task_id=$1 ORDER BY a.requested_at, a.id`, [context.brandTaskId],
    );
    assert.deepEqual(new Set(approvals.rows.map((row) => row.status)), new Set(["REQUEST_REVISION", "PENDING"]));
  } finally { await context.database.close(); }
});
