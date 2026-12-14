import type { ApplicationDatabase, SqlExecutor } from "../../database/database.js";
import { resolveAuthoritativeActiveCompanyBrain } from "../../core/company-brain/active-company-brain-resolver.js";
import { discussionBrainDemand } from "../../core/company-brain/discussion-brain-demand.js";
import { createSalesStudentRealProviderRuntime } from "./real-provider-runtime.factory.js";
import type { SalesStudentLocalRealProviderRuntime } from "./student-local-real-provider-runtime.js";
import type { SalesProductionChannelPort } from "./production-channel-port.js";

type Runtime = Pick<SalesStudentLocalRealProviderRuntime, "receiveTurn" | "mandatorySignals" | "acceptHumanTakeover" | "resolveMandatorySignal" | "returnToAi">;
export type OwnerSalesPreparationFactory = (database: ApplicationDatabase, companyId: string) => Promise<Runtime>;

export const StudentCloudSalesHandoffReasons = [
  "BRAIN_INFO_MISSING", "CUSTOMER_REQUESTS_HUMAN", "POLICY",
] as const;
export type StudentCloudSalesHandoffReason = typeof StudentCloudSalesHandoffReasons[number];

/** Stable, current-message-only reason presented in the Student Cloud Inbox.
 * It never contains message text, Brain values, or credentials. */
export function studentCloudSalesHandoffReason(message: string): StudentCloudSalesHandoffReason {
  if (/(?:人工|真人|客服|负责人|转.{0,3}(?:人工|真人)|human\s+(?:agent|support)|speak\s+to\s+(?:a\s+)?(?:person|human|agent)|representative)/i.test(message)) {
    return "CUSTOMER_REQUESTS_HUMAN";
  }
  if (discussionBrainDemand(message).requiresHumanApproval
    || /(?:承诺|保证).{0,16}(?:客户|结果|退款|折扣|优惠)|(?:立即|现在).{0,12}(?:退款|给折扣|给优惠)|(?:promise|guarantee).{0,20}(?:customer|client|result)|(?:issue|give).{0,20}(?:refund|discount)/i.test(message)) {
    return "POLICY";
  }
  return "BRAIN_INFO_MISSING";
}

// Existing Frozen runtime is a preparation engine only: its local adapter can
// never deliver a production message. The channel/outbox remains the sole send
// authority, with an independent persistent ownership epoch and default deny.
export class OwnerWhatsAppSalesPort implements SalesProductionChannelPort {
  constructor(readonly database: ApplicationDatabase, readonly companyId: string,
    readonly environment: NodeJS.ProcessEnv,
    readonly factory: OwnerSalesPreparationFactory = (database, companyId) =>
      createSalesStudentRealProviderRuntime({ database, companyId, environment, semanticTurnScope: "CURRENT_MESSAGE_ONLY" })) {}

  private async active(sql: SqlExecutor) {
    const brain = await resolveAuthoritativeActiveCompanyBrain(sql);
    if (!brain || brain.companyId !== this.companyId) throw new Error("SALES_ACTIVE_BRAIN_SCOPE_REQUIRED");
    return brain;
  }
  private async contact(sql: SqlExecutor, companyId: string, id: string) {
    if (companyId !== this.companyId) throw new Error("SALES_CHANNEL_SCOPE_MISMATCH");
    const row = (await sql.query<{ waId: string; ownerMode: string | null; salesConversationId: string | null }>(
      `SELECT contact.wa_id AS "waId",s.owner_mode AS "ownerMode",c.sales_conversation_id AS "salesConversationId"
       FROM whatsapp_conversations c JOIN whatsapp_contacts contact ON contact.id=c.contact_id AND contact.connection_id=c.connection_id
       LEFT JOIN sales_runtime_snapshots s ON s.company_id=c.company_id AND s.conversation_id=c.sales_conversation_id
       WHERE c.id=$1 AND c.company_id=$2`, [id, companyId])).rows[0];
    if (!row) throw new Error("SALES_CHANNEL_CONVERSATION_NOT_FOUND");
    return row;
  }
  private scoped(sql?: SqlExecutor): ApplicationDatabase {
    if (!sql) return this.database;
    // Ownership commands share the caller's transaction, not a nested PGlite
    // transaction. Never close a caller-owned database or commit independently.
    return { query: sql.query.bind(sql), exec: sql.exec.bind(sql),
      transaction: work => work(sql), close: async () => undefined };
  }
  async processInboundCustomerMessage(input: Parameters<SalesProductionChannelPort["processInboundCustomerMessage"]>[0]) {
    const before = await this.active(this.database);
    const contact = await this.contact(this.database, input.companyId, input.channelConversationId);
    if (contact.waId !== input.externalContactId) throw new Error("SALES_EXTERNAL_CONTACT_MISMATCH");
    const runtime = await this.factory(this.database, this.companyId);
    const turn = await runtime.receiveTurn({ externalContactId: input.externalContactId,
      displayName: input.externalContactId, message: input.text });
    const after = await this.active(this.database);
    if (before.versionId !== after.versionId || turn.binding.activeBrainVersionId !== after.versionId || turn.companyId !== this.companyId) {
      throw new Error("SALES_ACTIVE_BRAIN_CHANGED");
    }
    await this.database.query("UPDATE whatsapp_conversations SET sales_conversation_id=$3 WHERE id=$1 AND company_id=$2",
      [input.channelConversationId, input.companyId, turn.conversationId]);
    if (turn.handoff.required) return { outcome: "HANDOFF_REQUESTED" as const, providerCallCount: turn.provider.callCount,
      groundedOutboundReply: null, handoff: { reason: studentCloudSalesHandoffReason(input.text) } };
    if (turn.status !== "COMPLETED" || !turn.customerFacingReply) return { outcome: "FAILED_SAFE" as const,
      providerCallCount: turn.provider.callCount, groundedOutboundReply: null, handoff: null };
    return { outcome: "OUTBOUND_REPLY" as const, providerCallCount: turn.provider.callCount,
      groundedOutboundReply: { text: turn.customerFacingReply }, handoff: null };
  }
  async inspectCurrentOwnership(input: { companyId: string; channelConversationId: string }) {
    await this.contact(this.database, input.companyId, input.channelConversationId);
    return (await this.database.query<{ mode: "AI" | "HUMAN" | "WAITING_HUMAN"; revision: number }>(
      "SELECT owner_mode AS mode,revision FROM whatsapp_conversation_ownership WHERE conversation_id=$1", [input.channelConversationId])).rows[0] ?? null;
  }
  async requestHumanTakeover(input: Parameters<SalesProductionChannelPort["requestHumanTakeover"]>[0]) {
    // Taking control must work even when Brain/provider preparation is broken.
    // Only the authenticated channel command can call this; the channel checks
    // revision, dispatch leases and persists the transition atomically.
    await this.contact(input.transaction ?? this.database, input.companyId, input.channelConversationId);
    return { authorized: Boolean(input.actorReference.trim() && input.reason.trim()), reasonCode: null };
  }
  async resolveHumanHandoff(input: { transaction: SqlExecutor; companyId: string; channelConversationId: string;
    signalId: string; handoffId: string; reason: string }) {
    await this.active(input.transaction);
    const contact = await this.contact(input.transaction, input.companyId, input.channelConversationId);
    const runtime = await this.factory(this.scoped(input.transaction), this.companyId);
    const signals = await runtime.mandatorySignals(contact.waId);
    if (!signals.some(s => s.signalId === input.signalId && s.handoffId === input.handoffId && s.state === "OPEN")) {
      throw new Error("SALES_SIGNAL_BINDING_MISMATCH");
    }
    if (contact.ownerMode === "WAITING_HUMAN") await runtime.acceptHumanTakeover(contact.waId);
    await runtime.resolveMandatorySignal(contact.waId, { signalId: input.signalId, handoffId: input.handoffId, reason: input.reason });
  }
  async requestReturnToAi(input: Parameters<SalesProductionChannelPort["requestReturnToAi"]>[0]) {
    const sql = input.transaction ?? this.database;
    try {
      await this.active(sql);
      const contact = await this.contact(sql, input.companyId, input.channelConversationId);
      const signals = (await sql.query<{ signalId: string; handoffId: string; state: string; returned: unknown }>(
        `SELECT signal_id AS "signalId",handoff_id AS "handoffId",state,return_to_ai_at AS returned
         FROM sales_mandatory_signal_instances WHERE company_id=$1 AND conversation_id=$2 ORDER BY created_at DESC`,
        [this.companyId, contact.salesConversationId])).rows;
      if (signals.some(s => s.state === "OPEN")) return { authorized: false, reasonCode: "SALES_MANDATORY_RESOLUTION_REQUIRED" };
      if (contact.ownerMode === "HUMAN") {
        const resolved = signals.find(s => s.state === "RESOLVED_BY_HUMAN" && !s.returned);
        if (!resolved) return { authorized: false, reasonCode: "SALES_MANDATORY_RESOLUTION_REQUIRED" };
        const runtime = await this.factory(this.scoped(input.transaction), this.companyId);
        await runtime.returnToAi(contact.waId, { signalId: resolved.signalId, handoffId: resolved.handoffId, reason: input.reason });
      } else if (contact.ownerMode && contact.ownerMode !== "AI") {
        return { authorized: false, reasonCode: "SALES_MANDATORY_RESOLUTION_REQUIRED" };
      }
      return { authorized: Boolean(input.actorReference.trim() && input.reason.trim()), reasonCode: null };
    } catch { return { authorized: false, reasonCode: "SALES_RESUME_SAFETY_BLOCKED" }; }
  }
}
