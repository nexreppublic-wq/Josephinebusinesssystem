import { z } from "zod";
import { SalesCommandError } from "../../integrations/sales-consultant/command-bridge.js";
import { SalesDashboardAdapter } from "../../integrations/sales-consultant/dashboard-adapter.js";
import { SqlSalesRuntimePersistence } from "../../integrations/sales-consultant/persistence-adapter.js";
import {
  SalesWorkflowConfigurationService,
  SalesWorkflowConfigurationError,
} from "../../integrations/sales-consultant/sales-workflow-configuration.js";
import {
  FrozenSalesWorkflowCapabilityAdapter,
  SalesWorkflowExecutionAdapter,
} from "../../integrations/sales-consultant/sales-workflow-execution-adapter.js";
import { SalesProjectionCompatibilityError } from "../../integrations/sales-consultant/sales-projection-compatibility-bridge.js";
import { SalesIntegrationError } from "../../integrations/sales-consultant/student-runtime-adapter.js";
import type { ApplicationDatabase } from "../../database/database.js";
import {
  ActiveCompanyBrainResolutionError,
  resolveAuthoritativeActiveCompanyBrain,
} from "../../core/company-brain/active-company-brain-resolver.js";
import { EmployeeRuntimeProjectionBindingError } from "../../core/company-brain/binding/employee-runtime-projection-binding-gate.js";
import { PortableCompanyBrainRoleProjectionError } from "../../core/company-brain/projection/portable-company-brain-role-projection.service.js";

const revisionSchema = z.object({ expectedRevision: z.number().int().nonnegative() });
const returnSchema = revisionSchema.extend({ reason: z.string().trim().min(1).max(500) });
const demoSchema = z.object({
  action: z.enum(["START_A", "NEXT_A", "START_B", "NEXT_B", "RESET", "SET_LANGUAGE"]),
  language: z.enum(["zh", "en"]).optional(),
}).superRefine((value, context) => {
  if (value.action === "SET_LANGUAGE" && !value.language) {
    context.addIssue({ code: "custom", message: "Demo language is required." });
  }
});
const workflowDraftSchema = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().min(10).max(5_000),
}).strict();
const workflowApprovalSchema = z.object({ note: z.string().trim().max(500).optional() }).strict();

export class SalesHttpController {
  readonly adapter: SalesDashboardAdapter;
  readonly #database: ApplicationDatabase | undefined;
  readonly #workflows: SalesWorkflowConfigurationService | undefined;

  constructor(database?: ApplicationDatabase) {
    this.adapter = new SalesDashboardAdapter(database ? new SqlSalesRuntimePersistence(database) : undefined);
    this.#database = database;
    this.#workflows = database ? new SalesWorkflowConfigurationService(database) : undefined;
  }

  status() {
    return this.adapter.getStatus();
  }

  async leads() {
    return await this.adapter.listLeads();
  }

  async handoffs() {
    return await this.adapter.listHandoffs();
  }

  async conversation(id: string) {
    const result = await this.adapter.getConversation(id);
    if (!result) throw new SalesCommandError(404, "CONVERSATION_NOT_FOUND", "Conversation not found.");
    return result;
  }

  async takeover(id: string, body: unknown) {
    const parsed = revisionSchema.safeParse(body);
    if (!parsed.success) throw new SalesCommandError(400, "INVALID_COMMAND", "Expected revision is required.");
    return await this.adapter.takeover(id, parsed.data.expectedRevision);
  }

  async returnToAi(id: string, body: unknown) {
    const parsed = returnSchema.safeParse(body);
    if (!parsed.success) throw new SalesCommandError(400, "INVALID_COMMAND", "A return reason is required.");
    return await this.adapter.returnToAi(id, parsed.data.expectedRevision, parsed.data.reason);
  }

  async demo(body: unknown) {
    const parsed = demoSchema.safeParse(body);
    if (!parsed.success) throw new SalesCommandError(400, "INVALID_DEMO_ACTION", "Demo action is invalid.");
    return await this.adapter.runDemo(parsed.data.action, parsed.data.language);
  }

  async #companyId(): Promise<string> {
    if (!this.#database) throw new SalesCommandError(409, "WORKFLOW_DATABASE_REQUIRED", "Sales Workflow database is not configured.");
    let active;
    try {
      active = await resolveAuthoritativeActiveCompanyBrain(this.#database);
    } catch (error) {
      if (error instanceof ActiveCompanyBrainResolutionError) {
        throw new SalesCommandError(409, error.code, "The deployment workspace Company Brain binding is ambiguous.");
      }
      throw error;
    }
    if (!active) throw new SalesCommandError(409, "ACTIVE_COMPANY_BRAIN_REQUIRED", "An ACTIVE Company Brain is required.");
    return active.companyId;
  }

  #service(): SalesWorkflowConfigurationService {
    if (!this.#workflows) throw new SalesCommandError(409, "WORKFLOW_DATABASE_REQUIRED", "Sales Workflow database is not configured.");
    return this.#workflows;
  }

  async workflowWorkspace() {
    const companyId = await this.#companyId();
    const brain = await resolveAuthoritativeActiveCompanyBrain(this.#database!);
    let workspace;
    try {
      workspace = await this.#service().workspace(companyId);
    } catch (error) {
      if (error instanceof SalesWorkflowConfigurationError
        || error instanceof SalesProjectionCompatibilityError
        || error instanceof SalesIntegrationError
        || error instanceof EmployeeRuntimeProjectionBindingError
        || error instanceof PortableCompanyBrainRoleProjectionError) {
        return {
          readiness: "NOT_CONFIGURED" as const,
          companyBrain: "ACTIVE" as const,
          companyId,
          companyBrainVersionId: brain?.versionId ?? null,
          active: null,
          history: await this.#service().list(companyId),
          execution: null,
          blocker: { code: String(error.code) },
        };
      }
      throw error;
    }
    if (!this.#database) return { ...workspace, companyBrainVersionId: brain?.versionId ?? null, execution: null };
    const executions = await new SalesWorkflowExecutionAdapter(this.#database, companyId,
      new FrozenSalesWorkflowCapabilityAdapter(this.#database, companyId)).list();
    const current = executions[0] ?? null;
    return { ...workspace, readiness: "CONFIGURED" as const, companyBrain: "ACTIVE" as const,
      companyBrainVersionId: brain?.versionId ?? null, execution: current ? {
      executionId: current.executionId,
      externalContactId: current.externalContactId,
      activeWorkflowId: current.plan.workflowId,
      activeWorkflowVersion: current.plan.workflowVersion,
      activeWorkflowName: current.plan.workflowName,
      currentStepId: current.currentStepId,
      lastTransition: current.lastTransition,
      nextExpectedAction: current.nextExpectedAction,
      ownerMode: current.ownerMode,
      status: current.status,
      revision: current.revision,
      updatedAt: current.updatedAt,
    } : null };
  }

  async createWorkflowDraft(body: unknown, actorId: string) {
    const parsed = workflowDraftSchema.safeParse(body);
    if (!parsed.success) throw new SalesCommandError(400, "INVALID_WORKFLOW_DESCRIPTION", "A name and natural-language workflow description are required.");
    return this.#service().createDraft({ companyId: await this.#companyId(), name: parsed.data.name,
      naturalLanguageIntent: parsed.data.description, actorId });
  }

  async reviseWorkflowDraft(workflowId: string, body: unknown, actorId: string) {
    const parsed = workflowDraftSchema.safeParse(body);
    if (!parsed.success) throw new SalesCommandError(400, "INVALID_WORKFLOW_DESCRIPTION", "A name and natural-language workflow description are required.");
    return this.#service().reviseDraft({ companyId: await this.#companyId(), workflowId,
      name: parsed.data.name, naturalLanguageIntent: parsed.data.description, actorId });
  }

  async workflowAction(workflowId: string, action: "preview" | "approve" | "activate" | "restore", body: unknown, actorId: string) {
    const companyId = await this.#companyId();
    try {
      if (action === "preview") return await this.#service().preview(companyId, workflowId);
      if (action === "approve") {
        const parsed = workflowApprovalSchema.safeParse(body);
        if (!parsed.success) throw new SalesCommandError(400, "INVALID_WORKFLOW_APPROVAL", "Approval note is invalid.");
        return await this.#service().approve({ companyId, workflowId, reviewerId: actorId,
          ...(parsed.data.note ? { note: parsed.data.note } : {}) });
      }
      if (action === "activate") return await this.#service().activate({ companyId, workflowId, actorId });
      return await this.#service().prepareRestore({ companyId, workflowId, actorId });
    } catch (error) {
      if (error instanceof SalesWorkflowConfigurationError) {
        throw new SalesCommandError(409, error.code, error.message);
      }
      throw error;
    }
  }

  async resetWorkflow(actorId: string) {
    return this.#service().resetToCompanyBrainDefault({ companyId: await this.#companyId(), actorId });
  }
}
