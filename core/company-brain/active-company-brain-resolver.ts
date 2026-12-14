import type { SqlExecutor } from "../../database/database.js";

export interface AuthoritativeActiveCompanyBrain {
  companyId: string;
  displayName: string;
  defaultLocale: string;
  defaultTimezone: string;
  updatedAt: string | Date;
  versionId: string;
  versionNumber: number;
  schemaVersion: string;
  checksumSha256: string;
  content: unknown;
  createdAt: string | Date;
  activatedAt: string | Date;
  workspaceId: string | null;
  activationId: string | null;
  packageId: string | null;
  packageDigest: string | null;
  brainDigest: string | null;
  reviewer: string | null;
  reviewedAt: string | Date | null;
  activatedBy: string | null;
  activationRecordedAt: string | Date | null;
  previousActiveVersionId: string | null;
  sourceSnapshot: unknown | null;
  selectedAt: string | Date;
  source: "PORTABLE_WORKSPACE_ACTIVATION" | "UNIQUE_LEGACY_ACTIVE";
  ignoredLegacyActiveCount: number;
}

type ActiveRow = Omit<AuthoritativeActiveCompanyBrain, "source" | "ignoredLegacyActiveCount">;

export class ActiveCompanyBrainResolutionError extends Error {
  constructor(readonly code: "ACTIVE_WORKSPACE_BINDING_AMBIGUOUS" | "LEGACY_ACTIVE_BRAIN_AMBIGUOUS") {
    super(code);
    this.name = "ActiveCompanyBrainResolutionError";
  }
}

function timestamp(value: string | Date): number {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

/**
 * Resolves the one Brain selected by the deployment-default workspace.
 *
 * Historical development roots may legitimately remain in the integration
 * database. They are not workspace authority. A reviewed Portable activation
 * (or its later approved restoration) is the authoritative pointer. The
 * unique legacy ACTIVE fallback exists only for pre-Portable test/runtime data.
 */
export async function resolveAuthoritativeActiveCompanyBrain(
  sql: SqlExecutor,
  options: {includeContent?:boolean} = {},
): Promise<AuthoritativeActiveCompanyBrain | null> {
  const portable = await sql.query<ActiveRow>(
    `SELECT b.id::text AS "companyId",b.display_name AS "displayName",
      b.default_locale AS "defaultLocale",b.default_timezone AS "defaultTimezone",b.updated_at AS "updatedAt",
      v.id::text AS "versionId",v.version_number AS "versionNumber",v.schema_version AS "schemaVersion",
      v.checksum_sha256 AS "checksumSha256",${options.includeContent===false?'NULL::jsonb AS content':'v.content'},v.created_at AS "createdAt",v.activated_at AS "activatedAt",
      w.id::text AS "workspaceId",a.id::text AS "activationId",a.package_id::text AS "packageId",
      a.package_digest AS "packageDigest",a.brain_digest AS "brainDigest",a.reviewer,a.reviewed_at AS "reviewedAt",
      a.activated_by AS "activatedBy",a.activated_at AS "activationRecordedAt",
      a.previous_active_version_id::text AS "previousActiveVersionId",${options.includeContent===false?'NULL::jsonb':'i.source_snapshot'} AS "sourceSnapshot",
      COALESCE((SELECT max(r.restored_at) FROM portable_company_brain_restorations r
        WHERE r.workspace_id=w.id AND r.resulting_active_version_id=v.id),a.activated_at) AS "selectedAt"
     FROM company_brain_versions v
     JOIN company_brains b ON b.id=v.company_brain_id
     JOIN portable_company_brain_imports i ON i.company_brain_version_id=v.id
     JOIN portable_company_brain_activations a ON a.brain_version_id=v.id
     JOIN meta_workspaces w ON w.id=a.workspace_id AND w.deployment_default=true
     WHERE v.status='ACTIVE'
     ORDER BY "selectedAt" DESC,v.activated_at DESC,v.id`,
  );
  if (portable.rows[0]) {
    if (portable.rows[1] && timestamp(portable.rows[0].selectedAt) === timestamp(portable.rows[1].selectedAt)) {
      throw new ActiveCompanyBrainResolutionError("ACTIVE_WORKSPACE_BINDING_AMBIGUOUS");
    }
    const activeCount = (await sql.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM company_brain_versions WHERE status='ACTIVE'",
    )).rows[0]?.count ?? portable.rowCount;
    return {
      ...portable.rows[0],
      source: "PORTABLE_WORKSPACE_ACTIVATION",
      ignoredLegacyActiveCount: Math.max(0, activeCount - portable.rowCount),
    };
  }

  const legacy = await sql.query<ActiveRow>(
    `SELECT b.id::text AS "companyId",b.display_name AS "displayName",
      b.default_locale AS "defaultLocale",b.default_timezone AS "defaultTimezone",b.updated_at AS "updatedAt",
      v.id::text AS "versionId",v.version_number AS "versionNumber",v.schema_version AS "schemaVersion",
      v.checksum_sha256 AS "checksumSha256",${options.includeContent===false?'NULL::jsonb AS content':'v.content'},v.created_at AS "createdAt",v.activated_at AS "activatedAt",
      NULL::text AS "workspaceId",NULL::text AS "activationId",NULL::text AS "packageId",
      NULL::text AS "packageDigest",NULL::text AS "brainDigest",NULL::text AS reviewer,
      NULL::timestamptz AS "reviewedAt",NULL::text AS "activatedBy",NULL::timestamptz AS "activationRecordedAt",
      NULL::text AS "previousActiveVersionId",NULL::jsonb AS "sourceSnapshot",v.activated_at AS "selectedAt"
     FROM company_brain_versions v JOIN company_brains b ON b.id=v.company_brain_id
     WHERE v.status='ACTIVE' ORDER BY v.activated_at DESC,v.id`,
  );
  if (legacy.rowCount === 0) return null;
  if (legacy.rowCount !== 1 || !legacy.rows[0]) {
    throw new ActiveCompanyBrainResolutionError("LEGACY_ACTIVE_BRAIN_AMBIGUOUS");
  }
  return { ...legacy.rows[0], source: "UNIQUE_LEGACY_ACTIVE", ignoredLegacyActiveCount: 0 };
}
