import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import { applyDevelopmentMigrations } from "../../database/dev/migration-runner.js";

test("0019 adds immutable Portable Company Brain DRAFT provenance without replacing runtime authority", async () => {
  const database = await PGliteDatabase.memory();
  try {
    const status = await applyDevelopmentMigrations(database);
    assert.equal(status.applied.includes("0019_portable_company_brain_import_v1"), true);
    const tables = await database.query<{ runtimeTable: string | null; importTable: string | null }>(
      `SELECT to_regclass('public.company_brain_versions')::text AS "runtimeTable",
              to_regclass('public.portable_company_brain_imports')::text AS "importTable"`,
    );
    assert.deepEqual(tables.rows, [{ runtimeTable: "company_brain_versions", importTable: "portable_company_brain_imports" }]);
    const constraints = await database.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM pg_constraint
       WHERE conrelid='portable_company_brain_imports'::regclass AND contype='u'`,
    );
    assert.ok((constraints.rows[0]?.count ?? 0) >= 3);
  } finally { await database.close(); }
});

test("0019 DOWN removes only import staging metadata and preserves Company Brain runtime tables", async () => {
  const database = await PGliteDatabase.memory();
  try {
    await applyDevelopmentMigrations(database);
    const activationDown = await readFile(
      new URL("../../database/migrations/0021_portable_company_brain_activation_v1.down.sql", import.meta.url),
      "utf8",
    );
    await database.exec(activationDown);
    const reviewDown = await readFile(
      new URL("../../database/migrations/0020_portable_company_brain_human_review_v1.down.sql", import.meta.url),
      "utf8",
    );
    await database.exec(reviewDown);
    const down = await readFile(
      new URL("../../database/migrations/0019_portable_company_brain_import_v1.down.sql", import.meta.url),
      "utf8",
    );
    await database.exec(down);
    const tables = await database.query<{ runtimeTable: string | null; importTable: string | null }>(
      `SELECT to_regclass('public.company_brain_versions')::text AS "runtimeTable",
              to_regclass('public.portable_company_brain_imports')::text AS "importTable"`,
    );
    assert.deepEqual(tables.rows, [{ runtimeTable: "company_brain_versions", importTable: null }]);
  } finally { await database.close(); }
});
