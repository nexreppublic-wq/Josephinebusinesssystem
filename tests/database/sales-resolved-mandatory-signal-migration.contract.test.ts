import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { applyDevelopmentMigrations } from "../../database/dev/migration-runner.js";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";

test("0025 Sales resolved mandatory signal migration is applied with its audit fields", async () => {
  const database = await PGliteDatabase.memory();
  try {
    const status = await applyDevelopmentMigrations(database);
    assert.equal(status.applied.includes("0025_sales_resolved_mandatory_signal_v1"), true);
    assert.equal(status.applied.length, 33);
    assert.equal(status.applied.at(-1), "0033_whatsapp_dashboard_human_send_v1");
    const columns = await database.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_name='sales_mandatory_signal_instances'
       ORDER BY ordinal_position`,
    );
    assert.deepEqual(columns.rows.map((row) => row.column_name), [
      "signal_id", "company_id", "conversation_id", "external_contact_id", "handoff_id",
      "signal_type", "triggering_message_id", "triggering_message", "state",
      "human_takeover_actor", "human_takeover_at", "resolution_actor", "resolution_at",
      "resolution_reason", "return_to_ai_at", "return_to_ai_revision", "created_at", "updated_at",
    ]);
  } finally {
    await database.close();
  }
});

test("0025 Sales resolved mandatory signal DOWN removes only the new lifecycle table", async () => {
  const database = await PGliteDatabase.memory();
  try {
    await applyDevelopmentMigrations(database);
    const down = await readFile(
      new URL("../../database/migrations/0025_sales_resolved_mandatory_signal_v1.down.sql", import.meta.url),
      "utf8",
    );
    await database.exec(down);
    const removed = await database.query<{ table_name: string | null }>(
      "SELECT to_regclass('public.sales_mandatory_signal_instances')::text AS table_name",
    );
    assert.equal(removed.rows[0]?.table_name, null);
    const preserved = await database.query<{ table_name: string | null }>(
      "SELECT to_regclass('public.sales_runtime_snapshots')::text AS table_name",
    );
    assert.equal(preserved.rows[0]?.table_name, "sales_runtime_snapshots");
  } finally {
    await database.close();
  }
});
