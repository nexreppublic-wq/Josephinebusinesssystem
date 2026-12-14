import { MarketingManagerTaskInputV1Schema } from "../../../agents/marketing-manager/input-schema/v1/marketing-manager-task.schema.js";
import { getMarketingOutputContract } from "../../../agents/marketing-manager/output-schema/output-contract-registry.js";
import type { ApplicationDatabase } from "../../../database/database.js";
import { AgentPackageLoader } from "../../agent-packages/agent-package-loader.js";
import { ContextBuilderV1 } from "../../context-builder/services/context-builder.service.js";
import { EmployeeRuntimeProjectionBindingGate } from "../../company-brain/binding/employee-runtime-projection-binding-gate.js";
import type { PortableCompanyBrainRoleProjection } from "../../company-brain/projection/portable-company-brain-role-projection.service.js";
import type { ModelProviderAdapter } from "../providers/model-provider.adapter.js";
import { AgentRuntimeV1 } from "../runtime.js";
import type { AgentAdapter, AgentAdapterResult, AgentExecutionContext } from "./agent-adapter.js";

export class MarketingManagerRuntimeAdapter implements AgentAdapter {
  readonly agentId = "marketing-manager";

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
    if (!("testFixtureOnly" in context.companyBrain)) {
      await new EmployeeRuntimeProjectionBindingGate(this.database, this.sensitiveValues).bind(
        this.agentId,
        context.companyBrain.id,
        context.companyBrain.runtimeBinding.projection as unknown as PortableCompanyBrainRoleProjection,
      );
    }
    const taskInput = MarketingManagerTaskInputV1Schema.parse(context.task.input);
    const contract = getMarketingOutputContract(taskInput.taskType);
    const result = await new AgentRuntimeV1(
      this.provider,
      contract.schema,
      this.sensitiveValues,
    ).runAgent({
      agent: agentPackage,
      task: {
        id: execution.taskId,
        title: execution.taskTitle,
        taskType: taskInput.taskType,
        action: contract.action,
      },
      context,
    });
    return {
      outputType: contract.outputType,
      payload: result.output,
      summary: "Campaign Brief generated and submitted for human review.",
    };
  }
}
