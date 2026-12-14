import { z } from "zod";

import type { ApplicationDatabase } from "../../database/database.js";
import { resolveAuthoritativeActiveCompanyBrain } from "../../core/company-brain/active-company-brain-resolver.js";
import { SalesCommandError } from "../../integrations/sales-consultant/command-bridge.js";
import type { SalesPlaybookIssue } from "../../integrations/sales-consultant/sales-playbook.js";
import { SalesPlaybookError, SalesPlaybookService } from "../../integrations/sales-consultant/sales-playbook-service.js";

// Structured form input (mode template or the student's own fields); the service validates every field.
// The form never accepts free JSON typed by the user, and the fixed Human handoff contract is not an input.
const draftSchema = z.object({
  name: z.string().trim().min(1).max(120),
  // v2.3.3 (Owner decision 2026-11-09): only the name is required; an empty description falls back to the name.
  description: z.string().trim().max(5_000).optional().default(""),
  playbook: z.object({ mode: z.enum(["DIRECT_CLOSE", "QA_GUIDE", "BOOKING", "CUSTOM"]) }).passthrough(),
}).strict();
const approvalSchema = z.object({ note: z.string().trim().max(500).optional() }).strict();

/** Field, line and reason of a refused save. Fixed values only: the typed text is never echoed. */
export type SalesPlaybookValidation = Omit<SalesPlaybookIssue, "field" | "reason">
  & { field: SalesPlaybookIssue["field"] | "name"; reason: SalesPlaybookIssue["reason"] | "REQUIRED" };
export class SalesPlaybookCommandError extends SalesCommandError {
  constructor(status: number, code: string, message: string, readonly validation: SalesPlaybookValidation | null) { super(status, code, message); }
}
function draftFailure(issues: readonly z.core.$ZodIssue[]): SalesPlaybookCommandError {
  const issue = issues.find((item) => item.path[0] === "name") ?? issues.find((item) => item.path[0] === "description");
  const field = issue?.path[0] === "name" || issue?.path[0] === "description" ? issue.path[0] : null;
  const validation: SalesPlaybookValidation | null = field && issue ? { field, line: null,
    reason: issue.code === "too_big" ? "TOO_LONG" : "REQUIRED", limit: issue.code === "too_big" ? Number(issue.maximum) : null } : null;
  return new SalesPlaybookCommandError(400, "INVALID_PLAYBOOK_DRAFT", "A name and a playbook mode are required.", validation);
}

/** Owner/Student sales center: Sales playbook (schema 1.1.0) for WhatsApp AI. Mutations are guarded by the caller. */
export class SalesPlaybookHttpController {
  readonly service: SalesPlaybookService;
  constructor(readonly database: ApplicationDatabase) { this.service = new SalesPlaybookService(database); }

  async #companyId() {
    const brain = await resolveAuthoritativeActiveCompanyBrain(this.database);
    if (!brain) throw new SalesCommandError(409, "PLAYBOOK_ACTIVE_BRAIN_REQUIRED", "An ACTIVE Company Brain is required.");
    return brain.companyId;
  }

  async #guard<T>(work: () => Promise<T>): Promise<T> {
    try { return await work(); }
    catch (error) {
      if (error instanceof SalesPlaybookError) throw new SalesPlaybookCommandError(409, error.code, error.message, error.issue);
      throw error;
    }
  }

  async workspace() { return this.#guard(async () => this.service.workspace(await this.#companyId())); }

  async create(body: unknown, actorId: string) {
    const parsed = draftSchema.safeParse(body);
    if (!parsed.success) throw draftFailure(parsed.error.issues);
    return this.#guard(async () => this.service.createDraft({ companyId: await this.#companyId(), name: parsed.data.name,
      naturalLanguageIntent: parsed.data.description, actorId, playbook: parsed.data.playbook }));
  }

  async revise(workflowId: string, body: unknown, actorId: string) {
    const parsed = draftSchema.safeParse(body);
    if (!parsed.success) throw draftFailure(parsed.error.issues);
    return this.#guard(async () => this.service.reviseDraft({ companyId: await this.#companyId(), workflowId, name: parsed.data.name,
      naturalLanguageIntent: parsed.data.description, actorId, playbook: parsed.data.playbook }));
  }

  async action(workflowId: string, action: "preview" | "approve" | "activate" | "restore", body: unknown, actorId: string) {
    return this.#guard(async () => {
      const companyId = await this.#companyId();
      if (action === "preview") return this.service.preview(companyId, workflowId);
      if (action === "approve") {
        const parsed = approvalSchema.safeParse(body);
        if (!parsed.success) throw new SalesCommandError(400, "INVALID_PLAYBOOK_APPROVAL", "Approval note is invalid.");
        return this.service.approve({ companyId, workflowId, reviewerId: actorId, ...(parsed.data.note ? { note: parsed.data.note } : {}) });
      }
      if (action === "activate") return this.service.activate({ companyId, workflowId, actorId });
      return this.service.prepareRestore({ companyId, workflowId, actorId });
    });
  }

  async deactivate(actorId: string) {
    return this.#guard(async () => this.service.deactivate({ companyId: await this.#companyId(), actorId }));
  }
}
