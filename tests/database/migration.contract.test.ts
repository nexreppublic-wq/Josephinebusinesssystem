import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";

const migrationUrl = new URL(
  "../../database/migrations/0001_phase_02_core_data_foundation.up.sql",
  import.meta.url,
);
const rollbackUrl = new URL(
  "../../database/migrations/0001_phase_02_core_data_foundation.down.sql",
  import.meta.url,
);
const seedUrl = new URL("../../database/seed/0001_agent_registry.sql", import.meta.url);
const salesMigrationUrl = new URL("../../database/migrations/0017_sales_consultant_runtime_v1.up.sql", import.meta.url);
const salesRollbackUrl = new URL("../../database/migrations/0017_sales_consultant_runtime_v1.down.sql", import.meta.url);

const companyBrainId = "10000000-0000-4000-8000-000000000001";
const campaignId = "10000000-0000-4000-8000-000000000002";
const salesStageId = "10000000-0000-4000-8000-000000000003";
const timestamp = "2026-09-15T00:00:00+08:00";

test("PostgreSQL migration, relationships, seed, and rollback execute", async () => {
  const database = await PGlite.create();

  try {
    const migrationSql = await readFile(migrationUrl, "utf8");
    const rollbackSql = await readFile(rollbackUrl, "utf8");
    const seedSql = await readFile(seedUrl, "utf8");
    const salesMigrationSql = await readFile(salesMigrationUrl, "utf8");
    const salesRollbackSql = await readFile(salesRollbackUrl, "utf8");

    await database.exec(migrationSql);
    await database.exec(salesMigrationSql);
    await database.exec(seedSql);

    const tableResult = await database.query<{ table_name: string }>(`
      SELECT table_name
      FROM information_schema.tables
      WHERE table_schema = 'public'
    `);
    const tables = new Set(tableResult.rows.map((row) => row.table_name));
    for (const table of [
      "company_brains",
      "agent_registry",
      "campaigns",
      "campaign_stages",
      "tasks",
      "agent_runs",
      "agent_outputs",
      "approvals",
      "handoffs",
      "conversations",
      "messages",
      "asset_references",
      "activity_events",
      "sales_runtime_snapshots",
    ]) {
      assert.equal(tables.has(table), true, `Expected table ${table}.`);
    }

    const registry = await database.query<{ agent_id: string; status: string }>(
      "SELECT agent_id, status FROM agent_registry ORDER BY agent_id",
    );
    assert.equal(registry.rows.length, 4);
    assert.deepEqual(
      registry.rows.find((agent) => agent.agent_id === "sales-consultant"),
      { agent_id: "sales-consultant", status: "LIVE" },
    );

    await database.query(
      `INSERT INTO company_brains (
        id, schema_version, display_name, default_locale, default_timezone, metadata, created_at, updated_at
      ) VALUES ($1, '1.0.0', 'Example Company', 'en-SG', 'Asia/Singapore', '{}'::jsonb, $2, $2)`,
      [companyBrainId, timestamp],
    );
    await database.query(
      `INSERT INTO campaigns (
        id, schema_version, company_brain_id, name, objective, status, metadata, created_at, updated_at
      ) VALUES ($1, '1.0.0', $2, 'Example Campaign', 'Migration contract test', 'DRAFT', '{}'::jsonb, $3, $3)`,
      [campaignId, companyBrainId, timestamp],
    );
    await database.query(
      `INSERT INTO campaign_stages (
        id, schema_version, campaign_id, stage_key, name, kind, position, status,
        assigned_agent_id, requires_approval, metadata, created_at, updated_at
      ) VALUES (
        $1, '1.0.0', $2, 'sales', 'Sales', 'SALES', 99, 'NOT_AVAILABLE',
        'sales-consultant', false, '{}'::jsonb, $3, $3
      )`,
      [salesStageId, campaignId, timestamp],
    );
    await database.query("UPDATE campaigns SET current_stage_id = $1 WHERE id = $2", [
      salesStageId,
      campaignId,
    ]);

    const stage = await database.query<{ kind: string; status: string }>(
      "SELECT kind, status FROM campaign_stages WHERE id = $1",
      [salesStageId],
    );
    assert.deepEqual(stage.rows[0], { kind: "SALES", status: "NOT_AVAILABLE" });

    await assert.rejects(() =>
      database.query(
        `INSERT INTO campaign_stages (
          id, schema_version, campaign_id, stage_key, name, kind, position, status,
          requires_approval, metadata, created_at, updated_at
        ) VALUES (
          '10000000-0000-4000-8000-000000000099', '1.0.0',
          '10000000-0000-4000-8000-000000000098', 'invalid', 'Invalid', 'WORK', 0,
          'READY', false, '{}'::jsonb, $1, $1
        )`,
        [timestamp],
      ),
    );

    await database.exec(salesRollbackSql);
    await database.exec(rollbackSql);
    const afterRollback = await database.query<{ exists: string | null }>(
      "SELECT to_regclass('public.activity_events')::text AS exists",
    );
    assert.equal(afterRollback.rows[0]?.exists, null);
  } finally {
    await database.close();
  }
});
