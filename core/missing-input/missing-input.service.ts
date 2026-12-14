import { z, type ZodError } from "zod";
import { isDeepStrictEqual } from "node:util";
import type { ApplicationDatabase } from "../../database/database.js";
import { assertNoSecrets } from "../agent-runtime/secret-guard.js";
import { WorkflowEngineV1 } from "../workflow-engine/workflow-engine.js";
import {
  AdsHumanInputFieldSchema,
  AdsHumanInputResolutionEvidenceV1Schema,
  MissingInputRequestIdentityV1Schema,
  adsHumanInputAnswersDigest,
  buildAdsAuthorizedHumanResolutions,
  createAdsHumanInputResolutionEvidence,
} from "./ads-human-input-authority.js";
import { SqlContextBuilderRepository } from "../context-builder/repositories/sql-context-builder.repository.js";
import {
  ADS_TIMEOUT_RECOVERY_CONFIRMATION_PHRASE,
  AdsTimeoutRecoveryAuthorizationV1Schema,
  adsTimeoutRecoveryEvidence,
} from "./ads-timeout-recovery.js";

export const MissingFieldKeySchema=AdsHumanInputFieldSchema;
export const MissingInputRequestV1Schema=MissingInputRequestIdentityV1Schema.extend({resolved:z.boolean().default(false)}).strict();
export type MissingInputRequestV1=z.infer<typeof MissingInputRequestV1Schema>;
const text=z.string().trim().min(1).max(2000);
export const MissingInputAnswersV1Schema=z.object({
  cta_destination:z.object({type:z.enum(["WHATSAPP","WEBSITE","META_LEAD_FORM","OTHER"]),value:text}).strict().optional(),
  campaign_schedule:z.object({start:z.iso.datetime({offset:true}),end:z.iso.datetime({offset:true})}).strict().refine(v=>Date.parse(v.end)>=Date.parse(v.start),"End must not precede start").optional(),
  creative_paid_ads_authorization:z.object({confirmed:z.boolean(),assetReferences:z.array(text).min(1),scope:text}).strict().optional(),
  tracking_configuration:z.object({type:z.enum(["META_PIXEL","LEAD_FORM","WHATSAPP","NOT_CONFIGURED_YET"]),details:z.string().trim().max(2000)}).strict().optional(),
}).strict().superRefine((v,c)=>{
  if(v.cta_destination?.type==="WEBSITE"&&!/^https?:\/\/[^\s]+$/i.test(v.cta_destination.value))c.addIssue({code:"custom",path:["cta_destination","value"],message:"Website URL required"});
  if(v.cta_destination?.type==="WHATSAPP"&&!/^\+?[0-9 ()-]{7,25}$/.test(v.cta_destination.value))c.addIssue({code:"custom",path:["cta_destination","value"],message:"WhatsApp number required"});
  if(v.tracking_configuration&&v.tracking_configuration.type!=="NOT_CONFIGURED_YET"&&!v.tracking_configuration.details)c.addIssue({code:"custom",path:["tracking_configuration","details"],message:"Tracking details required"});
});
export type MissingInputAnswersV1=z.infer<typeof MissingInputAnswersV1Schema>;

export type MissingInputValidationHint={
  field:string;
  code:string;
  message:{zh:string;en:string};
};

const validationHintForField=(field:string):MissingInputValidationHint=>{
  if(field.startsWith("campaign_schedule"))return {field:"campaign_schedule",code:"CAMPAIGN_SCHEDULE_INVALID",message:{zh:"开始与结束时间都必须填写，且结束时间必须晚于开始时间。",en:"Provide both start and end times; the end must be later than the start."}};
  if(field.startsWith("creative_paid_ads_authorization"))return {field:"creative_paid_ads_authorization",code:"CREATIVE_AUTHORIZATION_INVALID",message:{zh:"请勾选素材授权，并填写至少一个素材引用及明确的授权范围。",en:"Confirm creative authorization and provide at least one asset reference plus its authorized scope."}};
  if(field.startsWith("tracking_configuration"))return {field:"tracking_configuration",code:"TRACKING_DETAILS_INVALID",message:{zh:"请选择已配置的追踪方式，并填写对应的追踪目的地；未配置不能继续。",en:"Choose a configured tracking method and provide its destination; not-configured cannot continue."}};
  if(field==="cta_destination")return {field,code:"CTA_DESTINATION_INVALID",message:{zh:"转化目的地格式不正确：WhatsApp只能填写电话号码（例如 +12025550143）；Website必须填写完整 http/https URL。",en:"Invalid CTA destination: WhatsApp accepts a phone number only (for example +12025550143); Website requires a full http/https URL."}};
  return {field,code:"FIELD_INVALID",message:{zh:"请检查此栏位，并按页面提示填写完整资料。",en:"Check this field and provide the complete value in the required format."}};
};

export const missingInputValidationHints=(error:ZodError):MissingInputValidationHint[]=>{
  const fields=new Set(error.issues.map(issue=>issue.path.map(String).join(".")||"form"));
  return [...fields].map(validationHintForField);
};

// Maps reported missing requirements, never invents answers. Approval itself is not a missing business fact.
export function reportedMissingFields(items:ReadonlyArray<{item:string;note:string}>):MissingInputRequestV1["fields"] {
  const fields=new Set<MissingInputRequestV1["fields"][number]>();
  for(const row of items){const value=`${row.item} ${row.note}`;
    if(/CTA|destination|落地页|报名页/i.test(value)&&!/tracking|追踪/i.test(value))fields.add("cta_destination");
    if(/日期|时间|date|schedule/i.test(value))fields.add("campaign_schedule");
    if(/素材|rights|creative.*authorization|素材授权/i.test(value))fields.add("creative_paid_ads_authorization");
    if(/追踪|tracking/i.test(value))fields.add("tracking_configuration");
  }return [...fields];
}

export class MissingInputService {
  constructor(readonly db:ApplicationDatabase,readonly sensitiveValues:readonly string[]=[],readonly now:()=>string=()=>new Date().toISOString()){}
  async register(taskId:string,sourceRunId:string,fields:MissingInputRequestV1["fields"]){
    const request=MissingInputRequestV1Schema.parse({schemaVersion:"1.0.0",reason:"BLOCKED_MISSING_INPUT",fields,sourceRunId});
    const run=await this.db.query("SELECT id FROM agent_runs WHERE id=$1 AND task_id=$2 AND status='FAILED'",[sourceRunId,taskId]);
    if(!run.rows[0])throw new Error("Missing input evidence must belong to this failed Task Run");
    await this.db.query("UPDATE tasks SET metadata=metadata || jsonb_build_object('missingInputRequest',$2::jsonb) WHERE id=$1 AND status='BLOCKED'",[taskId,JSON.stringify(request)]);
    return this.view(taskId);
  }
  async view(taskId:string){
    const row=(await this.db.query<{id:string;campaignId:string;campaignName:string;agentId:string;status:string;metadata:any;input:any}>(`
      SELECT t.id,t.campaign_id AS "campaignId",c.name AS "campaignName",t.assigned_agent_id AS "agentId",t.status,t.metadata,t.input
      FROM tasks t JOIN campaigns c ON c.id=t.campaign_id WHERE t.id=$1 AND COALESCE(c.metadata->>'cleanupArchived','false')<>'true'`,[taskId])).rows[0];
    if(!row)throw new Error("Task not found");
    const request=MissingInputRequestV1Schema.parse(row.metadata.missingInputRequest);
    return {taskId:row.id,campaignId:row.campaignId,campaignName:row.campaignName,agentId:row.agentId,status:row.status,
      request,answers:row.input?.confirmedTaskFacts?.humanProvidedInputs??{},requiresRealResumeAuthorization:row.metadata.missingInputResumeAwaitingAuthorization===true};
  }
  async provide(taskId:string,raw:unknown){
    assertNoSecrets(raw,"Human business input",this.sensitiveValues);
    const answers=MissingInputAnswersV1Schema.parse(raw);
    return this.db.transaction(async tx=>{
      const row=(await tx.query<{status:string;metadata:any;input:any;campaign_stage_id:string}>("SELECT status,metadata,input,campaign_stage_id FROM tasks WHERE id=$1 FOR UPDATE",[taskId])).rows[0];
      if(!row)throw new Error("Task not found");
      const request=MissingInputRequestV1Schema.parse(row.metadata.missingInputRequest);
      if(!["BLOCKED","READY"].includes(row.status))throw new Error("Task is not waiting for Human input");
      if(Object.keys(answers).some(key=>!request.fields.includes(key as any)))throw new Error("Only requested fields may be supplied");
      const merged=MissingInputAnswersV1Schema.parse({...row.input?.confirmedTaskFacts?.humanProvidedInputs,...answers});
      if(request.resolved){
        if(!isDeepStrictEqual(merged,row.input?.confirmedTaskFacts?.humanProvidedInputs))throw new Error("Inputs have already been saved; existing ready Task must not be silently changed");
        return {taskId,ready:true,missingFields:[],requiresRealResumeAuthorization:true,agentExecuted:false};
      }
      const missing=request.fields.filter(key=>!merged[key]||key==="creative_paid_ads_authorization"&&!merged.creative_paid_ads_authorization?.confirmed||key==="tracking_configuration"&&merged.tracking_configuration?.type==="NOT_CONFIGURED_YET");
      const resolutionEvidence=missing.length===0
        ? createAdsHumanInputResolutionEvidence({taskId,request,answers:merged,resolvedAt:this.now()})
        : undefined;
      const metadata={...row.metadata,missingInputRequest:{...request,resolved:missing.length===0},missingInputResumeAwaitingAuthorization:true,
        ...(resolutionEvidence?{adsHumanInputResolutionEvidence:resolutionEvidence}:{})};
      const input={...row.input,confirmedTaskFacts:{...row.input?.confirmedTaskFacts,humanProvidedInputs:merged}};
      await tx.query("UPDATE tasks SET input=$2::jsonb,metadata=$3::jsonb,updated_at=CURRENT_TIMESTAMP WHERE id=$1",[taskId,JSON.stringify(input),JSON.stringify(metadata)]);
      // Uses existing workflow transition within the same transaction; never executes an Agent.
      if(!missing.length&&row.status==="BLOCKED"){
        const transactionalDb={...this.db,query:tx.query.bind(tx),exec:tx.exec.bind(tx),transaction:async(work:any)=>work(tx),close:async()=>{}} as ApplicationDatabase;
        await new WorkflowEngineV1(transactionalDb).resumeBlockedTask(taskId,"dashboard-human-input");
      }
      return {taskId,ready:missing.length===0,missingFields:missing,requiresRealResumeAuthorization:true,agentExecuted:false};
    });
  }

  async authorizeProviderResume(taskId:string,humanId:string,control:unknown={}){
    const reviewer=z.string().trim().min(1).max(200).parse(humanId);
    const recoveryControl=z.object({confirmationPhrase:z.string().optional()}).strict().parse(control);
    return this.db.transaction(async tx=>{
      const row=(await tx.query<{status:string;metadata:any;input:any;assigned_agent_id:string;campaign_id:string;
        campaign_stage_id:string;stage_status:string;stage_position:number}>(`SELECT t.status,t.metadata,t.input,t.assigned_agent_id,t.campaign_id,
          t.campaign_stage_id,s.status AS stage_status,s.position AS stage_position
          FROM tasks t JOIN campaign_stages s ON s.id=t.campaign_stage_id WHERE t.id=$1 FOR UPDATE`,[taskId])).rows[0];
      if(!row)throw new Error("Task not found");
      if(!["READY","BLOCKED"].includes(row.status))throw new Error("Task is not ready for an authorized resume");
      const priorTimeoutAuthorization=AdsTimeoutRecoveryAuthorizationV1Schema.safeParse(row.metadata.adsTimeoutRecoveryAuthorization);
      if(row.status==="READY"&&priorTimeoutAuthorization.success&&priorTimeoutAuthorization.data.sourceTaskId===taskId){
        return {taskId,authorized:true,alreadyAuthorized:true,resumed:true,authorizedBy:priorTimeoutAuthorization.data.authorizedBy,
          authorizedAt:priorTimeoutAuthorization.data.authorizedAt,previousCostStatus:"UNKNOWN" as const,
          authorizedNewCalls:1 as const,automaticReplayAllowed:false as const,agentExecuted:false};
      }
      if(row.status==="BLOCKED"&&row.assigned_agent_id==="ads-specialist"){
        const latest=(await tx.query<{id:string;status:string;error:any;started_at:string;finished_at:string}>(
          `SELECT id,status,error,started_at::text AS started_at,finished_at::text AS finished_at
           FROM agent_runs WHERE task_id=$1 ORDER BY attempt DESC LIMIT 1`,[taskId])).rows[0];
        const latestUsage=(await tx.query<{record:unknown}>(
          "SELECT record FROM provider_usage_records WHERE record->>'taskId'=$1 ORDER BY occurred_at DESC NULLS LAST,call_key DESC LIMIT 1",[taskId])).rows[0]?.record;
        const runArtifacts=latest?(await tx.query<{has_output:boolean;has_approval:boolean}>(`SELECT
          EXISTS(SELECT 1 FROM agent_outputs WHERE agent_run_id=$1) AS has_output,
          EXISTS(SELECT 1 FROM approvals a JOIN agent_outputs o ON o.id=a.subject_id
            WHERE a.subject_type='AGENT_OUTPUT' AND o.agent_run_id=$1) AS has_approval`,[latest.id])).rows[0]:null;
        const upstream=(await tx.query<{status:string;approval_status:string|null}>(`SELECT s.status,
          (SELECT a.status FROM approvals a JOIN agent_outputs o ON o.id=a.subject_id
            WHERE a.subject_type='AGENT_OUTPUT' AND o.task_id=t.id ORDER BY a.requested_at DESC LIMIT 1) AS approval_status
          FROM campaign_stages s LEFT JOIN tasks t ON t.campaign_stage_id=s.id
          WHERE s.campaign_id=$1 AND s.position<$2 ORDER BY s.position`,[row.campaign_id,row.stage_position])).rows;
        const upstreamApproved=upstream.every(item=>["APPROVED","COMPLETED"].includes(item.status)&&item.approval_status==="APPROVED");
        const timeoutRecovery=adsTimeoutRecoveryEvidence({taskId,assignedAgentId:row.assigned_agent_id,
          taskStatus:row.status,stageStatus:row.stage_status,upstreamApproved,sourceRunId:latest?.id,
          sourceRunStartedAt:latest?.started_at,sourceRunFinishedAt:latest?.finished_at,
          latestRunStatus:latest?.status,latestRunError:latest?.error,latestRunHasOutput:Boolean(runArtifacts?.has_output),
          latestRunHasApproval:Boolean(runArtifacts?.has_approval),latestUsageRecord:latestUsage});
        if(timeoutRecovery){
          if(row.metadata?.missingInputRequest&&row.metadata.missingInputRequest.resolved!==true){
            throw new Error("ADS_TIMEOUT_RECOVERY_MISSING_INPUT_UNRESOLVED");
          }
          if(recoveryControl.confirmationPhrase!==ADS_TIMEOUT_RECOVERY_CONFIRMATION_PHRASE){
            throw new Error("ADS_TIMEOUT_RECOVERY_CONFIRMATION_REQUIRED");
          }
          const authorizedAt=this.now();
          const authorization=AdsTimeoutRecoveryAuthorizationV1Schema.parse({schemaVersion:"1.0.0",sourceTaskId:taskId,
            sourceRunId:timeoutRecovery.sourceRunId,usageEvidenceSha256:timeoutRecovery.usageEvidenceSha256,
            previousCostStatus:"UNKNOWN",authorizedBy:reviewer,authorizedAt,authorizedNewCalls:1,automaticReplayAllowed:false});
          const transactionalDb={...this.db,query:tx.query.bind(tx),exec:tx.exec.bind(tx),transaction:async(work:any)=>work(tx),close:async()=>{}} as ApplicationDatabase;
          await new WorkflowEngineV1(transactionalDb).resumeBlockedTask(taskId,reviewer);
          await tx.query("UPDATE tasks SET metadata=metadata || jsonb_build_object('adsTimeoutRecoveryAuthorization',$2::jsonb),updated_at=$3 WHERE id=$1",
            [taskId,JSON.stringify(authorization),authorizedAt]);
          return {taskId,authorized:true,alreadyAuthorized:false,resumed:true,authorizedBy:reviewer,authorizedAt,
            previousCostStatus:"UNKNOWN" as const,authorizedNewCalls:1 as const,automaticReplayAllowed:false as const,agentExecuted:false};
        }
      }
      const request=MissingInputRequestV1Schema.parse(row.metadata.missingInputRequest);
      if(!request.resolved)throw new Error("Human inputs do not resolve the current missing request");
      const answers=MissingInputAnswersV1Schema.parse(row.input?.confirmedTaskFacts?.humanProvidedInputs??{});
      let evidence=AdsHumanInputResolutionEvidenceV1Schema.parse(row.metadata.adsHumanInputResolutionEvidence);
      if(evidence.sourceTaskId!==taskId||evidence.originalMissingRequest.sourceRunId!==request.sourceRunId
        ||evidence.answersDigestSha256!==adsHumanInputAnswersDigest(answers))throw new Error("Human input evidence does not bind to the current Task, request and answers");
      if(row.status==="BLOCKED"){
        if(evidence.authorizationStatus!=="AUTHORIZED")throw new Error("Blocked Task does not carry prior exact authorization");
        const latest=(await tx.query<{error:any}>("SELECT error FROM agent_runs WHERE task_id=$1 ORDER BY attempt DESC LIMIT 1",[taskId])).rows[0]?.error;
        const details=latest?.details??{},code=details?.adsValidation?.reasonCode??details?.reasonCode??details?.formalWorkflowFailure?.code??null;
        if(!["HUMAN_INPUT_CONFLICT","ADS_HUMAN_INPUT_UPSTREAM_CONFLICT","RESOLVED_FIELD_REPORTED_MISSING"].includes(code))throw new Error("Blocked Task is not an Ads upstream-conflict recovery");
        const transactionalDb={...this.db,query:tx.query.bind(tx),exec:tx.exec.bind(tx),transaction:async(work:any)=>work(tx),close:async()=>{}} as ApplicationDatabase;
        const authority=buildAdsAuthorizedHumanResolutions({taskId,answers,evidence,
          approvedUpstreamOutputs:await new SqlContextBuilderRepository(transactionalDb).listApprovedUpstreamOutputs(taskId)});
        if(!authority||authority.conflictFields.length||authority.unresolvedRequestedFields.length||authority.outOfScopeFields.length){
          throw new Error("ADS_HUMAN_INPUT_UPSTREAM_CONFLICT");
        }
        if(code==="RESOLVED_FIELD_REPORTED_MISSING"){
          const fields=Array.isArray(details?.adsValidation?.normalizedFields)?details.adsValidation.normalizedFields:[];
          const resolved=new Set(authority.entries.filter(entry=>entry.state==="RESOLVED_BY_HUMAN").map(entry=>entry.field));
          if(!fields.length||!fields.every((field:unknown)=>typeof field==="string"&&resolved.has(field as any))){
            throw new Error("RESOLVED_FIELD_RECOVERY_SCOPE_INVALID");
          }
        }
        await new WorkflowEngineV1(transactionalDb).resumeBlockedTask(taskId,reviewer);
        return {taskId,authorized:true,alreadyAuthorized:true,resumed:true,authorizedBy:evidence.authorizedBy,
          authorizedAt:evidence.authorizedAt,evidenceId:evidence.evidenceId,agentExecuted:false};
      }
      if(row.metadata.missingInputResumeAwaitingAuthorization!==true){
        if(evidence.authorizationStatus==="AUTHORIZED")return {taskId,authorized:true,alreadyAuthorized:true,authorizedBy:evidence.authorizedBy,authorizedAt:evidence.authorizedAt,evidenceId:evidence.evidenceId,agentExecuted:false};
        throw new Error("Missing input resume is not awaiting authorization");
      }
      const authorizedAt=this.now();
      evidence=AdsHumanInputResolutionEvidenceV1Schema.parse({...evidence,authorizationStatus:"AUTHORIZED",authorizedBy:reviewer,authorizedAt});
      const metadata={...row.metadata,missingInputResumeAwaitingAuthorization:false,adsHumanInputResolutionEvidence:evidence};
      await tx.query("UPDATE tasks SET metadata=$2::jsonb,updated_at=$3 WHERE id=$1",[taskId,JSON.stringify(metadata),authorizedAt]);
      return {taskId,authorized:true,alreadyAuthorized:false,authorizedBy:reviewer,authorizedAt,evidenceId:evidence.evidenceId,agentExecuted:false};
    });
  }
}
