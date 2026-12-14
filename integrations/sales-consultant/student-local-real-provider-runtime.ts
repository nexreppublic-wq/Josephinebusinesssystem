import { randomUUID } from "node:crypto";

import { createPhase2GMockWhatsAppRuntime } from "ai-sales-consultant-master/mock-runtime";
import { createLocalNotificationAdapter } from "ai-sales-consultant-master/notification";
import { createLocalCatalogs } from "ai-sales-consultant-master/presentation";

import type { ApplicationDatabase } from "../../database/database.js";
import { EmployeeRuntimeKnowledgeStateGate } from "../../core/company-brain/binding/employee-runtime-knowledge-state-gate.js";
import type { EmployeeRuntimeProjectionBinding } from "../../core/company-brain/binding/employee-runtime-projection-binding-gate.js";
import { assertNoSecrets } from "../../core/agent-runtime/secret-guard.js";
import { SqlSalesRuntimePersistence } from "./persistence-adapter.js";
import { SalesStudentRuntimeAdapter } from "./student-runtime-adapter.js";
import {
  SalesStudentTurnRecordSchema,
  type SalesProviderBoundary,
  type SalesStudentTurnRecord,
} from "./real-provider-contract.js";
import {
  buildSalesCoreRuntimeDocument,
  REQUIRED_SALES_FACT_TYPES,
  type SalesCoreRuntimeDocument,
  type SalesFactSourceEvidence,
} from "./sales-projection-compatibility-bridge.js";
import {
  applyResolvedSalesWorkflowToRuntimeDocument,
  SalesWorkflowConfigurationService,
  type ResolvedSalesWorkflow,
} from "./sales-workflow-configuration.js";
import { SqlSalesRealProviderTurnPersistence } from "./real-provider-turn.persistence.js";
import {
  ResolvedSignalAwareSalesSemanticClassifier,
  SalesResolvedSignalError,
  SqlSalesResolvedMandatorySignalPersistence,
  type SalesMandatorySignalRecord,
} from "./resolved-mandatory-signal.persistence.js";

export interface SalesLocalRuntimeOptions {
  database: ApplicationDatabase;
  companyId: string;
  provider: SalesProviderBoundary;
  environment?: NodeJS.ProcessEnv;
  sensitiveValues?: readonly string[];
  clock?: () => string;
  idFactory?: () => string;
  semanticTurnScope?: "CONVERSATION" | "CURRENT_MESSAGE_ONLY";
}

export class SalesStudentLocalRealProviderRuntime {
  readonly workflowSelection: Readonly<Pick<ResolvedSalesWorkflow,
    "source" | "workflowId" | "version" | "name" | "configurationDigest" | "sourceCompanyBrainVersionId">>;
  readonly #student: SalesStudentRuntimeAdapter;
  readonly #snapshots: SqlSalesRuntimePersistence;
  readonly #turns: SqlSalesRealProviderTurnPersistence;
  readonly #signals: SqlSalesResolvedMandatorySignalPersistence;
  readonly #semanticSafety: ResolvedSignalAwareSalesSemanticClassifier;
  readonly #provider: SalesProviderBoundary;
  readonly #database: ApplicationDatabase;
  readonly #companyId: string;
  readonly #binding: EmployeeRuntimeProjectionBinding;
  readonly #factEvidence: SalesFactSourceEvidence[];
  readonly #runtime: any;
  readonly #clock: () => string;
  readonly #idFactory: () => string;
  readonly #turnCount = new Map<string, number>();
  readonly #rehydrationInflight = new Map<string, Promise<void>>();
  readonly #sensitiveValues: readonly string[];

  private constructor(
    options: SalesLocalRuntimeOptions,
    binding: EmployeeRuntimeProjectionBinding,
    document: SalesCoreRuntimeDocument,
    workflow: ResolvedSalesWorkflow,
  ) {
    this.#student = new SalesStudentRuntimeAdapter(options.database, options.environment);
    this.#snapshots = new SqlSalesRuntimePersistence(options.database);
    this.#turns = new SqlSalesRealProviderTurnPersistence(options.database, options.sensitiveValues);
    this.#signals = new SqlSalesResolvedMandatorySignalPersistence(options.database, options.sensitiveValues);
    this.#semanticSafety = new ResolvedSignalAwareSalesSemanticClassifier(
      options.provider.semanticSafetyClassifier,
      this.#signals,
      options.semanticTurnScope,
    );
    this.#provider = options.provider;
    this.#database = options.database;
    this.#companyId = options.companyId;
    this.#binding = binding;
    this.#factEvidence = buildSalesCoreRuntimeDocument(binding).evidence;
    this.#clock = options.clock ?? (() => new Date().toISOString());
    this.#idFactory = options.idFactory ?? randomUUID;
    this.#sensitiveValues = options.sensitiveValues ?? [];
    this.workflowSelection = Object.freeze({
      source: workflow.source,
      workflowId: workflow.workflowId,
      version: workflow.version,
      name: workflow.name,
      configurationDigest: workflow.configurationDigest,
      sourceCompanyBrainVersionId: workflow.sourceCompanyBrainVersionId,
    });
    this.#runtime = createPhase2GMockWhatsAppRuntime({
      company_id: options.companyId,
      companyBrainDocument: applyResolvedSalesWorkflowToRuntimeDocument(document, workflow),
      workflowConfiguration: workflow.frozenConfiguration,
      operators: [{ company_id: options.companyId, operator_id: "student-local-sales-operator" }],
      clock: this.#clock,
      idFactory: (kind: string, external?: string) => `student-local:${kind}:${external ?? "internal"}:${this.#idFactory()}`,
      limits: { max_context_messages: 8, max_context_characters: 12_000, max_message_characters: 4_096 },
      presentation: { default_language: "en", supported_languages: ["en"], max_response_characters: 4_096, catalogs: createLocalCatalogs() },
      notificationPort: createLocalNotificationAdapter(),
      retryLimit: 2,
      generator: options.provider.generator,
      semanticSafetyClassifier: this.#semanticSafety,
    });
  }

  static async create(options: SalesLocalRuntimeOptions): Promise<SalesStudentLocalRealProviderRuntime> {
    const student = new SalesStudentRuntimeAdapter(options.database, options.environment);
    const binding = await student.bindCompanyBrain(options.companyId);
    const assessment = new EmployeeRuntimeKnowledgeStateGate().evaluate(
      binding,
      REQUIRED_SALES_FACT_TYPES.map((factType) => ({ kind: "SALES_FACT" as const, factType, required: true })),
    );
    if (!assessment.providerInvocationAllowed) throw new Error("SALES_CONFIGURATION_GAP");
    const bridge = buildSalesCoreRuntimeDocument(binding);
    const workflow = await new SalesWorkflowConfigurationService(options.database).resolve(options.companyId);
    return new SalesStudentLocalRealProviderRuntime(options, binding, bridge.document, workflow);
  }

  async #assertCurrentBinding(): Promise<void> {
    await this.#student.bindCompanyBrain(this.#companyId, this.#binding.projection);
  }

  async #ensureContactRuntime(externalContactId: string): Promise<void> {
    const inflight = this.#rehydrationInflight.get(externalContactId);
    if (inflight) return inflight;
    const operation = (async () => {
      const persisted = await this.#snapshots.getByExternalContact(this.#companyId, externalContactId);
      const active = this.#runtime.resolve_contact(externalContactId);
      if (active) {
        if (persisted && (active.company_id !== persisted.companyId
          || active.contact_id !== persisted.contactId
          || active.conversation_id !== persisted.conversationId)) {
          throw new Error("SALES_RUNTIME_PERSISTENCE_BINDING_MISMATCH");
        }
        return;
      }
      if (!persisted) return;
      if (persisted.source !== "STUDENT_RUNTIME" || persisted.companyId !== this.#companyId
        || persisted.externalContactId !== externalContactId) {
        throw new Error("SALES_PERSISTED_CONVERSATION_BINDING_MISMATCH");
      }
      const inspection = persisted.snapshot as any;
      if (!inspection?.resolution || !inspection?.state
        || inspection.resolution.company_id !== persisted.companyId
        || inspection.resolution.external_contact_id !== persisted.externalContactId
        || inspection.resolution.contact_id !== persisted.contactId
        || inspection.resolution.conversation_id !== persisted.conversationId
        || inspection.state.company_id !== persisted.companyId
        || inspection.state.contact_id !== persisted.contactId
        || inspection.state.conversation_id !== persisted.conversationId
        || inspection.state.revision !== persisted.revision
        || inspection.state.owner_mode !== persisted.ownerMode) {
        throw new Error("SALES_PERSISTED_CONVERSATION_CORRUPT");
      }
      const restored = await this.#runtime.rehydrate({
        external_contact_id: externalContactId,
        display_name: persisted.displayName,
        inspection,
      });
      if (restored?.state?.conversation_id !== persisted.conversationId
        || restored?.state?.contact_id !== persisted.contactId
        || restored?.state?.revision !== persisted.revision
        || restored?.state?.owner_mode !== persisted.ownerMode) {
        throw new Error("SALES_RUNTIME_REHYDRATION_VERIFICATION_FAILED");
      }
      const historicalTurns = Array.isArray(restored.messages)
        ? restored.messages.filter((message: any) => message?.direction === "INCOMING" && message?.actor === "CUSTOMER").length
        : 0;
      this.#turnCount.set(persisted.conversationId, historicalTurns);
    })().finally(() => this.#rehydrationInflight.delete(externalContactId));
    this.#rehydrationInflight.set(externalContactId, operation);
    return operation;
  }

  async receiveTurn(input: { externalContactId: string; displayName: string; message: string }): Promise<SalesStudentTurnRecord> {
    assertNoSecrets(input, "Sales local inbound turn", this.#sensitiveValues);
    await this.#assertCurrentBinding();
    await this.#ensureContactRuntime(input.externalContactId);
    const turnId = this.#idFactory();
    const requestTimestamp = this.#clock();
    this.#provider.beginTurn(turnId);
    let result: any;
    let evidence;
    try {
      result = await this.#runtime.receive({
        external_contact_id: input.externalContactId,
        external_message_id: turnId,
        channel: "MOCK_WHATSAPP",
        message_type: "TEXT",
        text: input.message,
        timestamp: requestTimestamp,
      });
    } finally {
      evidence = this.#provider.completeTurn(turnId);
    }
    const inspection = await this.#runtime.inspect(input.externalContactId);
    if (!inspection?.state?.conversation_id) throw new Error("SALES_RUNTIME_INSPECTION_MISSING");
    const conversationId = String(inspection.state.conversation_id);
    const turnNumber = (this.#turnCount.get(conversationId) ?? 0) + 1;
    this.#turnCount.set(conversationId, turnNumber);
    const salesResult = result?.sales_result ?? {};
    const activeHandoff = Array.isArray(inspection.handoffs) ? inspection.handoffs.find((handoff: any) => handoff.active) : null;
    const ownerMode = inspection.state.owner_mode as "AI" | "WAITING_HUMAN" | "HUMAN";
    const customerFacingReply = salesResult.status === "SENT" && salesResult.response?.sendable === true
      ? String(salesResult.response.text) : null;
    const safeFailure = salesResult.status === "BLOCKED" || salesResult.status === "REJECTED";
    const paused = salesResult.status === "AI_SILENT_OWNER" || ownerMode === "HUMAN";
    const humanAssist = ownerMode === "WAITING_HUMAN" || salesResult.status === "HUMAN_ASSIST_ONLY";
    const groundedIds = new Set<string>(salesResult.response?.manifest?.grounded_fact_ids ?? []);
    const documentFacts = buildSalesCoreRuntimeDocument(this.#binding).document.facts;
    const businessEvidence = this.#factEvidence.filter((entry) => {
      const factId = documentFacts.find((fact) => fact.fact_type === entry.factType)?.fact_id;
      return groundedIds.size === 0 ? entry.runtimeState !== "CONFIRMED" : factId ? groundedIds.has(factId) : false;
    }).map((entry) => ({ factType: entry.factType, state: entry.runtimeState, sourceReferences: entry.sourceReferences }));
    const record = SalesStudentTurnRecordSchema.parse({
      schemaVersion: "1.0.0", turnId, companyId: this.#companyId, conversationId, turnNumber,
      customerMessage: input.message, customerFacingReply,
      status: paused ? "AI_PAUSED" : humanAssist ? "HUMAN_ASSIST" : safeFailure ? "FAILED_SAFE" : "COMPLETED",
      qualification: { leadStage: inspection.state.lead_stage, evidence: inspection.qualification_evidence ?? [] },
      intent: inspection.state.intent,
      nextAction: paused ? "AI_PAUSED" : humanAssist ? "HUMAN_HANDOFF" : safeFailure ? "SAFE_FAILURE"
        : (inspection.follow_ups?.length ?? 0) > 0 ? "FOLLOW_UP" : "CONTINUE_LOCAL_CONVERSATION",
      followUp: { required: (inspection.follow_ups?.length ?? 0) > 0, plans: inspection.follow_ups ?? [] },
      handoff: { required: Boolean(activeHandoff) || ownerMode !== "AI", reason: activeHandoff?.handoff_reason ?? inspection.state.handoff_reason ?? null, ownerMode },
      askHuman: Boolean(activeHandoff) || ownerMode !== "AI" || safeFailure,
      businessEvidence,
      binding: { activeBrainVersionId: this.#binding.companyBrain.activeBrainVersionId,
        activeBrainDigest: this.#binding.companyBrain.activeBrainDigest, projectionDigest: this.#binding.projectionDigest,
        bindingDigest: this.#binding.bindingDigest },
      provider: evidence,
      policy: { localNonProductionOnly: true, externalActions: [] },
      requestTimestamp, responseTimestamp: this.#clock(),
    });
    assertNoSecrets(record, "Sales local real-provider result", this.#sensitiveValues);
    await this.#snapshots.persist({ companyId: this.#companyId, externalContactId: input.externalContactId,
      displayName: input.displayName, source: "STUDENT_RUNTIME", inspection });
    const observed = this.#semanticSafety.takeObserved(conversationId) as any;
    if (activeHandoff?.handoff_id) {
      const matching = Array.isArray(observed?.escalation_signals)
        ? observed.escalation_signals.find((signal: any) => signal?.reason === activeHandoff.handoff_reason) : null;
      const triggeringMessageId = Array.isArray(matching?.message_ids) && matching.message_ids.length > 0
        ? String(matching.message_ids.at(-1)) : `mock-inbound:${turnId}`;
      await this.#signals.recordOpen({ signalId: this.#idFactory(), companyId: this.#companyId,
        conversationId, externalContactId: input.externalContactId, handoffId: String(activeHandoff.handoff_id),
        signalType: String(activeHandoff.handoff_reason), triggeringMessageId,
        triggeringMessage: input.message, createdAt: this.#clock() });
    }
    await this.#turns.persist(record);
    return record;
  }

  async #persistTransitionSnapshot(externalContactId: string, inspection: any): Promise<void> {
    const conversationId = String(inspection?.state?.conversation_id ?? "");
    if (!conversationId) throw new Error("SALES_RUNTIME_INSPECTION_MISSING");
    const existing = await this.#snapshots.get(this.#companyId, conversationId);
    if (!existing) throw new Error("SALES_PERSISTED_CONVERSATION_NOT_FOUND");
    await this.#snapshots.persist({ companyId: this.#companyId, externalContactId,
      displayName: existing.displayName, source: "STUDENT_RUNTIME", inspection });
  }

  async mandatorySignals(externalContactId: string): Promise<SalesMandatorySignalRecord[]> {
    await this.#ensureContactRuntime(externalContactId);
    const inspection = await this.#runtime.inspect(externalContactId);
    if (!inspection?.state?.conversation_id) throw new Error("SALES_CONVERSATION_NOT_FOUND");
    return this.#signals.list(this.#companyId, String(inspection.state.conversation_id));
  }

  async acceptHumanTakeover(externalContactId: string): Promise<unknown> {
    await this.#ensureContactRuntime(externalContactId);
    const inspection = await this.#runtime.inspect(externalContactId);
    if (!inspection?.state) throw new Error("SALES_CONVERSATION_NOT_FOUND");
    const activeHandoff = Array.isArray(inspection.handoffs) ? inspection.handoffs.find((handoff: any) => handoff.active) : null;
    if (!activeHandoff?.handoff_id) throw new SalesResolvedSignalError("ACTIVE_HANDOFF_NOT_FOUND");
    const result = await this.#runtime.accept_handoff({ external_contact_id: externalContactId,
      actor_id: "student-local-sales-operator", expected_revision: inspection.state.revision });
    if (!(result as any)?.changed) throw new SalesResolvedSignalError("HUMAN_TAKEOVER_REJECTED");
    const after = await this.#runtime.inspect(externalContactId);
    await this.#signals.markHumanTakeover({ companyId: this.#companyId,
      conversationId: String(inspection.state.conversation_id), handoffId: String(activeHandoff.handoff_id),
      actor: "student-local-sales-operator", occurredAt: this.#clock() });
    await this.#persistTransitionSnapshot(externalContactId, after);
    return result;
  }

  async resolveMandatorySignal(externalContactId: string, input: {
    signalId: string;
    handoffId: string;
    reason: string;
  }): Promise<SalesMandatorySignalRecord> {
    await this.#ensureContactRuntime(externalContactId);
    const inspection = await this.#runtime.inspect(externalContactId);
    if (!inspection?.state) throw new Error("SALES_CONVERSATION_NOT_FOUND");
    if (inspection.state.owner_mode !== "HUMAN") throw new SalesResolvedSignalError("HUMAN_OWNERSHIP_REQUIRED");
    const activeHandoff = Array.isArray(inspection.handoffs) ? inspection.handoffs.find((handoff: any) => handoff.active) : null;
    if (!activeHandoff?.handoff_id || String(activeHandoff.handoff_id) !== input.handoffId) {
      throw new SalesResolvedSignalError("SIGNAL_RESOLUTION_HANDOFF_MISMATCH");
    }
    return this.#signals.resolve({ signalId: input.signalId, companyId: this.#companyId,
      conversationId: String(inspection.state.conversation_id), handoffId: input.handoffId,
      actor: "student-local-sales-operator", reason: input.reason, occurredAt: this.#clock() });
  }

  async returnToAi(externalContactId: string, input: {
    signalId: string;
    handoffId: string;
    reason: string;
  }): Promise<unknown> {
    await this.#assertCurrentBinding();
    const activeWorkflow = await new SalesWorkflowConfigurationService(this.#database).resolve(this.#companyId);
    if (activeWorkflow.configurationDigest !== this.workflowSelection.configurationDigest
      || activeWorkflow.workflowId !== this.workflowSelection.workflowId
      || activeWorkflow.version !== this.workflowSelection.version) {
      throw new SalesResolvedSignalError("RETURN_TO_AI_ACTIVE_WORKFLOW_CHANGED");
    }
    await this.#ensureContactRuntime(externalContactId);
    const inspection = await this.#runtime.inspect(externalContactId);
    if (!inspection?.state) throw new Error("SALES_CONVERSATION_NOT_FOUND");
    if (inspection.state.owner_mode !== "HUMAN") throw new SalesResolvedSignalError("HUMAN_OWNERSHIP_REQUIRED");
    const conversationId = String(inspection.state.conversation_id);
    const activeHandoff = Array.isArray(inspection.handoffs) ? inspection.handoffs.find((handoff: any) => handoff.active) : null;
    const resolution = await this.#signals.getBySignal(this.#companyId, conversationId, input.signalId);
    if (!activeHandoff?.handoff_id || String(activeHandoff.handoff_id) !== input.handoffId
      || !resolution || resolution.handoffId !== input.handoffId
      || resolution.state !== "RESOLVED_BY_HUMAN" || resolution.returnToAiAt !== null) {
      throw new SalesResolvedSignalError("RETURN_TO_AI_RESOLUTION_REQUIRED");
    }
    const result = await this.#runtime.return_to_ai({ external_contact_id: externalContactId,
      actor_id: "student-local-sales-operator", expected_revision: inspection.state.revision, reason: input.reason });
    if (!(result as any)?.changed) throw new SalesResolvedSignalError("RETURN_TO_AI_REJECTED");
    const afterReturn = await this.#runtime.inspect(externalContactId);
    const updated = await this.#signals.markReturnToAi({ signalId: input.signalId, companyId: this.#companyId,
      conversationId, handoffId: input.handoffId, revision: Number(afterReturn.state.revision), occurredAt: this.#clock() });
    let followUpReevaluation: unknown;
    try {
      followUpReevaluation = await this.#runtime.schedule_follow_up({
        external_contact_id: externalContactId,
        follow_up_id: this.#idFactory(),
        correlation_id: `student-return-to-ai-follow-up:${input.signalId}`,
      });
    } catch {
      await this.#persistTransitionSnapshot(externalContactId, afterReturn);
      throw new SalesResolvedSignalError("RETURN_TO_AI_FOLLOW_UP_REEVALUATION_FAILED");
    }
    const afterReevaluation = await this.#runtime.inspect(externalContactId);
    await this.#persistTransitionSnapshot(externalContactId, afterReevaluation);
    return { ...(result as object), resolvedSignal: updated, followUpReevaluation };
  }

  async scheduleFollowUp(externalContactId: string): Promise<unknown> {
    await this.#ensureContactRuntime(externalContactId);
    return this.#runtime.schedule_follow_up({ external_contact_id: externalContactId, follow_up_id: this.#idFactory() });
  }
}
