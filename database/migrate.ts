import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import type { PoolClient } from "pg";

import { createPostgresPool } from "./postgres/pool.js";
import { migrationChecksum, migrationChecksumMatches } from "./migration-checksum.js";

const migrationsDirectory = fileURLToPath(new URL("./migrations/", import.meta.url));
const migrationLockId = 2_026_020;

async function ensureMigrationTable(client: PoolClient) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      checksum_sha256 text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
}

async function run() {
  const pool = createPostgresPool();
  const client = await pool.connect();

  try {
    await client.query("SELECT pg_advisory_lock($1)", [migrationLockId]);
    await ensureMigrationTable(client);

    const files = (await readdir(migrationsDirectory))
      .filter((file) => file.endsWith(".up.sql"))
      .sort();

    for (const file of files) {
      const version = file.slice(0, -".up.sql".length);
      const sql = await readFile(new URL(`./migrations/${file}`, import.meta.url), "utf8");
      const checksum = migrationChecksum(sql);
      const existing = await client.query<{ checksum_sha256: string }>(
        "SELECT checksum_sha256 FROM schema_migrations WHERE version = $1",
        [version],
      );

      if (existing.rowCount === 1) {
        if (!migrationChecksumMatches(existing.rows[0]?.checksum_sha256 ?? "", sql)) {
          throw new Error(`Applied migration ${version} has changed.`);
        }
        continue;
      }

      await client.query("BEGIN");
      try {
        await client.query(sql);
        await client.query(
          "INSERT INTO schema_migrations (version, checksum_sha256) VALUES ($1, $2)",
          [version, checksum],
        );
        await client.query("COMMIT");
        process.stdout.write(`Applied migration ${version}.\n`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [migrationLockId]).catch(() => undefined);
    client.release();
    await pool.end();
  }
}

run().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Migration failed: ${message}\n`);
  process.exitCode = 1;
});

