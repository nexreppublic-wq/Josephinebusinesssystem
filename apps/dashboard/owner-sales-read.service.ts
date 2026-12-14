import type { ApplicationDatabase } from "../../database/database.js";
import { OpenAIProviderConnectionService } from "../../core/provider-connection/openai-provider-connection.service.js";
import { ProductionCrmReadService } from "../../core/crm/production-crm-read.service.js";
import { resolveAuthoritativeActiveCompanyBrain } from "../../core/company-brain/active-company-brain-resolver.js";
import { CompanyBrainContentV1Schema } from "../../schemas/company-brain/v1/company-brain-version.schema.js";
import { SalesWorkflowConfigurationService } from "../../integrations/sales-consultant/sales-workflow-configuration.js";
import type { WhatsAppDashboardChannelService } from "../../integrations/whatsapp-cloud/dashboard-channel.service.js";

type JsonMap = Record<string, any>;

function first(...values: unknown[]) {
  return values.find(value => value !== undefined && value !== null && value !== "") ?? null;
}

function messageView(message: JsonMap) {
  return {
    message_id: String(first(message.message_id, message.id, "")),
    direction: String(first(message.direction, "INBOUND")),
    actor: String(first(message.actor, message.sender_type, message.senderType, "SYSTEM")),
    text: String(first(message.text, message.content, "")),
    occurred_at: first(message.occurred_at, message.timestamp, message.created_at, message.createdAt),
    delivery_status: first(message.delivery_status, message.deliveryStatus),
  };
}

export class OwnerSalesReadService {
  // The student channel is created after setup and can change mode, so it is read on every request.
  constructor(private readonly database: ApplicationDatabase,
    private readonly channelSource?: WhatsAppDashboardChannelService | (() => WhatsAppDashboardChannelService | undefined)) {}

  private channel() {
    return typeof this.channelSource === "function" ? this.channelSource() : this.channelSource;
  }

  private crm(channel = this.channel()) {
    return new ProductionCrmReadService(this.database, channel?.companyId, channel?.core.replyPolicy?.connectionId);
  }

  async status() {
    const activeBrain = await resolveAuthoritativeActiveCompanyBrain(this.database);
    const companyId = activeBrain?.companyId ?? null;
    const channel = this.channel();
    const [workflow, registry, provider, counts] = await Promise.all([
      companyId
        ? this.database.query<{ count: number }>("SELECT count(*)::int AS count FROM sales_workflow_versions WHERE company_id=$1 AND status='ACTIVE'", [companyId])
        : Promise.resolve({ rows: [{ count: 0 }], rowCount: 1 }),
      this.database.query<{ packageVersion: string; status: string }>(
        "SELECT package_version AS \"packageVersion\",status FROM agent_registry WHERE agent_id='sales-consultant'",
      ),
      new OpenAIProviderConnectionService(this.database).status(),
      companyId
        ? this.database.query<{ count: number }>("SELECT count(*)::int AS count FROM sales_runtime_snapshots WHERE source='STUDENT_RUNTIME' AND company_id=$1", [companyId])
        : Promise.resolve({ rows: [{ count: 0 }], rowCount: 1 }),
    ]);
    const packageRow = registry.rows[0] ?? null;
    const ready = Boolean(activeBrain) && packageRow?.status === "LIVE" && packageRow.packageVersion === "0.3.4";
    const customerCount = channel ? (await this.crm(channel).list()).length : counts.rows[0]?.count ?? 0;
    const channelRow = channel ? (await this.database.query<{ state: string }>(
      "SELECT state FROM whatsapp_channel_connections WHERE id=$1 AND company_id=$2",
      [channel.connectionId, companyId])).rows[0] : null;
    const channelConnected = channelRow?.state === "CONNECTED";
    const controlledHuman = channelConnected && channel?.controlledHumanEnabled() === true;
    const receiveOnly = channelConnected && channel?.core.receiveOnly === true && !controlledHuman;
    const channelStatus = !channelConnected ? "NOT_CONNECTED" : receiveOnly ? "RECEIVE_ONLY"
      : controlledHuman ? "CONTROLLED_HUMAN" : "CONNECTED";
    // Owner WhatsApp AI Auto uses the verified Sales Consultant runtime directly.
    // It is distinct from the optional legacy/custom Sales Workflow editor and
    // must not be presented as "not configured" when the verified runtime is live.
    const ownerAiRuntimeActive = ready && channelConnected && Boolean(channel?.core.replyPolicy);
    const companyDisplayName = activeBrain ? CompanyBrainContentV1Schema.parse(activeBrain.content).identity.name : null;
    let salesWorkflow: "CONFIGURED" | "NOT_CONFIGURED" = "NOT_CONFIGURED";
    let workflowBlocker: string | null = activeBrain ? null : "ACTIVE_COMPANY_BRAIN_REQUIRED";
    let workflowSource: "CUSTOM" | "COMPANY_BRAIN_DEFAULT" | null = null;
    let workflowFallback: { reason: "COMPANY_BRAIN_CHANGED"; workflowId: string; version: number; name: string } | null = null;
    if (companyId) {
      try {
        const resolved = await new SalesWorkflowConfigurationService(this.database).resolve(companyId);
        salesWorkflow = "CONFIGURED";
        workflowSource = resolved.source;
        workflowFallback = resolved.fallback ?? null;
      } catch (error) {
        workflowBlocker = error && typeof error === "object" && "code" in error
          ? String(error.code)
          : error instanceof Error ? error.name : "SALES_WORKFLOW_NOT_READY";
      }
    }
    return {
      integration: "OWNER_UAT",
      package: packageRow ? "INSTALLED" : "NOT_INSTALLED",
      packageVersion: packageRow?.packageVersion ?? null,
      registry: packageRow?.status ?? "NOT_INSTALLED",
      readiness: ready ? "READY" : "WAITING_FOR_REQUIREMENTS",
      masterCore: "V1",
      companyBrain: activeBrain ? "ACTIVE" : "NOT_CONFIGURED",
      companyDisplayName,
      companyBrainVersionId: activeBrain?.versionId ?? null,
      companyBrainBindingSource: activeBrain?.source ?? null,
      workflow: salesWorkflow === "CONFIGURED"
        // An ACTIVE row on an older Company Brain is not in use (see workflowFallback).
        ? workflow.rows[0]?.count && workflowSource === "CUSTOM" ? "ACTIVE_CUSTOM" : "COMPANY_BRAIN_DEFAULT"
        : "NOT_READY",
      workflowFallback,
      salesWorkflow,
      workflowDisplay: ownerAiRuntimeActive ? "OWNER_AI_AUTO" : salesWorkflow,
      ownerAiRuntimeActive,
      workflowBlocker,
      runtime: ready ? "READY" : "NOT_READY",
      provider: provider.status,
      channel: channelStatus,
      whatsapp: channelStatus,
      receiveOnly,
      controlledHuman,
      replyPolicyEnabled:channelConnected && Boolean(channel?.core.replyPolicy),
      outboundEnabled: channelConnected ? channel?.outboundEnabled() ?? false : false,
      crm: customerCount > 0 ? "READY" : "EMPTY",
      humanHandoff: channelConnected || receiveOnly ? "READY" : "WAITING_FOR_CHANNEL",
      productionRuntime: true,
      whatsappConnected: channelConnected,
      crmConnected: true,
      persistedConversationCount: customerCount,
      localPreview: "DISABLED_IN_OWNER_UAT",
      demo: null,
    };
  }

  async leads() {
    return (await this.crm().list()).map(row => ({
      contact_id: row.id,
      conversation_id: row.id,
      external_contact_id: row.contact,
      display_name: row.name,
      lead_stage: row.leadStage,
      intent: row.intent,
      owner_mode: row.ownerMode,
      handoff_reason: row.ownerMode === "WAITING_HUMAN" ? row.handoffReason ?? "MANDATORY_HUMAN_SIGNAL" : null,
      next_follow_up_at: row.nextFollowupAt,
      last_message_at: row.lastContact,
      revision: row.revision,
      // A WhatsApp Cloud conversation: ownership changes go through the same channel route as the Inbox.
      channel_conversation: row.source === "WHATSAPP_CLOUD",
      active_follow_up: row.followupStatus === "SCHEDULED" || row.followupStatus === "PENDING",
    }));
  }

  async handoffs() {
    return (await this.leads()).filter(row => row.owner_mode === "WAITING_HUMAN").map(row => ({
      lead: row,
      handoff_id: `persisted:${row.conversation_id}`,
      reason_code: row.handoff_reason,
      requested_at: row.last_message_at,
      summary_preview: null,
    }));
  }

  async conversation(conversationId: string) {
    const record = await this.crm().detail(conversationId) as JsonMap | null;
    if (!record) return null;
    const messages = Array.isArray(record.messages) ? record.messages.map(messageView) : [];
    const handoffs = Array.isArray(record.handoffs) ? record.handoffs : [];
    const followups = Array.isArray(record.followups) ? record.followups : [];
    const latestHandoff = handoffs.at(-1) ?? null;
    const latestFollowup = followups.at(-1) ?? null;
    const lead = (await this.leads()).find(row => row.conversation_id === conversationId)!;
    return {
      company_id: null,
      lead,
      messages,
      customer_summary: {
        customer_supplied_information: [],
        grounded_company_facts: [],
        system_decisions: { intent: record.intent, lead_stage: record.leadStage, owner_mode: record.ownerMode },
        questions_and_objections: [],
        unconfirmed_business_facts: [],
        handoff_reason: lead.handoff_reason,
        suggested_human_next_step: first(latestHandoff?.suggested_human_next_step, latestHandoff?.summary),
      },
      ownership: {
        owner_mode: record.ownerMode,
        revision: record.revision,
        can_take_over: record.ownerMode === "WAITING_HUMAN",
        can_return_to_ai: false,
        ai_paused: record.ownerMode === "HUMAN",
      },
      follow_up: latestFollowup ? {
        follow_up_id: first(latestFollowup.follow_up_id, latestFollowup.id),
        status: first(latestFollowup.status, "UNKNOWN"),
        scheduled_at: first(latestFollowup.scheduled_at, latestFollowup.scheduledAt),
        attempt_number: first(latestFollowup.attempt_number, latestFollowup.attemptNumber, 0),
        cancellation_reason: first(latestFollowup.cancellation_reason, latestFollowup.cancellationReason),
        ai_continues_safely: false,
      } : null,
      handoff: latestHandoff ? {
        handoff_id: first(latestHandoff.handoff_id, latestHandoff.id),
        active: record.ownerMode !== "AI",
        reason_code: first(latestHandoff.handoff_reason, latestHandoff.reason_code, lead.handoff_reason),
        requested_at: first(latestHandoff.requested_at, latestHandoff.requestedAt, record.lastContact),
        accepted_by: first(latestHandoff.accepted_by, latestHandoff.acceptedBy),
      } : null,
    };
  }
}
