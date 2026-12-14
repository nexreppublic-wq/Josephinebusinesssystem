import type { ApplicationDatabase } from "../../database/database.js";
import { assertNoSecrets } from "../../core/agent-runtime/secret-guard.js";

export const SALES_RESOLVED_SIGNAL_LIFECYCLE_VERSION = "1.0.0" as const;

export interface SalesMandatorySignalRecord {
  signalId: string;
  companyId: string;
  conversationId: string;
  externalContactId: string;
  handoffId: string;
  signalType: string;
  triggeringMessageId: string;
  triggeringMessage: string;
  state: "OPEN" | "RESOLVED_BY_HUMAN";
  humanTakeoverActor: string | null;
  humanTakeoverAt: string | null;
  resolutionActor: string | null;
  resolutionAt: string | null;
  resolutionReason: string | null;
  returnToAiAt: string | null;
  returnToAiRevision: number | null;
  createdAt: string;
  updatedAt: string;
}

export class SalesResolvedSignalError extends Error {
  constructor(readonly code: string) {
    super("Sales mandatory signal lifecycle rejected an unsafe transition.");
    this.name = "SalesResolvedSignalError";
  }
}

const select = `SELECT signal_id AS "signalId", company_id AS "companyId",
  conversation_id AS "conversationId", external_contact_id AS "externalContactId",
  handoff_id AS "handoffId", signal_type AS "signalType",
  triggering_message_id AS "triggeringMessageId", triggering_message AS "triggeringMessage",
  state, human_takeover_actor AS "humanTakeoverActor", human_takeover_at::text AS "humanTakeoverAt",
  resolution_actor AS "resolutionActor", resolution_at::text AS "resolutionAt",
  resolution_reason AS "resolutionReason", return_to_ai_at::text AS "returnToAiAt",
  return_to_ai_revision AS "returnToAiRevision", created_at::text AS "createdAt",
  updated_at::text AS "updatedAt" FROM sales_mandatory_signal_instances`;

export class SqlSalesResolvedMandatorySignalPersistence {
  constructor(
    readonly database: ApplicationDatabase,
    readonly sensitiveValues: readonly string[] = [],
  ) {}

  async recordOpen(input: {
    signalId: string;
    companyId: string;
    conversationId: string;
    externalContactId: string;
    handoffId: string;
    signalType: string;
    triggeringMessageId: string;
    triggeringMessage: string;
    createdAt: string;
  }): Promise<SalesMandatorySignalRecord> {
    assertNoSecrets(input, "Sales mandatory signal instance", this.sensitiveValues);
    await this.database.query(
      `INSERT INTO sales_mandatory_signal_instances (
        signal_id,company_id,conversation_id,external_contact_id,handoff_id,signal_type,
        triggering_message_id,triggering_message,state,created_at,updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'OPEN',$9,$9)
      ON CONFLICT (company_id,conversation_id,handoff_id) DO NOTHING`,
      [input.signalId, input.companyId, input.conversationId, input.externalContactId,
        input.handoffId, input.signalType, input.triggeringMessageId,
        input.triggeringMessage, input.createdAt],
    );
    const record = await this.getByHandoff(input.companyId, input.conversationId, input.handoffId);
    if (!record) throw new SalesResolvedSignalError("SIGNAL_INSTANCE_NOT_PERSISTED");
    return record;
  }

  async markHumanTakeover(input: {
    companyId: string;
    conversationId: string;
    handoffId: string;
    actor: string;
    occurredAt: string;
  }): Promise<SalesMandatorySignalRecord> {
    const result = await this.database.query<SalesMandatorySignalRecord>(
      `UPDATE sales_mandatory_signal_instances SET human_takeover_actor=$4,human_takeover_at=$5,updated_at=$5
       WHERE company_id=$1 AND conversation_id=$2 AND handoff_id=$3 AND state='OPEN'
       RETURNING signal_id AS "signalId", company_id AS "companyId", conversation_id AS "conversationId",
        external_contact_id AS "externalContactId", handoff_id AS "handoffId", signal_type AS "signalType",
        triggering_message_id AS "triggeringMessageId", triggering_message AS "triggeringMessage", state,
        human_takeover_actor AS "humanTakeoverActor", human_takeover_at::text AS "humanTakeoverAt",
        resolution_actor AS "resolutionActor", resolution_at::text AS "resolutionAt",
        resolution_reason AS "resolutionReason", return_to_ai_at::text AS "returnToAiAt",
        return_to_ai_revision AS "returnToAiRevision", created_at::text AS "createdAt", updated_at::text AS "updatedAt"`,
      [input.companyId, input.conversationId, input.handoffId, input.actor, input.occurredAt],
    );
    if (!result.rows[0]) throw new SalesResolvedSignalError("HUMAN_TAKEOVER_SIGNAL_BINDING_MISMATCH");
    return result.rows[0];
  }

  async resolve(input: {
    signalId: string;
    companyId: string;
    conversationId: string;
    handoffId: string;
    actor: string;
    reason: string;
    occurredAt: string;
  }): Promise<SalesMandatorySignalRecord> {
    if (!input.reason.trim()) throw new SalesResolvedSignalError("SIGNAL_RESOLUTION_REASON_REQUIRED");
    assertNoSecrets(input, "Sales mandatory signal resolution", this.sensitiveValues);
    const result = await this.database.query<SalesMandatorySignalRecord>(
      `UPDATE sales_mandatory_signal_instances
       SET state='RESOLVED_BY_HUMAN',resolution_actor=$5,resolution_at=$7,resolution_reason=$6,updated_at=$7
       WHERE signal_id=$1 AND company_id=$2 AND conversation_id=$3 AND handoff_id=$4
         AND state='OPEN' AND human_takeover_at IS NOT NULL
       RETURNING signal_id AS "signalId", company_id AS "companyId", conversation_id AS "conversationId",
        external_contact_id AS "externalContactId", handoff_id AS "handoffId", signal_type AS "signalType",
        triggering_message_id AS "triggeringMessageId", triggering_message AS "triggeringMessage", state,
        human_takeover_actor AS "humanTakeoverActor", human_takeover_at::text AS "humanTakeoverAt",
        resolution_actor AS "resolutionActor", resolution_at::text AS "resolutionAt",
        resolution_reason AS "resolutionReason", return_to_ai_at::text AS "returnToAiAt",
        return_to_ai_revision AS "returnToAiRevision", created_at::text AS "createdAt", updated_at::text AS "updatedAt"`,
      [input.signalId, input.companyId, input.conversationId, input.handoffId,
        input.actor, input.reason.trim(), input.occurredAt],
    );
    if (!result.rows[0]) throw new SalesResolvedSignalError("SIGNAL_RESOLUTION_BINDING_MISMATCH");
    return result.rows[0];
  }

  async markReturnToAi(input: {
    signalId: string;
    companyId: string;
    conversationId: string;
    handoffId: string;
    revision: number;
    occurredAt: string;
  }): Promise<SalesMandatorySignalRecord> {
    const result = await this.database.query<SalesMandatorySignalRecord>(
      `UPDATE sales_mandatory_signal_instances
       SET return_to_ai_at=$6,return_to_ai_revision=$5,updated_at=$6
       WHERE signal_id=$1 AND company_id=$2 AND conversation_id=$3 AND handoff_id=$4
         AND state='RESOLVED_BY_HUMAN' AND return_to_ai_at IS NULL
       RETURNING signal_id AS "signalId", company_id AS "companyId", conversation_id AS "conversationId",
        external_contact_id AS "externalContactId", handoff_id AS "handoffId", signal_type AS "signalType",
        triggering_message_id AS "triggeringMessageId", triggering_message AS "triggeringMessage", state,
        human_takeover_actor AS "humanTakeoverActor", human_takeover_at::text AS "humanTakeoverAt",
        resolution_actor AS "resolutionActor", resolution_at::text AS "resolutionAt",
        resolution_reason AS "resolutionReason", return_to_ai_at::text AS "returnToAiAt",
        return_to_ai_revision AS "returnToAiRevision", created_at::text AS "createdAt", updated_at::text AS "updatedAt"`,
      [input.signalId, input.companyId, input.conversationId, input.handoffId, input.revision, input.occurredAt],
    );
    if (!result.rows[0]) throw new SalesResolvedSignalError("RETURN_TO_AI_RESOLUTION_BINDING_MISMATCH");
    return result.rows[0];
  }

  async getByHandoff(companyId: string, conversationId: string, handoffId: string): Promise<SalesMandatorySignalRecord | null> {
    return (await this.database.query<SalesMandatorySignalRecord>(
      `${select} WHERE company_id=$1 AND conversation_id=$2 AND handoff_id=$3`,
      [companyId, conversationId, handoffId],
    )).rows[0] ?? null;
  }

  async getBySignal(companyId: string, conversationId: string, signalId: string): Promise<SalesMandatorySignalRecord | null> {
    return (await this.database.query<SalesMandatorySignalRecord>(
      `${select} WHERE company_id=$1 AND conversation_id=$2 AND signal_id=$3`,
      [companyId, conversationId, signalId],
    )).rows[0] ?? null;
  }

  async list(companyId: string, conversationId: string): Promise<SalesMandatorySignalRecord[]> {
    return (await this.database.query<SalesMandatorySignalRecord>(
      `${select} WHERE company_id=$1 AND conversation_id=$2 ORDER BY created_at,signal_id`,
      [companyId, conversationId],
    )).rows;
  }

  async resolvedMessageIds(companyId: string, conversationId: string): Promise<Set<string>> {
    const rows = await this.database.query<{ messageId: string }>(
      `SELECT triggering_message_id AS "messageId" FROM sales_mandatory_signal_instances
       WHERE company_id=$1 AND conversation_id=$2 AND state='RESOLVED_BY_HUMAN' AND return_to_ai_at IS NOT NULL`,
      [companyId, conversationId],
    );
    return new Set(rows.rows.map((row) => row.messageId));
  }
}

export class ResolvedSignalAwareSalesSemanticClassifier {
  readonly id: string;
  readonly #observed = new Map<string, unknown>();

  constructor(
    readonly delegate: { id: string; assess(input: unknown): Promise<unknown> },
    readonly signals: SqlSalesResolvedMandatorySignalPersistence,
    readonly turnScope: "CONVERSATION" | "CURRENT_MESSAGE_ONLY" = "CONVERSATION",
  ) { this.id = `${delegate.id}:RESOLVED_SIGNAL_V1${turnScope === "CURRENT_MESSAGE_ONLY" ? ":CURRENT_MESSAGE_ONLY" : ""}`; }

  async assess(raw: unknown): Promise<unknown> {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new SalesResolvedSignalError("SEMANTIC_CONTEXT_INVALID");
    const input = raw as Record<string, any>;
    const companyId = String(input.company_id ?? "");
    const conversationId = String(input.conversation_id ?? "");
    const context = input.conversation_context;
    if (!companyId || !conversationId || !context || !Array.isArray(context.messages)) {
      throw new SalesResolvedSignalError("SEMANTIC_CONTEXT_INVALID");
    }
    const resolved = await this.signals.resolvedMessageIds(companyId, conversationId);
    const messages = context.messages.filter((message: any) => {
      const messageId = String(message?.message_id ?? "");
      if (resolved.has(messageId)) return false;
      return this.turnScope !== "CURRENT_MESSAGE_ONLY" || messageId === String(input.message_id ?? "");
    });
    if (messages.length === 0 || !messages.some((message: any) => String(message?.message_id ?? "") === String(input.message_id ?? ""))) {
      throw new SalesResolvedSignalError("CURRENT_SIGNAL_CONTEXT_MISSING");
    }
    const filtered = { ...input, conversation_context: { ...context, messages } };
    const delegated = await this.delegate.assess(filtered);
    if (!delegated || typeof delegated !== "object" || Array.isArray(delegated)) {
      throw new SalesResolvedSignalError("SEMANTIC_RESULT_INVALID");
    }
    // The Frozen core binds the returned evidence to the configured classifier ID.
    // This adapter is the configured classifier, so retain the delegate evidence while
    // rebinding only provider_id to the adapter's auditable identity.
    const result = { ...(delegated as Record<string, unknown>), provider_id: this.id };
    this.#observed.set(conversationId, structuredClone(result));
    return result;
  }

  takeObserved(conversationId: string): unknown {
    const value = this.#observed.get(conversationId) ?? null;
    this.#observed.delete(conversationId);
    return value;
  }
}
