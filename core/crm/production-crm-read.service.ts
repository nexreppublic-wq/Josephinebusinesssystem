import type { ApplicationDatabase } from "../../database/database.js";

type JsonMap = Record<string, any>;

function first(...values: unknown[]) {
  return values.find(value => value !== undefined && value !== null && value !== "") ?? null;
}

function latestTimestamp(messages: JsonMap[], fallback: string) {
  const value = [...messages].reverse().map(message => first(message.timestamp, message.created_at, message.createdAt)).find(Boolean);
  return typeof value === "string" ? value : fallback;
}

export class ProductionCrmReadService {
  constructor(private readonly database: ApplicationDatabase, private readonly companyId?: string,
    private readonly replyPolicyConnectionId?: string) {}

  async list() {
    const rows = (await this.database.query<JsonMap>(
      `SELECT company_id AS "companyId",conversation_id AS "conversationId",contact_id AS "contactId",
        external_contact_id AS "externalContactId",display_name AS "displayName",source,revision,
        owner_mode AS "ownerMode",snapshot,updated_at::text AS "updatedAt"
       FROM sales_runtime_snapshots s WHERE source='STUDENT_RUNTIME'
       AND ($1::text IS NULL OR company_id=$1)
       AND NOT EXISTS (SELECT 1 FROM whatsapp_conversations c WHERE c.company_id=s.company_id AND c.sales_conversation_id=s.conversation_id)
       ORDER BY updated_at DESC,conversation_id`, [this.companyId ?? null])).rows;
    return [...rows.map(row => this.#toRecord(row)), ...await this.#whatsappRecords()];
  }

  async detail(conversationId: string) {
    const whatsapp = (await this.#whatsappRecords(conversationId))[0];
    if (whatsapp) return whatsapp;
    const row = (await this.database.query<JsonMap>(
      `SELECT company_id AS "companyId",conversation_id AS "conversationId",contact_id AS "contactId",
        external_contact_id AS "externalContactId",display_name AS "displayName",source,revision,
        owner_mode AS "ownerMode",snapshot,updated_at::text AS "updatedAt"
       FROM sales_runtime_snapshots WHERE source='STUDENT_RUNTIME' AND conversation_id=$1
       AND ($2::text IS NULL OR company_id=$2)`, [conversationId, this.companyId ?? null])).rows[0];
    return row ? this.#toRecord(row, true) : null;
  }

  async #whatsappRecords(id?: string) {
    const rows = (await this.database.query<JsonMap>(
      `SELECT c.company_id AS "companyId",c.id::text AS "conversationId",c.contact_id::text AS "contactId",
       contact.wa_id AS "externalContactId",contact.display_name AS "displayName",'WHATSAPP_CLOUD' AS source,
       o.revision,o.owner_mode AS "ownerMode",o.handoff_reason AS "handoffReason",s.snapshot,c.updated_at::text AS "updatedAt",c.created_at::text AS "createdAt"
       FROM whatsapp_conversations c JOIN whatsapp_contacts contact ON contact.id=c.contact_id AND contact.connection_id=c.connection_id
       JOIN whatsapp_conversation_ownership o ON o.conversation_id=c.id
       LEFT JOIN sales_runtime_snapshots s ON s.company_id=c.company_id AND s.conversation_id=c.sales_conversation_id
       WHERE ($1::text IS NULL OR c.company_id=$1) AND ($2::text IS NULL OR c.id::text=$2)
       ORDER BY c.updated_at DESC,c.id`, [this.companyId ?? null, id ?? null])).rows;
    return Promise.all(rows.map(async row => {
      const record = this.#toRecord(row, Boolean(id));
      const messages = (await this.database.query<JsonMap>(
        `SELECT id::text AS message_id,direction,actor,text_content AS text,occurred_at::text AS timestamp
         FROM whatsapp_channel_messages WHERE conversation_id=$1 ORDER BY occurred_at,created_at,id`, [row.conversationId])).rows;
      const reply = this.replyPolicyConnectionId ? (await this.database.query<JsonMap>(
        `SELECT p.mode AS "replyMode",p.revision AS "replyPolicyRevision",
          (SELECT d.status FROM whatsapp_reply_decisions d WHERE d.conversation_id=c.id AND d.connection_id=c.connection_id ORDER BY d.created_at DESC,d.id DESC LIMIT 1) AS "replyStatus",
          (SELECT i.delivery_status FROM whatsapp_outbound_intents i WHERE i.conversation_id=c.id ORDER BY i.created_at DESC,i.id DESC LIMIT 1) AS "deliveryStatus"
         FROM whatsapp_conversations c LEFT JOIN whatsapp_reply_policies p ON p.connection_id=c.connection_id
         WHERE c.id=$1 AND c.connection_id=$2 AND c.company_id=$3`,
        [row.conversationId,this.replyPolicyConnectionId,this.companyId??null])).rows[0] : undefined;
      return { ...record, source: "WHATSAPP_CLOUD", createdAt: row.createdAt,
        ...(reply ? {replyMode:reply.replyMode??'OFF',replyStatus:reply.replyStatus??'NO_REPLY',deliveryStatus:reply.deliveryStatus??null} : {}),
        lastContact: latestTimestamp(messages, row.updatedAt),
        ...(id ? { messages } : {}) };
    }));
  }

  #toRecord(row: JsonMap, includeTimeline = false) {
    const snapshot = row.snapshot ?? {};
    const state = snapshot.state ?? snapshot;
    const messages = Array.isArray(snapshot.messages) ? snapshot.messages : Array.isArray(state.messages) ? state.messages : [];
    const handoffs = Array.isArray(snapshot.handoffs) ? snapshot.handoffs : Array.isArray(state.handoffs) ? state.handoffs : [];
    const followups = Array.isArray(snapshot.followups) ? snapshot.followups : Array.isArray(state.followups) ? state.followups : [];
    const qualification = first(state.qualification_evidence, state.qualificationEvidence, snapshot.qualificationEvidence);
    const lastHandoff = handoffs.at(-1) ?? null;
    const nextFollowup = [...followups].reverse().find((item: JsonMap) => !["CANCELLED", "COMPLETED"].includes(String(item.status ?? ""))) ?? null;
    const leadStage = String(first(state.lead_stage, state.leadStage, "NEW"));
    const outcome = String(first(state.outcome, snapshot.outcome, "OPEN"));
    const createdAt = String(first(messages[0]?.timestamp, messages[0]?.created_at, state.created_at, row.updatedAt));
    const summary = String(first(lastHandoff?.summary, state.conversation_summary, state.summary, snapshot.summary, ""));
    return {
      id: row.conversationId,
      name: row.displayName,
      contact: row.externalContactId,
      phone: row.externalContactId,
      source: String(first(state.channel, state.source, row.source)),
      campaignAttribution: first(state.campaign_attribution, state.campaignAttribution, snapshot.campaignAttribution),
      leadStage,
      intent: first(state.intent, snapshot.intent),
      qualification,
      owner: row.ownerMode,
      ownerMode: row.ownerMode,
      handoffReason: row.handoffReason ?? null,
      lastContact: latestTimestamp(messages, row.updatedAt),
      nextFollowupAt: first(nextFollowup?.scheduled_at, nextFollowup?.scheduledAt, state.next_follow_up),
      conversationSummary: summary,
      followupStatus: String(first(nextFollowup?.status, state.followup_status, "NOT_SCHEDULED")),
      outcome,
      won: outcome === "WON" || leadStage === "WON",
      lost: outcome === "LOST" || leadStage === "LOST",
      lostReason: first(state.lost_reason, state.lostReason),
      createdAt,
      updatedAt: row.updatedAt,
      revision: row.revision,
      ...(includeTimeline ? { messages, handoffs, followups } : {}),
    };
  }
}
