import { randomUUID } from "node:crypto";

import { z } from "zod";

import type { ApplicationDatabase, SqlExecutor } from "../../database/database.js";
import { resolveAuthoritativeActiveCompanyBrain } from "../company-brain/active-company-brain-resolver.js";

export const WorkingPreferenceScopeSchema = z.enum(["GLOBAL", "MARKETING", "BRAND", "ADS", "SALES", "WORKFLOW"]);
const PreferenceContentSchema = z.object({
  scope: WorkingPreferenceScopeSchema,
  agentId: z.string().trim().min(1).max(100).nullable().default(null),
  workflowContext: z.string().trim().min(1).max(500).nullable().default(null),
  instruction: z.string().trim().min(1).max(4_000),
}).strict();
const ConfirmedPreferenceSchema = PreferenceContentSchema.extend({
  confirmed: z.literal(true),
  confirmationReason: z.string().trim().min(1).max(1_000),
}).strict();

export class WorkingPreferenceError extends Error {}

export class AgentWorkingPreferenceService {
  constructor(
    private readonly database: ApplicationDatabase,
    private readonly now: () => string = () => new Date().toISOString(),
    private readonly generateId: () => string = randomUUID,
  ) {}

  async propose(input: { conversationId: string; sourceMessageId: string; instruction: string; agentId?: string | null; scope?: z.infer<typeof WorkingPreferenceScopeSchema> }) {
    const companyId = await this.#activeCompanyId(this.database);
    const scope = input.scope ?? scopeForAgent(input.agentId ?? null);
    const id = this.generateId();
    await this.database.query(
      `INSERT INTO agent_working_preference_proposals
       (id,company_id,conversation_id,source_message_id,scope,agent_id,workflow_context,instruction,status,proposed_at)
       VALUES($1,$2,$3,$4,$5,$6,NULL,$7,'PENDING',$8)
       ON CONFLICT(source_message_id) DO NOTHING`,
      [id, companyId, input.conversationId, input.sourceMessageId, scope, input.agentId ?? null, input.instruction, this.now()],
    );
    const existing = await this.database.query<{ id: string }>("SELECT id FROM agent_working_preference_proposals WHERE source_message_id=$1", [input.sourceMessageId]);
    return { proposalId: existing.rows[0]?.id ?? id, scope, status: "PENDING" as const };
  }

  async list(agentId: string | null = null) {
    if(agentId && !["marketing-manager","brand-ambassador","ads-specialist","sales-consultant"].includes(agentId)) throw new WorkingPreferenceError("INVALID_EMPLOYEE_SCOPE");
    const active = await resolveAuthoritativeActiveCompanyBrain(this.database,{includeContent:false});
    const precedence = ["SYSTEM_SAFETY", "HUMAN_APPROVAL", "ACTIVE_COMPANY_BRAIN", "ACTIVE_WORKFLOW", "HUMAN_CONFIRMED_PREFERENCE", "CONVERSATION_CONTEXT"];
    // Reading the Preferences page before the first Brain import is a valid
    // onboarding state. It must not turn the entire Dashboard into a generic
    // request failure. Mutations and runtime reads remain fail-closed through
    // #activeCompanyId / activeFor.
    if (!active) return { precedence, preferences: [], proposals: [], activeCompanyBrainRequired: true };
    const companyId = active.companyId;
    const [preferences, proposals] = await Promise.all([
      this.database.query<Record<string, unknown>>(
        `SELECT p.id, v.version_number AS "versionNumber", v.scope, v.agent_id AS "agentId",
          v.workflow_context AS "workflowContext", v.instruction, v.status,
          v.confirmed_by AS "confirmedBy", v.confirmation_reason AS "confirmationReason",
          v.created_at::text AS "createdAt",
          COALESCE((SELECT jsonb_agg(jsonb_build_object('versionNumber',h.version_number,'scope',h.scope,
            'agentId',h.agent_id,'workflowContext',h.workflow_context,'instruction',h.instruction,
            'status',h.status,'confirmedBy',h.confirmed_by,'confirmationReason',h.confirmation_reason,
            'createdAt',h.created_at) ORDER BY h.version_number DESC)
            FROM agent_working_preference_versions h WHERE h.preference_id=p.id),'[]'::jsonb) AS history
         FROM agent_working_preferences p
         JOIN LATERAL (SELECT * FROM agent_working_preference_versions WHERE preference_id=p.id ORDER BY version_number DESC LIMIT 1) v ON true
         WHERE p.company_id=$1 ORDER BY v.created_at DESC`, [companyId]),
      this.database.query<Record<string, unknown>>(
        `SELECT id,scope,agent_id AS "agentId",workflow_context AS "workflowContext",instruction,status,
          proposed_at::text AS "proposedAt" FROM agent_working_preference_proposals
         WHERE company_id=$1 AND status='PENDING' ORDER BY proposed_at DESC`, [companyId]),
    ]);
    const scoped = (row: Record<string, unknown>) => !agentId || (row.agentId ? row.agentId === agentId : row.scope === scopeForAgent(agentId));
    return { precedence, preferences: preferences.rows.filter(scoped), proposals: proposals.rows.filter(scoped), activeCompanyBrainRequired: false };
  }

  async activeFor(agentId: string | null) {
    const companyId = await this.#activeCompanyId(this.database);
    return (await this.database.query<{ preferenceId: string; versionId: string; versionNumber: number; scope: z.infer<typeof WorkingPreferenceScopeSchema>; instruction: string }>(
      `SELECT p.id AS "preferenceId",v.id AS "versionId",v.version_number AS "versionNumber",v.scope,v.instruction
       FROM agent_working_preferences p
       JOIN LATERAL (SELECT * FROM agent_working_preference_versions WHERE preference_id=p.id ORDER BY version_number DESC LIMIT 1) v ON true
       WHERE p.company_id=$1 AND v.status='ACTIVE'
         AND (v.agent_id=$2 OR (v.agent_id IS NULL AND (v.scope='GLOBAL' OR ($2='marketing-manager' AND v.scope='MARKETING')
           OR ($2='brand-ambassador' AND v.scope='BRAND') OR ($2='ads-specialist' AND v.scope='ADS')
           OR ($2='sales-consultant' AND v.scope='SALES'))))
       ORDER BY CASE v.scope WHEN 'GLOBAL' THEN 1 ELSE 2 END,v.created_at,p.id`, [companyId, agentId])).rows;
  }

  async create(raw: unknown) {
    const input = ConfirmedPreferenceSchema.parse(raw);
    const companyId = await this.#activeCompanyId(this.database);
    return this.database.transaction(async transaction => {
      const preferenceId = this.generateId();
      await transaction.query("INSERT INTO agent_working_preferences(id,company_id,created_at) VALUES($1,$2,$3)", [preferenceId, companyId, this.now()]);
      return this.#append(transaction, preferenceId, 1, input, "ACTIVE", null);
    });
  }

  async confirmProposal(proposalId: string, raw: unknown) {
    const decision = z.object({ confirmed: z.literal(true), confirmationReason: z.string().trim().min(1).max(1_000) }).strict().parse(raw);
    return this.database.transaction(async transaction => {
      const row = (await transaction.query<{ companyId: string; scope: z.infer<typeof WorkingPreferenceScopeSchema>; agentId: string | null; workflowContext: string | null; instruction: string; status: string }>(
        `SELECT company_id AS "companyId",scope,agent_id AS "agentId",workflow_context AS "workflowContext",instruction,status
         FROM agent_working_preference_proposals WHERE id=$1 FOR UPDATE`, [proposalId])).rows[0];
      if (!row || row.status !== "PENDING") throw new WorkingPreferenceError("WORKING_PREFERENCE_PROPOSAL_NOT_PENDING");
      const preferenceId = this.generateId();
      await transaction.query("INSERT INTO agent_working_preferences(id,company_id,created_at) VALUES($1,$2,$3)", [preferenceId, row.companyId, this.now()]);
      const result = await this.#append(transaction, preferenceId, 1, { ...row, confirmed: true, confirmationReason: decision.confirmationReason }, "ACTIVE", proposalId);
      await transaction.query("UPDATE agent_working_preference_proposals SET status='CONFIRMED',decided_at=$2,decided_by='dashboard-owner' WHERE id=$1", [proposalId, this.now()]);
      return result;
    });
  }

  async rejectProposal(proposalId: string) {
    const result = await this.database.query(
      "UPDATE agent_working_preference_proposals SET status='REJECTED',decided_at=$2,decided_by='dashboard-owner' WHERE id=$1 AND status='PENDING'",
      [proposalId, this.now()],
    );
    if (!result.rowCount) throw new WorkingPreferenceError("WORKING_PREFERENCE_PROPOSAL_NOT_PENDING");
    return { proposalId, status: "REJECTED" as const };
  }

  async revise(preferenceId: string, raw: unknown) {
    const input = ConfirmedPreferenceSchema.parse(raw);
    return this.database.transaction(async transaction => {
      const current = await this.#current(transaction, preferenceId, true);
      return this.#append(transaction, preferenceId, current.versionNumber + 1, input, "ACTIVE", null);
    });
  }

  async changeStatus(preferenceId: string, status: "DISABLED" | "DELETED", raw: unknown) {
    const input = z.object({ confirmed: z.literal(true), confirmationReason: z.string().trim().min(1).max(1_000) }).strict().parse(raw);
    return this.database.transaction(async transaction => {
      const current = await this.#current(transaction, preferenceId, true);
      return this.#append(transaction, preferenceId, current.versionNumber + 1, { ...current, ...input }, status, null);
    });
  }

  async #current(transaction: SqlExecutor, preferenceId: string, lock = false) {
    const result = await transaction.query<{ versionNumber: number; scope: z.infer<typeof WorkingPreferenceScopeSchema>; agentId: string | null; workflowContext: string | null; instruction: string }>(
      `SELECT version_number AS "versionNumber",scope,agent_id AS "agentId",workflow_context AS "workflowContext",instruction
       FROM agent_working_preference_versions WHERE preference_id=$1 ORDER BY version_number DESC LIMIT 1${lock ? " FOR UPDATE" : ""}`, [preferenceId]);
    if (!result.rows[0]) throw new WorkingPreferenceError("WORKING_PREFERENCE_NOT_FOUND");
    return result.rows[0];
  }

  async #append(transaction: SqlExecutor, preferenceId: string, versionNumber: number, input: z.infer<typeof ConfirmedPreferenceSchema>, status: "ACTIVE" | "DISABLED" | "DELETED", proposalId: string | null) {
    const versionId = this.generateId();
    await transaction.query(
      `INSERT INTO agent_working_preference_versions
       (id,preference_id,version_number,scope,agent_id,workflow_context,instruction,status,confirmed_by,confirmation_reason,source_proposal_id,created_at)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,'dashboard-owner',$9,$10,$11)`,
      [versionId, preferenceId, versionNumber, input.scope, input.agentId, input.workflowContext, input.instruction, status, input.confirmationReason, proposalId, this.now()],
    );
    return { preferenceId, versionId, versionNumber, status, scope: input.scope, instruction: input.instruction };
  }

  async #activeCompanyId(executor: SqlExecutor) {
    const active = await resolveAuthoritativeActiveCompanyBrain(executor,{includeContent:false});
    if (!active) throw new WorkingPreferenceError("ACTIVE_COMPANY_BRAIN_REQUIRED");
    return active.companyId;
  }
}

function scopeForAgent(agentId: string | null): z.infer<typeof WorkingPreferenceScopeSchema> {
  if (agentId === "marketing-manager") return "MARKETING";
  if (agentId === "brand-ambassador") return "BRAND";
  if (agentId === "ads-specialist") return "ADS";
  if (agentId === "sales-consultant") return "SALES";
  return "GLOBAL";
}
