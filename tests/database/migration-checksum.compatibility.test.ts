import assert from "node:assert/strict";
import test from "node:test";

import {
  acceptedMigrationChecksums,
  migrationChecksum,
  migrationChecksumMatches,
} from "../../database/migration-checksum.js";

test("migration checksum accepts only byte-exact or line-ending-equivalent SQL", () => {
  const lf = "CREATE TABLE example (id uuid PRIMARY KEY);\nSELECT 1;\n";
  const crlf = lf.replace(/\n/g, "\r\n");

  assert.equal(migrationChecksumMatches(migrationChecksum(lf), lf), true);
  assert.equal(migrationChecksumMatches(migrationChecksum(crlf), lf), true);
  assert.equal(migrationChecksumMatches(migrationChecksum(lf), crlf), true);
  assert.equal(acceptedMigrationChecksums(lf).size, 2);
});

test("migration checksum fails closed for semantic or non-line-ending changes", () => {
  const original = "CREATE TABLE example (id uuid PRIMARY KEY);\n";

  assert.equal(
    migrationChecksumMatches(
      migrationChecksum("CREATE TABLE example (id text PRIMARY KEY);\n"),
      original,
    ),
    false,
  );
  assert.equal(
    migrationChecksumMatches(
      migrationChecksum("CREATE TABLE example  (id uuid PRIMARY KEY);\n"),
      original,
    ),
    false,
  );
});
