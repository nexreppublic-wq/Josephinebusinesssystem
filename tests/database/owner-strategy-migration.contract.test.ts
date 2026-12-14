import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  applyDevelopmentMigrations,
  applyPortableSeed,
} from "../../database/dev/migration-runner.js";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";

const downMigrationUrl = new URL(
  "../../database/migrations/0015_owner_strategy_session_v1.down.sql",
  import.meta.url,
);

const ADVISORY_TABLES = new Set([
  "owner_strategy_sessions",
  "owner_strategy_runs",
  "owner_strategy_context_sources",
  "owner_strategy_contributions",
  "owner_strategy_conversions",
]);

const ids = {
  brain: "15000000-0000-4000-8000-000000000001",
  brainVersion: "15000000-0000-4000-8000-000000000002",
  campaign: "15000000-0000-4000-8000-000000000003",
  task: "15000000-0000-4000-8000-000000000004",
  conversation: "15000000-0000-4000-8000-000000000005",
  requestMessage: "15000000-0000-4000-8000-000000000006",
  responseMessage: "15000000-0000-4000-8000-000000000007",
  request: "15000000-0000-4000-8000-000000000008",
  session: "15000000-0000-4000-8000-000000000009",
  run: "15000000-0000-4000-8000-000000000010",
  source: "15000000-0000-4000-8000-000000000011",
  contribution: "15000000-0000-4000-8000-000000000012",
  conversion: "15000000-0000-4000-8000-000000000013",
} as const;

const timestamp = "2026-09-23T10:00:00+08:00";

async function publicTables(database: PGliteDatabase) {
  const result = await database.query<{ table_name: string }>(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    ORDER BY table_name
  `);
  return result.rows.map((row) => row.table_name);
}

test("0015 UP applies with checksum and enforces advisory foreign/unique boundaries", async () => {
  const database = await PGliteDatabase.memory();
  try {
    const migration = await applyDevelopmentMigrations(database);
    await applyPortableSeed(database);
    assert.equal(migration.applied.includes("0015_owner_strategy_session_v1"), true);
    const secondPass = await applyDevelopmentMigrations(database);
    assert.deepEqual(secondPass.applied, []);
    assert.equal(secondPass.skipped.length, migration.applied.length);
    assert.equal(secondPass.skipped.includes("0015_owner_strategy_session_v1"), true);

    const checksum = await database.query<{ checksum_sha256: string }>(
      "SELECT checksum_sha256 FROM schema_migrations WHERE version = '0015_owner_strategy_session_v1'",
    );
    assert.match(checksum.rows[0]?.checksum_sha256 ?? "", /^[a-f0-9]{64}$/);

    await database.query(
      `INSERT INTO company_brains (
        id, schema_version, display_name, default_locale, default_timezone, metadata, created_at, updated_at
      ) VALUES ($1, '1.0.0', 'Advisory Test Company', 'zh-MY', 'Asia/Kuala_Lumpur', '{}'::jsonb, $2, $2)`,
      [ids.brain, timestamp],
    );
    await database.query(
      `INSERT INTO company_brain_versions (
        id, schema_version, company_brain_id, version_number, status, content,
        checksum_sha256, created_at, activated_at
      ) VALUES ($1, '1.0.0', $2, 1, 'ACTIVE', '{}'::jsonb, $3, $4, $4)`,
      [ids.brainVersion, ids.brain, "a".repeat(64), timestamp],
    );
    await database.query(
      `INSERT INTO campaigns (
        id, schema_version, company_brain_id, name, objective, status, metadata, created_at, updated_at
      ) VALUES ($1, '1.0.0', $2, 'Conversion target', 'Explicit Owner conversion only',
        'DRAFT', '{}'::jsonb, $3, $3)`,
      [ids.campaign, ids.brain, timestamp],
    );
    await database.query(
      `INSERT INTO tasks (
        id, schema_version, campaign_id, assigned_agent_id, title, status, priority,
        input, metadata, created_at, updated_at
      ) VALUES ($1, '1.0.0', $2, 'marketing-manager', 'Marketing strategy task',
        'READY', 'NORMAL', '{}'::jsonb, '{}'::jsonb, $3, $3)`,
      [ids.task, ids.campaign, timestamp],
    );
    await database.query(
      `INSERT INTO conversations (
        id, schema_version, title, status, metadata, created_at, updated_at
      ) VALUES ($1, '1.0.0', 'Owner advisory', 'OPEN', '{}'::jsonb, $2, $2)`,
      [ids.conversation, timestamp],
    );
    await database.query(
      `INSERT INTO messages (
        id, schema_version, conversation_id, sender_type, sender_id, content, metadata, created_at
      ) VALUES
        ($1, '1.0.0', $3, 'HUMAN', 'owner', 'Plan next month.', '{}'::jsonb, $4),
        ($2, '1.0.0', $3, 'AGENT', 'marketing-manager', 'Persisted strategy.', '{}'::jsonb, $4)`,
      [ids.requestMessage, ids.responseMessage, ids.conversation, timestamp],
    );

    await database.query(
      `INSERT INTO owner_strategy_sessions (
        session_id, schema_version, request_id, conversation_id, request_message_id,
        owner_question, working_language, business_currency, status,
        company_brain_version_id, company_brain_version_number, context_digest_sha256,
        created_at, updated_at
      ) VALUES ($1, '1.0.0', $2, $3, $4, 'Plan next month.', 'zh', 'MYR', 'CREATED',
        $5, 1, $6, $7, $7)`,
      [
        ids.session,
        ids.request,
        ids.conversation,
        ids.requestMessage,
        ids.brainVersion,
        "b".repeat(64),
        timestamp,
      ],
    );

    await assert.rejects(() =>
      database.query(
        `INSERT INTO owner_strategy_sessions (
          session_id, schema_version, request_id, conversation_id, request_message_id,
          owner_question, working_language, business_currency, status,
          company_brain_version_id, company_brain_version_number, context_digest_sha256,
          created_at, updated_at
        ) VALUES ('15000000-0000-4000-8000-000000000099', '1.0.0', $1, $2, $3,
          'Duplicate request.', 'zh', 'MYR', 'CREATED', $4, 1, $5, $6, $6)`,
        [
          ids.request,
          ids.conversation,
          ids.responseMessage,
          ids.brainVersion,
          "b".repeat(64),
          timestamp,
        ],
      ),
    );

    await database.query(
      `INSERT INTO owner_strategy_runs (
        run_id, schema_version, session_id, attempt, trigger, status,
        context_digest_sha256, created_at, updated_at
      ) VALUES ($1, '1.0.0', $2, 1, 'INITIAL', 'QUEUED', $3, $4, $4)`,
      [ids.run, ids.session, "b".repeat(64), timestamp],
    );
    await assert.rejects(() =>
      database.query(
        `INSERT INTO owner_strategy_runs (
          run_id, schema_version, session_id, attempt, trigger, status,
          context_digest_sha256, created_at, updated_at
        ) VALUES ('15000000-0000-4000-8000-000000000098', '1.0.0', $1, 1,
          'HUMAN_RETRY', 'QUEUED', $2, $3, $3)`,
        [ids.session, "b".repeat(64), timestamp],
      ),
    );

    await database.query(
      `INSERT INTO owner_strategy_context_sources (
        source_id, schema_version, run_id, source_type, source_reference,
        provenance, source_digest_sha256, captured_at, metadata
      ) VALUES ($1, '1.0.0', $2, 'OWNER_MESSAGE', $3, 'OWNER_SUBMITTED', $4, $5, '{}'::jsonb)`,
      [ids.source, ids.run, ids.requestMessage, "c".repeat(64), timestamp],
    );
    await assert.rejects(() =>
      database.query(
        `INSERT INTO owner_strategy_context_sources (
          source_id, schema_version, run_id, source_type, source_reference,
          provenance, source_digest_sha256, captured_at, metadata
        ) VALUES ('15000000-0000-4000-8000-000000000097', '1.0.0', $1,
          'OWNER_MESSAGE', $2, 'OWNER_SUBMITTED', $3, $4, '{}'::jsonb)`,
        [ids.run, ids.requestMessage, "c".repeat(64), timestamp],
      ),
    );

    await assert.rejects(() =>
      database.query(
        `INSERT INTO owner_strategy_contributions (
          contribution_id, schema_version, run_id, agent_id, contribution_type, status,
          sequence, agent_package_version, provider_call_key, input_context_digest_sha256,
          created_at, updated_at
        ) VALUES ('15000000-0000-4000-8000-000000000096', '1.0.0', $1,
          'brand-ambassador', 'ADS_EVIDENCE', 'PENDING', 0, '1.0.0',
          'invalid-attribution', $2, $3, $3)`,
        [ids.run, "b".repeat(64), timestamp],
      ),
    );

    await database.query(
      `INSERT INTO owner_strategy_contributions (
        contribution_id, schema_version, run_id, agent_id, contribution_type, status,
        sequence, agent_package_version, provider, model, provider_call_key, usage_call_key,
        input_context_digest_sha256, output, started_at, finished_at, created_at, updated_at
      ) VALUES ($1, '1.0.0', $2, 'marketing-manager', 'MARKETING_SYNTHESIS', 'SUCCEEDED',
        2, '1.0.0', 'openai', 'test-model', 'strategy-marketing-call', 'strategy-usage-call',
        $3, '{}'::jsonb, $4, $4, $4, $4)`,
      [ids.contribution, ids.run, "b".repeat(64), timestamp],
    );
    await database.query(
      `UPDATE owner_strategy_sessions
       SET status = 'SUCCEEDED', final_contribution_id = $1,
           final_response_message_id = $2, completed_at = $3, updated_at = $3
       WHERE session_id = $4`,
      [ids.contribution, ids.responseMessage, timestamp, ids.session],
    );
    await database.query(
      `INSERT INTO owner_strategy_conversions (
        conversion_id, schema_version, session_id, request_id, final_answer_digest_sha256,
        confirmed_by, confirmed_at, campaign_id, marketing_task_id, status, metadata
      ) VALUES ($1, '1.0.0', $2, $3, $4, 'owner', $5, $6, $7, 'CREATED', '{}'::jsonb)`,
      [
        ids.conversion,
        ids.session,
        ids.request,
        "d".repeat(64),
        timestamp,
        ids.campaign,
        ids.task,
      ],
    );
    await database.query(
      `UPDATE owner_strategy_sessions
       SET status = 'CONVERTED', conversion_id = $1, updated_at = $2
       WHERE session_id = $3`,
      [ids.conversion, timestamp, ids.session],
    );

    const state = await database.query<{ status: string }>(
      "SELECT status FROM owner_strategy_sessions WHERE session_id = $1",
      [ids.session],
    );
    assert.equal(state.rows[0]?.status, "CONVERTED");

    await assert.rejects(() =>
      database.query(
        `INSERT INTO tasks (
          id, schema_version, campaign_id, title, status, priority, input, metadata, created_at, updated_at
        ) VALUES ('15000000-0000-4000-8000-000000000095', '1.0.0', NULL,
          'Campaign remains required', 'READY', 'NORMAL', '{}'::jsonb, '{}'::jsonb, $1, $1)`,
        [timestamp],
      ),
    );
  } finally {
    await database.close();
  }
});

test("0015 DOWN removes only advisory-owned objects", async () => {
  const database = await PGliteDatabase.memory();
  try {
    await applyDevelopmentMigrations(database);
    const before = await publicTables(database);
    for (const table of ADVISORY_TABLES) {
      assert.equal(before.includes(table), true, `Expected advisory table ${table}.`);
    }

    await database.exec(await readFile(downMigrationUrl, "utf8"));
    const after = await publicTables(database);
    assert.deepEqual(
      after,
      before.filter((table) => !ADVISORY_TABLES.has(table)),
    );
    assert.equal(after.includes("campaigns"), true);
    assert.equal(after.includes("tasks"), true);
    assert.equal(after.includes("approvals"), true);
    assert.equal(after.includes("handoffs"), true);
    assert.equal(after.includes("meta_performance_snapshots"), true);
  } finally {
    await database.close();
  }
});
