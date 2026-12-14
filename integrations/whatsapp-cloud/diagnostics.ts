import type { ApplicationDatabase } from "../../database/database.js";
import {
  WhatsAppDiagnosticsSchema,
  type WhatsAppDiagnostics,
} from "../../schemas/whatsapp/v1/channel.schema.js";

interface CountRow { count: number }

async function count(database: ApplicationDatabase, sql: string, parameters: readonly unknown[]): Promise<number> {
  return (await database.query<CountRow>(sql, parameters)).rows[0]?.count ?? 0;
}

export class WhatsAppChannelDiagnosticsService {
  constructor(readonly database: ApplicationDatabase) {}

  async read(connectionId: string | null, configurationGapsWhenMissing: readonly string[] = []): Promise<WhatsAppDiagnostics> {
    if (connectionId === null) {
      return WhatsAppDiagnosticsSchema.parse({
        schemaVersion: "1.0.0",
        channelState: configurationGapsWhenMissing.length > 0 ? "CONFIGURATION_REQUIRED" : "NOT_CONFIGURED",
        webhookState: "NEVER_RECEIVED",
        wabaState: "NOT_CONFIGURED",
        phoneNumberState: "NOT_CONFIGURED",
        coexistenceState: "NOT_CONFIGURED",
        lastInboundAt: null,
        lastOutboundAt: null,
        lastStatusEventAt: null,
        queue: { claimed: 0, failed: 0, deadLetter: 0 },
        outbox: { pending: 0, inFlight: 0, ambiguous: 0, failed: 0 },
        ownership: { ai: 0, waitingHuman: 0, human: 0 },
        configurationGaps: [...configurationGapsWhenMissing],
      });
    }
    const connection = (await this.database.query<{
      state: WhatsAppDiagnostics["channelState"];
      phoneNumberId: string;
      wabaId: string;
      credentialReference: string | null;
      webhookPublicUrl: string;
      lastErrorCode: string | null;
    }>(
      `SELECT state,phone_number_id AS "phoneNumberId",waba_id AS "wabaId",
        credential_reference AS "credentialReference",webhook_public_url AS "webhookPublicUrl",
        last_error_code AS "lastErrorCode"
       FROM whatsapp_channel_connections WHERE id=$1`,
      [connectionId],
    )).rows[0];
    if (!connection) throw new Error("WHATSAPP_CONNECTION_NOT_FOUND");

    const latest = async (table: string, column: string, predicate: string) =>
      (await this.database.query<{ value: string | null }>(
        `SELECT max(${column})::text AS value FROM ${table} WHERE ${predicate}`,
        [connectionId],
      )).rows[0]?.value ?? null;
    const configurationGaps = [
      ...(connection.credentialReference ? [] : ["credential_reference"]),
      ...(connection.webhookPublicUrl.startsWith("https://") ? [] : ["webhook_public_url"]),
      ...(connection.state === "COEXISTENCE_UNVERIFIED" ? ["coexistence_real_evidence"] : []),
      ...(connection.lastErrorCode ? [`connection_error:${connection.lastErrorCode}`] : []),
    ];
    const claimed = await count(this.database,
      "SELECT count(*)::int AS count FROM whatsapp_webhook_events WHERE connection_id=$1 AND processing_status='CLAIMED'", [connectionId]);
    const failed = await count(this.database,
      "SELECT count(*)::int AS count FROM whatsapp_webhook_events WHERE connection_id=$1 AND processing_status='FAILED'", [connectionId]);
    const deadLetter = await count(this.database,
      "SELECT count(*)::int AS count FROM whatsapp_webhook_events WHERE connection_id=$1 AND processing_status='DEAD_LETTER'", [connectionId]);
    const outbox = async (status: string) => count(this.database,
      `SELECT count(*)::int AS count FROM whatsapp_outbound_intents i
       JOIN whatsapp_conversations c ON c.id=i.conversation_id
       WHERE c.connection_id=$1 AND i.status=$2`, [connectionId, status]);
    const owners = async (mode: string) => count(this.database,
      `SELECT count(*)::int AS count FROM whatsapp_conversation_ownership o
       JOIN whatsapp_conversations c ON c.id=o.conversation_id
       WHERE c.connection_id=$1 AND o.owner_mode=$2`, [connectionId, mode]);
    const lastWebhook = await latest("whatsapp_webhook_events", "claimed_at", "connection_id=$1");
    const value = {
      schemaVersion: "1.0.0" as const,
      channelState: connection.state,
      webhookState: failed > 0 || deadLetter > 0 ? "ERROR" as const : lastWebhook ? "RECEIVING" as const : "NEVER_RECEIVED" as const,
      wabaState: connection.state === "CONNECTED" ? "VERIFIED" as const : "CONFIGURED_UNVERIFIED" as const,
      phoneNumberState: connection.state === "CONNECTED" ? "VERIFIED" as const : "CONFIGURED_UNVERIFIED" as const,
      coexistenceState: connection.state,
      lastInboundAt: await latest(
        "whatsapp_channel_messages m JOIN whatsapp_conversations c ON c.id=m.conversation_id",
        "m.occurred_at", "c.connection_id=$1 AND m.direction='INBOUND'"),
      lastOutboundAt: await latest(
        "whatsapp_channel_messages m JOIN whatsapp_conversations c ON c.id=m.conversation_id",
        "m.occurred_at", "c.connection_id=$1 AND m.direction='OUTBOUND'"),
      lastStatusEventAt: await latest(
        "whatsapp_delivery_status_events d JOIN whatsapp_outbound_intents i ON i.id=d.outbound_intent_id JOIN whatsapp_conversations c ON c.id=i.conversation_id",
        "d.status_timestamp", "c.connection_id=$1"),
      queue: { claimed, failed, deadLetter },
      outbox: {
        pending: await outbox("PENDING"),
        inFlight: await outbox("IN_FLIGHT"),
        ambiguous: await outbox("AMBIGUOUS"),
        failed: await outbox("RETRYABLE_FAILURE") + await outbox("PERMANENT_FAILURE"),
      },
      ownership: {
        ai: await owners("AI"), waitingHuman: await owners("WAITING_HUMAN"), human: await owners("HUMAN"),
      },
      configurationGaps,
    };
    return WhatsAppDiagnosticsSchema.parse(value);
  }
}
