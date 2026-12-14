import { createHash } from "node:crypto";

import type { ApplicationDatabase } from "../../../database/database.js";
import { AgentRunContextTraceV1Schema } from "../../../schemas/agent/v1/agent-run-context-trace.schema.js";
import type { LoadedAgentPackageV1 } from "../../agent-packages/agent-package.schema.js";
import {
  EmployeeRuntimeProjectionBindingError,
  EmployeeRuntimeProjectionBindingGate,
} from "../../company-brain/binding/employee-runtime-projection-binding-gate.js";
import { CompanyBrainRuntimeService } from "../../company-brain/services/company-brain-runtime.service.js";
import { WorkflowAuthorizationError, WorkflowNotFoundError } from "../../workflow-engine/errors.js";
import { buildAdsAuthorizedHumanResolutions } from "../../missing-input/ads-human-input-authority.js";
import { buildCurrentEffectiveAdsTaskInput } from "../../missing-input/ads-effective-input.js";
import { AgentRuntimeContextV1Schema, type AgentRuntimeContextV1 } from "../context.schema.js";
import { SqlContextBuilderRepository } from "../repositories/sql-context-builder.repository.js";
import { DeploymentConfigurationService, resolveAdsCurrency } from "../../deployment-config/configuration.js";
import { explicitWorkingLanguage, resolveWorkingLanguage } from "../../deployment-config/working-language.js";

export interface BuildAgentContextInput {
  agentRunId: string;
  taskId: string;
  agentPackage: LoadedAgentPackageV1;
  providerKey: string | null;
  modelKey: string | null;
  controlledTestFixture?: true;
}

export class ContextBuilderV1 {
  constructor(
    readonly database: ApplicationDatabase,
    readonly now: () => string = () => new Date().toISOString(),
  ) {}

  async build(input: BuildAgentContextInput): Promise<AgentRuntimeContextV1> {
    if (!input.agentPackage.readyForRuntime) throw new Error("Agent Package is not runtime-ready.");
    const repository = new SqlContextBuilderRepository(this.database);
    const source = await repository.getTaskSource(input.taskId);
    if (!source) throw new WorkflowNotFoundError("Task", input.taskId);
    if(source.campaignMetadata.cleanupArchived===true) throw new WorkflowNotFoundError("Active Campaign",source.campaignId);
    if (source.agentId !== input.agentPackage.manifest.agentId) {
      throw new WorkflowAuthorizationError("Agent Package does not own this Task.");
    }
    const [upstream, revision] = await Promise.all([
      repository.listApprovedUpstreamOutputs(input.taskId),
      repository.getLatestRejectedRevision(input.taskId),
    ]);
    let companyBrain: AgentRuntimeContextV1["companyBrain"];
    try {
      const binding = await new EmployeeRuntimeProjectionBindingGate(this.database).bind(
        input.agentPackage.manifest.agentId,
        source.companyBrainId,
      );
      companyBrain = {
        id: binding.companyBrain.companyId,
        versionId: binding.companyBrain.activeBrainVersionId,
        versionNumber: binding.companyBrain.runtimeVersion,
        activeDigest: binding.companyBrain.activeBrainDigest,
        projectionDigest: binding.projectionDigest,
        runtimeBinding: binding,
      };
    } catch (error) {
      if (!(input.controlledTestFixture === true
        && input.providerKey === "controlled-test"
        && input.modelKey === "deterministic-fixture"
        && error instanceof EmployeeRuntimeProjectionBindingError
        && error.code === "WAITING_FOR_ACTIVE_BRAIN")) throw error;
      const brain = await new CompanyBrainRuntimeService(this.database).getActive(source.companyBrainId);
      companyBrain = {
        id: source.companyBrainId,
        versionId: brain.id,
        versionNumber: brain.versionNumber,
        content: brain.content,
        testFixtureOnly: true,
      };
    }
    const config = await new DeploymentConfigurationService(this.database).get();
    const taskInput = source.taskInput && typeof source.taskInput === "object" && !Array.isArray(source.taskInput) ? source.taskInput : {};
    const facts = taskInput.confirmedTaskFacts && typeof taskInput.confirmedTaskFacts === "object" && !Array.isArray(taskInput.confirmedTaskFacts) ? taskInput.confirmedTaskFacts : {};
    const instruction = `${String(taskInput.request??"")}\n${source.taskMetadata.explicit_working_language ? `output language: ${source.taskMetadata.explicit_working_language}` : ""}\n${revision?.decisionNote??""}`;
    const working = resolveWorkingLanguage({instruction,taskLanguage:facts.workingLanguage??source.taskMetadata.working_language,
      campaignLanguage:source.campaignMetadata.working_language ?? (upstream.find(output=>output.outputType==="campaign-brief")?.payload as {language?:unknown}|undefined)?.language,
      defaultLanguage:config.language.aiWorking,userRequest:source.campaignObjective});
    // Keep downstream stages in the initial language; explicit Human override may change it.
    await this.database.query(`UPDATE campaigns SET metadata=metadata || $2::jsonb WHERE id=$1
      AND (metadata->>'working_language' IS NULL OR $3::boolean)`,[source.campaignId,JSON.stringify({working_language:working.language}),Boolean(explicitWorkingLanguage(instruction))]);
    const currency=resolveAdsCurrency(config.business.currency);
    const humanProvidedInputs=facts.humanProvidedInputs && typeof facts.humanProvidedInputs === "object" && !Array.isArray(facts.humanProvidedInputs)
      ? facts.humanProvidedInputs : {};
    const authorizedHumanResolutions=input.agentPackage.manifest.agentId === "ads-specialist"
      ? buildAdsAuthorizedHumanResolutions({taskId:source.taskId,answers:humanProvidedInputs,
          evidence:source.taskMetadata.adsHumanInputResolutionEvidence,approvedUpstreamOutputs:upstream})
      : null;
    const currentEffectiveAdsTaskInput=authorizedHumanResolutions && !("testFixtureOnly" in companyBrain)
      ? buildCurrentEffectiveAdsTaskInput({
          authority:authorizedHumanResolutions,
          taskAnswers:humanProvidedInputs,
          activeBrainVersionId:companyBrain.versionId,
          projectionDigest:companyBrain.projectionDigest,
        })
      : null;
    const context = AgentRuntimeContextV1Schema.parse({
      schemaVersion: "1.0.0",
      agentId: input.agentPackage.manifest.agentId,
      deployment:{workingLanguage:working.language,languageSource:working.source,businessCurrency:config.business.currency,
        adsCurrency:currency.currency,adsCurrencySource:currency.source,currencyMismatch:currency.mismatch,providerBillingCurrency:"USD"},
      companyBrain,
      agentPackage: {
        packageVersion: input.agentPackage.manifest.packageVersion,
        packagePath: input.agentPackage.packagePath,
      },
      campaign: {
        id: source.campaignId,
        name: source.campaignName,
        objective: source.campaignObjective,
      },
      task: { id: source.taskId, title: source.taskTitle, input: source.taskInput,
        ...(authorizedHumanResolutions?{authorizedHumanResolutions}:{}),
        ...(currentEffectiveAdsTaskInput?{currentEffectiveAdsTaskInput}:{}) },
      approvedUpstreamOutputs: upstream,
      revision: {
        previousOutput: revision?.output ?? null,
        humanFeedback:
          revision?.decisionNote
            ? { approvalId: revision.approvalId, note: revision.decisionNote }
            : null,
      },
    });
    const digest = createHash("sha256").update(JSON.stringify(context)).digest("hex");
    const trace = AgentRunContextTraceV1Schema.parse({
      schemaVersion: "1.0.0",
      agentRunId: input.agentRunId,
      agentId: context.agentId,
      agentPackageVersion: context.agentPackage.packageVersion,
      companyBrainVersionId: context.companyBrain.versionId,
      companyBrainVersionNumber: context.companyBrain.versionNumber,
      campaignId: context.campaign.id,
      taskId: context.task.id,
      upstreamOutputIds: context.approvedUpstreamOutputs.map((output) => output.id),
      previousOutputId: context.revision.previousOutput?.id ?? null,
      humanFeedbackApprovalId: context.revision.humanFeedback?.approvalId ?? null,
      providerKey: input.providerKey,
      modelKey: input.modelKey,
      contextDigestSha256: digest,
      createdAt: this.now(),
    });
    await this.database.transaction(async (transaction) => {
      await transaction.query(
        `INSERT INTO agent_run_context_traces (
          agent_run_id, schema_version, agent_id, agent_package_version,
          company_brain_version_id, company_brain_version_number, campaign_id, task_id,
          upstream_output_ids, previous_output_id, human_feedback_approval_id,
          provider_key, model_key, context_digest_sha256, created_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12,$13,$14,$15)`,
        [trace.agentRunId, trace.schemaVersion, trace.agentId, trace.agentPackageVersion,
          trace.companyBrainVersionId, trace.companyBrainVersionNumber, trace.campaignId,
          trace.taskId, JSON.stringify(trace.upstreamOutputIds), trace.previousOutputId,
          trace.humanFeedbackApprovalId, trace.providerKey, trace.modelKey,
          trace.contextDigestSha256, trace.createdAt],
      );
      await transaction.query(
        "UPDATE agent_runs SET context_reference = $1 WHERE id = $2",
        [`agent-run-context-trace:${trace.agentRunId}`, trace.agentRunId],
      );
    });
    return context;
  }
}
