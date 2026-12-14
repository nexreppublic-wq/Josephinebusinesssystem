import { createHash, randomUUID } from "node:crypto";

import type { ApplicationDatabase, SqlExecutor } from "../../database/database.js";
import { resolveAuthoritativeActiveCompanyBrain } from "../../core/company-brain/active-company-brain-resolver.js";
import {
  ConfiguredIndividualAgentDiscussionService,
  individualDiscussionFailureDiagnostics,
  type IndividualAgentDiscussionContribution,
} from "../../core/collaboration/individual-agent-discussion.service.js";
import type { ProviderFetch } from "../../core/agent-runtime/providers/openai-responses-provider.adapter.js";
import { estimateProviderUsageCost } from "../../core/usage/provider-cost.js";
import { discussionBrainDemand } from "../../core/company-brain/discussion-brain-demand.js";
import { PortableCompanyBrainRoleProjectionService } from "../../core/company-brain/projection/portable-company-brain-role-projection.service.js";
import {
  GroundingEvidenceSchema,
  type GroundingEvidence,
  type SalesProductionChannelPort,
} from "./production-channel-port.js";
import type { OwnerAiDailyBudgetLedger } from "../whatsapp-cloud/owner-ai-daily-budget.js";
import { SqlActivityEventService } from "../../core/orchestrator/services/sql-activity-event.service.js";
import { canonicalizeJson } from "../../schemas/company-brain/portable/v1/canonical-json.js";
import type { PortableJsonValue } from "../../schemas/company-brain/portable/v1/portable-company-brain-package.schema.js";
import { matchedPlaybookHandoff, salesPlaybookFromDefinition, type SalesPlaybookFields } from "./sales-playbook.js";
import { ActivityEventV1Schema } from "../../schemas/activity/v1/activity-event.schema.js";
import { whatsAppPlainText } from "./whatsapp-plain-text.js";

export const OwnerSalesFailureStages = ["ACTIVE_BRAIN","CHANNEL_SCOPE","SALES_WORKFLOW","PROVIDER_CONFIGURATION","PROVIDER_PRE_HTTP",
  "PROVIDER_HTTP","PROVIDER_RESPONSE","POST_RESPONSE_VALIDATION","USAGE_EVIDENCE","BUDGET_SETTLEMENT","UNKNOWN"] as const;
export type OwnerSalesFailureStage = typeof OwnerSalesFailureStages[number];
export const OwnerSalesFailureCodes = [
  "OWNER_SALES_ACTIVE_BRAIN_FAILED","OWNER_SALES_CHANNEL_SCOPE_FAILED","OWNER_SALES_PROVIDER_CONFIGURATION_FAILED",
  "OWNER_SALES_PROVIDER_PRE_HTTP_FAILED","OWNER_SALES_PROVIDER_HTTP_FAILED","OWNER_SALES_PROVIDER_RESPONSE_FAILED",
  "OWNER_SALES_POST_RESPONSE_VALIDATION_FAILED","OWNER_SALES_USAGE_EVIDENCE_FAILED",
  "OWNER_SALES_BUDGET_RESERVATION_FAILED","OWNER_SALES_BUDGET_SETTLEMENT_FAILED",
  "OWNER_SALES_BUDGET_USAGE_UNKNOWN","OWNER_SALES_RUNTIME_FAILED",
  "OWNER_SALES_WORKFLOW_INVALID","OWNER_SALES_WORKFLOW_STALE",
] as const;
export type OwnerSalesFailureCode = typeof OwnerSalesFailureCodes[number];

export const OwnerSalesHandoffReasons = [
  "BRAIN_INFO_MISSING", "HUMAN_REQUESTED", "CUSTOMER_REQUESTS_HUMAN", "POLICY", "SALES_PLAYBOOK_INVALID",
] as const;
export type OwnerSalesHandoffReason = typeof OwnerSalesHandoffReasons[number];

const customerRequestsHuman=(message:string)=>/(?:人工|真人|客服|负责人|转.{0,3}(?:人工|真人)|human\s+(?:agent|support)|speak\s+to\s+(?:a\s+)?(?:person|human|agent)|representative)/i.test(message);
const policyRequiresHuman=(message:string)=>discussionBrainDemand(message).requiresHumanApproval
  ||/(?:议价|讲价|还价|退款|退费|投诉|赔偿|折扣|优惠|保证|承诺|取消订单)|(?:negotiate|refund|complaint|chargeback|discount|guarantee|promise|cancel\s+(?:the\s+)?order)/i.test(message);

export function ownerSalesHandoffReason(message:string):OwnerSalesHandoffReason {
  if(customerRequestsHuman(message)) {
    return "CUSTOMER_REQUESTS_HUMAN";
  }
  if(policyRequiresHuman(message)) return "POLICY";
  return "BRAIN_INFO_MISSING";
}

// Live-status gate (reviewer 2, a8ce9a4 HIGH): enforced in code after the model output, not only in the prompt.
// An ACTIVE Brain is a reviewed snapshot. The v1 schema has no field that states a live status (the AVAILABILITY
// sales fact is ASK_HUMAN with reviewedAt=null), so no supplied fact can say what is still available or left now.
// Add a source ref here only when a field that states a current live status exists and is approved.
export const OWNER_SALES_LIVE_STATUS_FACT_SOURCE_REFS:ReadonlySet<string>=new Set<string>();
/** True when the customer asks for a live status that no cited live-status fact answers: the turn must hand off. */
export function ownerSalesLiveStatusUnanswered(liveAvailabilityQuestion:boolean,groundingSourceRefs:readonly string[]):boolean {
  return liveAvailabilityQuestion&&!groundingSourceRefs.some(ref=>OWNER_SALES_LIVE_STATUS_FACT_SOURCE_REFS.has(ref));
}

export const OwnerSalesCurrentTurnClassifications=["HUMAN_REQUESTED","POLICY","ANSWERABILITY_REVIEW"] as const;
export type OwnerSalesCurrentTurnClassification=typeof OwnerSalesCurrentTurnClassifications[number];
export function ownerSalesCurrentTurnClassification(message:string):OwnerSalesCurrentTurnClassification {
  if(customerRequestsHuman(message))return "HUMAN_REQUESTED";
  if(policyRequiresHuman(message))return "POLICY";
  return "ANSWERABILITY_REVIEW";
}

type VerifiedPriceFact={priceText:string;currencyText:string;exactMoneyPairs:string[];
  allowedCurrencyTokens:string[];sourceRefs:["pricing.currency","pricing.price"]};
const emptyEvidence=(directPriceQuestion=false):GroundingEvidence=>GroundingEvidenceSchema.parse({sourceRefs:[],verification:{},
  priceGate:{directPriceQuestion,requiredSourceRefsPresent:false,verificationConfirmed:false,
    exactAmountAndCurrencyMatch:false,decision:directPriceQuestion?"REQUIRES_REVIEW":"NOT_APPLICABLE"}});

function escaped(value:string){return value.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");}
function exactPriceText(reply:string,fact:VerifiedPriceFact):boolean {
  const monetaryTokens=reply.match(/(?:\b[A-Z]{3}|\bRM|[$€£])\s*\d(?:[\d,.]*\d)?|\d(?:[\d,.]*\d)?\s*(?:[A-Z]{3}\b|RM\b)/gu)??[];
  if(monetaryTokens.length===0)return false;
  return monetaryTokens.every(token=>fact.exactMoneyPairs.includes(token)
    &&fact.allowedCurrencyTokens.some(currency=>new RegExp(`(?<![A-Za-z])${escaped(currency)}(?![A-Za-z])`,`u`).test(token)));
}

function groundingEvidence(contribution:IndividualAgentDiscussionContribution,directPriceQuestion:boolean,
  priceFact:VerifiedPriceFact|null):GroundingEvidence {
  const sourceRefs=[...new Set(contribution.groundingSourceRefs)].sort();
  const verification=Object.fromEntries(sourceRefs.flatMap(ref=>contribution.groundingVerification?.[ref]==="HUMAN_ANSWER"
    ?[[ref,"HUMAN_ANSWER" as const]]:[]));
  if(!directPriceQuestion)return GroundingEvidenceSchema.parse({sourceRefs,verification,priceGate:{directPriceQuestion:false,
    requiredSourceRefsPresent:false,verificationConfirmed:false,exactAmountAndCurrencyMatch:false,decision:"NOT_APPLICABLE"}});
  const requiredSourceRefsPresent=Boolean(priceFact)&&priceFact!.sourceRefs.every(ref=>sourceRefs.includes(ref));
  const verificationConfirmed=Boolean(priceFact)&&priceFact!.sourceRefs.every(ref=>verification[ref]==="HUMAN_ANSWER");
  const exactAmountAndCurrencyMatch=Boolean(priceFact)&&exactPriceText(contribution.reply,priceFact!);
  return GroundingEvidenceSchema.parse({sourceRefs,verification,priceGate:{directPriceQuestion:true,requiredSourceRefsPresent,
    verificationConfirmed,exactAmountAndCurrencyMatch,decision:requiredSourceRefsPresent&&verificationConfirmed
      &&exactAmountAndCurrencyMatch?"VERIFIED_EXACT":"REQUIRES_REVIEW"}});
}

export class OwnerActiveBrainSalesError extends Error {
  constructor(readonly stage:OwnerSalesFailureStage,readonly code:OwnerSalesFailureCode,
    readonly httpAttempted:boolean|null,readonly providerHttpStatus:number|null,readonly providerModel:string|null) {
    super(code); this.name="OwnerActiveBrainSalesError";
  }
}

export function ownerActiveBrainSalesFailureEvidence(error:unknown) {
  if (error instanceof OwnerActiveBrainSalesError) return { stage:error.stage,code:error.code,httpAttempted:error.httpAttempted,
    providerHttpStatus:error.providerHttpStatus,providerModel:error.providerModel } as const;
  return null;
}

export const OWNER_WHATSAPP_HISTORY_MESSAGES=8;
export type OwnerWhatsAppHistoryRow={senderType:"CUSTOMER"|"AGENT"|"HUMAN_OPERATOR";senderId:string;content:string};
const historySender={CUSTOMER:{senderType:"CUSTOMER",senderId:"whatsapp-customer"},
  AI:{senderType:"AGENT",senderId:"sales-consultant"},HUMAN:{senderType:"HUMAN_OPERATOR",senderId:"owner-operator"}} as const;

/** Recent text messages of the same WhatsApp conversation, oldest first.
 * Only messages stored after the ownership change that produced the current
 * revision (the latest takeover/resume) are eligible, so P18 isolation holds.
 * The current message and anything stored after it are excluded. Any missing
 * anchor (current message, audit row) yields no history (fail closed). */
export async function ownerWhatsAppRecentHistory(sql:SqlExecutor,input:{conversationId:string;
  externalMessageId:string;ownershipRevision:number}):Promise<OwnerWhatsAppHistoryRow[]>{
  const rows=(await sql.query<{actor:"CUSTOMER"|"AI"|"HUMAN";text:string}>(
    `WITH cur AS (SELECT id,created_at FROM whatsapp_channel_messages WHERE conversation_id=$1 AND external_message_id=$2),
     boundary AS (SELECT occurred_at FROM whatsapp_ownership_audit_events WHERE conversation_id=$1 AND to_revision=$3)
     SELECT m.actor,m.text_content AS text FROM whatsapp_channel_messages m CROSS JOIN cur
     WHERE m.conversation_id=$1 AND m.id<>cur.id AND m.created_at<=cur.created_at
       AND m.message_type='text' AND m.text_content IS NOT NULL AND btrim(m.text_content)<>''
       AND m.actor IN ('CUSTOMER','AI','HUMAN')
       AND ($3::int=0 OR EXISTS (SELECT 1 FROM boundary))
       AND NOT EXISTS (SELECT 1 FROM boundary b WHERE m.created_at<=b.occurred_at)
     ORDER BY m.created_at DESC,m.id DESC LIMIT $4`,
    [input.conversationId,input.externalMessageId,input.ownershipRevision,OWNER_WHATSAPP_HISTORY_MESSAGES])).rows.reverse();
  return rows.map(row=>({...historySender[row.actor],content:row.text}));
}

export type OwnerWhatsAppPlaybook={workflowId:string;version:number;configurationDigest:string;playbook:SalesPlaybookFields};
export type OwnerWhatsAppPlaybookFallback={reason:"COMPANY_BRAIN_CHANGED";workflowId:string;version:number};
export type OwnerWhatsAppPlaybookResolution={active:OwnerWhatsAppPlaybook|null;fallback:OwnerWhatsAppPlaybookFallback|null};

/** The Owner-approved ACTIVE sales playbook (sales_workflow_versions 1.1.0) of this company. `active` is null when the
 * ACTIVE workflow is absent or a 1.0.0 definition (the Owner WhatsApp path keeps ignoring 1.0.0, unchanged).
 * A playbook bound to an older Brain version is not used: the AI falls back to the Company Brain default flow and
 * `fallback` says so (as the 1.0.0 workflow does with COMPANY_BRAIN_CHANGED); the Owner reconfirms it on the page.
 * A malformed row or a digest that does not match the approved definition still throws OWNER_SALES_WORKFLOW_INVALID;
 * the caller hands the customer to a Human before any Provider call. */
export async function ownerActiveSalesPlaybook(sql:SqlExecutor,companyId:string,activeBrainVersionId:string):Promise<OwnerWhatsAppPlaybookResolution>{
  const rows=(await sql.query<{workflowId:string;version:number;definition:unknown;digest:string;brainVersionId:string}>(
    `SELECT workflow_id::text AS "workflowId",version,definition,configuration_digest AS digest,
      source_company_brain_version_id::text AS "brainVersionId" FROM sales_workflow_versions WHERE company_id=$1 AND status='ACTIVE'`,
    [companyId])).rows;
  if(rows.length===0)return {active:null,fallback:null};
  const invalid=()=>new OwnerActiveBrainSalesError("SALES_WORKFLOW","OWNER_SALES_WORKFLOW_INVALID",false,null,null);
  if(rows.length!==1)throw invalid();
  const row=rows[0]!;
  let playbook:SalesPlaybookFields|null;
  try{playbook=salesPlaybookFromDefinition(row.definition);}catch{throw invalid();}
  if(!playbook)return {active:null,fallback:null};
  const digest=createHash("sha256").update(canonicalizeJson(row.definition as PortableJsonValue),"utf8").digest("hex");
  if(digest!==row.digest)throw invalid();
  if(row.brainVersionId!==activeBrainVersionId)
    return {active:null,fallback:{reason:"COMPANY_BRAIN_CHANGED",workflowId:row.workflowId,version:row.version}};
  return {active:{workflowId:row.workflowId,version:row.version,configurationDigest:row.digest,playbook},fallback:null};
}

export const OWNER_SALES_PLAYBOOK_PROGRESS_EVENT="OWNER_SALES_PLAYBOOK_PROGRESS";

/** Playbook progress of this conversation (v2.3.3, Owner 2026-11-10), read live from the AI's own progress reports
 * (activity_events; no new table). Only reports for this exact ACTIVE playbook version, made after it was activated
 * and after the latest takeover/resume, count; replies from before the playbook was enabled never do.
 * followUpsUsed: replies the AI reported as steering the customer back toward the stage goal.
 * currentStageId: the stage of the latest reported reply (null: start at the first stage).
 * It only governs how the AI responds when the customer writes again; nothing is ever sent proactively. */
export async function ownerWhatsAppPlaybookProgress(sql:SqlExecutor,input:{conversationId:string;
  externalMessageId:string;ownershipRevision:number;workflowId:string;version:number}):Promise<{followUpsUsed:number;currentStageId:string|null}>{
  const rows=(await sql.query<{stageId:string|null;pulled:boolean}>(
    `WITH boundary AS (SELECT occurred_at FROM whatsapp_ownership_audit_events WHERE conversation_id=$1 AND to_revision=$3),
     activated AS (SELECT workflow_id,version,activated_at FROM sales_workflow_versions
       WHERE workflow_id=$4 AND version=$5 AND status='ACTIVE' AND activated_at IS NOT NULL),
     reports AS (SELECT DISTINCT ON (e.payload->>'externalMessageId') e.id,e.occurred_at,
         e.payload->>'stageId' AS "stageId",(e.payload->>'pulledBackToGoal')='true' AS pulled
       FROM activity_events e CROSS JOIN activated a
       WHERE e.aggregate_type='conversation' AND e.aggregate_id=$1 AND e.event_type=$6
         AND e.payload->>'workflowId'=a.workflow_id::text AND e.payload->>'workflowVersion'=a.version::text
         AND e.payload->>'externalMessageId'<>$2 AND e.occurred_at>=a.activated_at
         AND ($3::int=0 OR EXISTS (SELECT 1 FROM boundary))
         AND NOT EXISTS (SELECT 1 FROM boundary b WHERE e.occurred_at<=b.occurred_at)
       ORDER BY e.payload->>'externalMessageId',e.occurred_at DESC,e.id DESC)
     SELECT "stageId",pulled FROM reports ORDER BY occurred_at DESC,id DESC`,
    [input.conversationId,input.externalMessageId,input.ownershipRevision,input.workflowId,input.version,
      OWNER_SALES_PLAYBOOK_PROGRESS_EVENT])).rows;
  return {followUpsUsed:rows.filter(row=>row.pulled).length,currentStageId:rows[0]?.stageId??null};
}

type OwnerWhatsAppPlaybookTurn={active:OwnerWhatsAppPlaybook;followUpsUsed:number;currentStageId:string|null};

/** The reply as it will be stored and sent: WhatsApp text formatting, digits and amounts unchanged. */
function whatsAppReply(contribution:IndividualAgentDiscussionContribution):IndividualAgentDiscussionContribution{
  return {...contribution,reply:whatsAppPlainText(contribution.reply)};
}

function stableUuid(value:string):string {
  const hex=createHash("sha256").update(value).digest("hex").slice(0,32).split("");
  hex[12]="4"; hex[16]=((parseInt(hex[16]!,16)&3)|8).toString(16);
  return `${hex.slice(0,8).join("")}-${hex.slice(8,12).join("")}-${hex.slice(12,16).join("")}-${hex.slice(16,20).join("")}-${hex.slice(20).join("")}`;
}

function mappedFailure(error:unknown):OwnerActiveBrainSalesError {
  if (error instanceof OwnerActiveBrainSalesError) return error;
  const diagnostic=individualDiscussionFailureDiagnostics(error);
  const stage:OwnerSalesFailureStage=diagnostic.stage==="BRAIN_RESOLUTION"?"ACTIVE_BRAIN"
    :diagnostic.stage==="PROVIDER_CONFIGURATION"?"PROVIDER_CONFIGURATION"
    :["AGENT_PACKAGE_LOAD","CONTEXT_ASSEMBLY","REQUEST_VALIDATION","REQUEST_PREPARATION"].includes(diagnostic.stage)?"PROVIDER_PRE_HTTP"
    :["HTTP_REQUEST","HTTP_RESPONSE"].includes(diagnostic.stage)?"PROVIDER_HTTP"
    :["RESPONSE_BODY","STRUCTURED_OUTPUT"].includes(diagnostic.stage)?"PROVIDER_RESPONSE"
    :diagnostic.stage==="POST_RESPONSE_VALIDATION"?"POST_RESPONSE_VALIDATION"
    :diagnostic.stage==="USAGE_EVIDENCE"?"USAGE_EVIDENCE":"UNKNOWN";
  const code:OwnerSalesFailureCode=stage==="ACTIVE_BRAIN"?"OWNER_SALES_ACTIVE_BRAIN_FAILED"
    :stage==="PROVIDER_CONFIGURATION"?"OWNER_SALES_PROVIDER_CONFIGURATION_FAILED"
    :stage==="PROVIDER_PRE_HTTP"?"OWNER_SALES_PROVIDER_PRE_HTTP_FAILED"
    :stage==="PROVIDER_HTTP"?"OWNER_SALES_PROVIDER_HTTP_FAILED"
    :stage==="PROVIDER_RESPONSE"?"OWNER_SALES_PROVIDER_RESPONSE_FAILED"
    :stage==="POST_RESPONSE_VALIDATION"?"OWNER_SALES_POST_RESPONSE_VALIDATION_FAILED"
    :stage==="USAGE_EVIDENCE"?"OWNER_SALES_USAGE_EVIDENCE_FAILED":"OWNER_SALES_RUNTIME_FAILED";
  return new OwnerActiveBrainSalesError(stage,code,diagnostic.httpAttempted,diagnostic.providerHttpStatus,diagnostic.providerModel);
}

/** Owner-only channel adapter. It deliberately does not import the frozen
 * Student Sales runtime or its full Workflow configuration gate. */
export class OwnerActiveBrainWhatsAppSalesPort implements SalesProductionChannelPort {
  constructor(readonly database:ApplicationDatabase,readonly companyId:string,readonly environment:NodeJS.ProcessEnv,
    readonly dailyBudget:OwnerAiDailyBudgetLedger,readonly providerTransport?:ProviderFetch) {}

  private async active(sql:SqlExecutor) {
    const brain=await resolveAuthoritativeActiveCompanyBrain(sql);
    if(!brain||brain.companyId!==this.companyId)throw new OwnerActiveBrainSalesError("ACTIVE_BRAIN","OWNER_SALES_ACTIVE_BRAIN_FAILED",false,null,null);
    return brain;
  }
  private async contact(sql:SqlExecutor,companyId:string,id:string) {
    if(companyId!==this.companyId)throw new OwnerActiveBrainSalesError("CHANNEL_SCOPE","OWNER_SALES_CHANNEL_SCOPE_FAILED",false,null,null);
    const row=(await sql.query<{waId:string;ownerMode:string|null}>(`SELECT contact.wa_id AS "waId",o.owner_mode AS "ownerMode"
      FROM whatsapp_conversations c JOIN whatsapp_contacts contact ON contact.id=c.contact_id AND contact.connection_id=c.connection_id
      LEFT JOIN whatsapp_conversation_ownership o ON o.conversation_id=c.id WHERE c.id=$1 AND c.company_id=$2`,[id,companyId])).rows[0];
    if(!row)throw new OwnerActiveBrainSalesError("CHANNEL_SCOPE","OWNER_SALES_CHANNEL_SCOPE_FAILED",false,null,null);
    return row;
  }

  private async verifiedPriceFact():Promise<VerifiedPriceFact|null>{
    const projection=(await new PortableCompanyBrainRoleProjectionService(this.database).project(this.companyId)).sales;
    const fact=projection.salesFacts?.find(item=>item.factType==="PRICING");
    const required=["pricing.currency","pricing.price"] as const;
    if(!fact||!required.every(ref=>fact.sourceReferences.some(source=>source.sourceRef===ref&&source.verification==="HUMAN_ANSWER")))return null;
    const price=projection.knowledge.find(item=>item.source.sourceRef==="pricing.price");
    const currency=projection.knowledge.find(item=>item.source.sourceRef==="pricing.currency");
    if(price?.state!=="CONFIRMED"||currency?.state!=="CONFIRMED"||typeof price.value!=="string"
      ||typeof currency.value!=="string")return null;
    const exactMoneyPairs=[...new Set(price.value.match(/(?:\b[A-Z]{3}|\bRM|[$€£])\s*\d(?:[\d,.]*\d)?|\d(?:[\d,.]*\d)?\s*(?:[A-Z]{3}\b|RM\b)/gu)??[])];
    const allowedCurrencyTokens=[...new Set(currency.value.match(/\b(?:RM|MYR|USD|SGD)\b/gu)??[])];
    if(exactMoneyPairs.length===0||allowedCurrencyTokens.length===0)return null;
    return {priceText:price.value,currencyText:currency.value,exactMoneyPairs,allowedCurrencyTokens,sourceRefs:[...required]};
  }

  private async discussOnce(input:Parameters<SalesProductionChannelPort["processInboundCustomerMessage"]>[0],
    requestMessageId:string,directPriceQuestion:boolean,recentHistory:OwnerWhatsAppHistoryRow[],
    playbook:OwnerWhatsAppPlaybookTurn|null,
    answerabilityReview?:{requiredVerifiedFactSourceRefs:string[]}) {
    let reservationId:string|null=null;
    const admission={beforeHttp:async({maximumTaskCostUsd}:{maximumTaskCostUsd:number})=>{
      try{reservationId=await this.dailyBudget.reserve(maximumTaskCostUsd);}
      catch{throw new OwnerActiveBrainSalesError("PROVIDER_PRE_HTTP","OWNER_SALES_BUDGET_RESERVATION_FAILED",false,null,"gpt-6-luna");}
    }};
    const service=new ConfiguredIndividualAgentDiscussionService(this.database,this.environment,this.providerTransport,admission);
    try{
      const [contribution]=await service.discuss({conversationId:input.channelConversationId,requestMessageId,
        primaryAgentId:"sales-consultant",participantAgentIds:[],humanMessage:input.text,uiLanguage:"zh",
        turnScope:"CURRENT_MESSAGE_ONLY",ownerWhatsAppFactScope:{directPriceQuestion,
          liveAvailabilityQuestion:discussionBrainDemand(input.text).liveAvailabilityQuestion},
        ownerWhatsAppRecentHistory:recentHistory,
        ...(playbook?{ownerWhatsAppPlaybook:{workflowId:playbook.active.workflowId,version:playbook.active.version,
          mode:playbook.active.playbook.mode,stages:playbook.active.playbook.stages,doNotTeachFree:playbook.active.playbook.doNotTeachFree,
          followUpMaxCount:playbook.active.playbook.followUpMaxCount,followUpsUsed:playbook.followUpsUsed,
          currentStageId:playbook.currentStageId,handoffRuleLabels:playbook.active.playbook.handoffRules.map(rule=>rule.label)}}:{}),
        ...(answerabilityReview?{answerabilityReview}:{})});
      if(!contribution)throw new OwnerActiveBrainSalesError("POST_RESPONSE_VALIDATION","OWNER_SALES_POST_RESPONSE_VALIDATION_FAILED",true,null,"gpt-6-luna");
      if(!reservationId)throw new OwnerActiveBrainSalesError("USAGE_EVIDENCE","OWNER_SALES_USAGE_EVIDENCE_FAILED",true,200,contribution.model);
      const cost=estimateProviderUsageCost(contribution.usage);
      const settled=await this.dailyBudget.settle(reservationId,cost);reservationId=null;
      if(settled.halted)throw new OwnerActiveBrainSalesError("BUDGET_SETTLEMENT",
        settled.noticeCode==="OWNER_WABA_DAILY_AI_USAGE_UNKNOWN"?"OWNER_SALES_BUDGET_USAGE_UNKNOWN":"OWNER_SALES_BUDGET_SETTLEMENT_FAILED",
        true,200,contribution.model);
      return contribution;
    }catch(error){
      const failure=mappedFailure(error);
      if(reservationId){
        if(failure.httpAttempted===false)await this.dailyBudget.releaseBeforeHttp(reservationId).catch(()=>undefined);
        else await this.dailyBudget.usageUnknown(reservationId).catch(()=>undefined);
      }
      throw failure;
    }
  }

  private async recordAnswerabilityEvidence(input:Parameters<SalesProductionChannelPort["processInboundCustomerMessage"]>[0],
    initial:IndividualAgentDiscussionContribution,classification:OwnerSalesCurrentTurnClassification,
    review:Record<string,unknown>) {
    await new SqlActivityEventService(this.database).record(ActivityEventV1Schema.parse({schemaVersion:"1.0.0",id:randomUUID(),
      aggregateType:"conversation",aggregateId:input.channelConversationId,eventType:"OWNER_SALES_ANSWERABILITY_REVIEWED",
      actor:{type:"SYSTEM",id:"owner-whatsapp-sales-p19"},payload:{schemaVersion:"P19",externalWrites:false,
        initialProviderHandoff:{reasonOriginal:initial.reply,groundingSourceRefs:initial.groundingSourceRefs,
          availableVerifiedFactSourceRefs:initial.availableVerifiedFactSourceRefs??[],requiresHuman:initial.requiresHuman,
          discussionStatus:initial.discussionStatus,model:initial.model},classification,review},occurredAt:new Date().toISOString()}));
  }

  /** The AI's progress report for a reply it is about to send (stage and follow-up), read back by
   * ownerWhatsAppPlaybookProgress on the customer's next message. */
  private async recordPlaybookProgress(input:Parameters<SalesProductionChannelPort["processInboundCustomerMessage"]>[0],
    playbook:OwnerWhatsAppPlaybookTurn|null,contribution:IndividualAgentDiscussionContribution,providerCalls:number) {
    if(!playbook||!contribution.playbookProgress)return;
    await new SqlActivityEventService(this.database).record(ActivityEventV1Schema.parse({schemaVersion:"1.0.0",id:randomUUID(),
      aggregateType:"conversation",aggregateId:input.channelConversationId,eventType:OWNER_SALES_PLAYBOOK_PROGRESS_EVENT,
      actor:{type:"SYSTEM",id:"owner-whatsapp-sales-playbook"},payload:{schemaVersion:"1.1.0",externalWrites:false,
        workflowId:playbook.active.workflowId,workflowVersion:playbook.active.version,externalMessageId:input.externalMessageId,
        stageId:contribution.playbookProgress.stageId,pulledBackToGoal:contribution.playbookProgress.pulledBackToGoal,
        followUpsUsedBefore:playbook.followUpsUsed,providerCalls},occurredAt:new Date().toISOString()}));
  }

  async processInboundCustomerMessage(input:Parameters<SalesProductionChannelPort["processInboundCustomerMessage"]>[0]) {
    const before=await this.active(this.database),contact=await this.contact(this.database,input.companyId,input.channelConversationId);
    if(contact.waId!==input.externalContactId)throw new OwnerActiveBrainSalesError("CHANNEL_SCOPE","OWNER_SALES_CHANNEL_SCOPE_FAILED",false,null,null);
    const directPriceQuestion=discussionBrainDemand(input.text).priceQuestion;
    const priceFact=directPriceQuestion?await this.verifiedPriceFact():null;
    if(directPriceQuestion&&!priceFact)return {outcome:"HANDOFF_REQUESTED" as const,providerCallCount:0,
      groundedOutboundReply:null,handoff:{reason:"BRAIN_INFO_MISSING",evidence:emptyEvidence(true)}};
    // Owner-approved ACTIVE playbook (1.1.0). It can only add handoffs: a matching rule hands off before any Provider call.
    // A playbook bound to an older Brain is skipped (Company Brain default flow). A broken one stops the AI: Human handoff.
    let resolution:OwnerWhatsAppPlaybookResolution;
    try{resolution=await ownerActiveSalesPlaybook(this.database,this.companyId,before.versionId);}catch(error){
      if(!(error instanceof OwnerActiveBrainSalesError)||error.code!=="OWNER_SALES_WORKFLOW_INVALID")throw error;
      await new SqlActivityEventService(this.database).record(ActivityEventV1Schema.parse({schemaVersion:"1.0.0",id:randomUUID(),
        aggregateType:"conversation",aggregateId:input.channelConversationId,eventType:"OWNER_SALES_PLAYBOOK_INVALID_HANDOFF",
        actor:{type:"SYSTEM",id:"owner-whatsapp-sales-playbook"},payload:{schemaVersion:"1.1.0",externalWrites:false,
          code:"OWNER_SALES_WORKFLOW_INVALID",providerCalls:0},occurredAt:new Date().toISOString()}));
      return {outcome:"HANDOFF_REQUESTED" as const,providerCallCount:0,groundedOutboundReply:null,
        handoff:{reason:"SALES_PLAYBOOK_INVALID",evidence:emptyEvidence(directPriceQuestion)}};
    }
    const activePlaybook=resolution.active;
    const handoffRule=activePlaybook?matchedPlaybookHandoff(activePlaybook.playbook,input.text):null;
    if(activePlaybook&&handoffRule){
      await new SqlActivityEventService(this.database).record(ActivityEventV1Schema.parse({schemaVersion:"1.0.0",id:randomUUID(),
        aggregateType:"conversation",aggregateId:input.channelConversationId,eventType:"OWNER_SALES_PLAYBOOK_HANDOFF",
        actor:{type:"SYSTEM",id:"owner-whatsapp-sales-playbook"},payload:{schemaVersion:"1.1.0",externalWrites:false,
          workflowId:activePlaybook.workflowId,workflowVersion:activePlaybook.version,ruleId:handoffRule.ruleId,providerCalls:0},
        occurredAt:new Date().toISOString()}));
      return {outcome:"HANDOFF_REQUESTED" as const,providerCallCount:0,groundedOutboundReply:null,
        handoff:{reason:"POLICY",evidence:emptyEvidence(directPriceQuestion)}};
    }
    const requestMessageId=stableUuid(`${input.channelConversationId}:${input.externalMessageId}`);
    const historyInput={conversationId:input.channelConversationId,externalMessageId:input.externalMessageId,
      ownershipRevision:input.ownership.revision};
    const recentHistory=await ownerWhatsAppRecentHistory(this.database,historyInput);
    const playbook:OwnerWhatsAppPlaybookTurn|null=activePlaybook?{active:activePlaybook,...await ownerWhatsAppPlaybookProgress(this.database,
      {...historyInput,workflowId:activePlaybook.workflowId,version:activePlaybook.version})}:null;
    const initial=await this.discussOnce(input,requestMessageId,directPriceQuestion,recentHistory,playbook);
    const assertBrain=async(model:string)=>{const after=await this.active(this.database);if(before.versionId!==after.versionId)
      throw new OwnerActiveBrainSalesError("ACTIVE_BRAIN","OWNER_SALES_ACTIVE_BRAIN_FAILED",true,200,model);};
    // Whatever the model returned (even requiresHuman=false with a reply), a live-status question that no live-status
    // fact answers hands off: nothing is sent and no answerability review runs.
    if(ownerSalesLiveStatusUnanswered(discussionBrainDemand(input.text).liveAvailabilityQuestion,initial.groundingSourceRefs)){
      await assertBrain(initial.model);
      const classification=ownerSalesCurrentTurnClassification(input.text);
      await new SqlActivityEventService(this.database).record(ActivityEventV1Schema.parse({schemaVersion:"1.0.0",id:randomUUID(),
        aggregateType:"conversation",aggregateId:input.channelConversationId,eventType:"OWNER_SALES_LIVE_STATUS_HANDOFF",
        actor:{type:"SYSTEM",id:"owner-whatsapp-sales-live-status"},payload:{schemaVersion:"1.0.0",externalWrites:false,
          modelRequiresHuman:initial.requiresHuman,modelDiscussionStatus:initial.discussionStatus,
          groundingSourceRefs:[...new Set(initial.groundingSourceRefs)].sort(),model:initial.model,providerCalls:1},
        occurredAt:new Date().toISOString()}));
      return {outcome:"HANDOFF_REQUESTED" as const,providerCallCount:1,groundedOutboundReply:null,
        handoff:{reason:classification==="ANSWERABILITY_REVIEW"?"BRAIN_INFO_MISSING" as const:classification,
          evidence:groundingEvidence(initial,directPriceQuestion,priceFact)}};
    }
    if(!initial.requiresHuman&&initial.discussionStatus!=="ASK_HUMAN"){
      await assertBrain(initial.model);
      const reply=whatsAppReply(initial);
      await this.recordPlaybookProgress(input,playbook,reply,1);
      return {outcome:"OUTBOUND_REPLY" as const,providerCallCount:1,
        groundedOutboundReply:{text:reply.reply,evidence:groundingEvidence(reply,directPriceQuestion,priceFact)},handoff:null};
    }

    const classification=ownerSalesCurrentTurnClassification(input.text);
    if(classification==="HUMAN_REQUESTED"||classification==="POLICY"){
      await assertBrain(initial.model);
      await this.recordAnswerabilityEvidence(input,initial,classification,{attempted:false,result:"NOT_APPLICABLE"});
      return {outcome:"HANDOFF_REQUESTED" as const,providerCallCount:1,groundedOutboundReply:null,
        handoff:{reason:classification,evidence:groundingEvidence(initial,directPriceQuestion,priceFact)}};
    }

    const verified=[...new Set(initial.availableVerifiedFactSourceRefs??[])].sort();
    if(verified.length===0){
      await assertBrain(initial.model);
      await this.recordAnswerabilityEvidence(input,initial,classification,{attempted:false,result:"NO_VERIFIED_FACTS",
        groundingSourceRefs:[]});
      return {outcome:"HANDOFF_REQUESTED" as const,providerCallCount:1,groundedOutboundReply:null,
        handoff:{reason:"BRAIN_INFO_MISSING",evidence:groundingEvidence(initial,directPriceQuestion,priceFact)}};
    }

    let review:IndividualAgentDiscussionContribution;
    try{
      review=await this.discussOnce(input,stableUuid(`${input.channelConversationId}:${input.externalMessageId}:answerability-review`),directPriceQuestion,
        recentHistory,playbook,{requiredVerifiedFactSourceRefs:verified});
    }catch(error){
      const failure=ownerActiveBrainSalesFailureEvidence(error);
      await this.recordAnswerabilityEvidence(input,initial,classification,{attempted:true,result:"FAILED",
        failure:failure??{stage:"UNKNOWN",code:"OWNER_SALES_RUNTIME_FAILED",httpAttempted:null,providerHttpStatus:null,providerModel:null}});
      throw error;
    }
    await assertBrain(review.model);
    if(review.requiresHuman||review.discussionStatus==="ASK_HUMAN"){
      await this.recordAnswerabilityEvidence(input,initial,classification,{attempted:true,result:"HANDOFF",
        reasonOriginal:review.reply,groundingSourceRefs:review.groundingSourceRefs,model:review.model});
      return {outcome:"HANDOFF_REQUESTED" as const,providerCallCount:2,groundedOutboundReply:null,
        handoff:{reason:"BRAIN_INFO_MISSING",evidence:groundingEvidence(review,directPriceQuestion,priceFact)}};
    }
    await this.recordAnswerabilityEvidence(input,initial,classification,{attempted:true,result:"ANSWERED",
      groundingSourceRefs:review.groundingSourceRefs,model:review.model});
    const reply=whatsAppReply(review);
    await this.recordPlaybookProgress(input,playbook,reply,2);
    return {outcome:"OUTBOUND_REPLY" as const,providerCallCount:2,
      groundedOutboundReply:{text:reply.reply,evidence:groundingEvidence(reply,directPriceQuestion,priceFact)},handoff:null};
  }

  async inspectCurrentOwnership(input:{companyId:string;channelConversationId:string}) {
    await this.contact(this.database,input.companyId,input.channelConversationId);
    return (await this.database.query<{mode:"AI"|"HUMAN"|"WAITING_HUMAN";revision:number}>(
      "SELECT owner_mode AS mode,revision FROM whatsapp_conversation_ownership WHERE conversation_id=$1",[input.channelConversationId])).rows[0]??null;
  }
  async requestHumanTakeover(input:Parameters<SalesProductionChannelPort["requestHumanTakeover"]>[0]) {
    await this.contact(input.transaction??this.database,input.companyId,input.channelConversationId);
    return {authorized:Boolean(input.actorReference.trim()&&input.reason.trim()),reasonCode:null};
  }
  async requestReturnToAi(input:Parameters<SalesProductionChannelPort["requestReturnToAi"]>[0]) {
    try{
      await this.active(input.transaction??this.database);
      await this.contact(input.transaction??this.database,input.companyId,input.channelConversationId);
      return {authorized:Boolean(input.actorReference.trim()&&input.reason.trim()),reasonCode:null};
    }catch{return {authorized:false,reasonCode:"OWNER_SALES_RESUME_SAFETY_BLOCKED"};}
  }
}
