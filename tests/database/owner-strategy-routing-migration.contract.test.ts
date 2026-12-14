import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createTestDatabase } from "../helpers/workflow-test-context.js";

const downSql = await readFile(
  new URL("../../database/migrations/0016_owner_strategy_advisory_routing.down.sql", import.meta.url),
  "utf8",
);

test("0016 UP permits only the additive advisory routing values", async () => {
  const database = await createTestDatabase();
  try {
    const constraints = await database.query<{ definition: string }>(
      `SELECT pg_get_constraintdef(oid) AS definition
       FROM pg_constraint
       WHERE conrelid='routing_decisions'::regclass
         AND conname IN ('routing_decisions_user_intent_check','routing_decisions_next_action_check')
       ORDER BY conname`,
    );
    assert.equal(constraints.rows.length, 2);
    assert.match(constraints.rows.map((row) => row.definition).join("\n"), /OWNER_ADVISORY_QUERY/);
    assert.match(constraints.rows.map((row) => row.definition).join("\n"), /ADVISORY_CONTEXT_READY/);

    const applied = await database.query<{ checksum: string }>(
      `SELECT checksum_sha256 AS checksum FROM schema_migrations
       WHERE version='0016_owner_strategy_advisory_routing'`,
    );
    assert.match(applied.rows[0]?.checksum ?? "", /^[a-f0-9]{64}$/);
  } finally {
    await database.close();
  }
});

test("0016 DOWN reverts only routing values and preserves Phase 1 advisory objects", async () => {
  const database = await createTestDatabase();
  try {
    const before = await database.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM information_schema.tables
       WHERE table_schema='public' AND table_name LIKE 'owner_strategy_%'`,
    );
    assert.equal(before.rows[0]?.count, 5);
    await database.exec(downSql);
    const after = await database.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM information_schema.tables
       WHERE table_schema='public' AND table_name LIKE 'owner_strategy_%'`,
    );
    assert.equal(after.rows[0]?.count, 5);
    const constraints = await database.query<{ definition: string }>(
      `SELECT pg_get_constraintdef(oid) AS definition
       FROM pg_constraint
       WHERE conrelid='routing_decisions'::regclass
         AND conname IN ('routing_decisions_user_intent_check','routing_decisions_next_action_check')
       ORDER BY conname`,
    );
    const definitions = constraints.rows.map((row) => row.definition).join("\n");
    assert.doesNotMatch(definitions, /OWNER_ADVISORY_QUERY|ADVISORY_CONTEXT_READY/);
    assert.match(definitions, /MARKETING_CAMPAIGN/);
    assert.match(definitions, /RUN_AGENT/);
  } finally {
    await database.close();
  }
});
