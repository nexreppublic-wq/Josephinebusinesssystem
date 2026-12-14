import type { ApplicationDatabase, SqlExecutor } from "../../../database/database.js";
import { OwnerStrategyContextV1Schema } from "../../../schemas/advisory/v1/owner-strategy-context.schema.js";
import {
  OwnerStrategyContextSourceV1Schema,
  OwnerStrategyRunV1Schema,
  OwnerStrategySessionV1Schema,
  type OwnerStrategyRunV1,
  type OwnerStrategySessionV1,
} from "../../../schemas/advisory/v1/owner-strategy-session.schema.js";
import type {
  OwnerStrategyRepository,
  PreparedOwnerStrategySession,
} from "./owner-strategy.repository.js";

function iso(value: Date | string | null): string | null {
  if (value === null) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function sessionFromRow(row: Record<string, unknown>): OwnerStrategySessionV1 {
  return OwnerStrategySessionV1Schema.parse({
    schemaVersion: row.schemaVersion,
    sessionId: row.sessionId,
    requestId: row.requestId,
    conversationId: row.conversationId,
    requestMessageId: row.requestMessageId,
    ownerQuestion: row.ownerQuestion,
    workingLanguage: row.workingLanguage,
    businessCurrency: row.businessCurrency,
    status: row.status,
    companyBrainVersionId: row.companyBrainVersionId,
    companyBrainVersionNumber: row.companyBrainVersionNumber,
    metaSnapshotId: row.metaSnapshotId,
    finalContributionId: row.finalContributionId,
    finalResponseMessageId: row.finalResponseMessageId,
    conversionId: row.conversionId,
    contextDigestSha256: row.contextDigestSha256,
    createdAt: iso(row.createdAt as Date | string),
    updatedAt: iso(row.updatedAt as Date | string),
    completedAt: iso((row.completedAt as Date | string | null) ?? null),
    metadata: row.metadata,
  });
}

function runFromRow(row: Record<string, unknown>): OwnerStrategyRunV1 {
  return OwnerStrategyRunV1Schema.parse({
    schemaVersion: row.schemaVersion,
    runId: row.runId,
    sessionId: row.sessionId,
    attempt: row.attempt,
    trigger: row.trigger,
    retryOfRunId: row.retryOfRunId,
    retryAuthorizedBy: row.retryAuthorizedBy,
    retryAuthorizedAt: iso((row.retryAuthorizedAt as Date | string | null) ?? null),
    possiblePriorCostAcknowledged: row.possiblePriorCostAcknowledged,
    status: row.status,
    leaseOwner: row.leaseOwner,
    leaseExpiresAt: iso((row.leaseExpiresAt as Date | string | null) ?? null),
    contextDigestSha256: row.contextDigestSha256,
    startedAt: iso((row.startedAt as Date | string | null) ?? null),
    finishedAt: iso((row.finishedAt as Date | string | null) ?? null),
    error: row.error,
    createdAt: iso(row.createdAt as Date | string),
    updatedAt: iso(row.updatedAt as Date | string),
  });
}

const sessionColumns = `schema_version AS "schemaVersion", session_id AS "sessionId",
  request_id AS "requestId", conversation_id AS "conversationId",
  request_message_id AS "requestMessageId", owner_question AS "ownerQuestion",
  working_language AS "workingLanguage", business_currency AS "businessCurrency",
  status, company_brain_version_id AS "companyBrainVersionId",
  company_brain_version_number AS "companyBrainVersionNumber",
  meta_snapshot_id AS "metaSnapshotId", final_contribution_id AS "finalContributionId",
  final_response_message_id AS "finalResponseMessageId", conversion_id AS "conversionId",
  context_digest_sha256 AS "contextDigestSha256", created_at AS "createdAt",
  updated_at AS "updatedAt", completed_at AS "completedAt", metadata`;

const runColumns = `schema_version AS "schemaVersion", run_id AS "runId",
  session_id AS "sessionId", attempt, trigger, status, lease_owner AS "leaseOwner",
  lease_expires_at AS "leaseExpiresAt", context_digest_sha256 AS "contextDigestSha256",
  started_at AS "startedAt", finished_at AS "finishedAt", error,
  retry_of_run_id AS "retryOfRunId", retry_authorized_by AS "retryAuthorizedBy",
  retry_authorized_at AS "retryAuthorizedAt",
  possible_prior_cost_acknowledged AS "possiblePriorCostAcknowledged",
  created_at AS "createdAt", updated_at AS "updatedAt"`;

export class SqlOwnerStrategyRepository implements OwnerStrategyRepository {
  constructor(readonly database: ApplicationDatabase) {}

  async findPreparedByRequestId(requestId: string): Promise<PreparedOwnerStrategySession | null> {
    const sessionResult = await this.database.query<Record<string, unknown>>(
      `SELECT ${sessionColumns} FROM owner_strategy_sessions WHERE request_id = $1`,
      [requestId],
    );
    const sessionRow = sessionResult.rows[0];
    if (!sessionRow) return null;
    const session = sessionFromRow(sessionRow);
    const context = OwnerStrategyContextV1Schema.parse(session.metadata.phase2Context);
    const runResult = await this.database.query<Record<string, unknown>>(
      `SELECT ${runColumns} FROM owner_strategy_runs
       WHERE session_id = $1 ORDER BY attempt DESC LIMIT 1`,
      [session.sessionId],
    );
    const runRow = runResult.rows[0];
    if (!runRow) throw new Error("Prepared advisory session is missing its queued run.");
    const sourceResult = await this.database.query<Record<string, unknown>>(
      `SELECT schema_version AS "schemaVersion", source_id AS "sourceId", run_id AS "runId",
        source_type AS "sourceType", source_reference AS "sourceReference", provenance,
        source_digest_sha256 AS "sourceDigestSha256", captured_at::text AS "capturedAt", metadata
       FROM owner_strategy_context_sources WHERE run_id = $1
       ORDER BY source_type, source_reference`,
      [runRow.runId],
    );
    return {
      session,
      run: runFromRow(runRow),
      context: OwnerStrategyContextV1Schema.parse({ ...context, runId: runRow.runId }),
      sources: sourceResult.rows.map((row) =>
        OwnerStrategyContextSourceV1Schema.parse({
          ...row,
          capturedAt: new Date(String(row.capturedAt)).toISOString(),
        }),
      ),
    };
  }

  async findPreparedByRunId(runId: string): Promise<PreparedOwnerStrategySession | null> {
    const runResult = await this.database.query<Record<string, unknown>>(
      `SELECT ${runColumns} FROM owner_strategy_runs WHERE run_id=$1`,
      [runId],
    );
    const runRow = runResult.rows[0];
    if (!runRow) return null;
    const sessionResult = await this.database.query<Record<string, unknown>>(
      `SELECT ${sessionColumns} FROM owner_strategy_sessions WHERE session_id=$1`,
      [runRow.sessionId],
    );
    const sessionRow = sessionResult.rows[0];
    if (!sessionRow) throw new Error("Advisory run is missing its session.");
    const session = sessionFromRow(sessionRow);
    const persisted = OwnerStrategyContextV1Schema.parse(session.metadata.phase2Context);
    const context = OwnerStrategyContextV1Schema.parse({ ...persisted, runId });
    const sourceResult = await this.database.query<Record<string, unknown>>(
      `SELECT schema_version AS "schemaVersion", source_id AS "sourceId", run_id AS "runId",
        source_type AS "sourceType", source_reference AS "sourceReference", provenance,
        source_digest_sha256 AS "sourceDigestSha256", captured_at::text AS "capturedAt", metadata
       FROM owner_strategy_context_sources WHERE run_id=$1
       ORDER BY source_type,source_reference`,
      [runId],
    );
    return {
      session,
      run: runFromRow(runRow),
      context,
      sources: sourceResult.rows.map((row) => OwnerStrategyContextSourceV1Schema.parse({
        ...row,
        capturedAt: new Date(String(row.capturedAt)).toISOString(),
      })),
    };
  }

  async insertPrepared(value: PreparedOwnerStrategySession): Promise<boolean> {
    const session = OwnerStrategySessionV1Schema.parse(value.session);
    const run = OwnerStrategyRunV1Schema.parse(value.run);
    const context = OwnerStrategyContextV1Schema.parse(value.context);
    const sources = value.sources.map((source) => OwnerStrategyContextSourceV1Schema.parse(source));
    return this.database.transaction(async (transaction) => {
      const inserted = await this.#insertSession(transaction, session, context);
      if (!inserted) return false;
      await transaction.query(
        `INSERT INTO owner_strategy_runs (
          run_id, schema_version, session_id, attempt, trigger, status, lease_owner,
          lease_expires_at, context_digest_sha256, started_at, finished_at, error,
          retry_of_run_id,retry_authorized_by,retry_authorized_at,
          possible_prior_cost_acknowledged,created_at, updated_at
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$17,$18)`,
        [
          run.runId,
          run.schemaVersion,
          run.sessionId,
          run.attempt,
          run.trigger,
          run.status,
          run.leaseOwner,
          run.leaseExpiresAt,
          run.contextDigestSha256,
          run.startedAt,
          run.finishedAt,
          run.error ? JSON.stringify(run.error) : null,
          run.retryOfRunId,
          run.retryAuthorizedBy,
          run.retryAuthorizedAt,
          run.possiblePriorCostAcknowledged,
          run.createdAt,
          run.updatedAt,
        ],
      );
      for (const source of sources) {
        await transaction.query(
          `INSERT INTO owner_strategy_context_sources (
            source_id, schema_version, run_id, source_type, source_reference,
            provenance, source_digest_sha256, captured_at, metadata
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,
          [
            source.sourceId,
            source.schemaVersion,
            source.runId,
            source.sourceType,
            source.sourceReference,
            source.provenance,
            source.sourceDigestSha256,
            source.capturedAt,
            JSON.stringify(source.metadata),
          ],
        );
      }
      return true;
    });
  }

  async #insertSession(
    transaction: SqlExecutor,
    session: OwnerStrategySessionV1,
    context: ReturnType<typeof OwnerStrategyContextV1Schema.parse>,
  ): Promise<boolean> {
    const metadata = { ...session.metadata, phase2Context: context };
    const result = await transaction.query(
      `INSERT INTO owner_strategy_sessions (
        session_id, schema_version, request_id, conversation_id, request_message_id,
        owner_question, working_language, business_currency, status,
        company_brain_version_id, company_brain_version_number, meta_snapshot_id,
        final_contribution_id, final_response_message_id, conversion_id,
        context_digest_sha256, created_at, updated_at, completed_at, metadata
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb)
      ON CONFLICT (request_id) DO NOTHING RETURNING session_id`,
      [
        session.sessionId,
        session.schemaVersion,
        session.requestId,
        session.conversationId,
        session.requestMessageId,
        session.ownerQuestion,
        session.workingLanguage,
        session.businessCurrency,
        session.status,
        session.companyBrainVersionId,
        session.companyBrainVersionNumber,
        session.metaSnapshotId,
        session.finalContributionId,
        session.finalResponseMessageId,
        session.conversionId,
        session.contextDigestSha256,
        session.createdAt,
        session.updatedAt,
        session.completedAt,
        JSON.stringify(metadata),
      ],
    );
    return result.rowCount === 1;
  }
}
