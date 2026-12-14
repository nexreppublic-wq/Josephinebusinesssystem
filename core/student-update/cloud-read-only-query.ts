export const CloudReadOnlyQueryIds = [
  "OWNER_STRATEGY_READY_WORK",
  "HEALTH_READINESS",
  "ADVISORY_SESSION_VIEW",
] as const;

export type CloudReadOnlyQueryId = typeof CloudReadOnlyQueryIds[number];

export const OWNER_STRATEGY_READY_WORK_SQL = `SELECT 1 AS ready
         FROM owner_strategy_runs r
         JOIN owner_strategy_sessions s ON s.session_id = r.session_id
        WHERE r.status = 'QUEUED'
           OR (r.status = 'RUNNING' AND r.lease_expires_at IS NOT NULL AND r.lease_expires_at <= $1)
           OR (r.status = 'SUCCEEDED' AND s.status = 'RUNNING' AND s.final_contribution_id IS NOT NULL
               AND s.final_response_message_id IS NULL)
        LIMIT 1`;

export const HEALTH_READINESS_SQL = "SELECT 1 AS ready";

export const ADVISORY_SESSION_VIEW_SESSION_SQL = `SELECT
        session_id AS "sessionId",conversation_id AS "conversationId",status,working_language AS "workingLanguage",
        company_brain_version_number AS "companyBrainVersionNumber",created_at AS "createdAt",updated_at AS "updatedAt",
        metadata,final_contribution_id AS "finalContributionId"
      FROM owner_strategy_sessions WHERE session_id=$1`;

export const ADVISORY_SESSION_VIEW_RUN_SQL = `SELECT run_id AS "runId",status,error
      FROM owner_strategy_runs WHERE session_id=$1 ORDER BY attempt DESC LIMIT 1`;

export const ADVISORY_SESSION_VIEW_CONTRIBUTIONS_SQL = `SELECT
        contribution_type AS "contributionType",agent_id AS "agentId",status,output
      FROM owner_strategy_contributions WHERE run_id=$1 ORDER BY sequence`;

const statements: Readonly<Record<CloudReadOnlyQueryId, readonly string[]>> = Object.freeze({
  OWNER_STRATEGY_READY_WORK: Object.freeze([OWNER_STRATEGY_READY_WORK_SQL]),
  HEALTH_READINESS: Object.freeze([HEALTH_READINESS_SQL]),
  ADVISORY_SESSION_VIEW: Object.freeze([
    ADVISORY_SESSION_VIEW_SESSION_SQL,
    ADVISORY_SESSION_VIEW_RUN_SQL,
    ADVISORY_SESSION_VIEW_CONTRIBUTIONS_SQL,
  ]),
});

/**
 * Read-only admission is capability based, not SQL-text heuristic based.  A
 * caller must hold one exact Query ID and execute the one reviewed statement
 * assigned to it.  All other SQL keeps the durable writer admission path.
 */
export function assertCloudReadOnlyQuery(queryId: CloudReadOnlyQueryId, sql: string): void {
  if (!statements[queryId].includes(sql)) throw new Error("CLOUD_READ_ONLY_QUERY_REQUIRED");
}

