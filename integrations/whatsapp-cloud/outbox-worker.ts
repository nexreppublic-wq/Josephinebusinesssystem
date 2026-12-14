import type { ApplicationDatabase } from "../../database/database.js";
import type { InjectedWhatsAppCloudApiClient, WhatsAppSendResult } from "./cloud-api-client.js";
import { WhatsAppChannelPersistence } from "./persistence.js";
import { customerServiceWindow } from "./customer-service-window.js";
import type { WhatsAppReplyPolicy } from './reply-policy.js';

interface ClaimedOutbound {
  intentId: string;
  dispatchId: string;
  conversationId: string;
  recipientWaId: string;
  textContent: string;
  attemptNumber: number;
  actor: "AI" | "HUMAN";
  actorReference: string | null;
}

export type OutboxRunResult =
  | { status: "IDLE" }
  | { status: "OUTBOUND_DISABLED" }
  | { status: "CANCELLED_OWNER"; intentId: string }
  | { status: "PERMANENT_FAILURE"; intentId: string; errorCode: "APPROVED_TEMPLATE_REQUIRED" | "CHANNEL_NOT_CONNECTED" }
  | ({ intentId: string } & WhatsAppSendResult);

export class WhatsAppOutboxWorker {
  constructor(
    readonly database: ApplicationDatabase,
    readonly persistence: WhatsAppChannelPersistence,
    readonly client: InjectedWhatsAppCloudApiClient,
    readonly workerId: string,
    readonly connectionId: string,
    readonly outboundEnabled: () => boolean = () => false,
    readonly replyPolicy?: WhatsAppReplyPolicy,
    readonly recipientAllowed: (recipient:string)=>boolean = () => false,
    // Optional separate gate for HUMAN intents. Without it, HUMAN and AI share
    // outboundEnabled/recipientAllowed exactly as before.
    readonly humanGate?: { outboundEnabled: () => boolean; recipientAllowed: (recipient:string)=>boolean },
  ) {
    if (!workerId.trim() || !connectionId.trim()) throw new Error("WHATSAPP_OUTBOX_WORKER_SCOPE_REQUIRED");
  }

  private outboundFor(actor: "AI" | "HUMAN"): boolean {
    return actor === "HUMAN" && this.humanGate ? this.humanGate.outboundEnabled() : this.outboundEnabled();
  }

  private recipientFor(actor: "AI" | "HUMAN", recipient: string): boolean {
    return actor === "HUMAN" && this.humanGate ? this.humanGate.recipientAllowed(recipient) : this.recipientAllowed(recipient);
  }

  async runOnce(): Promise<OutboxRunResult> {
    const aiOpen = this.outboundEnabled();
    const humanOpen = this.humanGate ? this.humanGate.outboundEnabled() : aiOpen;
    if (!aiOpen && !humanOpen) return { status: "OUTBOUND_DISABLED" };
    const claimed = await this.claim(aiOpen, humanOpen);
    if (claimed === null) return { status: "IDLE" };
    if ("blocked" in claimed) return claimed.result;
    const result: WhatsAppSendResult = !this.outboundFor(claimed.actor) || !this.recipientFor(claimed.actor, claimed.recipientWaId)
      ? { status: "PERMANENT_FAILURE", errorCode: "REJECTED" }
      : await this.client.sendText({ recipientWaId: claimed.recipientWaId, text: claimed.textContent });
    await this.complete(claimed, result);
    return { intentId: claimed.intentId, ...result };
  }

  private async claim(aiOpen: boolean, humanOpen: boolean): Promise<ClaimedOutbound | { blocked: true; result: OutboxRunResult } | null> {
    return this.database.transaction(async (transaction) => {
      // Same policy -> ownership -> intent lock order as preparation/review.
      const policy = this.replyPolicy ? await this.replyPolicy.lock(transaction) : undefined;
      // An intent whose actor gate is closed stays PENDING and is not selected.
      const candidate = await transaction.query<{ id: string; conversationId: string }>(
        `SELECT i.id,i.conversation_id AS "conversationId" FROM whatsapp_outbound_intents i
         JOIN whatsapp_conversations c ON c.id=i.conversation_id
         WHERE i.status='PENDING' AND c.connection_id=$1
           AND ((i.actor='HUMAN' AND $2::boolean) OR (i.actor<>'HUMAN' AND $3::boolean))
         ORDER BY i.created_at,i.id LIMIT 1`,
        [this.connectionId, humanOpen, aiOpen],
      );
      const selected = candidate.rows[0];
      if (!selected) return null;
      // Same lock order as takeover/send/resume: ownership, then outbound intent.
      const ownership = await transaction.query<{ ownerMode: string; revision: number }>(
        `SELECT owner_mode AS "ownerMode",revision FROM whatsapp_conversation_ownership
         WHERE conversation_id=$1 FOR UPDATE`,
        [selected.conversationId],
      );
      const pending = (await transaction.query<{ actor: "AI" | "HUMAN"; revision: number | null;recipient:string }>(
        `SELECT actor,ownership_revision AS revision,recipient_wa_id AS recipient FROM whatsapp_outbound_intents
         WHERE id=$1 AND status='PENDING' FOR UPDATE SKIP LOCKED`, [selected.id],
      )).rows[0];
      if (!pending) return null;
      if (!this.outboundFor(pending.actor)) return null;
      const owner = ownership.rows[0];
      if(this.replyPolicy){
        // A second dispatch must not overtake an uncertain first send, even if
        // a different inbound event legitimately created another pending reply.
        const unresolved=await transaction.query(`SELECT id FROM whatsapp_outbound_intents WHERE conversation_id=$1 AND id<>$2 AND status IN ('IN_FLIGHT','AMBIGUOUS') LIMIT 1`,[selected.conversationId,selected.id]);
        if(unresolved.rowCount)return null;
      }
      if (!owner || owner.ownerMode !== pending.actor || pending.revision !== owner.revision
          || !this.recipientFor(pending.actor, pending.recipient)
          || (policy && !await this.replyPolicy!.dispatchAllowed(transaction,selected.id,policy))) {
        await transaction.query(
          `UPDATE whatsapp_outbound_intents SET status='CANCELLED_OWNER',
            last_error_code='OWNER_NOT_AI',updated_at=$2 WHERE id=$1 AND status='PENDING'`,
          [selected.id, this.persistence.now()],
        );
        return { blocked: true as const, result: { status: "CANCELLED_OWNER" as const, intentId: selected.id } };
      }
      const connection = (await transaction.query<{ state: string }>(
        "SELECT state FROM whatsapp_channel_connections WHERE id=$1", [this.connectionId],
      )).rows[0];
      const errorCode = connection?.state !== "CONNECTED" ? "CHANNEL_NOT_CONNECTED"
        : !await customerServiceWindow(transaction, selected.conversationId, this.persistence.now()) ? "APPROVED_TEMPLATE_REQUIRED" : null;
      if (errorCode) {
        await transaction.query(
          "UPDATE whatsapp_outbound_intents SET status='PERMANENT_FAILURE',last_error_code=$2,updated_at=$3 WHERE id=$1",
          [selected.id, errorCode, this.persistence.now()],
        );
        return { blocked: true as const, result: { status: "PERMANENT_FAILURE" as const, intentId: selected.id, errorCode } };
      }
      const row = await transaction.query<{
        intentId: string;
        conversationId: string;
        recipientWaId: string;
        textContent: string;
        attemptNumber: number;
        actor: "AI" | "HUMAN";
        actorReference: string | null;
      }>(
        `UPDATE whatsapp_outbound_intents SET status='IN_FLIGHT',attempt_count=attempt_count+1,
          claimed_by=$2,claimed_at=$3,updated_at=$3 WHERE id=$1 AND status='PENDING'
         RETURNING id AS "intentId",conversation_id AS "conversationId",
           recipient_wa_id AS "recipientWaId",text_content AS "textContent",
           attempt_count AS "attemptNumber",actor,actor_reference AS "actorReference"`,
        [selected.id, this.workerId, this.persistence.now()],
      );
      const intent = row.rows[0];
      if (!intent) return null;
      const dispatchId = this.persistence.id();
      await transaction.query(
        `INSERT INTO whatsapp_outbound_dispatches (
          id,outbound_intent_id,attempt_number,status,started_at
        ) VALUES ($1,$2,$3,'STARTED',$4)`,
        [dispatchId, intent.intentId, intent.attemptNumber, this.persistence.now()],
      );
      return { ...intent, dispatchId };
    });
  }

  private async complete(claimed: ClaimedOutbound, result: WhatsAppSendResult): Promise<void> {
    await this.database.transaction(async (transaction) => {
      const current = await transaction.query<{ status: string }>(
        "SELECT status FROM whatsapp_outbound_intents WHERE id=$1 FOR UPDATE",
        [claimed.intentId],
      );
      if (current.rows[0]?.status !== "IN_FLIGHT") throw new Error("WHATSAPP_OUTBOX_CLAIM_LOST");
      const at = this.persistence.now();
      const intentStatus = result.status;
      const errorCode = result.status === "SENT" ? null : result.errorCode;
      const metaMessageId = result.status === "SENT" ? result.metaMessageId : null;
      await transaction.query(
        `UPDATE whatsapp_outbound_intents SET status=$2,meta_message_id=$3,last_error_code=$4,
          claimed_by=NULL,updated_at=$5 WHERE id=$1`,
        [claimed.intentId, intentStatus, metaMessageId, errorCode, at],
      );
      await transaction.query(
        `UPDATE whatsapp_outbound_dispatches SET status=$2,meta_message_id=$3,
          error_code=$4,finished_at=$5 WHERE id=$1 AND status='STARTED'`,
        [claimed.dispatchId, intentStatus, metaMessageId, errorCode, at],
      );
      if (result.status === "SENT") {
        await transaction.query(
          `INSERT INTO whatsapp_channel_messages (
            id,conversation_id,direction,actor,external_message_id,message_type,
            text_content,occurred_at,created_at,certification_reference
          ) VALUES ($1,$2,'OUTBOUND',$6,$3,'text',$4,$5,$5,$7)
          ON CONFLICT (conversation_id,external_message_id) DO NOTHING`,
          [this.persistence.id(), claimed.conversationId, result.metaMessageId, claimed.textContent, at,
            claimed.actor, claimed.actor === "HUMAN" ? `DASHBOARD_OPERATOR:${claimed.actorReference}` : null],
        );
      }
    });
  }
}
