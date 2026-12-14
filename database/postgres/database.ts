import pg from "pg";

import type {
  ApplicationDatabase,
  SqlExecutor,
  SqlResult,
} from "../database.js";

const { Pool } = pg;

function normalizeResult<Row>(
  result: { rows: Row[]; rowCount: number | null },
): SqlResult<Row> {
  return {
    rows: result.rows,
    rowCount: result.rowCount ?? result.rows.length,
  };
}

export class PostgresDatabase implements ApplicationDatabase {
  readonly #pool: pg.Pool;

  constructor(databaseUrl = process.env.DATABASE_URL) {
    if (!databaseUrl) {
      throw new Error("DATABASE_URL is required.");
    }
    this.#pool = new Pool({ connectionString: databaseUrl });
  }

  async query<Row = Record<string, unknown>>(
    sql: string,
    parameters: readonly unknown[] = [],
  ): Promise<SqlResult<Row>> {
    const result = await this.#pool.query(sql, [...parameters]);
    return normalizeResult(result as { rows: Row[]; rowCount: number | null });
  }

  async exec(sql: string): Promise<void> {
    await this.#pool.query(sql);
  }

  async transaction<Result>(
    work: (transaction: SqlExecutor) => Promise<Result>,
  ): Promise<Result> {
    const client = await this.#pool.connect();
    await client.query("BEGIN");

    const transaction: SqlExecutor = {
      query: async <Row = Record<string, unknown>>(
        sql: string,
        parameters: readonly unknown[] = [],
      ) => {
        const result = await client.query(sql, [...parameters]);
        return normalizeResult(result as { rows: Row[]; rowCount: number | null });
      },
      exec: async (sql: string) => {
        await client.query(sql);
      },
    };

    try {
      const result = await work(transaction);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  async close(): Promise<void> {
    await this.#pool.end();
  }
}
