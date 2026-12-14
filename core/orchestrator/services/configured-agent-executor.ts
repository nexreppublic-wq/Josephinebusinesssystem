import { fileURLToPath } from "node:url";
import { readFile } from "node:fs/promises";

import { z } from "zod";
import { estimateProviderUsageCost, providerUsagePricingBasis } from "../../usage/provider-cost.js";
import { writeProviderUsageOutbox,type UsageExecutionContext } from "../../usage/provider-usage.service.js";
import {runProviderOperation} from '../../agent-runtime/operation-scope.js';
import { MissingInputService } from "../../missing-input/missing-input.service.js";
import {StudentPersonalizationService} from '../../working-preferences/student-personalization.service.js';
import {employeePresentationRequest} from '../../working-preferences/employee-presentation-request.js';
import type {ModelProviderAdapter} from '../../agent-runtime/providers/model-provider.adapter.js';
import { AdsHumanInputResolutionEvidenceV1Schema,adsHumanInputAnswersDigest } from "../../missing-input/ads-human-input-authority.js";
import { MissingBusinessInputError } from "../../agent-runtime/provider-request-boundary.js";

import { AdsSetupPackagePayloadV1Schema } from "../../../agents/ads-specialist/output-schema/v1/ads-setup-package.schema.js";
import { CreativePackagePayloadV1Schema } from "../../../agents/brand-ambassador/output-schema/v1/creative-package.schema.js";
import { CampaignBriefPayloadV1Schema } from "../../../agents/marketing-manager/output-schema/v1/campaign-brief.schema.js";
import type { ApplicationDatabase } from "../../../database/database.js";
import { AgentPackageLoader } from "../../agent-packages/agent-package-loader.js";
import { AdsSpecialistRuntimeAdapter } from "../../agent-runtime/adapters/ads-specialist-runtime.adapter.js";
import type { AgentAdapter } from "../../agent-runtime/adapters/agent-adapter.js";
import { BrandAmbassadorRuntimeAdapter } from "../../agent-runtime/adapters/brand-ambassador-runtime.adapter.js";
import { MarketingManagerRuntimeAdapter } from "../../agent-runtime/adapters/marketing-manager-runtime.adapter.js";
import {
  loadOpenAIResponsesProviderConfig,
  OpenAIProviderError,
  OpenAIResponsesProviderAdapter,
  type OpenAIResponseMetrics,
} from "../../agent-runtime/providers/openai-responses-provider.adapter.js";
import type { OpenAIReasoningEffort } from "../../provider-connection/openai-model-routing.js";
import { BRAND_CREATIVE_PACKAGE_PROVIDER_SCHEMA, marketingCampaignBriefProviderSchema } from "../../agent-runtime/providers/provider-structured-output.schemas.js";
import { WorkflowEngineV1, type AgentExecutionResult } from "../../workflow-engine/workflow-engine.js";
import {enrichFormalWorkflowFailure} from "../../collaboration/formal-workflow-failure.js";

const projectRoot = fileURLToPath(new URL("../../../", import.meta.url));
export const FORMAL_WORKFLOW_MAX_INPUT_TOKENS = 192_000;
const DEFAULT_FORMAL_WORKFLOW_MAX_OUTPUT_TOKENS = 8_192;
export const ADS_FORMAL_WORKFLOW_MAX_OUTPUT_TOKENS = 16_384;
export const ADS_FORMAL_WORKFLOW_PROVIDER_TIMEOUT_MS = 180_000;

export function formalWorkflowProviderTimeoutMs(agentId:string,configured:number|undefined){
  return agentId === "ads-specialist" ? ADS_FORMAL_WORKFLOW_PROVIDER_TIMEOUT_MS : configured;
}

export function formalWorkflowProviderMaxOutputTokens(agentId:string):number{
  return agentId === "ads-specialist" ? ADS_FORMAL_WORKFLOW_MAX_OUTPUT_TOKENS : DEFAULT_FORMAL_WORKFLOW_MAX_OUTPUT_TOKENS;
}

export interface OrchestratedAgentExecution extends AgentExecutionResult {
  providerKey: string;
  modelKey: string;
  usage: OpenAIResponseMetrics;
  estimatedCostUsd: number | null;
}

export interface OrchestratedAgentExecutor {
  execute(agentId: string, taskId: string): Promise<OrchestratedAgentExecution>;
}

export function estimateProviderCost(metrics: OpenAIResponseMetrics): number | null {
  return estimateProviderUsageCost(metrics);
}

function runtimeDefinition(agentId: string) {
  if (agentId === "marketing-manager") {
    return { packagePath: "agents/marketing-manager", schemaName: "marketing_campaign_brief_v1", schema: CampaignBriefPayloadV1Schema };
  }
  if (agentId === "brand-ambassador") {
    return { packagePath: "agents/brand-ambassador", schemaName: "brand_creative_package_v1", schema: CreativePackagePayloadV1Schema };
  }
  if (agentId === "ads-specialist") {
    return { packagePath: "agents/ads-specialist", schemaName: "ads_setup_package_v1", schema: AdsSetupPackagePayloadV1Schema };
  }
  throw new Error("Requested AI employee does not have an installed Runtime.");
}

export class ConfiguredAgentExecutor implements OrchestratedAgentExecutor {
  readonly #inflight = new Map<string,Promise<OrchestratedAgentExecution>>();
  constructor(
    readonly database: ApplicationDatabase,
    readonly environment: Readonly<Record<string, string | undefined>> = process.env,
    readonly executionContext:UsageExecutionContext={category:"business",purpose:"business-runtime"},
  ) {}

  async execute(agentId: string, taskId: string): Promise<OrchestratedAgentExecution> {
    return runProviderOperation(()=>this.#executeAdmitted(agentId,taskId));
  }
  async #executeAdmitted(agentId: string, taskId: string): Promise<OrchestratedAgentExecution> {
    const key=`${agentId}:${taskId}`;
    const existing=this.#inflight.get(key);if(existing)return existing;
    const operation=this.#executeOnce(agentId,taskId).finally(()=>this.#inflight.delete(key));
    this.#inflight.set(key,operation);return operation;
  }

  async #executeOnce(agentId: string, taskId: string): Promise<OrchestratedAgentExecution> {
    const authorization=await this.database.query<{metadata:any;input:any}>("SELECT metadata,input FROM tasks WHERE id=$1",[taskId]);
    if(authorization.rows[0]?.metadata.missingInputResumeAwaitingAuthorization===true)throw new Error("Human input is saved. A separately authorized real resume is required; no provider call was made.");
    const savedAnswers=authorization.rows[0]?.input?.confirmedTaskFacts?.humanProvidedInputs;
    if(agentId==="ads-specialist"&&savedAnswers&&typeof savedAnswers==="object"&&!Array.isArray(savedAnswers)&&Object.keys(savedAnswers).length){
      const evidence=AdsHumanInputResolutionEvidenceV1Schema.safeParse(authorization.rows[0]?.metadata.adsHumanInputResolutionEvidence);
      if(!evidence.success||evidence.data.authorizationStatus!=="AUTHORIZED"||evidence.data.sourceTaskId!==taskId
        ||evidence.data.answersDigestSha256!==adsHumanInputAnswersDigest(savedAnswers))throw new Error("Ads Human input resume is not bound to exact authorized resolution evidence; no provider call was made.");
    }
    const definition = runtimeDefinition(agentId);
    const providerSchema = agentId === "marketing-manager"
      ? marketingCampaignBriefProviderSchema(JSON.parse(await readFile(new URL("../../../agents/marketing-manager/output-schema/source/campaign/CAMPAIGN-BRIEF-SCHEMA.json", import.meta.url), "utf8")) as Record<string, unknown>)
      : agentId === "brand-ambassador"
        ? BRAND_CREATIVE_PACKAGE_PROVIDER_SCHEMA
        : z.toJSONSchema(definition.schema) as Record<string, unknown>;
    const costMode=z.enum(["economy","balanced","professional"]).parse(authorization.rows[0]?.metadata.aiCostMode??"balanced");
    const ordinary=authorization.rows[0]?.metadata.aiTaskComplexity==="ordinary-draft";
    const scoped={...this.environment,AI_COST_POLICY:costMode==="professional"?"quality":"balanced-preview",
      AI_COST_TASK_CLASS:ordinary&&costMode!=="professional"?"ordinary-draft":"complex"};
    const config = loadOpenAIResponsesProviderConfig(
      definition.schemaName,
      providerSchema,
      await new StudentPersonalizationService(this.database).environment(agentId as 'marketing-manager'|'brand-ambassador'|'ads-specialist',scoped),
    );
    const effectiveTimeoutMs=formalWorkflowProviderTimeoutMs(agentId,config.timeoutMs);
    const provider = new OpenAIResponsesProviderAdapter({...config,
      ...(effectiveTimeoutMs===undefined?{}:{timeoutMs:effectiveTimeoutMs}),maxOutputTokens:formalWorkflowProviderMaxOutputTokens(agentId),maxInputTokens:FORMAL_WORKFLOW_MAX_INPUT_TOKENS,
      maxTaskCostUsd:Number(this.environment.AI_TASK_COST_LIMIT_USD||"0.25"),usageExecutionContext:this.executionContext,usageSink:writeProviderUsageOutbox});
    const loader = new AgentPackageLoader(projectRoot, [config.apiKey]);
    const personal=new StudentPersonalizationService(this.database);
    const personalizedProvider:ModelProviderAdapter={providerKey:provider.providerKey,modelKey:provider.modelKey,
      generateStructured:async request=>provider.generateStructured(await employeePresentationRequest(request,agentId,personal)),
      safeFailureEvidence:()=>provider.safeFailureEvidence?.()??null};
    let adapter: AgentAdapter;
    if (agentId === "marketing-manager") {
      adapter = new MarketingManagerRuntimeAdapter(this.database, loader, definition.packagePath, personalizedProvider, [config.apiKey]);
    } else if (agentId === "brand-ambassador") {
      adapter = new BrandAmbassadorRuntimeAdapter(this.database, loader, definition.packagePath, personalizedProvider, [config.apiKey]);
    } else {
      adapter = new AdsSpecialistRuntimeAdapter(this.database, loader, definition.packagePath, personalizedProvider, [config.apiKey]);
    }

    try {
      const execution = await new WorkflowEngineV1(this.database).runAgentTask(taskId, adapter);
      const usage = provider.lastResponseMetrics;
      if (!usage) throw new Error("Provider usage metrics are missing.");
      const estimatedCostUsd = estimateProviderCost(usage);
      await this.#saveUsage(execution.runId, usage, estimatedCostUsd,provider.lastUsageRecord?.callKey,provider.reasoningEffort);
      return { ...execution, providerKey: provider.providerKey, modelKey: provider.modelKey, usage, estimatedCostUsd };
    } catch (error) {
      const transport=error instanceof OpenAIProviderError?error.transportDiagnostics:null;
      enrichFormalWorkflowFailure(error,{
        providerErrorCode:error instanceof OpenAIProviderError?error.code:null,
        httpAttempted:transport?.httpRequestAttempted??provider.lastUsageRecord?.requestDiagnostics?.httpAttempted??null,
        providerHttpStatus:transport?.httpStatus??provider.lastUsageRecord?.requestDiagnostics?.httpStatus??null,
        providerModel:provider.modelKey,
      });
      return preservePrimaryExecutionFailure(error,[
        async()=>{if(provider.lastUsageRecord)await writeProviderUsageOutbox({...provider.lastUsageRecord,outcome:"failure"});},
        async()=>{if(error instanceof MissingBusinessInputError&&error.missingFields.length){const failed=await this.database.query<{id:string}>("SELECT id FROM agent_runs WHERE task_id=$1 ORDER BY attempt DESC LIMIT 1",[taskId]);if(failed.rows[0])await new MissingInputService(this.database,[config.apiKey]).register(taskId,failed.rows[0].id,error.missingFields);}},
        async()=>{const usage=provider.lastResponseMetrics;if(!usage)return;const latest=await this.database.query<{id:string}>("SELECT id FROM agent_runs WHERE task_id=$1 ORDER BY attempt DESC LIMIT 1",[taskId]);if(latest.rows[0])await this.#saveUsage(latest.rows[0].id,usage,estimateProviderCost(usage),provider.lastUsageRecord?.callKey,provider.reasoningEffort);}
      ]);
    }
  }

  async #saveUsage(runId: string, usage: OpenAIResponseMetrics, estimatedCostUsd: number | null,callKey?:string,reasoningEffort?:OpenAIReasoningEffort) {
    await this.database.query(
      `UPDATE agent_runs SET metadata = metadata || $2::jsonb WHERE id = $1`,
      [runId, JSON.stringify({ providerResponse: {
        executionContext:this.executionContext,
        callKey,
        responseId: usage.responseId,
        model: usage.model,
        reasoningEffort: reasoningEffort ?? null,
        serviceTier: usage.serviceTier,
        usage: {
          inputTokens: usage.inputTokens,
          cachedInputTokens: usage.cachedInputTokens,
          cacheWriteTokens: usage.cacheWriteTokens??null,
          outputTokens: usage.outputTokens,
          totalTokens: usage.totalTokens,
        },
        actualCostUsd: null,
        estimatedCostUsd,
        pricingBasis: providerUsagePricingBasis(usage.model, usage.serviceTier)
          ?? "UNAVAILABLE_FOR_CONFIGURED_MODEL",
      } })],
    );
  }
}

/** Accounting/recovery evidence is attempted independently; it cannot replace the first execution error. */
export async function preservePrimaryExecutionFailure(primary:unknown,recorders:readonly (()=>Promise<unknown>)[]):Promise<never>{for(const record of recorders){try{await record();}catch{/* Keep the original typed error and its Provider status. */}}throw primary;}
