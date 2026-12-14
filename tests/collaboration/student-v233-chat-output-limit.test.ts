import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { providerFailureText } from "../../apps/dashboard/public/provider-diagnostics.js";
import type { ProviderFetch } from "../../core/agent-runtime/providers/openai-responses-provider.adapter.js";
import {
  ConfiguredIndividualAgentDiscussionService,
  discussionMaxOutputTokens,
} from "../../core/collaboration/individual-agent-discussion.service.js";
import { DeploymentConfigurationService } from "../../core/deployment-config/configuration.js";
import { STUDENT_MODEL_CATALOG } from "../../core/provider-connection/student-model-catalog.js";
import { StudentPersonalizationService } from "../../core/working-preferences/student-personalization.service.js";
import { assertTaskCostWithinLimit } from "../../core/usage/task-cost-guard.js";
import { activateSyntheticPortableCompanyBrain } from "../helpers/portable-company-brain-lifecycle.js";
import { createBaseWorkflow, createTestDatabase } from "../helpers/workflow-test-context.js";

// Team chat: a long answer (for example a marketing plan) no longer runs out of output
// tokens on the default model, and the unchanged $0.25 cost check refuses nothing new.

test("team chat output limit: 8192 on Luna and Mini, 2048 on Terra, Sol and any unknown model", () => {
  assert.equal(discussionMaxOutputTokens("gpt-6-luna"), 8192);
  assert.equal(discussionMaxOutputTokens("gpt-5.4-mini"), 8192);
  assert.equal(discussionMaxOutputTokens("gpt-5.6-terra"), 2048);
  assert.equal(discussionMaxOutputTokens("gpt-5.6-sol"), 2048);
  assert.equal(discussionMaxOutputTokens("gpt-6-luna-preview"), 2048);
  assert.equal(discussionMaxOutputTokens(""), 2048);
  // Every student model is covered by an explicit choice above.
  assert.deepEqual(STUDENT_MODEL_CATALOG.map(item => item.id).sort(),
    ["gpt-5.4-mini", "gpt-5.6-sol", "gpt-5.6-terra", "gpt-6-luna"]);
});

test("the larger limit never trips the $0.25 cost check, even at the 192k input ceiling", () => {
  for (const model of ["gpt-6-luna", "gpt-5.4-mini"]) {
    assert.doesNotThrow(() => assertTaskCostWithinLimit({ model, inputTokens: 192000,
      maxOutputTokens: discussionMaxOutputTokens(model), maxCostUsd: .25 }), model);
  }
  // The reason Terra and Sol stay at 2048: 8192 would refuse inputs that 2048 accepts.
  for (const [model, input] of [["gpt-5.6-terra", 89924], ["gpt-5.6-sol", 30731]] as const) {
    assert.doesNotThrow(() => assertTaskCostWithinLimit({ model, inputTokens: input, maxOutputTokens: 2048, maxCostUsd: .25 }));
    assert.throws(() => assertTaskCostWithinLimit({ model, inputTokens: input, maxOutputTokens: 8192, maxCostUsd: .25 }),
      /TASK_COST_LIMIT_EXCEEDED/);
  }
});

test("each student model sends its own limit to the Provider and team chat still reaches it (synthetic Brain, Stub Provider)", async () => {
  const database = await createTestDatabase();
  try {
    const owner = await createBaseWorkflow(database);
    await activateSyntheticPortableCompanyBrain(database, owner.companyBrainId, {
      revision: "v233-chat-output-limit", businessName: "Synthetic Output Limit Company",
    });
    await new DeploymentConfigurationService(database).initializeCurrentDeployment();
    const personalization = new StudentPersonalizationService(database);
    for (const { id: model } of STUDENT_MODEL_CATALOG) {
      // The student picks this model for the Marketing Manager, exactly as on the settings page.
      await personalization.chooseModel({ agentId: "marketing-manager", modelId: model,
        expectedRevision: (await personalization.snapshot()).revision, acceptedCostNotice: true });
      const sent: number[] = [];
      const transport: ProviderFetch = async (url, init) => {
        assert.equal(String(url), "https://api.openai.com/v1/responses");
        const body = JSON.parse(String(init?.body)) as { model: string; max_output_tokens?: number };
        assert.equal(body.model, model);
        sent.push(body.max_output_tokens ?? -1);
        return new Response(JSON.stringify({
          id: randomUUID(), model: body.model, status: "completed", service_tier: "default",
          usage: { input_tokens: 100, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 }, output_tokens: 20, total_tokens: 120 },
          output_text: JSON.stringify({ reply: "SYNTHETIC_PLAN", requiresHuman: false, groundingSourceRefs: [], discussionStatus: "DISCUSSION" }),
        }), { status: 200, headers: { "content-type": "application/json" } });
      };
      const service = new ConfiguredIndividualAgentDiscussionService(database, {
        AI_MODEL_PROVIDER: "openai", AI_PROVIDER_API_KEY: "offline-stub-credential",
      }, transport);
      let failure: unknown = null;
      try {
        await service.discuss({ conversationId: randomUUID(), requestMessageId: randomUUID(), primaryAgentId: "marketing-manager",
          participantAgentIds: [], humanMessage: "请根据公司大脑做一份这30天的营销方案。", uiLanguage: "zh" });
      } catch (error) { failure = error; }
      // The request got past the local token and cost checks and carried this model's limit.
      assert.deepEqual(sent, [discussionMaxOutputTokens(model)], `${model}: ${String((failure as { code?: string })?.code ?? "")}`);
      assert.ok(!/TASK_(COST|INPUT_TOKEN)_LIMIT/.test(String((failure as Error | null)?.message ?? "")), model);
    }
  } finally {
    await database.close();
  }
});

test("INVALID_RESPONSE and MALFORMED_STRUCTURED_OUTPUT have their own plain message, not the local system error", () => {
  for (const language of ["zh", "en"] as const) {
    const systemError = providerFailureText("SYSTEM_ERROR", language);
    for (const code of ["INVALID_RESPONSE", "MALFORMED_STRUCTURED_OUTPUT"]) {
      const text = providerFailureText(code, language);
      assert.notEqual(text, systemError, `${code} ${language}`);
      assert.match(text, language === "zh" ? /不是本地系统故障/ : /not a local system fault/);
      assert.match(text, language === "zh" ? /手动送出/ : /again manually/);
    }
  }
  assert.match(providerFailureText("INVALID_RESPONSE", "zh"), /不完整/);
  assert.match(providerFailureText("INVALID_RESPONSE", "zh"), /拆小或缩短/);
});
