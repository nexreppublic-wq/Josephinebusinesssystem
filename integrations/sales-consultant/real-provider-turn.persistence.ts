import type { ApplicationDatabase } from "../../database/database.js";
import { assertNoSecrets } from "../../core/agent-runtime/secret-guard.js";
import { SalesStudentTurnRecordSchema, type SalesStudentTurnRecord } from "./real-provider-contract.js";

export class SqlSalesRealProviderTurnPersistence {
  constructor(
    readonly database: ApplicationDatabase,
    readonly sensitiveValues: readonly string[] = [],
  ) {}

  async persist(raw: SalesStudentTurnRecord): Promise<void> {
    const record = SalesStudentTurnRecordSchema.parse(raw);
    assertNoSecrets(record, "Sales real-provider turn record", this.sensitiveValues);
    await this.database.query(
      `INSERT INTO sales_runtime_turns (
        id, company_id, conversation_id, turn_number, status, provider_calls, record, created_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8)`,
      [record.turnId, record.companyId, record.conversationId, record.turnNumber,
        record.status, record.provider.callCount, JSON.stringify(record), record.responseTimestamp],
    );
  }

  async list(companyId: string, conversationId: string): Promise<SalesStudentTurnRecord[]> {
    const rows = await this.database.query<{ record: unknown }>(
      `SELECT record FROM sales_runtime_turns
       WHERE company_id=$1 AND conversation_id=$2 ORDER BY turn_number`,
      [companyId, conversationId],
    );
    return rows.rows.map((row) => SalesStudentTurnRecordSchema.parse(row.record));
  }
}
