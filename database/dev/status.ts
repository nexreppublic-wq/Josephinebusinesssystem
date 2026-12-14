import { openDevelopmentDatabase } from "./context.js";

const database = await openDevelopmentDatabase();
try {
  const migrationTable = await database.query<{ table_name: string | null }>(
    "SELECT to_regclass('public.schema_migrations')::text AS table_name",
  );
  if (migrationTable.rows[0]?.table_name === null) {
    process.stdout.write(`${JSON.stringify({ status: "EMPTY", migrations: [] }, null, 2)}\n`);
  } else {
    const migrations = await database.query<{ version: string; applied_at: Date | string }>(
      "SELECT version, applied_at FROM schema_migrations ORDER BY version",
    );
    const agents = await database.query<{ agent_id: string; package_version: string; status: string }>(
      "SELECT agent_id, package_version, status FROM agent_registry ORDER BY agent_id",
    );
    process.stdout.write(
      `${JSON.stringify({ status: "READY", migrations: migrations.rows, agents: agents.rows }, null, 2)}\n`,
    );
  }
} finally {
  await database.close();
}
