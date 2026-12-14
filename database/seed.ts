import { readFile } from "node:fs/promises";

import { createPostgresPool } from "./postgres/pool.js";

async function run() {
  const pool = createPostgresPool();
  const client = await pool.connect();

  try {
    const sql = await readFile(new URL("./seed/0001_agent_registry.sql", import.meta.url), "utf8");
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query("COMMIT");
      process.stdout.write("Applied portable system seed 0001_agent_registry.\n");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  } finally {
    client.release();
    await pool.end();
  }
}

run().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Seed failed: ${message}\n`);
  process.exitCode = 1;
});

