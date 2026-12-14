import { createHash } from "node:crypto";

import type { SqlExecutor } from "../../database/database.js";
import { assertNoSecrets } from "../../core/agent-runtime/secret-guard.js";
import {
  SalesProductionChannelResultSchema,
  type SalesProductionChannelPort,
} from "../sales-consultant/production-channel-port.js";
import {
  NormalizedWhatsAppEventSchema,
  type NormalizedWhatsAppMessage,
  type NormalizedWhatsAppStatus,
  type WhatsAppOwnerMode,
} from "../../schemas/whatsapp/v1/channel.schema.js";
import { markWebhookEvent, WhatsAppChannelPersistence } from "./persistence.js";
import type { WhatsAppReplyPolicy, ReplyPlan, ReplyPolicySnapshot } from './reply-policy.js';
import { ownerActiveBrainSalesFailureEvidence } from "../sales-consultant/owner-active-brain-whatsapp-sales-port.js";
import { persistGroundingEvidence } from "./grounding-evidence.js";
import type { GroundingEvidence } from "../sales-consultant/production-channel-port.js";

interface OwnershipRow {
  conversationId: string;
  companyId: string;
  ownerMode: WhatsAppOwnerMode;
  revision: number;
  handoffReason: string | null;
}

export class WhatsAppChannelError extends Error {
  constructor(readonly code: string) {
    super("WhatsApp channel operation could not be completed.");
    this.name = "WhatsAppChannelError";
  }
}

export type WhatsAppProcessResult =
  | { status: "DEFERRED"; eventId: string }
  | { status: "PROCESSED"; eventId: string; outcome: string; conversationId?: string }
  | { status: "REPLAYED"; eventId: string }
  | { status: "FAILED" | "DEAD_LETTER"; eventId: string; errorCode: string };

interface PreparedSalesTurn {
  replyPlan?: ReplyPlan;
  salesInput: Parameters<SalesProductionChannelPort["processInboundCustomerMessage"]>[0];
  event: NormalizedWhatsAppMessage;
  eventId: string;
  conversationId: string;
}

export class WhatsAppProductionChannelCore {
  constructor(
    readonly persistence: WhatsAppChannelPersistence,
    readonly sales: SalesProductionChannelPort,
    readonly receiveOnly = false,
    readonly replyPolicy?: WhatsAppReplyPolicy,
    readonly aiRecipientAllowed?: (recipientWaId: string) => boolean,
  ) {}

  async process(eventId: string): Promise<WhatsAppProcessResult> {
    const prepared = await this.persistence.database.transaction(async (transaction) => {
      const stored = await transaction.query<{
        processingStatus: "CLAIMED" | "PROCESSED" | "FAILED" | "DEAD_LETTER";
        normalizedEvent: unknown;
        failureCode: string | null;
      }>(
        `SELECT processing_status AS "processingStatus",normalized_event AS "normalizedEvent",failure_code AS "failureCode"
         FROM whatsapp_webhook_events WHERE id=$1 FOR UPDATE`,
        [eventId],
      );
      const row = stored.rows[0];
      if (!row) return { status: "DEAD_LETTER", eventId, errorCode: "EVENT_NOT_FOUND" };
      if (row.processingStatus !== "CLAIMED") return { status: "REPLAYED", eventId };
      if (row.failureCode === "SALES_PREPARING") return { status: "REPLAYED", eventId };
      const event = NormalizedWhatsAppEventSchema.parse(row.normalizedEvent);
      const connection = await transaction.query<{ id: string; companyId: string; wabaId: string }>(
        `SELECT id,company_id AS "companyId",waba_id AS "wabaId"
         FROM whatsapp_channel_connections WHERE phone_number_id=$1`,
        [event.account.phoneNumberId],
      );
      const channel = connection.rows[0];
      if (!channel) {
        await markWebhookEvent(transaction, eventId, "DEAD_LETTER", this.persistence.now(), "UNKNOWN_PHONE_NUMBER_ID");
        return { status: "DEAD_LETTER", eventId, errorCode: "UNKNOWN_PHONE_NUMBER_ID" };
      }
      if (channel.wabaId !== event.account.wabaId) {
        await markWebhookEvent(transaction, eventId, "DEAD_LETTER", this.persistence.now(), "WABA_SCOPE_MISMATCH");
        return { status: "DEAD_LETTER", eventId, errorCode: "WABA_SCOPE_MISMATCH" };
      }
      if (this.replyPolicy && (channel.id!==this.replyPolicy.connectionId || channel.companyId!==this.replyPolicy.companyId)) {
        await markWebhookEvent(transaction,eventId,'DEAD_LETTER',this.persistence.now(),'REPLY_CONNECTION_SCOPE_MISMATCH');
        return {status:'DEAD_LETTER',eventId,errorCode:'REPLY_CONNECTION_SCOPE_MISMATCH'};
      }
      const policy = this.replyPolicy && event.kind==='MESSAGE' ? await this.replyPolicy.lock(transaction) : undefined;
      await transaction.query(
        "UPDATE whatsapp_webhook_events SET connection_id=$2,updated_at=$3 WHERE id=$1",
        [eventId, channel.id, this.persistence.now()],
      );
      return event.kind === "STATUS"
        ? this.processStatus(transaction, eventId, channel.id, event)
        : this.processMessage(transaction, eventId, channel, event, policy);
    });
    if (!("salesInput" in prepared)) return prepared as WhatsAppProcessResult;
    // Durable inbound commit precedes reasoning. Never hold ownership or a
    // PGlite transaction across a provider call: Human takeover must not wait.
    let result;
    try {
      result = SalesProductionChannelResultSchema.parse(prepared.replyPlan?.result ?? await this.sales.processInboundCustomerMessage(prepared.salesInput));
      assertNoSecrets(result, "WhatsApp Sales channel result", this.persistence.sensitiveValues());
    } catch (error) {
      const failure=ownerActiveBrainSalesFailureEvidence(error);
      const failureCode=failure?.code??"SALES_PORT_FAILURE";
      await this.persistence.database.transaction(async tx => {
        await markWebhookEvent(tx,eventId,'FAILED',this.persistence.now(),failureCode);
        if(prepared.replyPlan) await tx.query(`UPDATE whatsapp_reply_decisions SET status='FAILED',updated_at=$2 WHERE id=$1 AND status='PREPARING'`,[prepared.replyPlan.decisionId,this.persistence.now()]);
      });
      return { status: "FAILED", eventId, errorCode: failureCode };
    }
    return this.persistence.database.transaction(async transaction => {
      if (this.replyPolicy) await this.replyPolicy.lock(transaction);
      const ownership = await this.lockOwnership(transaction, prepared.conversationId);
      if (ownership.ownerMode !== "AI" || ownership.revision !== prepared.salesInput.ownership.revision) {
        await markWebhookEvent(transaction, eventId, "PROCESSED", this.persistence.now(), "OWNER_CHANGED_DURING_PREPARATION");
        if(prepared.replyPlan) await transaction.query(`UPDATE whatsapp_reply_decisions SET status='STALE',updated_at=$2 WHERE id=$1`,[prepared.replyPlan.decisionId,this.persistence.now()]);
        return { status: "PROCESSED", eventId, outcome: "AI_STOPPED_BY_OWNER", conversationId: prepared.conversationId };
      }
      return this.completeSalesTurn(transaction, prepared, ownership, result);
    });
  }

  private async processStatus(
    transaction: SqlExecutor,
    eventId: string,
    connectionId: string,
    event: NormalizedWhatsAppStatus,
  ): Promise<WhatsAppProcessResult> {
    const intent = await transaction.query<{ id: string; deliveryStatus: string | null }>(
      `SELECT i.id,i.delivery_status AS "deliveryStatus" FROM whatsapp_outbound_intents i
       JOIN whatsapp_conversations c ON c.id=i.conversation_id
       WHERE i.meta_message_id=$1 AND c.connection_id=$2 FOR UPDATE OF i`,
      [event.status.metaMessageId, connectionId],
    );
    const outbound = intent.rows[0];
    if (!outbound) {
      await markWebhookEvent(transaction, eventId, "DEAD_LETTER", this.persistence.now(), "UNKNOWN_META_MESSAGE_ID");
      return { status: "DEAD_LETTER", eventId, errorCode: "UNKNOWN_META_MESSAGE_ID" };
    }
    await transaction.query(
      `INSERT INTO whatsapp_delivery_status_events (
        id,webhook_event_id,outbound_intent_id,meta_message_id,delivery_status,
        status_timestamp,failure_code,created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (webhook_event_id) DO NOTHING`,
      [this.persistence.id(), eventId, outbound.id, event.status.metaMessageId,
        event.status.deliveryStatus, event.occurredAt, event.status.failureCode, this.persistence.now()],
    );
    const rank: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };
    if (!outbound.deliveryStatus || rank[event.status.deliveryStatus]! >= rank[outbound.deliveryStatus]!) {
      await transaction.query(
        `UPDATE whatsapp_outbound_intents SET delivery_status=$2,updated_at=$3,
          last_error_code=CASE WHEN $2='failed' THEN COALESCE($4,'DELIVERY_FAILED') ELSE last_error_code END
         WHERE id=$1`,
        [outbound.id, event.status.deliveryStatus, this.persistence.now(), event.status.failureCode],
      );
    }
    await markWebhookEvent(transaction, eventId, "PROCESSED", this.persistence.now());
    return { status: "PROCESSED", eventId, outcome: "STATUS_RECONCILED" };
  }

  private async processMessage(
    transaction: SqlExecutor,
    eventId: string,
    channel: { id: string; companyId: string },
    event: NormalizedWhatsAppMessage,
    policy?: ReplyPolicySnapshot,
  ): Promise<WhatsAppProcessResult | PreparedSalesTurn> {
    if (event.source === "HUMAN_PHONE_ECHO") {
      if (this.receiveOnly) {
        await markWebhookEvent(transaction, eventId, "DEAD_LETTER", this.persistence.now(), "PURE_CLOUD_ECHO_NOT_SUPPORTED");
        return { status: "DEAD_LETTER", eventId, errorCode: "PURE_CLOUD_ECHO_NOT_SUPPORTED" };
      }
      return this.processHumanPhoneEcho(transaction, eventId, channel, event);
    }
    const at = this.persistence.now();
    const contactId = this.persistence.id();
    await transaction.query(
      `INSERT INTO whatsapp_contacts (id,connection_id,wa_id,display_name,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5,$5) ON CONFLICT (connection_id,wa_id) DO UPDATE SET
       display_name=COALESCE(EXCLUDED.display_name,whatsapp_contacts.display_name),updated_at=EXCLUDED.updated_at`,
      [contactId, channel.id, event.customer.waId, event.customer.displayName, at],
    );
    const contact = await transaction.query<{ id: string }>(
      "SELECT id FROM whatsapp_contacts WHERE connection_id=$1 AND wa_id=$2",
      [channel.id, event.customer.waId],
    );
    const resolvedContactId = contact.rows[0]?.id;
    if (!resolvedContactId) throw new WhatsAppChannelError("CONTACT_RESOLUTION_FAILED");

    const conversationId = this.persistence.id();
    await transaction.query(
      `INSERT INTO whatsapp_conversations (id,company_id,connection_id,contact_id,created_at,updated_at)
       VALUES ($1,$2,$3,$4,$5,$5) ON CONFLICT (connection_id,contact_id) DO UPDATE SET updated_at=EXCLUDED.updated_at`,
      [conversationId, channel.companyId, channel.id, resolvedContactId, at],
    );
    const conversation = await transaction.query<{ id: string }>(
      "SELECT id FROM whatsapp_conversations WHERE connection_id=$1 AND contact_id=$2",
      [channel.id, resolvedContactId],
    );
    const resolvedConversationId = conversation.rows[0]?.id;
    if (!resolvedConversationId) throw new WhatsAppChannelError("CONVERSATION_RESOLUTION_FAILED");
    await transaction.query(
      `INSERT INTO whatsapp_conversation_ownership (conversation_id,owner_mode,revision,updated_at)
       VALUES ($1,'AI',0,$2) ON CONFLICT (conversation_id) DO NOTHING`,
      [resolvedConversationId, at],
    );
    const ownership = await this.lockOwnership(transaction, resolvedConversationId);
    await transaction.query(
      `INSERT INTO whatsapp_channel_messages (
        id,conversation_id,source_event_id,direction,actor,external_message_id,
        message_type,text_content,context_external_message_id,occurred_at,created_at
      ) VALUES ($1,$2,$3,'INBOUND','CUSTOMER',$4,$5,$6,$7,$8,$9)
      ON CONFLICT (source_event_id) DO NOTHING`,
      [this.persistence.id(), resolvedConversationId, eventId, event.externalEventId,
        event.message.type, event.message.text, event.message.contextExternalMessageId,
        event.occurredAt, at],
    );

    if (this.receiveOnly) {
      await markWebhookEvent(transaction, eventId, "PROCESSED", at);
      return { status: "PROCESSED", eventId, outcome: "RECEIVE_ONLY_PERSISTED", conversationId: resolvedConversationId };
    }
    if (!event.message.supported || event.message.text === null) {
      await markWebhookEvent(transaction, eventId, "PROCESSED", this.persistence.now());
      return { status: "PROCESSED", eventId, outcome: "UNSUPPORTED_MESSAGE_PERSISTED", conversationId: resolvedConversationId };
    }
    if (ownership.ownerMode !== "AI") {
      await markWebhookEvent(transaction, eventId, "PROCESSED", this.persistence.now());
      return { status: "PROCESSED", eventId, outcome: "AI_STOPPED_BY_OWNER", conversationId: resolvedConversationId };
    }
    if(policy && ['OFF','HUMAN_ONLY'].includes(policy.mode)){
      await markWebhookEvent(transaction,eventId,'PROCESSED',at,`REPLY_MODE_${policy.mode}`);
      return {status:'PROCESSED',eventId,outcome:`REPLY_MODE_${policy.mode}`,conversationId:resolvedConversationId};
    }
    // A reply policy never implies recipient admission. Persist the customer
    // message for Inbox/CRM, but fail closed before a decision, SALES_PREPARING,
    // or any Provider call unless the exact-recipient gate is installed.
    if (policy && !this.aiRecipientAllowed?.(event.customer.waId)) {
      await markWebhookEvent(transaction,eventId,'PROCESSED',at,'AI_RECIPIENT_NOT_ALLOWED');
      return {status:'PROCESSED',eventId,outcome:'AI_RECIPIENT_NOT_ALLOWED',conversationId:resolvedConversationId};
    }

    const preparing = await transaction.query(
      `SELECT e.id FROM whatsapp_webhook_events e JOIN whatsapp_channel_messages m ON m.source_event_id=e.id
       WHERE m.conversation_id=$1 AND e.id<>$2 AND e.processing_status='CLAIMED' AND e.failure_code='SALES_PREPARING' LIMIT 1`,
      [resolvedConversationId,eventId]);
    if (preparing.rowCount) return { status: "DEFERRED", eventId };
    const replyPlan = this.replyPolicy && policy ? await this.replyPolicy.begin(transaction,policy,
      {eventId,conversationId:resolvedConversationId,revision:ownership.revision,text:event.message.text}) : undefined;
    await transaction.query("UPDATE whatsapp_webhook_events SET failure_code='SALES_PREPARING',updated_at=$2 WHERE id=$1",
      [eventId, this.persistence.now()]);
    return { eventId, event, conversationId: resolvedConversationId,
      ...(replyPlan?{replyPlan}:{}),
      salesInput: {
        companyId: channel.companyId,
        channelConversationId: resolvedConversationId,
        externalContactId: event.customer.waId,
        externalMessageId: event.externalEventId,
        text: event.message.text,
        occurredAt: event.occurredAt,
        ownership: { mode: "AI", revision: ownership.revision },
      } };
  }

  private async completeSalesTurn(transaction: SqlExecutor, prepared: PreparedSalesTurn, ownership: OwnershipRow,
    result: import("../sales-consultant/production-channel-port.js").SalesProductionChannelResult): Promise<WhatsAppProcessResult> {
    const { eventId, event, conversationId: resolvedConversationId } = prepared;
    const policyDisposition = prepared.replyPlan && this.replyPolicy ? await this.replyPolicy.finish(transaction,prepared.replyPlan,result) : 'QUEUE';
    if(policyDisposition==='STALE'){
      await markWebhookEvent(transaction,eventId,'PROCESSED',this.persistence.now(),'REPLY_POLICY_CHANGED');
      return {status:'PROCESSED',eventId,outcome:'REPLY_POLICY_CHANGED',conversationId:resolvedConversationId};
    }
    const digest = createHash("sha256").update(JSON.stringify(result)).digest("hex");
    await transaction.query(
      `INSERT INTO whatsapp_sales_channel_turns (
        id,webhook_event_id,conversation_id,ownership_revision,provider_calls,outcome,result_digest,created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [this.persistence.id(), eventId, resolvedConversationId, ownership.revision,
        result.providerCallCount, result.outcome, digest, this.persistence.now()],
    );

    if (result.outcome === "FAILED_SAFE") {
      await markWebhookEvent(transaction,eventId,"FAILED",this.persistence.now(),"SALES_PREPARATION_FAILED_SAFE");
      return { status:"FAILED",eventId,errorCode:"SALES_PREPARATION_FAILED_SAFE" };
    }
    if (result.outcome === "HANDOFF_REQUESTED") {
      await this.transition(transaction, ownership, "WAITING_HUMAN", "SALES",
        "sales-production-channel-port", result.handoff!.reason, this.persistence.now(),result.handoff?.evidence);
    } else if (result.outcome === "OUTBOUND_REPLY" && policyDisposition==='QUEUE') {
      const intentId=this.persistence.id(),at=this.persistence.now();
      if(prepared.replyPlan){
        await transaction.query(`INSERT INTO whatsapp_outbound_intents(id,conversation_id,source_event_id,idempotency_key,recipient_wa_id,text_content,status,created_at,updated_at,ownership_revision,reply_decision_id)
          VALUES($1,$2,$3,$4,$5,$6,'PENDING',$7,$7,$8,$9) ON CONFLICT(idempotency_key) DO NOTHING`,
          [intentId,resolvedConversationId,eventId,`whatsapp-reply:${event.dedupeKey}`,event.customer.waId,result.groundedOutboundReply!.text,at,ownership.revision,prepared.replyPlan.decisionId]);
      }else{
      await transaction.query(
        `INSERT INTO whatsapp_outbound_intents (
          id,conversation_id,source_event_id,idempotency_key,recipient_wa_id,text_content,
          status,created_at,updated_at,ownership_revision
        ) VALUES ($1,$2,$3,$4,$5,$6,'PENDING',$7,$7,$8) ON CONFLICT (idempotency_key) DO NOTHING`,
        [intentId, resolvedConversationId, eventId,
          `whatsapp-reply:${event.dedupeKey}`, event.customer.waId,
          result.groundedOutboundReply!.text, at, ownership.revision],
      );
      }
      await persistGroundingEvidence(transaction,{aggregateType:'outbound_intent',aggregateId:intentId,
        eventType:'WHATSAPP_OUTBOUND_GROUNDING_EVIDENCE',evidence:result.groundedOutboundReply?.evidence,
        relatedId:prepared.replyPlan?.decisionId??null,ownershipRevision:ownership.revision,
        outcome:'PENDING',occurredAt:at});
    }
    await markWebhookEvent(transaction, eventId, "PROCESSED", this.persistence.now());
    return { status: "PROCESSED", eventId, outcome: result.outcome, conversationId: resolvedConversationId };
  }

  private async processHumanPhoneEcho(
    transaction: SqlExecutor,
    eventId: string,
    channel: { id: string; companyId: string },
    event: NormalizedWhatsAppMessage,
  ): Promise<WhatsAppProcessResult> {
    const conversation = await transaction.query<{ id: string }>(
      `SELECT c.id FROM whatsapp_contacts contact
       JOIN whatsapp_conversations c ON c.contact_id=contact.id AND c.connection_id=contact.connection_id
       WHERE contact.connection_id=$1 AND contact.wa_id=$2`,
      [channel.id, event.customer.waId],
    );
    const conversationId = conversation.rows[0]?.id;
    if (!conversationId) {
      await markWebhookEvent(transaction, eventId, "DEAD_LETTER", this.persistence.now(), "HUMAN_ECHO_CONVERSATION_NOT_FOUND");
      return { status: "DEAD_LETTER", eventId, errorCode: "HUMAN_ECHO_CONVERSATION_NOT_FOUND" };
    }
    const ownership = await this.lockOwnership(transaction, conversationId);
    const at = this.persistence.now();
    await transaction.query(
      `INSERT INTO whatsapp_channel_messages (
        id,conversation_id,source_event_id,direction,actor,external_message_id,
        message_type,text_content,context_external_message_id,occurred_at,certification_reference,created_at
      ) VALUES ($1,$2,$3,'OUTBOUND','HUMAN',$4,$5,$6,NULL,$7,$8,$9)
      ON CONFLICT (source_event_id) DO NOTHING`,
      [this.persistence.id(), conversationId, eventId, event.externalEventId, event.message.type,
        event.message.text, event.occurredAt, `META_SMB_MESSAGE_ECHO:${event.externalEventId}`, at],
    );

    if (ownership.ownerMode === "WAITING_HUMAN") {
      const inFlight = await transaction.query(
        "SELECT id FROM whatsapp_outbound_intents WHERE conversation_id=$1 AND status='IN_FLIGHT' LIMIT 1",
        [conversationId],
      );
      if (inFlight.rowCount > 0) {
        await markWebhookEvent(transaction, eventId, "FAILED", at, "OUTBOUND_IN_FLIGHT");
        return { status: "FAILED", eventId, errorCode: "OUTBOUND_IN_FLIGHT" };
      }
      const authorization = await this.sales.requestHumanTakeover({
        transaction,
        companyId: ownership.companyId,
        channelConversationId: conversationId,
        expectedRevision: ownership.revision,
        actorReference: `whatsapp-business-app:${event.externalEventId}`,
        reason: "COEXISTENCE_HUMAN_PHONE_MESSAGE_ECHO",
      });
      if (!authorization.authorized) {
        await markWebhookEvent(transaction, eventId, "FAILED", at, authorization.reasonCode ?? "TAKEOVER_REJECTED");
        return { status: "FAILED", eventId, errorCode: authorization.reasonCode ?? "TAKEOVER_REJECTED" };
      }
      await this.transition(transaction, ownership, "HUMAN", "HUMAN",
        `whatsapp-business-app:${event.externalEventId}`, "COEXISTENCE_HUMAN_PHONE_MESSAGE_ECHO", at);
    } else if (ownership.ownerMode === "AI") {
      await this.transition(transaction, ownership, "WAITING_HUMAN", "SYSTEM",
        `whatsapp-business-app:${event.externalEventId}`, "UNEXPECTED_COEXISTENCE_HUMAN_PHONE_MESSAGE_ECHO", at);
    }
    await transaction.query(
      `UPDATE whatsapp_outbound_intents SET status='CANCELLED_OWNER',last_error_code='HUMAN_TAKEOVER',updated_at=$2
       WHERE conversation_id=$1 AND status='PENDING'`,
      [conversationId, at],
    );
    await markWebhookEvent(transaction, eventId, "PROCESSED", at);
    return {
      status: "PROCESSED",
      eventId,
      outcome: ownership.ownerMode === "WAITING_HUMAN"
        ? "HUMAN_PHONE_ECHO_TAKEOVER_CONFIRMED"
        : ownership.ownerMode === "HUMAN"
          ? "HUMAN_PHONE_ECHO_PERSISTED"
          : "HUMAN_PHONE_ECHO_AI_STOPPED_REQUIRES_TAKEOVER",
      conversationId,
    };
  }

  async requestHumanTakeover(input: {
    companyId?: string;
    conversationId: string;
    expectedRevision: number;
    authenticatedActor: { reference: string; authenticated: true };
    reason: string;
  }): Promise<{ mode: "HUMAN" | "WAITING_HUMAN"; revision: number }> {
    if (input.authenticatedActor.authenticated !== true) throw new WhatsAppChannelError("OPERATOR_FORBIDDEN");
    return this.persistence.database.transaction(async (transaction) => {
      const ownership = await this.lockOwnership(transaction, input.conversationId);
      if (input.companyId && ownership.companyId !== input.companyId) throw new WhatsAppChannelError("CONVERSATION_NOT_FOUND");
      this.assertCommand(ownership, ownership.ownerMode === "AI" ? "AI" : "WAITING_HUMAN", input.expectedRevision, input.authenticatedActor.reference, input.reason);
      const inFlight = await transaction.query<{ status: string }>(
        "SELECT status FROM whatsapp_outbound_intents WHERE conversation_id=$1 AND status IN ('IN_FLIGHT','AMBIGUOUS') LIMIT 1",
        [input.conversationId],
      );
      if (inFlight.rowCount > 0) {
        // A sent/uncertain HTTP request cannot be recalled. Fence all NEW automation
        // immediately; do not falsely report completed HUMAN ownership yet.
        if(ownership.ownerMode==='AI') await this.transition(transaction,ownership,'WAITING_HUMAN','HUMAN',input.authenticatedActor.reference,'HUMAN_TAKEOVER_DISPATCH_UNRESOLVED',this.persistence.now());
        await transaction.query(`UPDATE whatsapp_outbound_intents SET status='CANCELLED_OWNER',last_error_code='HUMAN_TAKEOVER',updated_at=$2 WHERE conversation_id=$1 AND status='PENDING'`,[input.conversationId,this.persistence.now()]);
        return {mode:'WAITING_HUMAN',revision:ownership.revision+(ownership.ownerMode==='AI'?1:0)};
      }
      const authorization = await this.sales.requestHumanTakeover({
        transaction,
        companyId: ownership.companyId, channelConversationId: input.conversationId,
        expectedRevision: input.expectedRevision, actorReference: input.authenticatedActor.reference,
        reason: input.reason,
      });
      if (!authorization.authorized) throw new WhatsAppChannelError(authorization.reasonCode ?? "TAKEOVER_REJECTED");
      // A direct owner request still traverses the audited WAITING_HUMAN boundary.
      // The Sales port must explicitly authorize it; this is never an AI-only bypass.
      if (ownership.ownerMode === "AI") {
        await this.transition(transaction, ownership, "WAITING_HUMAN", "HUMAN",
          input.authenticatedActor.reference, input.reason, this.persistence.now());
        ownership.ownerMode = "WAITING_HUMAN";
        ownership.revision++;
      }
      await this.transition(transaction, ownership, "HUMAN", "HUMAN",
        input.authenticatedActor.reference, input.reason, this.persistence.now());
      await transaction.query(
        `UPDATE whatsapp_outbound_intents SET status='CANCELLED_OWNER',last_error_code='HUMAN_TAKEOVER',updated_at=$2
         WHERE conversation_id=$1 AND status='PENDING'`,
        [input.conversationId, this.persistence.now()],
      );
      return { mode: "HUMAN", revision: ownership.revision + 1 };
    });
  }

  async requestReturnToAi(input: {
    companyId?: string;
    conversationId: string;
    expectedRevision: number;
    authenticatedActor: { reference: string; authenticated: true };
    reason: string;
  }): Promise<{ mode: "AI"; revision: number }> {
    if (input.authenticatedActor.authenticated !== true) throw new WhatsAppChannelError("OPERATOR_FORBIDDEN");
    return this.persistence.database.transaction(async (transaction) => {
      const ownership = await this.lockOwnership(transaction, input.conversationId);
      if (input.companyId && ownership.companyId !== input.companyId) throw new WhatsAppChannelError("CONVERSATION_NOT_FOUND");
      this.assertCommand(ownership, "HUMAN", input.expectedRevision, input.authenticatedActor.reference, input.reason);
      const unresolved = await transaction.query(
        "SELECT id FROM whatsapp_outbound_intents WHERE conversation_id=$1 AND status IN ('IN_FLIGHT','AMBIGUOUS') LIMIT 1",
        [input.conversationId],
      );
      if (unresolved.rowCount > 0) throw new WhatsAppChannelError("OUTBOUND_UNRESOLVED");
      const authorization = await this.sales.requestReturnToAi({
        transaction,
        companyId: ownership.companyId, channelConversationId: input.conversationId,
        expectedRevision: input.expectedRevision, actorReference: input.authenticatedActor.reference,
        reason: input.reason,
      });
      if (!authorization.authorized) throw new WhatsAppChannelError(authorization.reasonCode ?? "RETURN_TO_AI_REJECTED");
      await transaction.query(
        `UPDATE whatsapp_outbound_intents SET status='CANCELLED_OWNER',last_error_code='RETURN_TO_AI',updated_at=$2
         WHERE conversation_id=$1 AND status='PENDING'`, [input.conversationId, this.persistence.now()],
      );
      await this.transition(transaction, ownership, "AI", "HUMAN",
        input.authenticatedActor.reference, input.reason, this.persistence.now());
      return { mode: "AI", revision: ownership.revision + 1 };
    });
  }

  private assertCommand(
    ownership: OwnershipRow,
    requiredMode: WhatsAppOwnerMode,
    expectedRevision: number,
    actorReference: string,
    reason: string,
  ): void {
    if (ownership.revision !== expectedRevision) throw new WhatsAppChannelError("STALE_OWNERSHIP_REVISION");
    if (ownership.ownerMode !== requiredMode) throw new WhatsAppChannelError("ILLEGAL_OWNER_TRANSITION");
    if (!actorReference.trim() || !reason.trim()) throw new WhatsAppChannelError("AUTHENTICATED_ACTOR_AND_REASON_REQUIRED");
  }

  private async lockOwnership(transaction: SqlExecutor, conversationId: string): Promise<OwnershipRow> {
    const result = await transaction.query<OwnershipRow>(
      `SELECT o.conversation_id AS "conversationId",c.company_id AS "companyId",
        o.owner_mode AS "ownerMode",o.revision,o.handoff_reason AS "handoffReason"
       FROM whatsapp_conversation_ownership o JOIN whatsapp_conversations c ON c.id=o.conversation_id
       WHERE o.conversation_id=$1 FOR UPDATE`,
      [conversationId],
    );
    if (!result.rows[0]) throw new WhatsAppChannelError("CONVERSATION_NOT_FOUND");
    return result.rows[0];
  }

  private async transition(
    transaction: SqlExecutor,
    current: OwnershipRow,
    target: WhatsAppOwnerMode,
    actorType: "SALES" | "HUMAN" | "SYSTEM",
    actorReference: string,
    reason: string,
    at: string,
    groundingEvidence?:GroundingEvidence,
  ): Promise<void> {
    const legal: Record<WhatsAppOwnerMode, WhatsAppOwnerMode> = {
      AI: "WAITING_HUMAN", WAITING_HUMAN: "HUMAN", HUMAN: "AI",
    };
    if (legal[current.ownerMode] !== target) throw new WhatsAppChannelError("ILLEGAL_OWNER_TRANSITION");
    const updated = await transaction.query(
      `UPDATE whatsapp_conversation_ownership SET owner_mode=$2,revision=revision+1,
        handoff_reason=CASE WHEN $2='AI' THEN NULL ELSE COALESCE($3,handoff_reason) END,updated_at=$4
       WHERE conversation_id=$1 AND revision=$5 AND owner_mode=$6 RETURNING conversation_id`,
      [current.conversationId, target, reason, at, current.revision, current.ownerMode],
    );
    if (updated.rowCount !== 1) throw new WhatsAppChannelError("STALE_OWNERSHIP_REVISION");
    await transaction.query(
      `INSERT INTO whatsapp_ownership_audit_events (
        id,conversation_id,from_owner_mode,to_owner_mode,from_revision,to_revision,
        actor_type,actor_reference,reason,occurred_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [this.persistence.id(), current.conversationId, current.ownerMode, target,
        current.revision, current.revision + 1, actorType, actorReference, reason, at],
    );
    if(groundingEvidence)await persistGroundingEvidence(transaction,{aggregateType:'conversation',
      aggregateId:current.conversationId,eventType:'WHATSAPP_HANDOFF_GROUNDING_EVIDENCE',evidence:groundingEvidence,
      relatedId:null,ownershipRevision:current.revision+1,outcome:reason,occurredAt:at});
  }
}
