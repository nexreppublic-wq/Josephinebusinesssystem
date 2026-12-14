export type SalesOwner = "AI" | "WAITING_HUMAN" | "HUMAN";

export interface LockedSalesSnapshot {
  contact_id: string;
  conversation_id: string;
  lead_stage: string;
  intent: string;
  owner_mode: SalesOwner;
  handoff_reason: string | null;
  next_follow_up_at: string | null;
  last_message_at: string | null;
}

export interface SalesRuntimeStatusReadModel {
  integration: "LOCAL_PREVIEW";
  package: "INSTALLED";
  registry: "LIVE";
  readiness: "WAITING_FOR_REQUIREMENTS";
  masterCore: "V1";
  masterVersion: string;
  companyBrain: "NOT_CONFIGURED";
  workflow: "NOT_READY";
  runtime: "LOCAL_PREVIEW_ONLY";
  channel: "NOT_CONNECTED";
  productionRuntime: false;
  whatsappConnected: false;
  crmConnected: false;
  localPreview: "AVAILABLE";
  mockWhatsApp: "TEST_ONLY";
  waba: "NOT_CONNECTED_NOT_IMPLEMENTED";
  crm: "NOT_CONNECTED_NOT_IMPLEMENTED";
  usageCost: "CENTRAL_LEDGER_AVAILABLE_NO_PROVIDER_CALLS";
  demo: {
    language: "zh" | "en";
    companyDisplayName: string;
    dataClassification: "DEMO_FICTIONAL_DATA";
    businessCurrency: "MYR";
    journeys: Record<"A" | "B", {
      runtimeStep: number;
      presentationStep: number;
      presentationTotal: number;
      complete: boolean;
      phase: string;
    }>;
  };
}

export interface SalesLeadReadModel extends LockedSalesSnapshot {
  external_contact_id: string;
  display_name: string;
  revision: number;
  active_follow_up: boolean;
}
export type LeadListItem = SalesLeadReadModel;
export type ConversationListItem = SalesLeadReadModel;

export interface SalesMessageReadModel {
  message_id: string;
  direction: string;
  actor: string;
  text: string;
  occurred_at: string;
  delivery_status: string | null;
}

export interface CustomerSummaryView {
  customer_supplied_information: Array<{ message_id: string; quote: string }>;
  grounded_company_facts: Array<{ fact_id: string; fact_type: string; value: unknown }>;
  system_decisions: Record<string, unknown>;
  questions_and_objections: string[];
  unconfirmed_business_facts: Array<{ fact_type: string; reason: string }>;
  handoff_reason: string | null;
  suggested_human_next_step: string | null;
}

export interface FollowUpStatusView {
  follow_up_id: string;
  status: string;
  scheduled_at: string;
  attempt_number: number;
  cancellation_reason: string | null;
  ai_continues_safely: boolean;
}

export interface OwnershipView {
  owner_mode: SalesOwner;
  revision: number;
  can_take_over: boolean;
  can_return_to_ai: boolean;
  ai_paused: boolean;
}

export interface SalesConversationDetailReadModel {
  company_id: string;
  lead: SalesLeadReadModel;
  messages: SalesMessageReadModel[];
  customer_summary: CustomerSummaryView;
  follow_up: FollowUpStatusView | null;
  ownership: OwnershipView;
  handoff: null | {
    handoff_id: string;
    active: boolean;
    reason_code: string;
    requested_at: string;
    accepted_by: string | null;
  };
}

export interface SalesHandoffQueueItemReadModel {
  lead: SalesLeadReadModel;
  handoff_id: string;
  reason_code: string;
  requested_at: string;
  summary_preview: string | null;
}
export type ConversationDetail = SalesConversationDetailReadModel;
export type MessageTimelineItem = SalesMessageReadModel;
export type HandoffQueueItem = SalesHandoffQueueItemReadModel;
export type SalesRuntimeStatus = SalesRuntimeStatusReadModel;
