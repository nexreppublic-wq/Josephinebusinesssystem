import { AdsSpecialistTaskInputV1Schema } from "../../../agents/ads-specialist/input-schema/v1/ads-specialist-task.schema.js";
import { AdsSetupPackageContract } from "../../../agents/ads-specialist/output-schema/output-contract-registry.js";
import { CreativePackagePayloadV1Schema } from "../../../agents/brand-ambassador/output-schema/v1/creative-package.schema.js";
import { CampaignBriefPayloadV1Schema } from "../../../agents/marketing-manager/output-schema/v1/campaign-brief.schema.js";
import type { ApplicationDatabase } from "../../../database/database.js";
import { AgentPackageLoader } from "../../agent-packages/agent-package-loader.js";
import { ContextBuilderV1 } from "../../context-builder/services/context-builder.service.js";
import { EmployeeRuntimeProjectionBindingGate } from "../../company-brain/binding/employee-runtime-projection-binding-gate.js";
import type { PortableCompanyBrainRoleProjection } from "../../company-brain/projection/portable-company-brain-role-projection.service.js";
import { ApprovalGateError } from "../../workflow-engine/errors.js";
import { assertAdsDashboardCapabilityAllowed } from "../capabilities/ads-specialist-capability-wrapper.js";
import type { ModelProviderAdapter } from "../providers/model-provider.adapter.js";
import { AgentRuntimeV1 } from "../runtime.js";
import type { AgentAdapter, AgentAdapterResult, AgentExecutionContext } from "./agent-adapter.js";
import {selectedAdvertisingAsset,AdsAssetError} from '../../assets/ads-asset-reference.js';
import {LocalPrivateFilesystemAdapter} from '../../../integrations/storage/local-filesystem.adapter.js';
import {resolve} from 'node:path';
import type {StorageAdapter} from '../../../integrations/storage/storage-adapter.js';

export class AdsSpecialistRuntimeAdapter implements AgentAdapter {
  readonly agentId = "ads-specialist";

  constructor(
    readonly database: ApplicationDatabase,
    readonly packageLoader: AgentPackageLoader,
    readonly packagePath: string,
    readonly provider: ModelProviderAdapter,
    readonly sensitiveValues: readonly string[] = [],
    readonly assetStorage:StorageAdapter=new LocalPrivateFilesystemAdapter(resolve(process.env.ASSET_STORAGE_ROOT?.trim()||'storage/private-assets')),
  ) {}

  safeFailureEvidence() { return this.provider.safeFailureEvidence?.() ?? null; }

  async run(execution: AgentExecutionContext): Promise<AgentAdapterResult> {
    await assertAdsDashboardCapabilityAllowed("ads-launch-preparation");
    const agentPackage = await this.packageLoader.load(this.packagePath);
    const context = await new ContextBuilderV1(this.database).build({
      agentRunId: execution.agentRunId,
      taskId: execution.taskId,
      agentPackage,
      providerKey: this.provider.providerKey,
      modelKey: this.provider.modelKey,
      ...(this.provider.providerKey === "controlled-test" ? { controlledTestFixture: true as const } : {}),
    });
    AdsSpecialistTaskInputV1Schema.parse(context.task.input);
    const asset=await selectedAdvertisingAsset(this.database,execution.taskId,execution.campaignId);
    if(asset&&(asset.reference.storage_reference.adapter!==this.assetStorage.name||!await this.assetStorage.exists(asset.reference.storage_reference.object_key)))throw new AdsAssetError('ADS_ASSET_MISSING');
    const campaignBriefs = context.approvedUpstreamOutputs.filter((output) => output.outputType === "campaign-brief");
    const creativePackages = context.approvedUpstreamOutputs.filter((output) => output.outputType === "creative-package");
    if (campaignBriefs.length !== 1 || creativePackages.length !== 1) {
      throw new ApprovalGateError("Ads Runtime requires exactly one approved Campaign Brief and one approved Creative Package.");
    }
    CampaignBriefPayloadV1Schema.parse(campaignBriefs[0]!.payload);
    CreativePackagePayloadV1Schema.parse(creativePackages[0]!.payload);

    if (!("testFixtureOnly" in context.companyBrain)) {
      await new EmployeeRuntimeProjectionBindingGate(this.database, this.sensitiveValues).bind(
        this.agentId,
        context.companyBrain.id,
        context.companyBrain.runtimeBinding.projection as unknown as PortableCompanyBrainRoleProjection,
      );
    }

    const result = await new AgentRuntimeV1(
      this.provider,
      AdsSetupPackageContract.schema,
      this.sensitiveValues,
    ).runAgent({
      agent: agentPackage,
      task: {
        id: execution.taskId,
        title: execution.taskTitle,
        taskType: "ads-setup-package",
        action: AdsSetupPackageContract.action,
      },
      context,
    });
    // Recheck after generation; a concurrent archive must not become approvable.
    if(asset){await selectedAdvertisingAsset(this.database,execution.taskId,execution.campaignId);if(!await this.assetStorage.exists(asset.reference.storage_reference.object_key))throw new AdsAssetError('ADS_ASSET_MISSING');}
    return {
      outputType: AdsSetupPackageContract.outputType,
      payload: result.output,
      summary: "Ads Setup Package prepared and submitted for Human Ads Launch Approval; no Meta action was executed.",
    };
  }
}
