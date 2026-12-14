import { openDevelopmentDatabase } from "./context.js";
import {
  applyDevelopmentMigrations,
  applyPortableSeed,
  rollbackDevelopmentMigrations,
} from "./migration-runner.js";

const database = await openDevelopmentDatabase();
try {
  const rolledBack = await rollbackDevelopmentMigrations(database);
  const migrations = await applyDevelopmentMigrations(database);
  await applyPortableSeed(database);
  const tables = await database.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM information_schema.tables WHERE table_schema = 'public'",
  );
  const agents = await database.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM agent_registry",
  );
  process.stdout.write(
    `${JSON.stringify(
      {
        status: "REBUILT",
        rolledBack,
        migrations,
        seed: "APPLIED",
        publicTables: tables.rows[0]?.count,
        agentRegistryEntries: agents.rows[0]?.count,
      },
      null,
      2,
    )}\n`,
  );
} finally {
  await database.close();
}

