import { PGlite, type Transaction } from "@electric-sql/pglite";

import type {
  ApplicationDatabase,
  SqlExecutor,
  SqlResult,
} from "../database.js";

function normalizeResult<Row>(result: {
  rows: Row[];
  rowCount?: number;
  affectedRows?: number;
}): SqlResult<Row> {
  return {
    rows: result.rows,
    rowCount: result.rowCount ?? result.affectedRows ?? result.rows.length,
  };
}

function transactionExecutor(transaction: Transaction): SqlExecutor {
  return {
    query: async <Row = Record<string, unknown>>(
      sql: string,
      parameters: readonly unknown[] = [],
    ) => normalizeResult(await transaction.query<Row>(sql, [...parameters])),
    exec: async (sql: string) => {
      await transaction.exec(sql);
    },
  };
}

export class PGliteDatabase implements ApplicationDatabase {
  readonly #database: PGlite;

  private constructor(database: PGlite) {
    this.#database = database;
  }

  static async memory(): Promise<PGliteDatabase> {
    return new PGliteDatabase(await PGlite.create());
  }

  static async persistent(dataDirectory: string): Promise<PGliteDatabase> {
    return new PGliteDatabase(await PGlite.create(dataDirectory));
  }

  async query<Row = Record<string, unknown>>(
    sql: string,
    parameters: readonly unknown[] = [],
  ): Promise<SqlResult<Row>> {
    return normalizeResult(await this.#database.query<Row>(sql, [...parameters]));
  }

  async exec(sql: string): Promise<void> {
    await this.#database.exec(sql);
  }

  async transaction<Result>(
    work: (transaction: SqlExecutor) => Promise<Result>,
  ): Promise<Result> {
    return this.#database.transaction((transaction) => work(transactionExecutor(transaction)));
  }

  async close(): Promise<void> {
    await this.#database.close();
  }
}
