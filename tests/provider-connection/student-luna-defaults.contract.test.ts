import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  OPENAI_CONNECTION_TEST_MODEL,
  OPENAI_SALES_RUNTIME_MODEL,
  OPENAI_STANDARD_RUNTIME_MODEL,
} from "../../core/provider-connection/openai-model-routing.js";
import {
  StudentAgentIds,
  studentDefaultModel,
} from "../../core/provider-connection/student-model-catalog.js";

test("all four employees and the Orchestrator recommend GPT-6 Luna by default", async () => {
  assert.deepEqual(StudentAgentIds, [
    "marketing-manager",
    "brand-ambassador",
    "ads-specialist",
    "sales-consultant",
    "orchestrator",
  ]);
  for (const agentId of StudentAgentIds) assert.equal(studentDefaultModel(agentId), "gpt-6-luna", agentId);
  assert.equal(OPENAI_CONNECTION_TEST_MODEL, "gpt-6-luna");
  assert.equal(OPENAI_STANDARD_RUNTIME_MODEL, "gpt-6-luna");
  assert.equal(OPENAI_SALES_RUNTIME_MODEL, "gpt-6-luna");
  const config = JSON.parse(await readFile(new URL("../../config/model-provider.config.json", import.meta.url), "utf8"));
  assert.equal(config.defaultModel, "gpt-6-luna");
  assert.equal(config.salesModel, "gpt-6-luna");
  assert.equal(config.connectionTestModel, "gpt-6-luna");
});

test("the per-task cost ceiling remains US$0.25 with a stable plain-language error", async () => {
  const discussion = await readFile(new URL("../../core/collaboration/individual-agent-discussion.service.ts", import.meta.url), "utf8");
  const execution = await readFile(new URL("../../core/orchestrator/services/configured-agent-executor.ts", import.meta.url), "utf8");
  const diagnostics = await readFile(new URL("../../apps/dashboard/public/provider-diagnostics.js", import.meta.url), "utf8");
  assert.match(discussion, /maxTaskCostUsd:\s*\.25/);
  assert.match(execution, /AI_TASK_COST_LIMIT_USD\s*\|\|\s*"0\.25"/);
  assert.match(diagnostics, /TASK_LIMIT_EXCEEDED/);
  assert.match(diagnostics, /未发送API请求/);
});
