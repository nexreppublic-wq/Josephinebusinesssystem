import companyBrainDocument from "ai-sales-consultant-master/test-fixtures/appointment-service/company-brain" with { type: "json" };
import workflowConfiguration from "ai-sales-consultant-master/test-fixtures/appointment-service/student-workflow" with { type: "json" };
import { createPhase2GMockWhatsAppRuntime } from "ai-sales-consultant-master/mock-runtime";
import { createLocalNotificationAdapter } from "ai-sales-consultant-master/notification";
import { createWorkflowSemanticSafetyTestProvider } from "ai-sales-consultant-master/test-provider";
import { createLocalCatalogs } from "ai-sales-consultant-master/presentation";

export const SALES_PREVIEW_COMPANY_ID = "fictional-appointment";
export const SALES_PREVIEW_OPERATOR_ID = "dashboard-preview-operator";
export const SALES_PREVIEW_COMPANY_NAME = "Your Company";

export type SalesDemoLanguage = "zh" | "en";

const contacts = {
  zh: {
    A: { externalContactId: "demo-sales-journey-a", displayName: "陈小姐（演示）" },
    B: { externalContactId: "demo-sales-journey-b", displayName: "林先生（演示）" },
  },
  en: {
    A: { externalContactId: "demo-sales-journey-a", displayName: "Alex Tan (Demo)" },
    B: { externalContactId: "demo-sales-journey-b", displayName: "Jordan Lee (Demo)" },
  },
} as const;

export type SalesDemoJourney = keyof (typeof contacts)["en"];

const journeyMessages: Record<SalesDemoLanguage, Record<SalesDemoJourney, string[]>> = {
  en: {
    A: [
      "Hello.",
      "What is your price?",
      "My problem is choosing a service.",
      "My preferred time is evening.",
      "My requested service is relaxation.",
      "I want to request an appointment.",
    ],
    B: [
      "What is your price?",
      "My problem is choosing a service.",
      "I need time to consider.",
    ],
  },
  zh: {
    // The Frozen V1 local classifier intentionally accepts a small English
    // qualification grammar. Chinese remains the primary audience copy while
    // the short semantic counterpart keeps this local demo inside that grammar.
    A: [
      "你好。",
      "“价格是多少？” What is your price?",
      "“我正在选择合适的服务。” My problem is choosing a service.",
      "“我偏好晚上。” My 时间 is evening.",
      "“我想要放松服务。” My 服务 is relaxation.",
      "“我想预约。” I want to request an appointment.",
    ],
    B: [
      "“价格是多少？” What is your price?",
      "“我正在选择合适的服务。” My problem is choosing a service.",
      "“我需要一点时间考虑。” I need time to consider.",
    ],
  },
};

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function previewCompanyBrain(language: SalesDemoLanguage) {
  const document = clone(companyBrainDocument) as any;
  const fact = (type: string) => document.facts.find((item: any) => item.fact_type === type);
  fact("COMPANY_IDENTITY").value = {
    name: SALES_PREVIEW_COMPANY_NAME,
    preview_notice: "Local preview only; replace with the student's confirmed Company Brain.",
  };
  fact("PRODUCT_SERVICE_INFO").value = {
    service_id: "wellbeing-session",
    name: language === "zh" ? "晚间身心舒缓服务" : "Evening wellbeing session",
    duration_minutes: 45,
  };
  fact("PRICING").value = {
    structure: "fixed_fee_per_appointment",
    amount: 120,
    currency: "MYR",
    preview_notice: "Fictional preview price; no commercial offer is being made.",
  };
  fact("AVAILABILITY").value.scope = language === "zh" ? "仅限本地预览时段" : "Local preview schedule only";
  fact("SALES_PROCESS").value.steps = language === "zh" ? [
    "了解客户偏好的预约时间",
    "确认服务是否适合",
    "由人工确认预约与可用时段",
  ] : ["Discover preferred appointment time", "Confirm service fit", "Human confirms the appointment and available slot"];
  fact("PAYMENT_POLICY").value.method = language === "zh" ? "预约确认后由人工提供付款说明" : "A human provides payment instructions after appointment confirmation";
  fact("DELIVERY_FULFILMENT").value.mode = language === "zh" ? "在虚构演示地点提供面对面服务" : "In-person appointment at the fictional preview location";
  fact("CUSTOMER_SEGMENTS").value.segments = language === "zh" ? ["安排个人身心舒缓预约的虚构演示客户"] : ["People arranging a fictional personal wellbeing appointment"];
  if (language === "zh") fact("QUALIFICATION_CRITERIA").value.criteria = ["时间 captured", "服务 captured"];
  return document;
}

function previewWorkflow(language: SalesDemoLanguage) {
  const workflow = clone(workflowConfiguration) as any;
  if (language === "zh") {
    workflow.discovery_sequence = [
      { criterion_id: "preferred-time", criterion: "时间 captured" },
      { criterion_id: "requested-service", criterion: "服务 captured" },
    ];
  }
  return workflow;
}

export interface SalesDemoJourneyState {
  runtimeStep: number;
  presentationStep: number;
  presentationTotal: number;
  complete: boolean;
  phase: string;
}

export class LocalSalesPreviewRuntime {
  private runtime: any;
  private currentTime = new Date("2030-01-22T01:00:00.000Z");
  private sequence = 0;
  private demoLanguage: SalesDemoLanguage = "en";
  private readonly journeySteps = new Map<SalesDemoJourney, number>();
  private readonly presentationSteps = new Map<SalesDemoJourney, number>();
  private readonly startedContacts = new Set<string>();
  private journeyBFollowUpScheduled = false;
  private journeyBReplySent = false;

  constructor() {
    this.runtime = this.composeRuntime();
  }

  private composeRuntime() {
    return createPhase2GMockWhatsAppRuntime({
      company_id: SALES_PREVIEW_COMPANY_ID,
      companyBrainDocument: previewCompanyBrain(this.demoLanguage),
      workflowConfiguration: previewWorkflow(this.demoLanguage),
      operators: [{ company_id: SALES_PREVIEW_COMPANY_ID, operator_id: SALES_PREVIEW_OPERATOR_ID }],
      clock: () => this.currentTime.toISOString(),
      idFactory: (kind: string, externalContactId?: string) =>
        `${SALES_PREVIEW_COMPANY_ID}:${kind}:${externalContactId ?? "internal"}:${++this.sequence}`,
      limits: {
        max_context_messages: 6,
        max_context_characters: 8192,
        max_message_characters: 4096,
      },
      presentation: {
        default_language: this.demoLanguage,
        supported_languages: ["en", "zh"],
        max_response_characters: 2048,
        catalogs: createLocalCatalogs(),
      },
      notificationPort: createLocalNotificationAdapter(),
      retryLimit: 2,
      semanticSafetyClassifier: createWorkflowSemanticSafetyTestProvider(),
    });
  }

  reset(language: SalesDemoLanguage = this.demoLanguage) {
    this.demoLanguage = language;
    this.currentTime = new Date("2030-01-22T01:00:00.000Z");
    this.sequence = 0;
    this.journeySteps.clear();
    this.presentationSteps.clear();
    this.startedContacts.clear();
    this.journeyBFollowUpScheduled = false;
    this.journeyBReplySent = false;
    this.runtime = this.composeRuntime();
  }

  private advanceClock(minutes = 1) {
    this.currentTime = new Date(this.currentTime.getTime() + minutes * 60_000);
  }

  private async receive(externalContactId: string, text: string) {
    this.advanceClock();
    this.startedContacts.add(externalContactId);
    return this.runtime.receive({
      external_contact_id: externalContactId,
      external_message_id: `preview-inbound-${++this.sequence}`,
      channel: "MOCK_WHATSAPP",
      message_type: "TEXT",
      text,
      timestamp: this.currentTime.toISOString(),
    });
  }

  getDemoState() {
    const stateFor = (journey: SalesDemoJourney): SalesDemoJourneyState => {
      const runtimeStep = this.journeySteps.get(journey) ?? 0;
      const presentationStep = this.presentationSteps.get(journey) ?? 0;
      const presentationTotal = journey === "A" ? 14 : 9;
      return {
        runtimeStep,
        presentationStep,
        presentationTotal,
        complete: presentationStep >= presentationTotal,
        phase: `${journey}_${presentationStep}`,
      };
    };
    return {
      language: this.demoLanguage,
      companyDisplayName: SALES_PREVIEW_COMPANY_NAME,
      dataClassification: "DEMO_FICTIONAL_DATA" as const,
      businessCurrency: "MYR" as const,
      journeys: { A: stateFor("A"), B: stateFor("B") },
    };
  }

  private setPresentationStep(journey: SalesDemoJourney, runtimeStep: number) {
    const journeyAMap = [0, 2, 4, 5, 6, 7, 12];
    const journeyBMap = [0, 2, 3, 3];
    const next = journey === "A" ? journeyAMap[runtimeStep] ?? 12 : journeyBMap[runtimeStep] ?? 3;
    this.presentationSteps.set(journey, next);
  }

  async advanceJourney(journey: SalesDemoJourney) {
    const currentStep = this.journeySteps.get(journey) ?? 0;
    const contact = contacts[this.demoLanguage][journey];
    const messages = journeyMessages[this.demoLanguage][journey];
    if (currentStep < messages.length) {
      const result = await this.receive(contact.externalContactId, messages[currentStep]!);
      this.journeySteps.set(journey, currentStep + 1);
      this.setPresentationStep(journey, currentStep + 1);
      return { journey, step: currentStep + 1, result };
    }

    if (journey === "B" && !this.journeyBFollowUpScheduled) {
      this.advanceClock();
      const result = await this.runtime.schedule_follow_up({
        external_contact_id: contact.externalContactId,
        follow_up_id: "journey-b-follow-up",
      });
      this.journeyBFollowUpScheduled = true;
      this.presentationSteps.set("B", 5);
      return { journey, step: "FOLLOW_UP_SCHEDULED", result };
    }

    if (journey === "B" && !this.journeyBReplySent) {
      const reply = this.demoLanguage === "zh" ? "“请再介绍一下服务。” What is your service?" : "What is your service?";
      const result = await this.receive(contact.externalContactId, reply);
      this.journeyBReplySent = true;
      this.presentationSteps.set("B", 9);
      return { journey, step: "CUSTOMER_REPLY", result };
    }

    return { journey, step: "COMPLETE", result: await this.inspect(contact.externalContactId) };
  }

  getStartedContacts() {
    return [...this.startedContacts].map((externalContactId) => ({
      externalContactId,
      displayName:
        Object.values(contacts[this.demoLanguage]).find((contact) => contact.externalContactId === externalContactId)?.displayName ??
        externalContactId,
    }));
  }

  async inspect(externalContactId: string) {
    if (!this.startedContacts.has(externalContactId)) return null;
    return await this.runtime.inspect(externalContactId);
  }

  async findByConversationId(conversationId: string) {
    for (const contact of this.getStartedContacts()) {
      const inspection = await this.inspect(contact.externalContactId);
      if (inspection?.state?.conversation_id === conversationId) return { ...contact, inspection };
    }
    return null;
  }

  async acceptHandoff(externalContactId: string, expectedRevision: number) {
    this.advanceClock();
    const result = await this.runtime.accept_handoff({
      external_contact_id: externalContactId,
      actor_id: SALES_PREVIEW_OPERATOR_ID,
      expected_revision: expectedRevision,
    });
    if (externalContactId === contacts[this.demoLanguage].A.externalContactId && result?.changed) {
      this.presentationSteps.set("A", 14);
    }
    return result;
  }

  async returnToAi(externalContactId: string, expectedRevision: number, reason: string) {
    this.advanceClock();
    return await this.runtime.return_to_ai({
      external_contact_id: externalContactId,
      actor_id: SALES_PREVIEW_OPERATOR_ID,
      expected_revision: expectedRevision,
      reason,
    });
  }
}
