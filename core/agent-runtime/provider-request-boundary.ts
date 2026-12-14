import type { AgentRuntimeContextV1 } from "../context-builder/context.schema.js";
import { reportedMissingFields } from "../missing-input/missing-input.service.js";
import {
  definitiveAdsHumanResolutionConflicts,
  isDefinitiveAdsHumanFieldConflict,
  type AdsHumanInputField,
} from "../missing-input/ads-human-input-authority.js";

// Display annotation only: never resolves currency or converts monetary amounts.
const currencySymbols: Readonly<Record<string, string>> = { MYR: "RM", USD: "US$" };

export function composeProviderRequestBoundary(context: AgentRuntimeContextV1): string {
  const preferences = context.deployment;
  const lines = [
    "PROVIDER REQUEST BOUNDARY (existing contracts remain authoritative):",
    "Use confirmed Company Brain, Campaign, Task facts and approved upstream Outputs only. Do not invent missing business inputs, consent, approvals, destinations or production assets. Proposed recommendations are not confirmed facts.",
  ];
  if (preferences) {
    lines.push(
      `working_language = ${preferences.workingLanguage}; human-facing business content must use ${preferences.workingLanguage === "zh" ? "Chinese" : "English"}. Preserve structured enum values, internal codes, identifiers and original business names; do not translate the contract.`,
      `Business Currency = ${preferences.businessCurrency}; Human Display Symbol = ${currencySymbols[preferences.businessCurrency] ?? preferences.businessCurrency}; Provider Billing Currency = ${preferences.providerBillingCurrency}.`,
      `Ads Budget Currency = ${preferences.adsCurrency}, from ${preferences.adsCurrencySource === "META_ACCOUNT" ? "explicit ad account currency context" : "Business Currency configuration"}; its human display symbol is ${currencySymbols[preferences.adsCurrency] ?? preferences.adsCurrency}. Return the ISO code ${preferences.adsCurrency} in budget.currency, never a display symbol. OpenAI provider billing USD is unrelated to business/ad budgets. Do not convert upstream amounts.`,
    );
  }
  if (context.agentId === "ads-specialist") {
    const effective=context.task?.currentEffectiveAdsTaskInput;
    lines.push(
      "ADS CROSS-FIELD REQUIREMENTS (also enforced by the unchanged local validator):",
      "budget.recommendedDailyMaximum >= budget.recommendedDailyMinimum.",
      "If ANY launchPreparation.checklist item has status BLOCKED, launchPreparation.readiness MUST be BLOCKED_MISSING_INPUT, never READY_FOR_HUMAN_REVIEW. READY_FOR_HUMAN_REVIEW requires NO BLOCKED checklist items. Do not mark an unresolved item READY merely to make the response pass.",
      "For every READY checklist item, fieldKey MUST be null, reasonCode MUST be null, and evidenceReference MUST be null.",
      "For a missing necessary input, use a BLOCKED checklist item with a normalized fieldKey, reasonCode=MISSING_REQUIRED_INPUT, and evidenceReference=null. The fieldKey MUST be present in context.task.currentEffectiveAdsTaskInput.allowedUnresolvedFields when that contract exists. Free-text item/note never creates missing-input authority. Do not guess the missing value. The runtime will stop without saving an Agent Output or creating an Ads Approval.",
      "For a genuinely new semantic conflict, use a BLOCKED checklist item with a normalized fieldKey, reasonCode=NEW_SEMANTIC_CONFLICT, and evidenceReference citing its approved source output/path. Superseded historical evidence is not a new conflict. The Runtime validates every issue candidate and owns final deterministic readiness.",
      "Keep the structured response concise without changing its contract: use the minimum complete wording for every required field, do not repeat approved upstream narrative, do not add optional commentary, and never omit required schema fields.",
      "No Meta read/write, campaign creation, launch or budget spend is authorized. Human Ads Launch Approval remains REQUIRED and stopBeforeExecution remains true.",
    );
    if(effective){
      lines.push(
        "CURRENT EFFECTIVE ADS TASK INPUT (deterministic request-scoped authority; not Company Brain knowledge):",
        `Read the single current representation at context.task.currentEffectiveAdsTaskInput. source_task_id=${effective.sourceTaskId}; authority_digest=${effective.authorityDigest}; allowed_unresolved_fields=${JSON.stringify(effective.allowedUnresolvedFields)}.`,
        "Every RESOLVED_BY_HUMAN field is complete for its exact applicableScope and is the current Owner authority. It overrides upstream blank, Draft, pending, unverified, not-confirmed or not-provided narrative for that exact field. A SUPERSEDED_BY_AUTHORIZED_HUMAN_RESOLUTION marker is provenance only and MUST NOT create MISSING_REQUIRED_INPUT or NEW_SEMANTIC_CONFLICT. Limitations remain binding. Only a concrete different destination or, for creative authorization, a structured asset identifier outside the Owner assetReferences or a structured DENIED/REJECTED/NOT_AUTHORIZED/RIGHTS_EXPIRED status on an Owner-listed asset is a new conflict. Upstream rights prose is reference only.",
        "This narrow authority does not override a confirmed contradictory business fact, Company Brain policy, restricted knowledge, unrelated Marketing or Brand decisions, Human Approval gates, external connection truth, production rights, Meta launch, publication, or spend authorization.",
        "If a new confirmed contradiction remains outside applicableScope, report a structured NEW_SEMANTIC_CONFLICT candidate; do not describe the authorized value as missing.",
      );
    }
  }
  return `\n\n${lines.join("\n")}`;
}

export class AdsHumanInputAuthorityError extends Error {
  readonly recoverable = true;
  readonly validator="ADS_EFFECTIVE_INPUT_CONTRACT";
  constructor(
    readonly code:"ADS_HUMAN_INPUT_UPSTREAM_CONFLICT"|"HUMAN_INPUT_CONFLICT"|"HUMAN_INPUT_OUT_OF_SCOPE"|"HUMAN_INPUT_UNRESOLVED"|"RESOLVED_FIELD_REPORTED_MISSING"|"UNAUTHORIZED_UNRESOLVED_FIELD"|"INVALID_CONFLICT_EVIDENCE"|"NEW_SEMANTIC_CONFLICT_REQUIRES_HUMAN",
    readonly fields:readonly string[],
    readonly authorityEvidenceId:string|null=null,
    readonly authorityDigest:string|null=null,
  ){
    super(code === "RESOLVED_FIELD_REPORTED_MISSING"
      ? "The Provider reported an authorized resolved Ads input as missing; no repeated missing-input request was created."
      : "Ads Human input authority requires Human review; no Provider output or repeated missing-input request was created.");
    this.name="AdsHumanInputAuthorityError";
  }
}

export function assertAdsHumanInputAuthorityReady(context:AgentRuntimeContextV1):void {
  const authority=context.agentId==="ads-specialist"?context.task?.authorizedHumanResolutions:undefined;
  if(!authority)return;
  const effective=context.task.currentEffectiveAdsTaskInput;
  const diagnostics=[effective?.authorityEvidenceId??null,effective?.authorityDigest??null] as const;
  if(authority.outOfScopeFields.length)throw new AdsHumanInputAuthorityError("HUMAN_INPUT_OUT_OF_SCOPE",authority.outOfScopeFields,...diagnostics);
  if(authority.conflictFields.length)throw new AdsHumanInputAuthorityError("ADS_HUMAN_INPUT_UPSTREAM_CONFLICT",authority.conflictFields,...diagnostics);
  if(authority.unresolvedRequestedFields.length)throw new AdsHumanInputAuthorityError("HUMAN_INPUT_UNRESOLVED",authority.unresolvedRequestedFields,...diagnostics);
}

export interface AdsBlockedIssueCandidate {
  item:string;
  note:string;
  fieldKey:AdsHumanInputField;
  reasonCode:"MISSING_REQUIRED_INPUT"|"NEW_SEMANTIC_CONFLICT";
  evidenceReference:{sourceOutputId:string;sourcePath:string}|null;
}

export type AdsChecklistIssueCandidate = AdsBlockedIssueCandidate & { status:"BLOCKED" } | {
  item:string;
  note:string;
  status:"READY";
  fieldKey:null;
  reasonCode:null;
  evidenceReference:null;
};

/**
 * The Provider may repeat a field as missing even though the exact Task-level
 * Owner authority already resolved it. Reconcile only that narrow case. The
 * deterministic upstream comparison still runs first and any concrete
 * contradiction remains fail-closed.
 */
export function reconcileProviderAdsChecklist(
  context:AgentRuntimeContextV1,
  checklist:ReadonlyArray<AdsChecklistIssueCandidate>,
):AdsChecklistIssueCandidate[] {
  const authority=context.agentId==="ads-specialist"?context.task?.authorizedHumanResolutions:undefined;
  const effective=context.task?.currentEffectiveAdsTaskInput;
  assertAdsHumanInputAuthorityReady(context);
  if(!authority||!effective){
    assertProviderDidNotRepeatResolvedAdsInputs(context,checklist.filter((item):item is AdsBlockedIssueCandidate&{status:"BLOCKED"}=>item.status==="BLOCKED"));
    return [...checklist];
  }
  const resolved=new Set(authority.entries.filter(entry=>entry.state==="RESOLVED_BY_HUMAN").map(entry=>entry.field));
  const resolvedValues=new Map(authority.entries.filter(entry=>entry.state==="RESOLVED_BY_HUMAN")
    .map(entry=>[entry.field,entry.value] as const));
  const approvedById=new Map((context.approvedUpstreamOutputs??[]).map(output=>[output.id,output] as const));
  const valueAt=(item:AdsBlockedIssueCandidate)=>item.evidenceReference?.sourcePath.split(".").reduce<unknown>((value,key)=>
    value&&typeof value==="object"&&!Array.isArray(value)?(value as Record<string,unknown>)[key]:undefined,
    item.evidenceReference?approvedById.get(item.evidenceReference.sourceOutputId)?.payload:undefined);
  const validReference=(item:AdsBlockedIssueCandidate)=>Boolean(item.evidenceReference
    &&approvedById.has(item.evidenceReference.sourceOutputId)
    &&valueAt(item)!==undefined);
  const superseded=new Set<number>();
  checklist.forEach((item,index)=>{
    if(item.status!=="BLOCKED"||!resolved.has(item.fieldKey))return;
    if(item.reasonCode==="MISSING_REQUIRED_INPUT")superseded.add(index);
    if(item.reasonCode==="NEW_SEMANTIC_CONFLICT"&&validReference(item)
      &&!isDefinitiveAdsHumanFieldConflict(item.fieldKey,resolvedValues.get(item.fieldKey),valueAt(item)))superseded.add(index);
  });
  const remaining=checklist.flatMap((item,index)=>item.status==="BLOCKED"&&!superseded.has(index)?[item]:[]);
  assertProviderDidNotRepeatResolvedAdsInputs(context,remaining);
  return checklist.map((item,index)=>superseded.has(index)?{
    item:"Owner-authorized Ads input applied",
    note:`SUPERSEDED_BY_AUTHORIZED_HUMAN_RESOLUTION:${item.status==="BLOCKED"?item.fieldKey:"unknown"}`,
    status:"READY" as const,fieldKey:null,reasonCode:null,evidenceReference:null,
  }:item);
}

export function assertProviderDidNotRepeatResolvedAdsInputs(
  context:AgentRuntimeContextV1,
  blockedChecklist:ReadonlyArray<AdsBlockedIssueCandidate>,
):void {
  const authority=context.agentId==="ads-specialist"?context.task?.authorizedHumanResolutions:undefined;
  const effective=context.task?.currentEffectiveAdsTaskInput;
  const conflictCandidates=blockedChecklist.filter(item=>item.reasonCode==="NEW_SEMANTIC_CONFLICT");
  const pathExists=(payload:unknown,path:string)=>path.split(".").every((key,index,parts)=>{
    if(index===0)return Boolean(payload&&typeof payload==="object"&&!Array.isArray(payload)&&key in payload);
    const parent=parts.slice(0,index).reduce<unknown>((value,part)=>value&&typeof value==="object"&&!Array.isArray(value)
      ?(value as Record<string,unknown>)[part]:undefined,payload);
    return Boolean(parent&&typeof parent==="object"&&!Array.isArray(parent)&&key in parent);
  });
  const invalidConflictEvidence=conflictCandidates.filter(item=>!item.evidenceReference||!context.approvedUpstreamOutputs.some(output=>
    output.id===item.evidenceReference!.sourceOutputId&&pathExists(output.payload,item.evidenceReference!.sourcePath)));
  if(invalidConflictEvidence.length)throw new AdsHumanInputAuthorityError("INVALID_CONFLICT_EVIDENCE",
    [...new Set(invalidConflictEvidence.map(item=>item.fieldKey))],effective?.authorityEvidenceId??null,effective?.authorityDigest??null);
  if(!authority||!effective){
    if(conflictCandidates.length)throw new AdsHumanInputAuthorityError("NEW_SEMANTIC_CONFLICT_REQUIRES_HUMAN",
      [...new Set(conflictCandidates.map(item=>item.fieldKey))]);
    return;
  }
  const deterministicConflicts=definitiveAdsHumanResolutionConflicts({
    authorizedHumanResolutions:authority,
    approvedUpstreamOutputs:context.approvedUpstreamOutputs??[],
  });
  if(deterministicConflicts.length)throw new AdsHumanInputAuthorityError(
    "ADS_HUMAN_INPUT_UPSTREAM_CONFLICT",deterministicConflicts,effective.authorityEvidenceId,effective.authorityDigest,
  );
  const resolved=new Set(authority.entries.filter(entry=>entry.state==="RESOLVED_BY_HUMAN").map(entry=>entry.field));
  const resolvedValues=new Map(authority.entries.filter(entry=>entry.state==="RESOLVED_BY_HUMAN")
    .map(entry=>[entry.field,entry.value] as const));
  const diagnostics=[effective.authorityEvidenceId,effective.authorityDigest] as const;
  const repeated=blockedChecklist.filter(item=>item.reasonCode==="MISSING_REQUIRED_INPUT"&&resolved.has(item.fieldKey)).map(item=>item.fieldKey);
  if(repeated.length)throw new AdsHumanInputAuthorityError("RESOLVED_FIELD_REPORTED_MISSING",[...new Set(repeated)],...diagnostics);
  const citedEvidenceValue=(item:AdsBlockedIssueCandidate)=>{
    if(!item.evidenceReference)return undefined;
    const output=context.approvedUpstreamOutputs.find(candidate=>candidate.id===item.evidenceReference!.sourceOutputId);
    return item.evidenceReference.sourcePath.split(".").reduce<unknown>((current,key)=>
      current&&typeof current==="object"&&!Array.isArray(current)?(current as Record<string,unknown>)[key]:undefined,output?.payload);
  };
  const historical=new Set(effective.historicalEvidenceReferences.filter(item=>item.superseded)
    .map(item=>`${item.field}:${item.sourceOutputId}:${item.sourcePath}`));
  const restoredHistorical=blockedChecklist.filter(item=>item.reasonCode==="NEW_SEMANTIC_CONFLICT"&&item.evidenceReference
    &&historical.has(`${item.fieldKey}:${item.evidenceReference.sourceOutputId}:${item.evidenceReference.sourcePath}`)
    &&!isDefinitiveAdsHumanFieldConflict(item.fieldKey,resolvedValues.get(item.fieldKey),citedEvidenceValue(item))).map(item=>item.fieldKey);
  if(restoredHistorical.length)throw new AdsHumanInputAuthorityError("RESOLVED_FIELD_REPORTED_MISSING",[...new Set(restoredHistorical)],...diagnostics);
  const stalePendingConflicts=conflictCandidates.filter(item=>item.evidenceReference&&resolved.has(item.fieldKey))
    .filter(item=>!isDefinitiveAdsHumanFieldConflict(item.fieldKey,resolvedValues.get(item.fieldKey),citedEvidenceValue(item)))
    .map(item=>item.fieldKey);
  if(stalePendingConflicts.length)throw new AdsHumanInputAuthorityError("RESOLVED_FIELD_REPORTED_MISSING",
    [...new Set(stalePendingConflicts)],...diagnostics);
  const allowed=new Set(effective.allowedUnresolvedFields);
  const unauthorized=blockedChecklist.filter(item=>item.reasonCode==="MISSING_REQUIRED_INPUT"&&!allowed.has(item.fieldKey)).map(item=>item.fieldKey);
  if(unauthorized.length)throw new AdsHumanInputAuthorityError("UNAUTHORIZED_UNRESOLVED_FIELD",[...new Set(unauthorized)],...diagnostics);
  const newConflicts=conflictCandidates.map(item=>item.fieldKey);
  if(newConflicts.length)throw new AdsHumanInputAuthorityError("NEW_SEMANTIC_CONFLICT_REQUIRES_HUMAN",[...new Set(newConflicts)],...diagnostics);
}

export class MissingBusinessInputError extends Error {
  readonly code = "BLOCKED_MISSING_INPUT";
  readonly recoverable = true;
  constructor(readonly blockedChecklist:ReadonlyArray<{item:string;note:string;fieldKey?:AdsHumanInputField|null}>=[]) {
    // Never embed model text, checklist notes, context or credentials in persisted errors.
    super("BLOCKED_MISSING_INPUT: Ads preparation requires confirmed business input. No Agent Output or Ads Approval was created; Human may provide inputs and resume the blocked Task.");
    this.name = "MissingBusinessInputError";
  }
  get missingFields(){
    const structured=this.blockedChecklist.flatMap(item=>item.fieldKey?[item.fieldKey]:[]);
    return structured.length?[...new Set(structured)]:reportedMissingFields(this.blockedChecklist);
  }
}
