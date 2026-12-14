import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { SqlExecutor } from '../../database/database.js';
import { resolveAuthoritativeActiveCompanyBrain } from '../../core/company-brain/active-company-brain-resolver.js';
import { assertNoSecrets } from '../../core/agent-runtime/secret-guard.js';
import type { GroundingEvidence, SalesProductionChannelResult } from '../sales-consultant/production-channel-port.js';
import { WhatsAppChannelPersistence } from './persistence.js';
import { persistGroundingEvidence, readGroundingEvidence } from './grounding-evidence.js';

export class ReplyPolicyError extends Error { constructor(readonly code:string){super(code);} }
export const ReplyModeSchema=z.enum(['OFF','AI_AUTO','WORKFLOW_AUTO','HUMAN_APPROVAL','HUMAN_ONLY']);
// Exact or bounded literal matching only: no regex, scripts, URLs or scheduled loops.
export const ReplyRuleSchema=z.object({id:z.string().regex(/^[a-z0-9-]{1,60}$/),
 keyword:z.string().trim().min(1).max(160),match:z.enum(['EXACT','CONTAINS']),
 reply:z.string().trim().min(1).max(4096),approvalRequired:z.boolean()}).strict();
export const ReplyPolicyCommandSchema=z.object({expectedRevision:z.number().int().nonnegative(),mode:ReplyModeSchema,
 rules:z.array(ReplyRuleSchema).max(20)}).strict().refine(v=>new Set(v.rules.map(r=>r.id)).size===v.rules.length);
export type ReplyPolicySnapshot={mode:z.infer<typeof ReplyModeSchema>;revision:number;rules:z.infer<typeof ReplyRuleSchema>[]};
export type ReplyPlan={decisionId:string;brainStamp:string;policy:ReplyPolicySnapshot;result?:SalesProductionChannelResult};
export type ReplyOperator={companyId:string;reference:string;authenticated:boolean};
type Decision={id:string;conversationId:string;policyRevision:number;ownershipRevision:number;brainStamp:string;status:string;text:string|null;mode:string};
export type BrainAuthority=(sql:SqlExecutor,companyId:string)=>Promise<string>;
export type ReplyApprovalGuard=(input:string|null,reply:string|null,evidence?:GroundingEvidence)=>boolean;
const columns=`id,conversation_id AS "conversationId",policy_revision AS "policyRevision",ownership_revision AS "ownershipRevision",brain_stamp AS "brainStamp",status,text_content AS text,mode`;
const noReply:SalesProductionChannelResult={outcome:'NO_REPLY',providerCallCount:0,groundedOutboundReply:null,handoff:null};
const handoff=(reason:string):SalesProductionChannelResult=>({outcome:'HANDOFF_REQUESTED',providerCallCount:0,groundedOutboundReply:null,handoff:{reason}});

async function authoritativeBrain(sql:SqlExecutor,companyId:string){
 const brain=await resolveAuthoritativeActiveCompanyBrain(sql);
 if(!brain || brain.companyId!==companyId || !brain.workspaceId) throw new ReplyPolicyError('REPLY_BRAIN_OWNER_WORKSPACE_REQUIRED');
 return createHash('sha256').update(JSON.stringify([brain.workspaceId,brain.companyId,brain.versionId,brain.checksumSha256,brain.brainDigest])).digest('hex');
}

/** Channel adapter only. Frozen Sales/Workflow/Approval internals remain untouched. */
export class WhatsAppReplyPolicy {
 constructor(readonly persistence:WhatsAppChannelPersistence,readonly companyId:string,readonly connectionId:string,
   readonly aiPreparationEnabled:()=>boolean=()=>false,readonly brain:BrainAuthority=authoritativeBrain,
   readonly approvalGuard?:ReplyApprovalGuard){}
 authorize(actor:ReplyOperator){if(!actor.authenticated || !actor.reference.trim() || actor.companyId!==this.companyId) throw new ReplyPolicyError('OPERATOR_FORBIDDEN');}
 async lock(sql:SqlExecutor):Promise<ReplyPolicySnapshot>{
  const scope=await sql.query(`SELECT id FROM whatsapp_channel_connections WHERE id=$1 AND company_id=$2`,[this.connectionId,this.companyId]);
  if(scope.rowCount!==1) throw new ReplyPolicyError('REPLY_CONNECTION_SCOPE_MISMATCH');
  const p=(await sql.query<ReplyPolicySnapshot>(`SELECT mode,revision,rules FROM whatsapp_reply_policies WHERE connection_id=$1 FOR UPDATE`,[this.connectionId])).rows[0]??{mode:'OFF' as const,revision:0,rules:[]};
  return {...p,mode:ReplyModeSchema.parse(p.mode),rules:z.array(ReplyRuleSchema).max(20).parse(p.rules)};
 }
 async view(actor:ReplyOperator){this.authorize(actor);return this.persistence.database.transaction(async tx=>{
  const policy=await this.lock(tx);
  const drafts=(await tx.query<Decision>(`SELECT ${columns} FROM whatsapp_reply_decisions WHERE connection_id=$1 AND status='DRAFT' ORDER BY created_at,id LIMIT 100`,[this.connectionId])).rows;
  return {...policy,drafts,aiPreparationEnabled:this.aiPreparationEnabled()};
 });}
 async configure(raw:unknown,actor:ReplyOperator){
  this.authorize(actor);const input=ReplyPolicyCommandSchema.parse(raw);assertNoSecrets(input,'Reply rules',this.persistence.sensitiveValues());
  return this.persistence.database.transaction(async tx=>{
   await tx.query(`INSERT INTO whatsapp_reply_policies(connection_id,updated_at) SELECT id,$3 FROM whatsapp_channel_connections WHERE id=$1 AND company_id=$2 ON CONFLICT DO NOTHING`,[this.connectionId,this.companyId,this.persistence.now()]);
   const current=await this.lock(tx);
   if(current.revision!==input.expectedRevision) throw new ReplyPolicyError('STALE_REPLY_POLICY');
   // OFF always fences pending work. An already dispatched request cannot be recalled.
   const uncertain=await tx.query(`SELECT i.id FROM whatsapp_outbound_intents i JOIN whatsapp_conversations c ON c.id=i.conversation_id WHERE c.connection_id=$1 AND i.status IN ('IN_FLIGHT','AMBIGUOUS') LIMIT 1`,[this.connectionId]);
   if(uncertain.rowCount && input.mode!=='OFF') throw new ReplyPolicyError('OUTBOUND_UNRESOLVED');
   if(!['OFF','HUMAN_ONLY'].includes(input.mode)) await this.brain(tx,this.companyId);
   await tx.query(`UPDATE whatsapp_reply_policies SET mode=$2,rules=$3::jsonb,revision=revision+1,updated_at=$4 WHERE connection_id=$1`,[this.connectionId,input.mode,JSON.stringify(input.rules),this.persistence.now()]);
   await tx.query(`UPDATE whatsapp_reply_decisions SET status='STALE',updated_at=$2 WHERE connection_id=$1 AND status IN ('PREPARING','DRAFT')`,[this.connectionId,this.persistence.now()]);
   await tx.query(`UPDATE whatsapp_outbound_intents i SET status='CANCELLED_OWNER',last_error_code='REPLY_POLICY_CHANGED',updated_at=$2 FROM whatsapp_conversations c WHERE c.id=i.conversation_id AND c.connection_id=$1 AND i.status='PENDING'`,[this.connectionId,this.persistence.now()]);
   await this.audit(tx,'POLICY_CHANGED',current.revision+1,actor.reference,null,{from:current.mode,to:input.mode,rulesDigest:createHash('sha256').update(JSON.stringify(input.rules)).digest('hex')});
   return {mode:input.mode,revision:current.revision+1,inFlightMayComplete:uncertain.rowCount>0};
  });
 }
 async begin(tx:SqlExecutor,policy:ReplyPolicySnapshot,input:{eventId:string;conversationId:string;revision:number;text:string}):Promise<ReplyPlan>{
  const stamp=await this.brain(tx,this.companyId),id=this.persistence.id();
  let result:SalesProductionChannelResult|undefined,rule:z.infer<typeof ReplyRuleSchema>|undefined;
  if(policy.mode==='WORKFLOW_AUTO'){
   // First configured literal match wins; no fallthrough to AI and no multi-rule sends.
   const text=input.text.toLocaleLowerCase('en-US');
   rule=policy.rules.find(r=>r.match==='EXACT'?text===r.keyword.toLocaleLowerCase('en-US'):text.includes(r.keyword.toLocaleLowerCase('en-US')));
   // Conservative guard, not a semantic classifier. Risky/unknown requests never auto-send.
   const critical=/payment|pay\b|discount|refund|complaint|guarantee|promise|human|operator|付款|支付|折扣|投诉|退款|保证|承诺|人工|真人/iu.test(input.text);
   result=critical?handoff('WORKFLOW_CRITICAL_HUMAN_REQUIRED'):rule?{outcome:'OUTBOUND_REPLY',providerCallCount:0,groundedOutboundReply:{text:rule.reply},handoff:null}:handoff('WORKFLOW_NO_APPROVED_RULE');
  }else if(!this.aiPreparationEnabled()) result=noReply;
  // Broad matches and consequential copy require explicit review even if a rule
  // author unchecked its box. Literal screening is not an AI semantic safety proof.
  const reviewRequired=this.approvalGuard?.(input.text,rule?.reply??null)===true||policy.mode==='HUMAN_APPROVAL'||rule?.approvalRequired===true||rule?.match==='CONTAINS'||/payment|pay\b|discount|refund|guarantee|promise|\b(?:RM|USD|MYR)\s*\d|付款|支付|折扣|退款|保证|承诺/iu.test(rule?.reply??'');
  const inserted=await tx.query(`INSERT INTO whatsapp_reply_decisions(id,source_event_id,connection_id,conversation_id,policy_revision,ownership_revision,mode,brain_stamp,status,requires_approval,rule_id,created_at,updated_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,'PREPARING',$9,$10,$11,$11) ON CONFLICT(source_event_id) DO NOTHING`,[id,input.eventId,this.connectionId,input.conversationId,policy.revision,input.revision,policy.mode,stamp,reviewRequired,rule?.id??null,this.persistence.now()]);
  if(inserted.rowCount!==1) throw new ReplyPolicyError('REPLY_EVENT_ALREADY_DECIDED');
  return {decisionId:id,brainStamp:stamp,policy,...(result?{result}:{})};
 }
 async finish(tx:SqlExecutor,plan:ReplyPlan,result:SalesProductionChannelResult):Promise<'QUEUE'|'DRAFT'|'STALE'|'DONE'>{
  const current=await this.lock(tx);
  if(current.revision!==plan.policy.revision || await this.brain(tx,this.companyId)!==plan.brainStamp){
   await tx.query(`UPDATE whatsapp_reply_decisions SET status='STALE',updated_at=$2 WHERE id=$1`,[plan.decisionId,this.persistence.now()]);return 'STALE';
  }
  const d=(await tx.query<{requiresApproval:boolean;status:string}>(`SELECT requires_approval AS "requiresApproval",status FROM whatsapp_reply_decisions WHERE id=$1 FOR UPDATE`,[plan.decisionId])).rows[0];
  if(!d || d.status!=='PREPARING') return 'STALE';
  const outputRequiresApproval=result.outcome==='OUTBOUND_REPLY'&&this.approvalGuard?.(null,
    result.groundedOutboundReply?.text??'',result.groundedOutboundReply?.evidence)===true;
  const state=result.outcome==='OUTBOUND_REPLY'?(d.requiresApproval||outputRequiresApproval?'DRAFT':'QUEUED'):result.outcome==='HANDOFF_REQUESTED'?'HANDOFF':result.outcome==='FAILED_SAFE'?'FAILED':'NO_REPLY';
  const at=this.persistence.now();
  await tx.query(`UPDATE whatsapp_reply_decisions SET status=$2,text_content=$3,updated_at=$4 WHERE id=$1`,[plan.decisionId,state,result.groundedOutboundReply?.text??null,at]);
  await persistGroundingEvidence(tx,{aggregateType:'reply_decision',aggregateId:plan.decisionId,
    eventType:'WHATSAPP_REPLY_GROUNDING_EVIDENCE',evidence:result.groundedOutboundReply?.evidence??result.handoff?.evidence,
    relatedId:null,outcome:state,occurredAt:at});
  return state==='DRAFT'?'DRAFT':state==='QUEUED'?'QUEUE':'DONE';
 }
 async review(decisionId:string,raw:unknown,actor:ReplyOperator){
  this.authorize(actor);const command=z.object({expectedPolicyRevision:z.number().int().nonnegative(),expectedOwnershipRevision:z.number().int().nonnegative(),approve:z.boolean()}).strict().parse(raw);
  return this.persistence.database.transaction(async tx=>{
   const p=await this.lock(tx);
   const d=(await tx.query<Decision>(`SELECT ${columns} FROM whatsapp_reply_decisions WHERE id=$1 AND connection_id=$2`,[decisionId,this.connectionId])).rows[0];
   if(!d) throw new ReplyPolicyError('DRAFT_NOT_FOUND');
   const owner=(await tx.query<{mode:string;revision:number}>(`SELECT o.owner_mode AS mode,o.revision FROM whatsapp_conversation_ownership o JOIN whatsapp_conversations c ON c.id=o.conversation_id WHERE o.conversation_id=$1 AND c.connection_id=$2 AND c.company_id=$3 FOR UPDATE`,[d.conversationId,this.connectionId,this.companyId])).rows[0];
   const reviewModes=this.approvalGuard?['HUMAN_APPROVAL','WORKFLOW_AUTO','AI_AUTO']:['HUMAN_APPROVAL','WORKFLOW_AUTO'];
   if(!owner || owner.mode!=='AI'||owner.revision!==command.expectedOwnershipRevision||owner.revision!==d.ownershipRevision||p.revision!==command.expectedPolicyRevision||p.revision!==d.policyRevision||!reviewModes.includes(p.mode)||await this.brain(tx,this.companyId)!==d.brainStamp) throw new ReplyPolicyError('STALE_OR_HUMAN_OWNED_DRAFT');
   if(d.status!=='DRAFT') throw new ReplyPolicyError('DRAFT_ALREADY_REVIEWED');
   if(command.approve){
    if(!d.text) throw new ReplyPolicyError('DRAFT_EMPTY');
    const intentId=this.persistence.id(),at=this.persistence.now();
    await tx.query(`INSERT INTO whatsapp_outbound_intents(id,conversation_id,source_event_id,idempotency_key,recipient_wa_id,text_content,status,created_at,updated_at,ownership_revision,reply_decision_id,actor_reference) SELECT $1,d.conversation_id,d.source_event_id,$2,ct.wa_id,d.text_content,'PENDING',$3,$3,d.ownership_revision,d.id,$4 FROM whatsapp_reply_decisions d JOIN whatsapp_conversations c ON c.id=d.conversation_id JOIN whatsapp_contacts ct ON ct.id=c.contact_id WHERE d.id=$5`,[intentId,`approved-reply:${decisionId}`,at,actor.reference,decisionId]);
    const evidence=await readGroundingEvidence(tx,'reply_decision',decisionId,'WHATSAPP_REPLY_GROUNDING_EVIDENCE');
    await persistGroundingEvidence(tx,{aggregateType:'outbound_intent',aggregateId:intentId,
      eventType:'WHATSAPP_OUTBOUND_GROUNDING_EVIDENCE',evidence:evidence??undefined,relatedId:decisionId,
      ownershipRevision:d.ownershipRevision,outcome:'APPROVED',occurredAt:at});
   }
   await tx.query(`UPDATE whatsapp_reply_decisions SET status=$2,reviewed_by=$3,updated_at=$4 WHERE id=$1`,[decisionId,command.approve?'APPROVED':'REJECTED',actor.reference,this.persistence.now()]);
   await this.audit(tx,command.approve?'APPROVED':'REJECTED',p.revision,actor.reference,decisionId);
   return {status:command.approve?'APPROVED':'REJECTED'};
  });
 }
 async dispatchAllowed(tx:SqlExecutor,intentId:string,policy:ReplyPolicySnapshot):Promise<boolean>{
  if(policy.mode==='OFF')return false;
  const row=(await tx.query<{actor:string;decisionId:string|null;policyRevision:number|null;brainStamp:string|null;status:string|null;mode:string|null}>(`SELECT i.actor,i.reply_decision_id AS "decisionId",d.policy_revision AS "policyRevision",d.brain_stamp AS "brainStamp",d.status,d.mode FROM whatsapp_outbound_intents i LEFT JOIN whatsapp_reply_decisions d ON d.id=i.reply_decision_id WHERE i.id=$1`,[intentId])).rows[0];
  if(!row)return false;
  if(row.actor==='HUMAN')return true; // Existing HUMAN ownership/window checks still mandatory.
  return row.decisionId!==null&&row.policyRevision===policy.revision&&row.mode===policy.mode&&['QUEUED','APPROVED'].includes(row.status??'')&&row.brainStamp===await this.brain(tx,this.companyId);
 }
 async history(conversationId:string,actor:ReplyOperator){this.authorize(actor);return (await this.persistence.database.query(`SELECT ${columns} FROM whatsapp_reply_decisions WHERE connection_id=$1 AND conversation_id=$2 ORDER BY created_at,id LIMIT 100`,[this.connectionId,conversationId])).rows;}
 private async audit(tx:SqlExecutor,action:string,revision:number,reference:string,decisionId:string|null=null,details:Record<string,string>={}){await tx.query(`INSERT INTO whatsapp_reply_policy_audit(id,connection_id,decision_id,action,revision,actor_reference,occurred_at,details) VALUES($1,$2,$3,$4,$5,$6,$7,$8::jsonb)`,[this.persistence.id(),this.connectionId,decisionId,action,revision,reference,this.persistence.now(),JSON.stringify(details)]);}
}
