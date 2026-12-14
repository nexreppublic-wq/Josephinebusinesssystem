import type {
  LockedSalesSnapshot,
  SalesConversationDetailReadModel,
  SalesHandoffQueueItemReadModel,
  SalesLeadReadModel,
  SalesMessageReadModel,
  SalesRuntimeStatusReadModel,
} from "./read-models.js";
import { SalesCommandBridge } from "./command-bridge.js";
import {
  LocalSalesPreviewRuntime,
  SALES_PREVIEW_COMPANY_ID,
  type SalesDemoLanguage,
} from "./local-preview-runtime.js";
import { SqlSalesRuntimePersistence } from "./persistence-adapter.js";

function latest<T extends Record<string, any>>(items: T[], field: string): T | null {
  return [...items].sort((a, b) => String(b[field] ?? "").localeCompare(String(a[field] ?? "")))[0] ?? null;
}

export class SalesDashboardAdapter {
  private readonly preview = new LocalSalesPreviewRuntime();
  private readonly commands = new SalesCommandBridge(this.preview);

  constructor(private readonly persistence?: SqlSalesRuntimePersistence) {}

  private async persistStartedContacts() {
    if (!this.persistence) return;
    for (const contact of this.preview.getStartedContacts()) {
      const inspection = await this.preview.inspect(contact.externalContactId);
      if (!inspection) continue;
      await this.persistence.persist({
        companyId: SALES_PREVIEW_COMPANY_ID,
        externalContactId: contact.externalContactId,
        displayName: contact.displayName,
        source: "LOCAL_PREVIEW",
        inspection,
      });
    }
  }

  getStatus(): SalesRuntimeStatusReadModel {
    return {
      integration: "LOCAL_PREVIEW",
      package: "INSTALLED",
      registry: "LIVE",
      readiness: "WAITING_FOR_REQUIREMENTS",
      masterCore: "V1",
      masterVersion: "0.3.1",
      companyBrain: "NOT_CONFIGURED",
      workflow: "NOT_READY",
      runtime: "LOCAL_PREVIEW_ONLY",
      channel: "NOT_CONNECTED",
      productionRuntime: false,
      whatsappConnected: false,
      crmConnected: false,
      localPreview: "AVAILABLE",
      mockWhatsApp: "TEST_ONLY",
      waba: "NOT_CONNECTED_NOT_IMPLEMENTED",
      crm: "NOT_CONNECTED_NOT_IMPLEMENTED",
      usageCost: "CENTRAL_LEDGER_AVAILABLE_NO_PROVIDER_CALLS",
      demo: this.preview.getDemoState(),
    };
  }

  private lockedSnapshot(state: any): LockedSalesSnapshot {
    return {
      contact_id: state.contact_id,
      conversation_id: state.conversation_id,
      lead_stage: state.lead_stage,
      intent: state.intent,
      owner_mode: state.owner_mode,
      handoff_reason: state.handoff_reason,
      next_follow_up_at: state.next_follow_up_at,
      last_message_at: state.last_message_at,
    };
  }

  private leadFrom(contact: { externalContactId:string; displayName: string; inspection: any }): SalesLeadReadModel {
    const { state, messages = [], follow_ups = [] } = contact.inspection;
    const latestMessage = latest(messages, "occurred_at");
    return {
      ...this.lockedSnapshot(state),
      external_contact_id: contact.externalContactId,
      display_name: contact.displayName,
      revision: state.revision,
      last_message_at: latestMessage?.occurred_at ?? null,
      active_follow_up: follow_ups.some((item: any) => item.status === "PENDING"),
    };
  }

  async listLeads(companyId = SALES_PREVIEW_COMPANY_ID): Promise<SalesLeadReadModel[]> {
    if (companyId !== SALES_PREVIEW_COMPANY_ID) return [];
    const resolved=await Promise.all(this.preview.getStartedContacts().map(async(contact) => ({ ...contact, inspection: await this.preview.inspect(contact.externalContactId) })));
    return resolved
      .filter((item) => item.inspection)
      .map((item) => this.leadFrom(item as any))
      .sort((a, b) => String(b.last_message_at ?? "").localeCompare(String(a.last_message_at ?? "")));
  }

  async getConversation(conversationId: string, companyId = SALES_PREVIEW_COMPANY_ID): Promise<SalesConversationDetailReadModel | null> {
    if (companyId !== SALES_PREVIEW_COMPANY_ID) return null;
    const resolved = await this.preview.findByConversationId(conversationId);
    if (!resolved) return null;
    const inspection = resolved.inspection;
    const messages: SalesMessageReadModel[] = (inspection.messages ?? []).map((message: any) => ({
      message_id: message.message_id,
      direction: message.direction,
      actor: message.actor,
      text: message.text,
      occurred_at: message.occurred_at,
      delivery_status: message.delivery_status ?? null,
    }));
    const activeFollowUp =
      latest((inspection.follow_ups ?? []).filter((item: any) => item.status === "PENDING"), "scheduled_at") ??
      latest(inspection.follow_ups ?? [], "created_at");
    const activeHandoff =
      latest((inspection.handoffs ?? []).filter((item: any) => item.active), "requested_at") ??
      latest(inspection.handoffs ?? [], "requested_at");
    const summaryDocument=activeHandoff?.summary_versions?.at(-1)?.document??null;
    return {
      company_id: SALES_PREVIEW_COMPANY_ID,
      lead: this.leadFrom({ externalContactId:resolved.externalContactId, displayName: resolved.displayName, inspection }),
      messages,
      customer_summary: {
        customer_supplied_information: summaryDocument?.customer_supplied??[],
        grounded_company_facts:(summaryDocument?.company_business??[]).map((item:any)=>({fact_id:item.fact_id,fact_type:item.fact_type,value:item.value})),
        system_decisions:summaryDocument?.system_decisions?{
          intent:summaryDocument.system_decisions.intent,
          lead_stage:summaryDocument.system_decisions.lead_stage,
          handoff_reason:summaryDocument.system_decisions.handoff_reason,
        }:{lead_stage:inspection.state.lead_stage,intent:inspection.state.intent,owner_mode:inspection.state.owner_mode},
        questions_and_objections:(summaryDocument?.summary?.questions_and_objections??[]).map((item:string)=>item.replace(/^Customer-supplied \[[^\]]+\]:\s*/,"")),
        unconfirmed_business_facts:(summaryDocument?.unconfirmed_business??[]).map((item:any)=>({fact_type:item.fact_type,reason:item.reason})),
        handoff_reason:inspection.state.handoff_reason,
        suggested_human_next_step:summaryDocument?.summary?.suggested_human_next_action??null,
      },
      ownership:{
        owner_mode:inspection.state.owner_mode,
        revision:inspection.state.revision,
        can_take_over:inspection.state.owner_mode==="WAITING_HUMAN"&&Boolean(activeHandoff?.active),
        can_return_to_ai:inspection.state.owner_mode==="HUMAN"&&Boolean(activeHandoff?.active),
        ai_paused:inspection.state.owner_mode==="HUMAN",
      },
      follow_up: activeFollowUp
        ? {
            follow_up_id: activeFollowUp.follow_up_id,
            status: activeFollowUp.status,
            scheduled_at: activeFollowUp.scheduled_at,
            attempt_number: activeFollowUp.attempt_number,
            cancellation_reason: activeFollowUp.cancellation_reason ?? null,
            ai_continues_safely: activeFollowUp.status === "CANCELLED" && inspection.state.owner_mode === "AI",
          }
        : null,
      handoff: activeHandoff
        ? {
            handoff_id: activeHandoff.handoff_id,
            active: Boolean(activeHandoff.active),
            reason_code: activeHandoff.handoff_reason,
            requested_at:activeHandoff.requested_at,
            accepted_by: activeHandoff.accepted_by ?? null,
          }
        : null,
    };
  }

  async listHandoffs(companyId = SALES_PREVIEW_COMPANY_ID): Promise<SalesHandoffQueueItemReadModel[]> {
    if (companyId !== SALES_PREVIEW_COMPANY_ID) return [];
    const leads=await this.listLeads(companyId);const output:SalesHandoffQueueItemReadModel[]=[];
    for(const lead of leads){
      if (lead.owner_mode !== "WAITING_HUMAN") continue;
      const detail = await this.getConversation(lead.conversation_id, companyId);
      if (!detail?.handoff?.active) continue;
      output.push({ lead, handoff_id: detail.handoff.handoff_id, reason_code: detail.handoff.reason_code, requested_at: detail.handoff.requested_at,summary_preview:detail.customer_summary.suggested_human_next_step??detail.customer_summary.customer_supplied_information.at(-1)?.quote??null });
    }return output;
  }

  async takeover(conversationId: string, expectedRevision: number) {
    await this.commands.takeover({ conversationId, expectedRevision });
    await this.persistStartedContacts();
    return await this.getConversation(conversationId);
  }

  async returnToAi(conversationId: string, expectedRevision: number, reason: string) {
    await this.commands.returnToAi({ conversationId, expectedRevision, reason });
    await this.persistStartedContacts();
    return await this.getConversation(conversationId);
  }

  async runDemo(
    action: "START_A" | "NEXT_A" | "START_B" | "NEXT_B" | "RESET" | "SET_LANGUAGE",
    language?: SalesDemoLanguage,
  ) {
    if (action === "SET_LANGUAGE") {
      if (!language) throw new Error("DEMO_LANGUAGE_REQUIRED");
      await this.persistence?.clearLocalPreview(SALES_PREVIEW_COMPANY_ID);
      this.preview.reset(language);
      return { action, reset: true, language };
    }
    if (action === "RESET") {
      await this.persistence?.clearLocalPreview(SALES_PREVIEW_COMPANY_ID);
      this.preview.reset();
      return { action, reset: true };
    }
    const journey = action.endsWith("A") ? "A" : "B";
    const result = await this.preview.advanceJourney(journey);
    await this.persistStartedContacts();
    return result;
  }
}
