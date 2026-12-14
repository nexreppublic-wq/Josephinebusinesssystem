import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import { applyDevelopmentMigrations } from "../../database/dev/migration-runner.js";

test("0021 adds immutable activation audit without creating a second runtime authority", async () => {
  const database = await PGliteDatabase.memory();
  try {
    const status = await applyDevelopmentMigrations(database);
    assert.equal(status.applied.includes("0021_portable_company_brain_activation_v1"), true);
    const tables = await database.query<{ activations: string | null; runtime: string | null }>(
      `SELECT to_regclass('public.portable_company_brain_activations')::text AS activations,
              to_regclass('public.company_brain_versions')::text AS runtime`,
    );
    assert.deepEqual(tables.rows, [{ activations: "portable_company_brain_activations", runtime: "company_brain_versions" }]);
  } finally { await database.close(); }
});

test("0021 DOWN removes only activation audit and preserves review, import and runtime history", async () => {
  const database = await PGliteDatabase.memory();
  try {
    await applyDevelopmentMigrations(database);
    const down = await readFile(
      new URL("../../database/migrations/0021_portable_company_brain_activation_v1.down.sql", import.meta.url),
      "utf8",
    );
    await database.exec(down);
    const tables = await database.query<{ activations: string | null; reviews: string | null; imports: string | null; runtime: string | null }>(
      `SELECT to_regclass('public.portable_company_brain_activations')::text AS activations,
              to_regclass('public.portable_company_brain_review_decisions')::text AS reviews,
              to_regclass('public.portable_company_brain_imports')::text AS imports,
              to_regclass('public.company_brain_versions')::text AS runtime`,
    );
    assert.deepEqual(tables.rows, [{
      activations: null,
      reviews: "portable_company_brain_review_decisions",
      imports: "portable_company_brain_imports",
      runtime: "company_brain_versions",
    }]);
  } finally { await database.close(); }
});
