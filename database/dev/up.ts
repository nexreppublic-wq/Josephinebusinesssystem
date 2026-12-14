import { applyDevelopmentMigrations, applyPortableSeed } from "./migration-runner.js";
import { openDevelopmentDatabase } from "./context.js";

const database = await openDevelopmentDatabase();
try {
  const migrations = await applyDevelopmentMigrations(database);
  await applyPortableSeed(database);
  process.stdout.write(`${JSON.stringify({ status: "READY", migrations, seed: "APPLIED" }, null, 2)}\n`);
} finally {
  await database.close();
}

