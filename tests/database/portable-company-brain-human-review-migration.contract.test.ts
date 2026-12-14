import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import { applyDevelopmentMigrations } from "../../database/dev/migration-runner.js";

test("0020 adds immutable exact-DRAFT Human Review evidence tables", async () => {
  const database = await PGliteDatabase.memory();
  try {
    const status = await applyDevelopmentMigrations(database);
    assert.equal(status.applied.includes("0020_portable_company_brain_human_review_v1"), true);
    const tables = await database.query<{ targets: string | null; decisions: string | null; runtime: string | null }>(
      `SELECT to_regclass('public.portable_company_brain_review_targets')::text AS targets,
              to_regclass('public.portable_company_brain_review_decisions')::text AS decisions,
              to_regclass('public.company_brain_versions')::text AS runtime`,
    );
    assert.deepEqual(tables.rows, [{
      targets: "portable_company_brain_review_targets",
      decisions: "portable_company_brain_review_decisions",
      runtime: "company_brain_versions",
    }]);
  } finally { await database.close(); }
});

test("0020 DOWN removes only review evidence and preserves import provenance and runtime authority", async () => {
  const database = await PGliteDatabase.memory();
  try {
    await applyDevelopmentMigrations(database);
    const activationDown = await readFile(
      new URL("../../database/migrations/0021_portable_company_brain_activation_v1.down.sql", import.meta.url),
      "utf8",
    );
    await database.exec(activationDown);
    const down = await readFile(
      new URL("../../database/migrations/0020_portable_company_brain_human_review_v1.down.sql", import.meta.url),
      "utf8",
    );
    await database.exec(down);
    const tables = await database.query<{ targets: string | null; imports: string | null; runtime: string | null }>(
      `SELECT to_regclass('public.portable_company_brain_review_targets')::text AS targets,
              to_regclass('public.portable_company_brain_imports')::text AS imports,
              to_regclass('public.company_brain_versions')::text AS runtime`,
    );
    assert.deepEqual(tables.rows, [{ targets: null, imports: "portable_company_brain_imports", runtime: "company_brain_versions" }]);
  } finally { await database.close(); }
});
