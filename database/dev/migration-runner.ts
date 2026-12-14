import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import type { ApplicationDatabase } from "../database.js";
import { migrationChecksum, migrationChecksumMatches } from "../migration-checksum.js";

const migrationsDirectory = fileURLToPath(new URL("../migrations/", import.meta.url));
const seedFile = new URL("../seed/0001_agent_registry.sql", import.meta.url);

export interface MigrationStatus {
  applied: string[];
  skipped: string[];
}

async function migrationFiles(suffix: ".up.sql" | ".down.sql") {
  const files = (await readdir(migrationsDirectory))
    .filter((file) => file.endsWith(suffix))
    .sort();
  return suffix === ".down.sql" ? files.reverse() : files;
}

export async function applyDevelopmentMigrations(
  database: ApplicationDatabase,
): Promise<MigrationStatus> {
  await database.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version text PRIMARY KEY,
      checksum_sha256 text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);

  const status: MigrationStatus = { applied: [], skipped: [] };
  for (const file of await migrationFiles(".up.sql")) {
    const version = file.slice(0, -".up.sql".length);
    const sql = await readFile(new URL(`../migrations/${file}`, import.meta.url), "utf8");
    const checksum = migrationChecksum(sql);
    const existing = await database.query<{ checksum_sha256: string }>(
      "SELECT checksum_sha256 FROM schema_migrations WHERE version = $1",
      [version],
    );

    if (existing.rowCount > 0) {
      if (!migrationChecksumMatches(existing.rows[0]?.checksum_sha256 ?? "", sql)) {
        throw new Error(`Applied migration ${version} has changed.`);
      }
      status.skipped.push(version);
      continue;
    }

    await database.transaction(async (transaction) => {
      await transaction.exec(sql);
      await transaction.query(
        "INSERT INTO schema_migrations (version, checksum_sha256) VALUES ($1, $2)",
        [version, checksum],
      );
    });
    status.applied.push(version);
  }

  return status;
}

export async function rollbackDevelopmentMigrations(
  database: ApplicationDatabase,
): Promise<string[]> {
  const rolledBack: string[] = [];
  const migrationTable = await database.query<{ table_name: string | null }>(
    "SELECT to_regclass('public.schema_migrations')::text AS table_name",
  );
  if (migrationTable.rows[0]?.table_name === null) {
    return rolledBack;
  }

  for (const file of await migrationFiles(".down.sql")) {
    const version = file.slice(0, -".down.sql".length);
    const existing = await database.query<{ version: string }>(
      "SELECT version FROM schema_migrations WHERE version = $1",
      [version],
    );
    if (existing.rowCount === 0) {
      continue;
    }

    const sql = await readFile(new URL(`../migrations/${file}`, import.meta.url), "utf8");
    await database.transaction(async (transaction) => {
      await transaction.exec(sql);
      if (version !== "0001_phase_02_core_data_foundation") {
        await transaction.query("DELETE FROM schema_migrations WHERE version = $1", [version]);
      }
    });
    rolledBack.push(version);
  }

  return rolledBack;
}

export async function applyPortableSeed(database: ApplicationDatabase): Promise<void> {
  await database.transaction(async (transaction) => {
    await transaction.exec(await readFile(seedFile, "utf8"));
  });
}

