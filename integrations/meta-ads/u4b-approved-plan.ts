import { AdsSetupPackagePayloadV1Schema, type AdsSetupPackagePayloadV1 } from "../../agents/ads-specialist/output-schema/v1/ads-setup-package.schema.js";
import type { ApplicationDatabase } from "../../database/database.js";
import type { MetaAdsControlledWriteVault } from "./owner-controlled-write.js";

export type U4bApprovedPlanRow = {
  taskId: string; campaignName: string; adsOutputId: string; payload: unknown; adsPlanApprovalId: string;
  approvedBy: unknown; approvedAt: string | Date; traceBrainVersionId: string; activeBrainVersionId: string;
  activeBrainDigestSha256: string; workspaceId: string; companyId: string;
};

export type U4bApprovedPlan = {
  taskId: string; campaignName: string; adsOutputId: string; adsOutputVersion: string; adsPlanApprovalId: string;
  approvedBy: string; approvedAt: string; activeBrainVersionId: string; activeBrainDigestSha256: string;
  package: AdsSetupPackagePayloadV1;
};

/** Approved Ads plans of one Workspace and Company from the database rows (newest first, one per task).
 * Default (Owner site, v2.3.2 rule): only plans of the vault's own Brain version.
 * `companyPartition` (Student, v2.3.3 M1, Owner decision 2026-11-07): the write partition belongs to the Workspace and
 * Company, so plans approved under any Brain version of this same Company stay valid with no reconfirmation; each
 * keeps its own Brain version and digest. Another Workspace or Company never matches. */
export function u4bApprovedPlansFromRows(rows: readonly U4bApprovedPlanRow[],
  binding: { workspaceId: string; companyId: string; activeVersionId: string }, companyPartition: boolean): U4bApprovedPlan[] {
  const result: U4bApprovedPlan[] = [], seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.taskId) || row.traceBrainVersionId !== row.activeBrainVersionId
      || row.workspaceId !== binding.workspaceId || row.companyId !== binding.companyId
      || (!companyPartition && row.activeBrainVersionId !== binding.activeVersionId)) continue;
    const parsed = AdsSetupPackagePayloadV1Schema.safeParse(row.payload);
    if (!parsed.success || parsed.data.launchPreparation.readiness !== "READY_FOR_HUMAN_REVIEW"
      || parsed.data.launchPreparation.checklist.some(item => item.status === "BLOCKED")) continue;
    const approvedBy = row.approvedBy && typeof row.approvedBy === "object" && !Array.isArray(row.approvedBy)
      ? String((row.approvedBy as Record<string, unknown>).id ?? "") : "";
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(approvedBy)
      || !Number.isFinite(new Date(row.approvedAt).getTime()) || !/^[a-f0-9]{64}$/.test(row.activeBrainDigestSha256)) continue;
    result.push({ taskId: row.taskId, campaignName: row.campaignName, adsOutputId: row.adsOutputId,
      adsOutputVersion: parsed.data.contractVersion, adsPlanApprovalId: row.adsPlanApprovalId,
      approvedBy, approvedAt: new Date(row.approvedAt).toISOString(), activeBrainVersionId: row.activeBrainVersionId,
      activeBrainDigestSha256: row.activeBrainDigestSha256, package: parsed.data });
    seen.add(row.taskId);
  }
  return result;
}

export class U4bApprovedPlanResolver {
  readonly companyPartition: boolean;
  constructor(readonly database: ApplicationDatabase, readonly vault: MetaAdsControlledWriteVault,
    options: { companyPartition?: boolean } = {}) { this.companyPartition = options.companyPartition === true; }

  async list(): Promise<U4bApprovedPlan[]> {
    const rows = await this.database.query<U4bApprovedPlanRow>(
      `SELECT t.id::text AS "taskId",c.name AS "campaignName",o.id::text AS "adsOutputId",o.payload,
        a.id::text AS "adsPlanApprovalId",a.decided_by AS "approvedBy",a.decided_at AS "approvedAt",
        trace.company_brain_version_id::text AS "traceBrainVersionId",brain.id::text AS "activeBrainVersionId",
        activation.brain_digest AS "activeBrainDigestSha256",activation.workspace_id::text AS "workspaceId",
        activation.company_id::text AS "companyId"
       FROM tasks t JOIN campaigns c ON c.id=t.campaign_id
       JOIN agent_outputs o ON o.task_id=t.id AND o.campaign_id=t.campaign_id
       JOIN approvals a ON a.subject_type='AGENT_OUTPUT' AND a.subject_id=o.id AND a.campaign_id=o.campaign_id AND a.status='APPROVED'
       JOIN agent_run_context_traces trace ON trace.agent_run_id=o.agent_run_id
       JOIN company_brain_versions brain ON brain.id=trace.company_brain_version_id AND ($1::boolean OR brain.status='ACTIVE')
       JOIN portable_company_brain_activations activation ON activation.brain_version_id=brain.id
       JOIN meta_workspaces workspace ON workspace.id=activation.workspace_id AND workspace.deployment_default=true
       WHERE t.assigned_agent_id='ads-specialist' AND o.agent_id='ads-specialist'
        AND o.output_type='ads-setup-package' AND t.status<>'CANCELLED' AND c.status<>'CANCELLED'
       ORDER BY o.created_at DESC,a.decided_at DESC,activation.activated_at DESC,o.id`, [this.companyPartition],
    );
    return u4bApprovedPlansFromRows(rows.rows, this.vault.binding, this.companyPartition);
  }
}
