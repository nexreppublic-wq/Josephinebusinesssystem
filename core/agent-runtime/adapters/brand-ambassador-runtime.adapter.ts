import { BrandAmbassadorTaskInputV1Schema } from "../../../agents/brand-ambassador/input-schema/v1/brand-ambassador-task.schema.js";
import { BrandCreativePackageContract } from "../../../agents/brand-ambassador/output-schema/output-contract-registry.js";
import { CreativePackagePayloadV1Schema } from "../../../agents/brand-ambassador/output-schema/v1/creative-package.schema.js";
import { CampaignBriefPayloadV1Schema } from "../../../agents/marketing-manager/output-schema/v1/campaign-brief.schema.js";
import type { ApplicationDatabase } from "../../../database/database.js";
import { AgentPackageLoader } from "../../agent-packages/agent-package-loader.js";
import { ContextBuilderV1 } from "../../context-builder/services/context-builder.service.js";
import { EmployeeRuntimeProjectionBindingGate } from "../../company-brain/binding/employee-runtime-projection-binding-gate.js";
import type { PortableCompanyBrainRoleProjection } from "../../company-brain/projection/portable-company-brain-role-projection.service.js";
import { ApprovalGateError } from "../../workflow-engine/errors.js";
import { attachFormalWorkflowFailure } from "../../collaboration/formal-workflow-failure.js";
import type { ModelProviderAdapter } from "../providers/model-provider.adapter.js";
import { AgentRuntimeV1 } from "../runtime.js";
import type { AgentAdapter, AgentAdapterResult, AgentExecutionContext } from "./agent-adapter.js";

export const FormalBrandTextOnlyBoundary = [
  "Return text content direction and bounded productionPrompts only.",
  "productionPrompts must contain 1 to 12 text-only IMAGE_PROMPT or VIDEO_PROMPT entries; each prompt must be at most 2000 characters.",
  "Do not call or imply any image, video, avatar, editing, publishing, or other media-generation tool.",
  "Set assetsGenerated to false. Keep productionRelease.actualMediaGeneration as NOT_EXECUTED and all external publishing unauthorized.",
  "Media creation, editing, release, advertising, spend, and publication remain separate Human-approved actions.",
].join(" ");

export class BrandAmbassadorRuntimeAdapter implements AgentAdapter {
  readonly agentId = "brand-ambassador";

  constructor(
    readonly database: ApplicationDatabase,
    readonly packageLoader: AgentPackageLoader,
    readonly packagePath: string,
    readonly provider: ModelProviderAdapter,
    readonly sensitiveValues: readonly string[] = [],
  ) {}

  safeFailureEvidence() { return this.provider.safeFailureEvidence?.() ?? null; }

  async run(execution: AgentExecutionContext): Promise<AgentAdapterResult> {
    const agentPackage = await this.packageLoader.load(this.packagePath);
    const context = await new ContextBuilderV1(this.database).build({
      agentRunId: execution.agentRunId,
      taskId: execution.taskId,
      agentPackage,
      providerKey: this.provider.providerKey,
      modelKey: this.provider.modelKey,
      ...(this.provider.providerKey === "controlled-test" ? { controlledTestFixture: true as const } : {}),
    });
    BrandAmbassadorTaskInputV1Schema.parse(context.task.input);
    const campaignBriefs = context.approvedUpstreamOutputs.filter(
      (output) => output.outputType === "campaign-brief",
    );
    if (campaignBriefs.length !== 1) {
      throw new ApprovalGateError(
        "Brand Runtime requires exactly one Human-approved Marketing Campaign Brief.",
      );
    }
    CampaignBriefPayloadV1Schema.parse(campaignBriefs[0]!.payload);
    if (context.revision.previousOutput) {
      CreativePackagePayloadV1Schema.parse(context.revision.previousOutput.payload);
      if (!context.revision.humanFeedback) {
        throw new ApprovalGateError("A Brand revision requires Human feedback.");
      }
    }

    if (!("testFixtureOnly" in context.companyBrain)) {
      await new EmployeeRuntimeProjectionBindingGate(this.database, this.sensitiveValues).bind(
        this.agentId,
        context.companyBrain.id,
        context.companyBrain.runtimeBinding.projection as unknown as PortableCompanyBrainRoleProjection,
      );
    }

    const result = await new AgentRuntimeV1(
      this.provider,
      BrandCreativePackageContract.schema,
      this.sensitiveValues,
    ).runAgent({
      agent: agentPackage,
      task: {
        id: execution.taskId,
        title: execution.taskTitle,
        taskType: "creative-package",
        action: BrandCreativePackageContract.action,
      },
      context,
      instructionAppendix: FormalBrandTextOnlyBoundary,
    });
    const formalOutput = CreativePackagePayloadV1Schema.parse(result.output);
    if (formalOutput.productionPrompts.length === 0) {
      throw attachFormalWorkflowFailure(new Error("FORMAL_BRAND_PRODUCTION_PROMPTS_REQUIRED"), {
        stage: "OUTPUT_SCHEMA_VALIDATION",
        code: "FORMAL_BRAND_PRODUCTION_PROMPTS_REQUIRED",
        validationFieldPath: "productionPrompts",
      });
    }
    return {
      outputType: BrandCreativePackageContract.outputType,
      payload: formalOutput,
      summary: "Creative Package generated and submitted for Human Creative Approval.",
    };
  }
}
