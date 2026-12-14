import type { ApplicationDatabase } from "../../database/database.js";
import { assertNoSecrets } from "../../core/agent-runtime/secret-guard.js";

export interface PersistedSalesSnapshot {
  companyId: string;
  conversationId: string;
  contactId: string;
  externalContactId: string;
  displayName: string;
  source: "LOCAL_PREVIEW" | "STUDENT_RUNTIME";
  revision: number;
  ownerMode: "AI" | "WAITING_HUMAN" | "HUMAN";
  snapshot: Record<string, unknown>;
  updatedAt: string;
}

export interface SalesSnapshotInput {
  companyId: string;
  externalContactId: string;
  displayName: string;
  source: PersistedSalesSnapshot["source"];
  inspection: any;
}

export class SqlSalesRuntimePersistence {
  constructor(private readonly database: ApplicationDatabase) {}

  async persist(input: SalesSnapshotInput): Promise<void> {
    assertNoSecrets(input.inspection, "Sales Student persistence");
    const state = input.inspection?.state;
    if (!state?.conversation_id || !state?.contact_id || !Number.isInteger(state.revision)) {
      throw new Error("SALES_PERSISTENCE_INVALID_SNAPSHOT");
    }
    await this.database.query(
      `INSERT INTO sales_runtime_snapshots (
        company_id, conversation_id, contact_id, external_contact_id, display_name,
        source, revision, owner_mode, snapshot, updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,CURRENT_TIMESTAMP)
      ON CONFLICT (company_id, conversation_id) DO UPDATE SET
        contact_id=EXCLUDED.contact_id, external_contact_id=EXCLUDED.external_contact_id,
        display_name=EXCLUDED.display_name, source=EXCLUDED.source,
        revision=EXCLUDED.revision, owner_mode=EXCLUDED.owner_mode,
        snapshot=EXCLUDED.snapshot, updated_at=CURRENT_TIMESTAMP`,
      [input.companyId, state.conversation_id, state.contact_id, input.externalContactId,
        input.displayName, input.source, state.revision, state.owner_mode, JSON.stringify(input.inspection)],
    );
  }

  async get(companyId: string, conversationId: string): Promise<PersistedSalesSnapshot | null> {
    const result = await this.database.query<PersistedSalesSnapshot>(
      `SELECT company_id AS "companyId", conversation_id AS "conversationId",
        contact_id AS "contactId", external_contact_id AS "externalContactId",
        display_name AS "displayName", source, revision, owner_mode AS "ownerMode",
        snapshot, updated_at::text AS "updatedAt"
       FROM sales_runtime_snapshots WHERE company_id=$1 AND conversation_id=$2`,
      [companyId, conversationId],
    );
    return result.rows[0] ?? null;
  }

  async getByExternalContact(companyId: string, externalContactId: string): Promise<PersistedSalesSnapshot | null> {
    const result = await this.database.query<PersistedSalesSnapshot>(
      `SELECT company_id AS "companyId", conversation_id AS "conversationId",
        contact_id AS "contactId", external_contact_id AS "externalContactId",
        display_name AS "displayName", source, revision, owner_mode AS "ownerMode",
        snapshot, updated_at::text AS "updatedAt"
       FROM sales_runtime_snapshots
       WHERE company_id=$1 AND external_contact_id=$2
       ORDER BY updated_at DESC, conversation_id`,
      [companyId, externalContactId],
    );
    if (result.rows.length > 1) throw new Error("SALES_PERSISTED_CONVERSATION_AMBIGUOUS");
    return result.rows[0] ?? null;
  }

  async list(companyId: string): Promise<PersistedSalesSnapshot[]> {
    return (await this.database.query<PersistedSalesSnapshot>(
      `SELECT company_id AS "companyId", conversation_id AS "conversationId",
        contact_id AS "contactId", external_contact_id AS "externalContactId",
        display_name AS "displayName", source, revision, owner_mode AS "ownerMode",
        snapshot, updated_at::text AS "updatedAt"
       FROM sales_runtime_snapshots WHERE company_id=$1 ORDER BY updated_at DESC`, [companyId])).rows;
  }

  async clearLocalPreview(companyId: string): Promise<void> {
    await this.database.query(
      "DELETE FROM sales_runtime_snapshots WHERE company_id=$1 AND source='LOCAL_PREVIEW'",
      [companyId],
    );
  }
}
