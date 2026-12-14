import type { ApplicationDatabase } from "../../database/database.js";
import { assertNoSecrets } from "../../core/agent-runtime/secret-guard.js";
import { WhatsAppChannelError } from "./channel-core.js";
import { WhatsAppChannelPersistence } from "./persistence.js";

/**
 * Persistence boundary for a future, separately certified Coexistence phone-message event.
 * This does not claim that Meta emits such an event for the target production account today.
 */
export class CertifiedHumanPhoneReplyPersistence {
  constructor(
    readonly database: ApplicationDatabase,
    readonly persistence: WhatsAppChannelPersistence,
  ) {}

  async record(input: {
    conversationId: string;
    externalMessageId: string;
    text: string;
    occurredAt: string;
    coexistenceCertificationReference: string;
  }): Promise<{ stored: boolean }> {
    if (!input.coexistenceCertificationReference.trim() || !input.text.trim()) {
      throw new WhatsAppChannelError("COEXISTENCE_CERTIFICATION_REQUIRED");
    }
    assertNoSecrets(input, "certified Human phone reply", this.persistence.sensitiveValues());
    return this.database.transaction(async (transaction) => {
      const ownership = await transaction.query<{ ownerMode: string }>(
        `SELECT owner_mode AS "ownerMode" FROM whatsapp_conversation_ownership
         WHERE conversation_id=$1 FOR UPDATE`,
        [input.conversationId],
      );
      if (ownership.rows[0]?.ownerMode !== "HUMAN") throw new WhatsAppChannelError("OWNER_NOT_HUMAN");
      const inserted = await transaction.query(
        `INSERT INTO whatsapp_channel_messages (
          id,conversation_id,direction,actor,external_message_id,message_type,
          text_content,certification_reference,occurred_at,created_at
        ) VALUES ($1,$2,'OUTBOUND','HUMAN',$3,'text',$4,$5,$6,$7)
        ON CONFLICT (conversation_id,external_message_id) DO NOTHING RETURNING id`,
        [this.persistence.id(), input.conversationId, input.externalMessageId,
          input.text, input.coexistenceCertificationReference, input.occurredAt, this.persistence.now()],
      );
      return { stored: inserted.rowCount === 1 };
    });
  }
}
