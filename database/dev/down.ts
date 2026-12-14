import { openDevelopmentDatabase } from "./context.js";
import { rollbackDevelopmentMigrations } from "./migration-runner.js";

const database = await openDevelopmentDatabase();
try {
  const rolledBack = await rollbackDevelopmentMigrations(database);
  process.stdout.write(`${JSON.stringify({ status: "DOWN", rolledBack }, null, 2)}\n`);
} finally {
  await database.close();
}

