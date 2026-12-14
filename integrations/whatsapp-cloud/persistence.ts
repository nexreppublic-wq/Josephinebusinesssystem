import { randomUUID } from "node:crypto";

import type { ApplicationDatabase, SqlExecutor } from "../../database/database.js";
import { assertNoSecrets } from "../../core/agent-runtime/secret-guard.js";
import {
  NormalizedWhatsAppEventSchema,
  type NormalizedWhatsAppEvent,
} from "../../schemas/whatsapp/v1/channel.schema.js";

export interface WhatsAppEventClaim {
  eventId: string;
  accepted: boolean;
  status: "CLAIMED" | "PROCESSED" | "FAILED" | "DEAD_LETTER";
}

export interface WhatsAppConnectionConfigurationInput {
  id?: string;
  companyId: string;
  metaAppId: string;
  businessAccountId: string;
  wabaId: string;
  phoneNumberId: string;
  displayPhoneNumber?: string | null;
  credentialReference?: string | null;
  webhookPublicUrl: string;
}

export class WhatsAppChannelPersistence {
  constructor(
    readonly database: ApplicationDatabase,
    readonly options: {
      clock?: () => string;
      idFactory?: () => string;
      sensitiveValues?: readonly string[];
    } = {},
  ) {}

  now(): string {
    return this.options.clock?.() ?? new Date().toISOString();
  }

  id(): string {
    return this.options.idFactory?.() ?? randomUUID();
  }

  sensitiveValues(): readonly string[] {
    return this.options.sensitiveValues ?? [];
  }

  async configure(input: WhatsAppConnectionConfigurationInput): Promise<string> {
    assertNoSecrets(input, "WhatsApp connection configuration", this.sensitiveValues());
    const id = input.id ?? this.id();
    const at = this.now();
    await this.database.query(
      `INSERT INTO whatsapp_channel_connections (
        id,company_id,meta_app_id,business_account_id,waba_id,phone_number_id,
        display_phone_number,credential_reference,webhook_public_url,state,created_at,updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'COEXISTENCE_UNVERIFIED',$10,$10)
      ON CONFLICT (phone_number_id) DO UPDATE SET
        company_id=EXCLUDED.company_id,meta_app_id=EXCLUDED.meta_app_id,
        business_account_id=EXCLUDED.business_account_id,waba_id=EXCLUDED.waba_id,
        display_phone_number=EXCLUDED.display_phone_number,
        credential_reference=EXCLUDED.credential_reference,
        webhook_public_url=EXCLUDED.webhook_public_url,
        state=CASE WHEN whatsapp_channel_connections.state='CONNECTED'
          THEN whatsapp_channel_connections.state ELSE 'COEXISTENCE_UNVERIFIED' END,
        updated_at=EXCLUDED.updated_at`,
      [id, input.companyId, input.metaAppId, input.businessAccountId, input.wabaId,
        input.phoneNumberId, input.displayPhoneNumber ?? null, input.credentialReference ?? null,
        input.webhookPublicUrl, at],
    );
    const row = await this.database.query<{ id: string }>(
      "SELECT id FROM whatsapp_channel_connections WHERE phone_number_id=$1",
      [input.phoneNumberId],
    );
    if (!row.rows[0]) throw new Error("WHATSAPP_CONNECTION_CONFIGURATION_FAILED");
    return row.rows[0].id;
  }

  async claim(events: readonly NormalizedWhatsAppEvent[]): Promise<WhatsAppEventClaim[]> {
    const normalized = events.map((event) => NormalizedWhatsAppEventSchema.parse(event));
    normalized.forEach((event) => assertNoSecrets(event, "WhatsApp normalized event", this.sensitiveValues()));
    return this.database.transaction(async (transaction) => {
      const claims: WhatsAppEventClaim[] = [];
      for (const event of normalized) {
        const id = this.id();
        const at = this.now();
        const inserted = await transaction.query<{ id: string }>(
          `INSERT INTO whatsapp_webhook_events (
            id,connection_id,phone_number_id,waba_id,event_kind,external_event_id,
            dedupe_key,payload_sha256,normalized_event,processing_status,claimed_at,updated_at
          ) VALUES (
            $1,(SELECT id FROM whatsapp_channel_connections WHERE phone_number_id=$2),
            $2,$3,$4,$5,$6,$7,$8::jsonb,'CLAIMED',$9,$9
          ) ON CONFLICT (dedupe_key) DO NOTHING RETURNING id`,
          [id, event.account.phoneNumberId, event.account.wabaId, event.kind,
            event.externalEventId, event.dedupeKey, event.payloadSha256, JSON.stringify(event), at],
        );
        if (inserted.rowCount === 1) {
          claims.push({ eventId: id, accepted: true, status: "CLAIMED" });
          continue;
        }
        const existing = await transaction.query<{ id: string; status: WhatsAppEventClaim["status"] }>(
          `SELECT id,processing_status AS status FROM whatsapp_webhook_events WHERE dedupe_key=$1`,
          [event.dedupeKey],
        );
        const row = existing.rows[0];
        if (!row) throw new Error("WHATSAPP_EVENT_CLAIM_CONFLICT");
        claims.push({ eventId: row.id, accepted: false, status: row.status });
      }
      return claims;
    });
  }

  async markAbandonedDispatchesAmbiguous(before: string): Promise<number> {
    const at = this.now();
    return this.database.transaction(async (transaction) => {
      const rows = await transaction.query<{ id: string }>(
        `UPDATE whatsapp_outbound_intents SET status='AMBIGUOUS',last_error_code='WORKER_RESTART',
          claimed_by=NULL,updated_at=$2
         WHERE status='IN_FLIGHT' AND claimed_at < $1 RETURNING id`,
        [before, at],
      );
      if (rows.rowCount > 0) {
        await transaction.query(
          `UPDATE whatsapp_outbound_dispatches SET status='AMBIGUOUS',error_code='WORKER_RESTART',finished_at=$2
           WHERE outbound_intent_id = ANY($1::uuid[]) AND status='STARTED'`,
          [rows.rows.map((row) => row.id), at],
        );
      }
      return rows.rowCount;
    });
  }
}

export async function markWebhookEvent(
  transaction: SqlExecutor,
  eventId: string,
  status: "PROCESSED" | "FAILED" | "DEAD_LETTER",
  at: string,
  failureCode: string | null = null,
): Promise<void> {
  await transaction.query(
    `UPDATE whatsapp_webhook_events SET processing_status=$2,failure_code=$3,
      processed_at=$4,updated_at=$4 WHERE id=$1`,
    [eventId, status, failureCode, at],
  );
}
