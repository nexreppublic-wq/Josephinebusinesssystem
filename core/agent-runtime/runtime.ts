import type { z } from "zod";

import type { LoadedAgentPackageV1 } from "../agent-packages/agent-package.schema.js";
import { AgentInstructionComposer } from "../agent-packages/instruction-composer.js";
import type { AgentRuntimeContextV1 } from "../context-builder/context.schema.js";
import { assertAgentActionAllowed, type AgentAction } from "./role-policy.js";
import { assertNoSecrets } from "./secret-guard.js";
import type { ModelProviderAdapter } from "./providers/model-provider.adapter.js";
import { providerCurrentDecisionContext } from "../missing-input/ads-effective-input.js";
import { boundedDiscussionBrain } from "../collaboration/bounded-discussion-context.js";
import type { PortableCompanyBrainRoleProjection } from "../company-brain/projection/portable-company-brain-role-projection.service.js";
import { attachFormalWorkflowFailure, enrichFormalWorkflowFailure } from "../collaboration/formal-workflow-failure.js";
import {
  AdsHumanInputAuthorityError,
  type AdsBlockedIssueCandidate,
  assertAdsHumanInputAuthorityReady,
  assertProviderDidNotRepeatResolvedAdsInputs,
  composeProviderRequestBoundary,
  reconcileProviderAdsChecklist,
  MissingBusinessInputError,
} from "./provider-request-boundary.js";

export interface RunAgentInput {
  agent: LoadedAgentPackageV1;
  task: { id: string; title: string; taskType: string; action: AgentAction };
  context: AgentRuntimeContextV1;
  /** Runtime-only narrowing for one installed workflow. It may add safety and
   * output-boundary requirements, but cannot grant tools or approvals. */
  instructionAppendix?: string;
}

export interface AgentRuntimeResult {
  output: unknown;
  providerKey: string;
  modelKey: string;
}

/** Full projection stays local for authorization. Only this bounded clone is
 * supplied to the Provider after every binding and policy gate has passed. */
export function providerSafeRuntimeContext(context: AgentRuntimeContextV1) {
  const decisionContext = context.agentId === "ads-specialist"
    ? providerCurrentDecisionContext(context)
    : context;
  if ("testFixtureOnly" in decisionContext.companyBrain) return decisionContext;
  const question = `${decisionContext.task.title}\n${JSON.stringify(decisionContext.task.input)}`.slice(0, 12_000);
  const projection = decisionContext.companyBrain.runtimeBinding.projection as PortableCompanyBrainRoleProjection;
  return {
    ...decisionContext,
    companyBrain: {
      ...decisionContext.companyBrain,
      runtimeBinding: {
        ...decisionContext.companyBrain.runtimeBinding,
        projection: boundedDiscussionBrain(projection, question),
      },
    },
  };
}

const safeAdsFieldKeys = new Set([
  "cta_destination",
  "campaign_schedule",
  "creative_paid_ads_authorization",
  "tracking_configuration",
]);
const safeAdsCandidateReasonCodes = new Set([
  "MISSING_REQUIRED_INPUT",
  "NEW_SEMANTIC_CONFLICT",
]);

function objectValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function safeAdsDomainValidationDiagnostic(candidate: unknown) {
  const root = objectValue(candidate);
  const launchPreparation = objectValue(root?.launchPreparation);
  const checklist = Array.isArray(launchPreparation?.checklist)
    ? launchPreparation.checklist.slice(0, 30)
    : [];
  const checklistFindings = checklist.flatMap((rawItem, checklistIndex) => {
    const item = objectValue(rawItem);
    if (!item) {
      return [{
        checklistIndex,
        normalizedFieldKey: null,
        candidateReasonCode: null,
        invalidMetadataKeys: ["fieldKey", "reasonCode", "evidenceReference"],
      }];
    }
    const fieldKey = typeof item.fieldKey === "string" && safeAdsFieldKeys.has(item.fieldKey)
      ? item.fieldKey : null;
    const candidateReasonCode = typeof item.reasonCode === "string" && safeAdsCandidateReasonCodes.has(item.reasonCode)
      ? item.reasonCode : null;
    const invalidMetadataKeys: string[] = [];
    if (item.status === "READY") {
      if (item.fieldKey !== null) invalidMetadataKeys.push("fieldKey");
      if (item.reasonCode !== null) invalidMetadataKeys.push("reasonCode");
      if (item.evidenceReference !== null) invalidMetadataKeys.push("evidenceReference");
    } else if (item.status === "BLOCKED" && candidateReasonCode === "MISSING_REQUIRED_INPUT") {
      if (!fieldKey) invalidMetadataKeys.push("fieldKey");
      if (item.evidenceReference !== null) invalidMetadataKeys.push("evidenceReference");
    } else if (item.status === "BLOCKED" && candidateReasonCode === "NEW_SEMANTIC_CONFLICT") {
      if (!fieldKey) invalidMetadataKeys.push("fieldKey");
      if (!objectValue(item.evidenceReference)) invalidMetadataKeys.push("evidenceReference");
    } else {
      invalidMetadataKeys.push("fieldKey", "reasonCode", "evidenceReference");
    }
    return invalidMetadataKeys.length ? [{ checklistIndex, normalizedFieldKey: fieldKey,
      candidateReasonCode, invalidMetadataKeys }] : [];
  });
  return {
    validator: "ADS_SETUP_PACKAGE_DOMAIN_SCHEMA",
    reasonCode: checklistFindings.some((finding) => {
      const item = objectValue(checklist[finding.checklistIndex]);
      return item?.status === "READY";
    }) ? "READY_CHECKLIST_METADATA_INVALID" : checklistFindings.length
      ? "ADS_CHECKLIST_VARIANT_INVALID" : "ADS_OUTPUT_SCHEMA_INVALID",
    checklistFindings,
    providerOutputValidated: false,
  } as const;
}

export class AgentRuntimeV1 {
  constructor(
    readonly provider: ModelProviderAdapter,
    readonly outputSchema: z.ZodType,
    readonly sensitiveValues: readonly string[] = [],
  ) {}

  async runAgent(input: RunAgentInput): Promise<AgentRuntimeResult> {
    if (!input.agent.readyForRuntime) {
      throw new Error(`Agent Package is not runtime-ready: ${input.agent.readinessIssues.join("; ")}`);
    }
    if (input.agent.manifest.agentId !== input.context.agentId) {
      throw new Error("Agent Package and runtime context identify different Agents.");
    }
    if ("testFixtureOnly" in input.context.companyBrain) {
      if (this.provider.providerKey !== "controlled-test") {
        throw new Error("Legacy full-Brain context is permitted only for the explicit controlled-test fixture provider.");
      }
    } else if (input.context.companyBrain.runtimeBinding.agentId !== input.context.agentId
      || input.context.companyBrain.runtimeBinding.projectionDigest !== input.context.companyBrain.projectionDigest
      || input.context.companyBrain.runtimeBinding.companyBrain.activeBrainVersionId !== input.context.companyBrain.versionId
      || input.context.companyBrain.runtimeBinding.companyBrain.activeBrainDigest !== input.context.companyBrain.activeDigest) {
      throw new Error("Employee Runtime projection binding does not match the exact pre-execution context.");
    }
    assertAgentActionAllowed(input.context.agentId, input.task.action);
    try {
      assertAdsHumanInputAuthorityReady(input.context);
    } catch (error) {
      if (error instanceof AdsHumanInputAuthorityError && error.code === "ADS_HUMAN_INPUT_UPSTREAM_CONFLICT") {
        throw attachFormalWorkflowFailure(error, {
          stage: "PROVIDER_CONFIGURATION",
          code: error.code,
          httpAttempted: false,
          providerHttpStatus: null,
          providerModel: this.provider.modelKey,
        });
      }
      throw error;
    }
    const preferences = input.context.deployment;
    const instructions = new AgentInstructionComposer().compose(input.agent);
    instructions.content += (preferences ?
      `\n\nDEPLOYMENT TASK PREFERENCES (not an Agent role or approval override):\nUse ${preferences.workingLanguage === "zh" ? "Chinese" : "English"} for human-readable output text. Preserve contract enums, identifiers, original business names, canonical roles and approval/handoff contracts. UI language is unrelated.\nBusiness currency: ${preferences.businessCurrency}. Ads recommendation budget currency: ${preferences.adsCurrency} (${preferences.adsCurrencySource}). Provider billing currency: USD. Do not silently convert existing upstream monetary amounts. No Meta spend or launch is authorized.` : "");
    instructions.content += composeProviderRequestBoundary(input.context);
    if (input.instructionAppendix) {
      instructions.content += `\n\nRUNTIME OUTPUT BOUNDARY (cannot grant tools or approvals):\n${input.instructionAppendix}`;
    }
    const providerContext = providerSafeRuntimeContext(input.context);
    let candidate: unknown;
    try {
      candidate = await this.provider.generateStructured({
        agentPackage: input.agent,
        instructions,
        task: { id: input.task.id, title: input.task.title, taskType: input.task.taskType },
        context: providerContext,
      });
    } catch (error) {
      const providerErrorCode=error&&typeof error==="object"&&"code" in error
        &&typeof (error as {code?:unknown}).code==="string"?(error as {code:string}).code:null;
      throw enrichFormalWorkflowFailure(error,{
        ...this.provider.safeFailureEvidence?.(),providerErrorCode,
      });
    }
    try {
      assertNoSecrets(candidate, "Agent Output", this.sensitiveValues);
    } catch (error) {
      throw enrichFormalWorkflowFailure(attachFormalWorkflowFailure(error, {
        stage: "POST_RESPONSE_VALIDATION",
        code: "OUTPUT_SECRET_GUARD_REJECTED",
      }),this.provider.safeFailureEvidence?.()??{});
    }
    const parsedOutput = this.outputSchema.safeParse(candidate);
    if (!parsedOutput.success) {
      if (input.context.agentId === "ads-specialist") {
        Object.defineProperty(parsedOutput.error, "adsSafeDomainValidation", {
          value: safeAdsDomainValidationDiagnostic(candidate),
          enumerable: false,
          configurable: false,
          writable: false,
        });
      }
      throw enrichFormalWorkflowFailure(attachFormalWorkflowFailure(parsedOutput.error, {
        stage: "OUTPUT_SCHEMA_VALIDATION",
        code: "OUTPUT_SCHEMA_VALIDATION_FAILED",
      }),this.provider.safeFailureEvidence?.()??{});
    }
    const output = parsedOutput.data;
    if (preferences && input.context.agentId === "ads-specialist" && output && typeof output === "object" && "budget" in output) {
      const budget = output.budget as {currency?:unknown};
      if (budget.currency !== preferences.adsCurrency) throw new Error("Ads currency does not match the explicit deployment currency context. Retry with the correct currency; no amount was converted.");
    }
    if (input.context.agentId === "ads-specialist" && output && typeof output === "object" && "launchPreparation" in output) {
      const preparation = output.launchPreparation as { readiness?: unknown;checklist?:Array<AdsBlockedIssueCandidate&{status:"BLOCKED"}|{
        item:string;note:string;status:"READY";fieldKey:null;reasonCode:null;evidenceReference:null}> };
      const originalReadiness=preparation.readiness;
      const originalChecklist=preparation.checklist??[];
      const originalBlockedCount=originalChecklist.filter(item=>item.status==="BLOCKED").length;
      preparation.checklist=reconcileProviderAdsChecklist(input.context,originalChecklist);
      const blocked=preparation.checklist.filter((item):item is AdsBlockedIssueCandidate&{status:"BLOCKED"}=>item.status==="BLOCKED");
      const effective=input.context.task.currentEffectiveAdsTaskInput;
      if(originalReadiness==="BLOCKED_MISSING_INPUT"&&originalBlockedCount===0)throw new AdsHumanInputAuthorityError(
        "UNAUTHORIZED_UNRESOLVED_FIELD",[],effective?.authorityEvidenceId,effective?.authorityDigest,
      );
      const allOriginalBlockedItemsDeterministicallyResolved=originalReadiness==="BLOCKED_MISSING_INPUT"
        &&originalBlockedCount>0&&blocked.length===0;
      preparation.readiness=blocked.length?"BLOCKED_MISSING_INPUT"
        :allOriginalBlockedItemsDeterministicallyResolved?"READY_FOR_HUMAN_REVIEW":originalReadiness;
      // Re-validate the locally reconciled output against the unchanged schema.
      this.outputSchema.parse(output);
      // Deterministic authority checks run for READY and BLOCKED Provider output.
      // A READY response can never hide a concrete upstream contradiction.
      if (preparation.readiness === "BLOCKED_MISSING_INPUT") {
        if(effective&&blocked.length===0)throw new AdsHumanInputAuthorityError(
          "UNAUTHORIZED_UNRESOLVED_FIELD",[],effective.authorityEvidenceId,effective.authorityDigest,
        );
        throw new MissingBusinessInputError(blocked);
      }
    }
    return {
      output,
      providerKey: this.provider.providerKey,
      modelKey: this.provider.modelKey,
    };
  }
}
