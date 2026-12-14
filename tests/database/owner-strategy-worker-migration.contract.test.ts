import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import { applyDevelopmentMigrations } from "../../database/dev/migration-runner.js";

test("0018 Owner Strategy worker migration adds only durable retry and reuse fields", async () => {
  const database = await PGliteDatabase.memory();
  try {
    const status = await applyDevelopmentMigrations(database);
    assert.equal(status.applied.includes("0018_owner_strategy_worker_v1"), true);
    const columns = await database.query<{ table_name: string; column_name: string }>(
      `SELECT table_name,column_name FROM information_schema.columns
       WHERE (table_name='owner_strategy_runs' AND column_name IN (
         'retry_of_run_id','retry_authorized_by','retry_authorized_at','possible_prior_cost_acknowledged'
       )) OR (table_name='owner_strategy_contributions' AND column_name='reused_from_contribution_id')
       ORDER BY table_name,column_name`,
    );
    assert.deepEqual(columns.rows, [
      { table_name: "owner_strategy_contributions", column_name: "reused_from_contribution_id" },
      { table_name: "owner_strategy_runs", column_name: "possible_prior_cost_acknowledged" },
      { table_name: "owner_strategy_runs", column_name: "retry_authorized_at" },
      { table_name: "owner_strategy_runs", column_name: "retry_authorized_by" },
      { table_name: "owner_strategy_runs", column_name: "retry_of_run_id" },
    ]);
    const campaignColumns = await database.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM information_schema.columns WHERE table_name IN ('campaigns','tasks','approvals','handoffs')",
    );
    assert.ok((campaignColumns.rows[0]?.count ?? 0) > 0);
  } finally { await database.close(); }
});

test("0018 Owner Strategy worker DOWN removes only worker-owned additions", async () => {
  const database = await PGliteDatabase.memory();
  try {
    await applyDevelopmentMigrations(database);
    const down = await readFile(
      new URL("../../database/migrations/0018_owner_strategy_worker_v1.down.sql", import.meta.url),
      "utf8",
    );
    await database.exec(down);
    const advisory = await database.query<{ table_name: string | null }>(
      "SELECT to_regclass('public.owner_strategy_sessions')::text AS table_name",
    );
    assert.equal(advisory.rows[0]?.table_name, "owner_strategy_sessions");
    for (const table of ["campaigns", "tasks", "approvals", "handoffs"]) {
      const result = await database.query<{ table_name: string | null }>(
        "SELECT to_regclass($1)::text AS table_name",
        [`public.${table}`],
      );
      assert.equal(result.rows[0]?.table_name, table);
    }
    const removed = await database.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM information_schema.columns
       WHERE (table_name='owner_strategy_runs' AND column_name LIKE 'retry_%')
          OR (table_name='owner_strategy_runs' AND column_name='possible_prior_cost_acknowledged')
          OR (table_name='owner_strategy_contributions' AND column_name='reused_from_contribution_id')`,
    );
    assert.equal(removed.rows[0]?.count, 0);
  } finally { await database.close(); }
});
