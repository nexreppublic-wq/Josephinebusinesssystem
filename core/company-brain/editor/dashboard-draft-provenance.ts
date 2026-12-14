import { randomUUID } from "node:crypto";

import type { SqlExecutor } from "../../../database/database.js";
import { resolveAuthoritativeActiveCompanyBrain } from "../active-company-brain-resolver.js";

// Where a Dashboard-made Company Brain draft came from. Written once, in the same transaction that
// creates the DRAFT, as an insert-only activity_events row (no schema change). Nothing updates or
// deletes these rows. A version counts as "made in the Dashboard" only when such a row exists and its
// packageId and package digest match the stored import; the file's own brainRevision is not trusted.

export const DASHBOARD_DRAFT_AGGREGATE = "COMPANY_BRAIN_DASHBOARD_DRAFT";

export interface DashboardDraftProvenance {
  companyBrainVersionId: string;
  packageId: string;
  packageDigest: string;
  baseVersionId: string;
  basePackageDigest: string;
  changedRefs: string[];
}

export async function recordDashboardDraft(sql: SqlExecutor, value: DashboardDraftProvenance, at: string) {
  await sql.query(
    `INSERT INTO activity_events (id,schema_version,aggregate_type,aggregate_id,event_type,actor,payload,occurred_at)
     VALUES ($1,'1.0.0',$2,$3,'DASHBOARD_DRAFT_STAGED',$4::jsonb,$5::jsonb,$6)`,
    [randomUUID(), DASHBOARD_DRAFT_AGGREGATE, value.companyBrainVersionId, JSON.stringify({ type: "OWNER" }), JSON.stringify(value), at]);
}

/** The recorded source of a version, only if it matches the version's stored import (packageId and digest). */
export async function dashboardDraftProvenance(sql: SqlExecutor, companyBrainVersionId: string): Promise<DashboardDraftProvenance | null> {
  const row = (await sql.query<{ payload: DashboardDraftProvenance }>(
    `SELECT e.payload FROM activity_events e
     JOIN portable_company_brain_imports i ON i.company_brain_version_id::text=e.aggregate_id::text
     WHERE e.aggregate_type=$1 AND e.aggregate_id::text=$2
       AND e.payload->>'packageId'=i.package_id::text AND e.payload->>'packageDigest'=i.package_digest
     ORDER BY e.occurred_at,e.id LIMIT 1`, [DASHBOARD_DRAFT_AGGREGATE, companyBrainVersionId])).rows[0];
  return row?.payload ?? null;
}

/**
 * False when the version is a Dashboard draft whose base is no longer the ACTIVE brain: activating it
 * would replace newer content with an edit of older content. Versions not made in the Dashboard pass.
 */
export async function dashboardDraftBaseIsCurrent(sql: SqlExecutor, companyBrainVersionId: string): Promise<boolean> {
  const provenance = await dashboardDraftProvenance(sql, companyBrainVersionId);
  if (!provenance) return true;
  const active = await resolveAuthoritativeActiveCompanyBrain(sql, { includeContent: false });
  return Boolean(active && active.versionId === provenance.baseVersionId && active.packageDigest === provenance.basePackageDigest);
}
