import { z } from "zod";
import { assertNoSecrets } from "../../core/agent-runtime/secret-guard.js";
import { WhatsAppChannelError, WhatsAppProductionChannelCore } from "./channel-core.js";
import { customerServiceWindow } from "./customer-service-window.js";
import { readGroundingEvidence } from "./grounding-evidence.js";

const SendSchema = z.object({
  expectedRevision: z.number().int().nonnegative(),
  idempotencyKey: z.string().uuid(),
  text: z.string().trim().min(1).max(4096),
}).strict();
export interface ChannelOperator { companyId: string; reference: string; authenticated: boolean }
interface InboxRow { id: string; companyId: string; displayName: string | null; externalContactId: string;
  ownerMode: "AI" | "HUMAN" | "WAITING_HUMAN"; revision: number; handoffReason: string | null; updatedAt: string | Date }
type DashboardOutboundRow={replyDecisionId?:string|null;status:string;[key:string]:unknown};
type DashboardDecisionRow={id:string;status:string;[key:string]:unknown};

/** Read-model only: preserve the immutable decision audit while showing the
 * terminal delivery state already proven by its linked outbound intent. */
export function decisionDeliveryView(decisions:readonly DashboardDecisionRow[],outbound:readonly DashboardOutboundRow[]){
  const outboundByDecision=new Map(outbound.filter(row=>row.replyDecisionId).map(row=>[row.replyDecisionId!,row]));
  return decisions.map(decision=>{
    const delivered=outboundByDecision.get(decision.id);
    if(!delivered)return decision;
    if(delivered.status==='SENT')return {...decision,status:'SENT'};
    if(['FAILED','CANCELLED_OWNER','CANCELLED_STALE'].includes(delivered.status))return {...decision,status:'FAILED'};
    return decision;
  });
}

/** Explicit dependency injection only. No env-token discovery or auto-connection. */
export class WhatsAppDashboardChannelService {
  constructor(readonly core: WhatsAppProductionChannelCore, readonly companyId: string, readonly connectionId: string,
    readonly outboundEnabled: () => boolean = () => false,
    readonly recipientAllowed: (recipient: string) => boolean = () => false,
    readonly controlledHumanEnabled: () => boolean = () => false) {
    if (!companyId || !connectionId) throw new WhatsAppChannelError("CHANNEL_SCOPE_REQUIRED");
  }
  private authorize(actor: ChannelOperator) {
    if (!actor.authenticated || !actor.reference.trim() || actor.companyId !== this.companyId) {
      throw new WhatsAppChannelError("OPERATOR_FORBIDDEN");
    }
  }
  async inbox(actor: ChannelOperator) {
    this.authorize(actor);
    return (await this.core.persistence.database.query<InboxRow>(
      `SELECT c.id,c.company_id AS "companyId",contact.display_name AS "displayName",contact.wa_id AS "externalContactId",
       o.owner_mode AS "ownerMode",o.revision,o.handoff_reason AS "handoffReason",c.updated_at AS "updatedAt"
       FROM whatsapp_conversations c JOIN whatsapp_contacts contact ON contact.id=c.contact_id AND contact.connection_id=c.connection_id
       JOIN whatsapp_conversation_ownership o ON o.conversation_id=c.id
       JOIN whatsapp_channel_connections channel ON channel.id=c.connection_id AND channel.company_id=c.company_id
       WHERE c.company_id=$1 AND c.connection_id=$2 ORDER BY c.updated_at DESC,c.id`,
      [this.companyId, this.connectionId],
    )).rows;
  }
  async conversation(id: string, actor: ChannelOperator) {
    const found = (await this.inbox(actor)).find(row => row.id === id);
    if (!found) throw new WhatsAppChannelError("CONVERSATION_NOT_FOUND");
    const db = this.core.persistence.database;
    const messages = (await db.query(
      `SELECT direction,actor,text_content AS text,occurred_at AS "occurredAt" FROM whatsapp_channel_messages
       WHERE conversation_id=$1 ORDER BY occurred_at,created_at,id`, [id],
    )).rows;
    const outbound = (await db.query(
      `SELECT id,actor,text_content AS text,status,delivery_status AS "deliveryStatus",last_error_code AS "errorCode",
       reply_decision_id AS "replyDecisionId",
       CASE WHEN actor='HUMAN' THEN right(idempotency_key,36) END AS "clientRequestId",
       created_at AS "createdAt" FROM whatsapp_outbound_intents WHERE conversation_id=$1 ORDER BY created_at,id`, [id],
    )).rows;
    const outboundWithGrounding = await Promise.all(outbound.map(async (row: Record<string, unknown>) => {
      if (row.actor !== "AI" || typeof row.id !== "string") return row;
      const evidence = await readGroundingEvidence(db, "outbound_intent", row.id, "WHATSAPP_OUTBOUND_GROUNDING_EVIDENCE");
      return { ...row, groundingSourceRefs: (evidence?.sourceRefs ?? []).map(key => ({
        key,
        verification: evidence?.verification[key] ?? "NOT_VERIFIED",
      })) };
    }));
    const handoffSignals = (await db.query(
      `SELECT s.signal_id AS "signalId",s.handoff_id AS "handoffId",s.signal_type AS type,s.state
       FROM sales_mandatory_signal_instances s JOIN whatsapp_conversations c
       ON c.company_id=s.company_id AND c.sales_conversation_id=s.conversation_id WHERE c.id=$1`, [id])).rows;
    const processing = (await db.query(
      `SELECT e.processing_status AS status,e.failure_code AS "errorCode",e.updated_at AS "updatedAt"
       FROM whatsapp_channel_messages m JOIN whatsapp_webhook_events e ON e.id=m.source_event_id
       WHERE m.conversation_id=$1 AND (e.processing_status IN ('CLAIMED','FAILED','DEAD_LETTER') OR e.failure_code IS NOT NULL)
       ORDER BY e.claimed_at,e.id`, [id])).rows;
    const rawDecisions=this.core.replyPolicy ? await this.core.replyPolicy.history(id,actor) as DashboardDecisionRow[] : [];
    const decisions=decisionDeliveryView(rawDecisions,outboundWithGrounding as DashboardOutboundRow[]);
    const controlledHuman = this.controlledHumanEnabled();
    return { ...found, messages, outbound: outboundWithGrounding, handoffSignals, processing, decisions,
      receiveOnly: this.core.receiveOnly && !controlledHuman, controlledHuman,
      outboundEnabled: this.outboundEnabled(),
      freeFormWindowOpen: await customerServiceWindow(db, id, this.core.persistence.now()) };
  }
  async takeover(id: string, expectedRevision: number, actor: ChannelOperator) {
    await this.conversation(id, actor);
    return this.core.requestHumanTakeover({ companyId: this.companyId, conversationId: id, expectedRevision,
      authenticatedActor: { authenticated: true, reference: actor.reference }, reason: "DASHBOARD_HUMAN_TAKEOVER" });
  }
  async resume(id: string, expectedRevision: number, reason: string, actor: ChannelOperator) {
    await this.conversation(id, actor);
    if (this.core.receiveOnly && !this.controlledHumanEnabled()) throw new WhatsAppChannelError("RECEIVE_ONLY_AI_DISABLED");
    assertNoSecrets({ reason }, "Dashboard Resume AI", this.core.persistence.sensitiveValues());
    const preparing = await this.core.persistence.database.query(
      `SELECT e.id FROM whatsapp_webhook_events e JOIN whatsapp_channel_messages m ON m.source_event_id=e.id
       WHERE m.conversation_id=$1 AND e.processing_status='CLAIMED' AND e.failure_code='SALES_PREPARING' LIMIT 1`, [id]);
    if (preparing.rowCount) throw new WhatsAppChannelError("AI_PREPARATION_UNRESOLVED");
    return this.core.requestReturnToAi({ companyId: this.companyId, conversationId: id, expectedRevision, reason,
      authenticatedActor: { authenticated: true, reference: actor.reference } });
  }
  async resolveHandoff(id: string, input: { expectedRevision: number; signalId: string; handoffId: string; reason: string }, actor: ChannelOperator) {
    await this.conversation(id, actor);
    assertNoSecrets(input, "Dashboard Human resolution", this.core.persistence.sensitiveValues());
    await this.core.persistence.database.transaction(async transaction => {
      const owner = (await transaction.query<{ mode: string; revision: number }>(
        "SELECT owner_mode AS mode,revision FROM whatsapp_conversation_ownership WHERE conversation_id=$1 FOR UPDATE", [id])).rows[0];
      if (owner?.mode !== "HUMAN" || owner.revision !== input.expectedRevision) throw new WhatsAppChannelError("HUMAN_OWNERSHIP_REQUIRED");
      if (!this.core.sales.resolveHumanHandoff) throw new WhatsAppChannelError("SALES_RESOLUTION_NOT_AVAILABLE");
      await this.core.sales.resolveHumanHandoff({ transaction, companyId: this.companyId, channelConversationId: id, ...input });
    });
    return { status: "RESOLVED_BY_HUMAN" };
  }
  async send(id: string, raw: unknown, actor: ChannelOperator) {
    this.authorize(actor);
    const input = SendSchema.parse(raw);
    if (!this.outboundEnabled()) throw new WhatsAppChannelError("OUTBOUND_DISABLED");
    assertNoSecrets(input, "Dashboard Human send", this.core.persistence.sensitiveValues());
    return this.core.persistence.database.transaction(async tx => {
      if(this.core.replyPolicy && (await this.core.replyPolicy.lock(tx)).mode==='OFF') throw new WhatsAppChannelError('REPLY_MODE_OFF');
      const row = (await tx.query<{ mode: string; revision: number; waId: string; state: string }>(
        `SELECT o.owner_mode AS mode,o.revision,contact.wa_id AS "waId",channel.state
         FROM whatsapp_conversation_ownership o JOIN whatsapp_conversations c ON c.id=o.conversation_id
         JOIN whatsapp_contacts contact ON contact.id=c.contact_id AND contact.connection_id=c.connection_id
         JOIN whatsapp_channel_connections channel ON channel.id=c.connection_id AND channel.company_id=c.company_id
         WHERE c.id=$1 AND c.company_id=$2 AND c.connection_id=$3 FOR UPDATE OF o`,
        [id, this.companyId, this.connectionId],
      )).rows[0];
      if (!row) throw new WhatsAppChannelError("CONVERSATION_NOT_FOUND");
      const key = `dashboard-human:${this.companyId}:${input.idempotencyKey}`;
      const prior = (await tx.query<{ id: string; conversationId: string; text: string; actorReference: string; status: string }>(
        `SELECT id,conversation_id AS "conversationId",text_content AS text,actor_reference AS "actorReference",status
         FROM whatsapp_outbound_intents WHERE idempotency_key=$1`, [key],
      )).rows[0];
      if (prior) {
        if (prior.conversationId !== id || prior.text !== input.text || prior.actorReference !== actor.reference) {
          throw new WhatsAppChannelError("IDEMPOTENCY_BINDING_MISMATCH");
        }
        return { intentId: prior.id, status: prior.status, replayed: true };
      }
      if (row.state !== "CONNECTED") throw new WhatsAppChannelError("CHANNEL_NOT_CONNECTED");
      if (!this.recipientAllowed(row.waId)) throw new WhatsAppChannelError("RECIPIENT_NOT_ALLOWED");
      if (row.mode !== "HUMAN") throw new WhatsAppChannelError("HUMAN_OWNERSHIP_REQUIRED");
      if (row.revision !== input.expectedRevision) throw new WhatsAppChannelError("STALE_OWNERSHIP_REVISION");
      const unresolved = await tx.query(
        "SELECT id FROM whatsapp_outbound_intents WHERE conversation_id=$1 AND status IN ('IN_FLIGHT','AMBIGUOUS') LIMIT 1", [id],
      );
      if (unresolved.rowCount) throw new WhatsAppChannelError("OUTBOUND_UNRESOLVED");
      if (!await customerServiceWindow(tx, id, this.core.persistence.now())) {
        // Never turn arbitrary text into an "approved" template. An explicit verified
        // template catalog + Human approval is required before adding template sends.
        throw new WhatsAppChannelError("APPROVED_TEMPLATE_REQUIRED");
      }
      const intentId = this.core.persistence.id(), at = this.core.persistence.now();
      await tx.query(
        `INSERT INTO whatsapp_outbound_intents (id,conversation_id,idempotency_key,recipient_wa_id,text_content,
         status,actor,actor_reference,ownership_revision,created_at,updated_at)
         VALUES($1,$2,$3,$4,$5,'PENDING','HUMAN',$6,$7,$8,$8)`,
        [intentId, id, key, row.waId, input.text, actor.reference, row.revision, at],
      );
      return { intentId, status: "PENDING", replayed: false };
    });
  }
}
