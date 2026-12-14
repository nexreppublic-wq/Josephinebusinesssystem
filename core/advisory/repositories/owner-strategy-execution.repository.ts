import type { ApplicationDatabase } from "../../../database/database.js";
import {
  OwnerStrategyContributionRecordV1Schema,
  type OwnerStrategyContributionRecordV1,
} from "../../../schemas/advisory/v1/owner-strategy-session.schema.js";
import {
  StrategyContributionV1Schema,
  type StrategyContributionV1,
} from "../../../schemas/advisory/v1/strategy-contribution.schema.js";

function timestamp(value: Date | string | null): string | null {
  return value === null ? null : new Date(value).toISOString();
}

function recordFromRow(row: Record<string, unknown>): OwnerStrategyContributionRecordV1 {
  return OwnerStrategyContributionRecordV1Schema.parse({
    schemaVersion: row.schemaVersion,
    contributionId: row.contributionId,
    runId: row.runId,
    agentId: row.agentId,
    contributionType: row.contributionType,
    status: row.status,
    sequence: row.sequence,
    agentPackageVersion: row.agentPackageVersion,
    provider: row.provider,
    model: row.model,
    providerCallKey: row.providerCallKey,
    usageCallKey: row.usageCallKey,
    reusedFromContributionId: row.reusedFromContributionId,
    inputContextDigestSha256: row.inputContextDigestSha256,
    output: row.output,
    error: row.error,
    startedAt: timestamp(row.startedAt as Date | string | null),
    finishedAt: timestamp(row.finishedAt as Date | string | null),
    createdAt: timestamp(row.createdAt as Date | string)!,
    updatedAt: timestamp(row.updatedAt as Date | string)!,
  });
}

const contributionColumns = `schema_version AS "schemaVersion",
  contribution_id AS "contributionId", run_id AS "runId", agent_id AS "agentId",
  contribution_type AS "contributionType", status, sequence,
  agent_package_version AS "agentPackageVersion", provider, model,
  provider_call_key AS "providerCallKey", usage_call_key AS "usageCallKey",
  reused_from_contribution_id AS "reusedFromContributionId",
  input_context_digest_sha256 AS "inputContextDigestSha256", output, error,
  started_at AS "startedAt", finished_at AS "finishedAt",
  created_at AS "createdAt", updated_at AS "updatedAt"`;

export class OwnerStrategyExecutionRepository {
  constructor(readonly database: ApplicationDatabase) {}

  async contribution(
    runId: string,
    contributionType: OwnerStrategyContributionRecordV1["contributionType"],
  ): Promise<OwnerStrategyContributionRecordV1 | null> {
    const result = await this.database.query<Record<string, unknown>>(
      `SELECT ${contributionColumns} FROM owner_strategy_contributions
       WHERE run_id=$1 AND contribution_type=$2`,
      [runId, contributionType],
    );
    return result.rows[0] ? recordFromRow(result.rows[0]) : null;
  }

  async beginContribution(record: OwnerStrategyContributionRecordV1): Promise<boolean> {
    const value = OwnerStrategyContributionRecordV1Schema.parse(record);
    const result = await this.database.query(
      `INSERT INTO owner_strategy_contributions (
        contribution_id,schema_version,run_id,agent_id,contribution_type,status,sequence,
        agent_package_version,provider,model,provider_call_key,usage_call_key,
        reused_from_contribution_id,input_context_digest_sha256,output,error,
        started_at,finished_at,created_at,updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16::jsonb,$17,$18,$19,$20)
      ON CONFLICT (run_id,agent_id,contribution_type) DO NOTHING`,
      [
        value.contributionId,
        value.schemaVersion,
        value.runId,
        value.agentId,
        value.contributionType,
        value.status,
        value.sequence,
        value.agentPackageVersion,
        value.provider,
        value.model,
        value.providerCallKey,
        value.usageCallKey,
        value.reusedFromContributionId,
        value.inputContextDigestSha256,
        value.output ? JSON.stringify(value.output) : null,
        value.error ? JSON.stringify(value.error) : null,
        value.startedAt,
        value.finishedAt,
        value.createdAt,
        value.updatedAt,
      ],
    );
    return result.rowCount === 1;
  }

  async succeedContribution(
    contributionId: string,
    output: StrategyContributionV1,
    usageCallKey: string | null,
    finishedAt: string,
  ): Promise<void> {
    const value = StrategyContributionV1Schema.parse(output);
    const result = await this.database.query(
      `UPDATE owner_strategy_contributions
       SET status='SUCCEEDED', output=$2::jsonb, usage_call_key=$3,
         finished_at=$4, updated_at=$4
       WHERE contribution_id=$1 AND status='RUNNING'`,
      [contributionId, JSON.stringify(value), usageCallKey, finishedAt],
    );
    if (result.rowCount !== 1) throw new Error("Advisory contribution state changed before success persistence.");
  }

  async failContribution(
    contributionId: string,
    status: "FAILED" | "UNKNOWN_PROVIDER_OUTCOME",
    error: Record<string, unknown>,
    usageCallKey: string | null,
    finishedAt: string,
  ): Promise<void> {
    const result = await this.database.query(
      `UPDATE owner_strategy_contributions
       SET status=$2, error=$3::jsonb, usage_call_key=$4,
         finished_at=$5, updated_at=$5
       WHERE contribution_id=$1 AND status='RUNNING'`,
      [contributionId, status, JSON.stringify(error), usageCallKey, finishedAt],
    );
    if (result.rowCount !== 1) throw new Error("Advisory contribution state changed before failure persistence.");
  }

  async markRunStarted(
    sessionId: string,
    runId: string,
    at: string,
    leaseOwner: string | null = null,
  ): Promise<void> {
    await this.database.transaction(async (transaction) => {
      const run = await transaction.query(
        `UPDATE owner_strategy_runs SET status='RUNNING', started_at=COALESCE(started_at,$3), updated_at=$3
         WHERE run_id=$2 AND session_id=$1 AND status IN ('QUEUED','RUNNING')
           AND ($4::text IS NULL OR lease_owner=$4)`,
        [sessionId, runId, at, leaseOwner],
      );
      if (run.rowCount !== 1) throw new Error("Advisory run is not executable.");
      await transaction.query(
        `UPDATE owner_strategy_sessions SET status='RUNNING', updated_at=$2
         WHERE session_id=$1 AND status IN ('QUEUED','RUNNING')`,
        [sessionId, at],
      );
    });
  }

  async markSynthesisReady(
    sessionId: string,
    runId: string,
    finalContributionId: string,
    at: string,
    leaseOwner: string | null = null,
  ): Promise<void> {
    await this.database.transaction(async (transaction) => {
      const run = await transaction.query(
        `UPDATE owner_strategy_runs SET status='SUCCEEDED', finished_at=$3, updated_at=$3,
           lease_owner=NULL,lease_expires_at=NULL
         WHERE run_id=$2 AND session_id=$1 AND status='RUNNING'
           AND ($4::text IS NULL OR lease_owner=$4)`,
        [sessionId, runId, at, leaseOwner],
      );
      if (run.rowCount !== 1) throw new Error("Advisory worker no longer owns the run lease.");
      const session = await transaction.query(
        `UPDATE owner_strategy_sessions
         SET status='RUNNING', final_contribution_id=$2,
           metadata=metadata || $3::jsonb, updated_at=$4
         WHERE session_id=$1 AND status='RUNNING' AND final_contribution_id IS NULL`,
        [sessionId, finalContributionId, JSON.stringify({ phase: "SYNTHESIS_READY" }), at],
      );
      if (session.rowCount !== 1) throw new Error("Advisory session could not persist final synthesis.");
    });
  }

  async markRunFailed(
    sessionId: string,
    runId: string,
    status: "FAILED" | "UNKNOWN_PROVIDER_OUTCOME",
    error: Record<string, unknown>,
    at: string,
    leaseOwner: string | null = null,
  ): Promise<void> {
    await this.database.transaction(async (transaction) => {
      const run = await transaction.query(
        `UPDATE owner_strategy_runs SET status=$3,error=$4::jsonb,finished_at=$5,updated_at=$5,
           lease_owner=NULL,lease_expires_at=NULL
         WHERE run_id=$2 AND session_id=$1 AND status='RUNNING'
           AND ($6::text IS NULL OR lease_owner=$6)`,
        [sessionId, runId, status, JSON.stringify(error), at, leaseOwner],
      );
      if (run.rowCount !== 1) throw new Error("Advisory worker no longer owns the run lease.");
      await transaction.query(
        `UPDATE owner_strategy_sessions SET status=$2,completed_at=$3,
           metadata=metadata || $4::jsonb,updated_at=$3
         WHERE session_id=$1 AND status='RUNNING'`,
        [sessionId, status, at, JSON.stringify({ phase: "PROVIDER_EXECUTION_STOPPED" })],
      );
    });
  }

  async assertLease(runId: string, leaseOwner: string, at: string): Promise<void> {
    const result = await this.database.query(
      `SELECT run_id FROM owner_strategy_runs
       WHERE run_id=$1 AND status='RUNNING' AND lease_owner=$2 AND lease_expires_at>$3`,
      [runId, leaseOwner, at],
    );
    if (result.rowCount !== 1) throw new Error("OWNER_STRATEGY_WORKER_LEASE_LOST");
  }

  async successfulOutputs(runId: string): Promise<StrategyContributionV1[]> {
    const result = await this.database.query<{ output: unknown }>(
      `SELECT output FROM owner_strategy_contributions
       WHERE run_id=$1 AND status='SUCCEEDED' AND output IS NOT NULL ORDER BY sequence`,
      [runId],
    );
    return result.rows.map((row) => StrategyContributionV1Schema.parse(row.output));
  }
}
