import { createHash } from "node:crypto";

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function migrationChecksum(sql: string): string {
  return sha256(sql);
}

export function acceptedMigrationChecksums(sql: string): ReadonlySet<string> {
  const lf = sql.replace(/\r\n/g, "\n");
  const crlf = lf.replace(/\n/g, "\r\n");
  return new Set([sha256(sql), sha256(lf), sha256(crlf)]);
}

export function migrationChecksumMatches(appliedChecksum: string, sql: string): boolean {
  return acceptedMigrationChecksums(sql).has(appliedChecksum);
}
