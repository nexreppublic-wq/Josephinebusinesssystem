import type { SqlExecutor } from "../../database/database.js";

// Only authenticated CUSTOMER inbound events open the free-form service window.
// Echoes, status notifications and operator messages never extend it.
export async function customerServiceWindow(sql: SqlExecutor, conversationId: string, now: string): Promise<boolean> {
  const result = await sql.query<{ at: string | Date | null }>(
    `SELECT max(occurred_at) AS at FROM whatsapp_channel_messages
     WHERE conversation_id=$1 AND actor='CUSTOMER' AND direction='INBOUND'`, [conversationId],
  );
  const at = result.rows[0]?.at;
  const age = Date.parse(now) - (at instanceof Date ? at.getTime() : Date.parse(at ?? ""));
  return Number.isFinite(age) && age >= 0 && age < 24 * 60 * 60 * 1000;
}
