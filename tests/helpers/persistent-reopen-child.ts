import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

import { DashboardDataService } from "../../apps/dashboard/dashboard-data.service.js";
import { resolveAuthoritativeActiveCompanyBrain } from "../../core/company-brain/active-company-brain-resolver.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import type { IndividualAgentDiscussionPort } from "../../core/collaboration/individual-agent-discussion.service.js";
import { AiTeamOrchestratorService } from "../../core/orchestrator/services/ai-team-orchestrator.service.js";
import { AgentWorkingPreferenceService } from "../../core/working-preferences/agent-working-preference.service.js";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import { applyDevelopmentMigrations, applyPortableSeed } from "../../database/dev/migration-runner.js";
import { companyBrainContent } from "../fixtures/phase-04.js";
import { createBaseWorkflow, TEST_NOW } from "./workflow-test-context.js";

const mode = process.argv[2];
const payloadPath = process.argv[3];
if (!mode || !payloadPath) throw new Error("PERSISTENT_REOPEN_ARGUMENTS_REQUIRED");
const payload = JSON.parse(await readFile(payloadPath, "utf8")) as Record<string, unknown>;
const databasePath = String(payload.databasePath ?? "");
if (!databasePath) throw new Error("PERSISTENT_REOPEN_DATABASE_PATH_REQUIRED");

const database = await PGliteDatabase.persistent(databasePath);
try {
  if (mode === "employee-workspaces-create") {
    const agents = ["marketing-manager", "brand-ambassador", "ads-specialist", "sales-consultant"] as const;
    await applyDevelopmentMigrations(database);
    await applyPortableSeed(database);
    const base = await createBaseWorkflow(database);
    const brains = new CompanyBrainRuntimeService(database, { now: () => TEST_NOW });
    const draft = await brains.createDraft(base.companyBrainId, companyBrainContent("Synthetic Employee Workspace"));
    await brains.activate(base.companyBrainId, draft.versionNumber);
    let providerCalls = 0;
    const discussion: IndividualAgentDiscussionPort = { async discuss(input) {
      providerCalls++;
      return input.participantAgentIds.map((agentId) => ({
        agentId, reply: `Synthetic discussion for ${agentId}`, requiresHuman: false, groundingSourceRefs: [],
        discussionStatus: "DISCUSSION", provider: "openai", model: "gpt-5.6-sol", reasoningEffort: "medium",
        usage: { responseId: `synthetic-${providerCalls}`, model: "gpt-5.6-sol", serviceTier: "default",
          inputTokens: 1, cachedInputTokens: 0, outputTokens: 1, totalTokens: 2 },
      }));
    } };
    const conversationIds = new Map<string, string>();
    const outputIds = new Map<string, string>();
    for (const agentId of agents) {
      const result = await new AiTeamOrchestratorService(database, null, () => TEST_NOW, undefined, discussion).ask({
        message: "先讨论，不要执行。", conversationType: "EMPLOYEE_WORKSPACE", workspaceAgentId: agentId,
      });
      conversationIds.set(agentId, result.conversationId);
      assert.equal(result.decision.createdTaskId, null);
      const preferences = new AgentWorkingPreferenceService(database);
      await preferences.create({ scope: "GLOBAL", agentId, workflowContext: null, instruction: `Only ${agentId}`,
        confirmed: true, confirmationReason: "Synthetic Human confirmation" });
      assert.deepEqual((await preferences.activeFor(agentId)).map((item) => item.instruction), [`Only ${agentId}`]);
      const runId = randomUUID(), outputId = randomUUID();
      outputIds.set(agentId, outputId);
      await database.query(`INSERT INTO agent_runs(id,schema_version,agent_id,campaign_id,status,attempt,idempotency_key,input,started_at,finished_at,created_at)
        VALUES($1,'1.0.0',$2,$3,'SUCCEEDED',1,$5,'{}',$4,$4,$4)`, [runId, agentId, base.campaign.campaignId, TEST_NOW, runId]);
      await database.query(`INSERT INTO agent_outputs(id,schema_version,agent_run_id,agent_id,campaign_id,output_type,payload,summary,created_at)
        VALUES($1,'1.0.0',$2,$3,$4,'synthetic-work-artifact','{}',$5,$6)`, [outputId, runId, agentId, base.campaign.campaignId, `Only ${agentId}`, TEST_NOW]);
    }
    const active = await resolveAuthoritativeActiveCompanyBrain(database);
    const marketingConversationId = conversationIds.get("marketing-manager");
    await assert.rejects(() => new AiTeamOrchestratorService(database, null, () => TEST_NOW, undefined, discussion).ask({
      message: "wrong binding", conversationId: marketingConversationId, conversationType: "EMPLOYEE_WORKSPACE",
      workspaceAgentId: "sales-consultant",
    }), /WORKSPACE_BINDING/);
    assert.equal(providerCalls, 4);
    await writeFile(String(payload.statePath), JSON.stringify({
      activeVersionId: active?.versionId,
      conversationIds: Object.fromEntries(conversationIds),
      outputIds: Object.fromEntries(outputIds),
    }), "utf8");
  } else if (mode === "employee-workspaces-reopen") {
    const agents = ["marketing-manager", "brand-ambassador", "ads-specialist", "sales-consultant"] as const;
    const state = JSON.parse(await readFile(String(payload.statePath), "utf8")) as Record<string, unknown>;
    const conversationIds = state.conversationIds as Record<string, string>;
    const outputIds = state.outputIds as Record<string, string>;
    const active = await resolveAuthoritativeActiveCompanyBrain(database);
    assert.equal(active?.versionId, state.activeVersionId);
    for (const agentId of agents) {
      const orchestrator = new AiTeamOrchestratorService(database);
      const saved = await orchestrator.latestConversation("EMPLOYEE_WORKSPACE", agentId) as any;
      assert.equal(saved.id, conversationIds[agentId]);
      assert.equal(saved.workspaceAgentId, agentId);
      assert.equal(saved.messages.filter((message: any) => message.senderType === "AGENT")
        .every((message: any) => message.senderId === agentId), true);
      const work = await new DashboardDataService(database).employee(agentId);
      assert.equal(work.employee.readiness.companyBrain, "ACTIVE");
      assert.equal(work.employee.readiness.provider, "NOT_CONNECTED");
      assert.deepEqual(work.outputs.map((row) => row.id), [outputIds[agentId]]);
      const preferences = new AgentWorkingPreferenceService(database);
      const list = await preferences.list(agentId);
      assert.equal(list.preferences.length, 1);
      assert.equal(list.preferences[0]?.agentId, agentId);
      assert.deepEqual((await preferences.activeFor(agentId)).map((item) => item.instruction), [`Only ${agentId}`]);
      await preferences.changeStatus(String(list.preferences[0]!.id), "DISABLED", {
        confirmed: true,
        confirmationReason: "Synthetic disable",
      });
      assert.deepEqual(await preferences.activeFor(agentId), []);
    }
    assert.equal(await new AiTeamOrchestratorService(database).latestConversation("AI_TEAM", null), null);
  } else {
    throw new Error("UNKNOWN_PERSISTENT_REOPEN_MODE");
  }
} finally {
  await database.close();
}

process.stdout.write(JSON.stringify({ status: "PASS", mode }));
