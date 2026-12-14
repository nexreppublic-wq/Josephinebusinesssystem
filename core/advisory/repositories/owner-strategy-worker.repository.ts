import { randomUUID } from "node:crypto";

import type { ApplicationDatabase, SqlExecutor } from "../../../database/database.js";
import {
  OwnerStrategyContributionRecordV1Schema,
  OwnerStrategyRunV1Schema,
  type OwnerStrategyRunV1,
} from "../../../schemas/advisory/v1/owner-strategy-session.schema.js";
import { StrategyContributionV1Schema } from "../../../schemas/advisory/v1/strategy-contribution.schema.js";
import {OWNER_STRATEGY_READY_WORK_SQL} from "../../student-update/cloud-read-only-query.js";

export interface ClaimedOwnerStrategyRun {
  runId: string;
  sessionId: string;
  requestId: string;
  leaseOwner: string;
  leaseExpiresAt: string;
  recoveredExpiredLease: boolean;
}

export interface HumanRetryRequest {
  sessionId: string;
  authorizedBy: string;
  possiblePriorCostAcknowledged: true;
}

export interface HumanRetryResult {
  run: OwnerStrategyRunV1;
  reusedContributionCount: number;
  priorRunId: string;
}

function plusMs(value: string, milliseconds: number): string {
  return new Date(new Date(value).getTime() + milliseconds).toISOString();
}

export class OwnerStrategyWorkerRepository {
  constructor(
    readonly database: ApplicationDatabase,
    readonly generateId: () => string = randomUUID,
  ) {}

  async hasReadyWork(now: string): Promise<boolean> {
    const result = await this.database.query(
      OWNER_STRATEGY_READY_WORK_SQL,
      [now],
    );
    return result.rows.length > 0;
  }

  async claimNext(
    workerId: string,
    now: string,
    leaseDurationMs: number,
  ): Promise<ClaimedOwnerStrategyRun | null> {
    const leaseOwner = `${workerId}:${this.generateId()}`;
    const leaseExpiresAt = plusMs(now, leaseDurationMs);
    return this.database.transaction(async (transaction) => {
      const candidate = await transaction.query<{
        runId: string;
        sessionId: string;
        requestId: string;
        recoveredExpiredLease: boolean;
      }>(
        `SELECT r.run_id AS "runId",r.session_id AS "sessionId",s.request_id AS "requestId",
          (r.status='RUNNING') AS "recoveredExpiredLease"
         FROM owner_strategy_runs r
         JOIN owner_strategy_sessions s ON s.session_id=r.session_id
         WHERE r.status='QUEUED'
            OR (r.status='RUNNING' AND r.lease_expires_at IS NOT NULL AND r.lease_expires_at<=$1)
         ORDER BY r.created_at,r.attempt
         FOR UPDATE OF r SKIP LOCKED
         LIMIT 1`,
        [now],
      );
      const row = candidate.rows[0];
      if (!row) return null;
      const claimed = await transaction.query(
        `UPDATE owner_strategy_runs
         SET status='RUNNING',lease_owner=$2,lease_expires_at=$3,
           started_at=COALESCE(started_at,$4),updated_at=$4
         WHERE run_id=$1 AND (status='QUEUED' OR
           (status='RUNNING' AND lease_expires_at IS NOT NULL AND lease_expires_at<=$4))`,
        [row.runId, leaseOwner, leaseExpiresAt, now],
      );
      if (claimed.rowCount !== 1) return null;
      await transaction.query(
        `UPDATE owner_strategy_sessions SET status='RUNNING',completed_at=NULL,updated_at=$2
         WHERE session_id=$1 AND status IN ('QUEUED','RUNNING')`,
        [row.sessionId, now],
      );
      return { ...row, leaseOwner, leaseExpiresAt };
    });
  }

  async renewLease(
    runId: string,
    leaseOwner: string,
    now: string,
    leaseDurationMs: number,
  ): Promise<boolean> {
    const result = await this.database.query(
      `UPDATE owner_strategy_runs SET lease_expires_at=$4,updated_at=$3
       WHERE run_id=$1 AND status='RUNNING' AND lease_owner=$2 AND lease_expires_at>$3`,
      [runId, leaseOwner, now, plusMs(now, leaseDurationMs)],
    );
    return result.rowCount === 1;
  }

  async reconcileInterruptedProviderCall(
    runId: string,
    sessionId: string,
    leaseOwner: string,
    now: string,
  ): Promise<boolean> {
    return this.database.transaction(async (transaction) => {
      const running = await transaction.query<{ contributionId: string; usageCallKey: string | null }>(
        `SELECT contribution_id AS "contributionId",usage_call_key AS "usageCallKey"
         FROM owner_strategy_contributions WHERE run_id=$1 AND status='RUNNING'
         ORDER BY sequence LIMIT 1 FOR UPDATE`,
        [runId],
      );
      const contribution = running.rows[0];
      if (!contribution) return false;
      const error = {
        code: "WORKER_RESTART_DURING_PROVIDER_STAGE",
        stage: "LEASE_RECOVERY",
        retryAutomatically: false,
        possiblePriorProviderCost: true,
      };
      const updated = await transaction.query(
        `UPDATE owner_strategy_contributions SET status='UNKNOWN_PROVIDER_OUTCOME',
           error=$2::jsonb,finished_at=$3,updated_at=$3
         WHERE contribution_id=$1 AND status='RUNNING'`,
        [contribution.contributionId, JSON.stringify(error), now],
      );
      if (updated.rowCount !== 1) return false;
      const run = await transaction.query(
        `UPDATE owner_strategy_runs SET status='UNKNOWN_PROVIDER_OUTCOME',error=$4::jsonb,
           finished_at=$5,updated_at=$5,lease_owner=NULL,lease_expires_at=NULL
         WHERE run_id=$1 AND session_id=$2 AND status='RUNNING' AND lease_owner=$3`,
        [runId, sessionId, leaseOwner, JSON.stringify(error), now],
      );
      if (run.rowCount !== 1) throw new Error("Owner Strategy recovery lease was lost.");
      await transaction.query(
        `UPDATE owner_strategy_sessions SET status='UNKNOWN_PROVIDER_OUTCOME',completed_at=$2,
           metadata=metadata || $3::jsonb,updated_at=$2 WHERE session_id=$1`,
        [sessionId, now, JSON.stringify({ phase: "HUMAN_REVIEW_REQUIRED", possiblePriorProviderCost: true })],
      );
      return true;
    });
  }

  async requestHumanRetry(input: HumanRetryRequest, now: string): Promise<HumanRetryResult> {
    if (!input.possiblePriorCostAcknowledged) {
      throw new Error("Human retry requires possible prior provider cost acknowledgement.");
    }
    if (!input.authorizedBy.trim()) throw new Error("Human retry requires an authorizing Owner.");
    return this.database.transaction(async (transaction) => {
      const previousResult = await transaction.query<{
        runId: string;
        attempt: number;
        status: string;
        contextDigestSha256: string;
      }>(
        `SELECT run_id AS "runId",attempt,status,context_digest_sha256 AS "contextDigestSha256"
         FROM owner_strategy_runs WHERE session_id=$1 ORDER BY attempt DESC LIMIT 1 FOR UPDATE`,
        [input.sessionId],
      );
      const previous = previousResult.rows[0];
      if (!previous || !["FAILED", "UNKNOWN_PROVIDER_OUTCOME"].includes(previous.status)) {
        throw new Error("Only a terminal failed advisory attempt can be retried by a Human.");
      }
      const runId = this.generateId();
      const run = OwnerStrategyRunV1Schema.parse({
        schemaVersion: "1.0.0",
        runId,
        sessionId: input.sessionId,
        attempt: previous.attempt + 1,
        trigger: "HUMAN_RETRY",
        retryOfRunId: previous.runId,
        retryAuthorizedBy: input.authorizedBy,
        retryAuthorizedAt: now,
        possiblePriorCostAcknowledged: true,
        status: "QUEUED",
        leaseOwner: null,
        leaseExpiresAt: null,
        contextDigestSha256: previous.contextDigestSha256,
        startedAt: null,
        finishedAt: null,
        error: null,
        createdAt: now,
        updatedAt: now,
      });
      await this.#insertRetryRun(transaction, run);
      await transaction.query(
        `INSERT INTO owner_strategy_context_sources (
          source_id,schema_version,run_id,source_type,source_reference,provenance,
          source_digest_sha256,captured_at,metadata
        ) SELECT gen_random_uuid(),schema_version,$2,source_type,source_reference,provenance,
          source_digest_sha256,captured_at,metadata
          FROM owner_strategy_context_sources WHERE run_id=$1`,
        [previous.runId, runId],
      );
      const successful = await transaction.query<Record<string, unknown>>(
        `SELECT contribution_id AS "contributionId",schema_version AS "schemaVersion",
          agent_id AS "agentId",contribution_type AS "contributionType",sequence,
          agent_package_version AS "agentPackageVersion",provider,model,
          usage_call_key AS "usageCallKey",input_context_digest_sha256 AS "inputContextDigestSha256",
          output,started_at AS "startedAt",finished_at AS "finishedAt",
          created_at AS "createdAt",updated_at AS "updatedAt"
         FROM owner_strategy_contributions
         WHERE run_id=$1 AND status='SUCCEEDED' AND contribution_type<>'MARKETING_SYNTHESIS'
         ORDER BY sequence`,
        [previous.runId],
      );
      for (const row of successful.rows) {
        await this.#reuseContribution(transaction, row, runId, input.sessionId, now);
      }
      await transaction.query(
        `UPDATE owner_strategy_sessions SET status='QUEUED',completed_at=NULL,
          final_contribution_id=NULL,final_response_message_id=NULL,
          metadata=metadata || $2::jsonb,updated_at=$3 WHERE session_id=$1`,
        [input.sessionId, JSON.stringify({
          phase: "HUMAN_RETRY_QUEUED",
          retryOfRunId: previous.runId,
          possiblePriorProviderCostAcknowledged: true,
        }), now],
      );
      return { run, reusedContributionCount: successful.rows.length, priorRunId: previous.runId };
    });
  }

  async #insertRetryRun(transaction: SqlExecutor, run: OwnerStrategyRunV1): Promise<void> {
    await transaction.query(
      `INSERT INTO owner_strategy_runs (
        run_id,schema_version,session_id,attempt,trigger,status,lease_owner,lease_expires_at,
        context_digest_sha256,started_at,finished_at,error,retry_of_run_id,
        retry_authorized_by,retry_authorized_at,possible_prior_cost_acknowledged,created_at,updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,NULL,NULL,$7,NULL,NULL,NULL,$8,$9,$10,$11,$12,$13)`,
      [run.runId,run.schemaVersion,run.sessionId,run.attempt,run.trigger,run.status,
        run.contextDigestSha256,run.retryOfRunId,run.retryAuthorizedBy,run.retryAuthorizedAt,
        run.possiblePriorCostAcknowledged,run.createdAt,run.updatedAt],
    );
  }

  async #reuseContribution(
    transaction: SqlExecutor,
    source: Record<string, unknown>,
    runId: string,
    sessionId: string,
    now: string,
  ): Promise<void> {
    const contributionId = this.generateId();
    const output = StrategyContributionV1Schema.parse({
      ...(source.output as Record<string, unknown>),
      contributionId,
      sessionId,
      runId,
    });
    const record = OwnerStrategyContributionRecordV1Schema.parse({
      schemaVersion: source.schemaVersion,
      contributionId,
      runId,
      agentId: source.agentId,
      contributionType: source.contributionType,
      status: "SUCCEEDED",
      sequence: source.sequence,
      agentPackageVersion: source.agentPackageVersion,
      provider: source.provider,
      model: source.model,
      providerCallKey: `reused:${runId}:${String(source.contributionType)}`,
      usageCallKey: source.usageCallKey,
      reusedFromContributionId: source.contributionId,
      inputContextDigestSha256: source.inputContextDigestSha256,
      output,
      error: null,
      startedAt: now,
      finishedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    await transaction.query(
      `INSERT INTO owner_strategy_contributions (
        contribution_id,schema_version,run_id,agent_id,contribution_type,status,sequence,
        agent_package_version,provider,model,provider_call_key,usage_call_key,
        reused_from_contribution_id,input_context_digest_sha256,output,error,
        started_at,finished_at,created_at,updated_at
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,NULL,$16,$17,$18,$19)`,
      [record.contributionId,record.schemaVersion,record.runId,record.agentId,
        record.contributionType,record.status,record.sequence,record.agentPackageVersion,
        record.provider,record.model,record.providerCallKey,record.usageCallKey,
        record.reusedFromContributionId,record.inputContextDigestSha256,
        JSON.stringify(record.output),record.startedAt,record.finishedAt,record.createdAt,record.updatedAt],
    );
  }
}
