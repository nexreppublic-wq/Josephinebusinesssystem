import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";

import { customerHttp } from "../../apps/dashboard/customer-http.js";
import {
  CustomerDirectory, CustomerError, normalizeEmail, normalizePhone, parseCsv, parseSheetDate, suggestTargets,
} from "../../core/customers/customer-directory.js";
import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import { applyDevelopmentMigrations } from "../../database/dev/migration-runner.js";

async function fresh() {
  const database = await PGliteDatabase.memory();
  await applyDevelopmentMigrations(database);
  return { database, directory: new CustomerDirectory(database) };
}

async function rejectsCode(work: () => Promise<unknown>, code: string) {
  await assert.rejects(work, (error: unknown) => error instanceof CustomerError && error.code === code);
}

async function tables(database: PGliteDatabase) {
  return (await database.query<{ name: string }>("SELECT table_name AS name FROM information_schema.tables WHERE table_schema='public' ORDER BY 1")).rows.map(row => row.name);
}

const SHEET = [
  "﻿Timestamp,Name,Phone,Email,Interested service,Notes",
  "05/11/2026 14:30:00,Alice Tan,123456789,alice@example.test,Facial,\"Prefers mornings, weekdays\"",
  "05/11/2026 15:00:00,Bob Lee,+60 12-987 6543,,Massage,\"Said \"\"call me\"\"\"",
  "05/11/2026 15:10:00,,0111111111,nobody@example.test,Facial,missing name",
  "05/11/2026 15:20:00,Alice Again,0123456789,,Facial,same phone as Alice",
  "06/11/2026 09:00:00,Carol,#ERROR!,carol@example.test,Nails,",
  "",
].join("\r\n");

test("CSV parser handles Google Sheets output: BOM, CRLF, quotes, commas and newlines inside cells", () => {
  const rows = parseCsv("﻿a,b\r\n\"x, y\",\"line1\nline2\"\r\n\"say \"\"hi\"\"\",\r\n\r\n");
  assert.deepEqual(rows.map(row => row.cells), [["a", "b"], ["x, y", "line1\nline2"], ["say \"hi\"", ""]]);
  assert.deepEqual(rows.map(row => row.line), [1, 2, 4]);
  assert.throws(() => parseCsv("a,b\n\"open,1\n"), (error: unknown) => error instanceof CustomerError && error.code === "IMPORT_CSV_MALFORMED");
  assert.throws(() => parseCsv("a\n�\n"), (error: unknown) => error instanceof CustomerError && error.code === "IMPORT_NOT_UTF8");
});

test("phone, email and date normalization", () => {
  assert.deepEqual(normalizePhone("012-345 6789"), { e164: "+60123456789", restoredZero: false });
  assert.deepEqual(normalizePhone("60123456789"), { e164: "+60123456789", restoredZero: false });
  assert.deepEqual(normalizePhone("123456789"), { e164: "+60123456789", restoredZero: true });
  assert.deepEqual(normalizePhone("+65 9123 4567"), { e164: "+6591234567", restoredZero: false });
  assert.equal(normalizePhone("12+34"), "INVALID");
  assert.equal(normalizePhone("abc"), "INVALID");
  assert.equal(normalizePhone("  "), null);
  assert.equal(normalizeEmail(" Alice@Example.TEST "), "alice@example.test");
  assert.equal(normalizeEmail("not-an-email"), "INVALID");
  assert.equal(parseSheetDate("05/11/2026 14:30:00", "DMY"), "2026-11-05T14:30:00");
  assert.equal(parseSheetDate("11/05/2026 2:30:00 PM", "MDY"), "2026-11-05T14:30:00");
  assert.equal(parseSheetDate("2026-11-05 14:30", "DMY"), "2026-11-05T14:30:00");
  assert.equal(parseSheetDate("31/02/2026", "DMY"), null);
  assert.deepEqual(suggestTargets(["时间", "姓名", "手机", "邮箱", "备注", "预算"]), ["submittedAt", "name", "phone", "email", "notes", "custom"]);
});

test("import: map headers, preview, refuse silent skips, commit in one transaction, keep custom fields", async () => {
  const { database, directory } = await fresh();
  try {
    const before = await tables(database);
    const headers = await directory.importHeaders({ csv: SHEET });
    assert.deepEqual(headers.headers, ["Timestamp", "Name", "Phone", "Email", "Interested service", "Notes"]);
    assert.deepEqual(headers.suggestedTargets, ["submittedAt", "name", "phone", "email", "custom", "notes"]);
    assert.equal(headers.rowCount, 5);
    assert.equal(headers.previouslyImportedAt, null);
    const mapping = { targets: headers.suggestedTargets, dateOrder: "DMY", duplicateMode: "SKIP" };
    const preview = await directory.importPreview({ csv: SHEET, mapping });
    assert.deepEqual(preview.summary, { CREATE: 2, UPDATE: 0, SKIP_DUPLICATE: 0, DUPLICATE_IN_FILE: 1, CONFLICT: 0, INVALID: 2 });
    const byLine = new Map(preview.rows.map(row => [row.line, row]));
    assert.deepEqual(byLine.get(2)!.warnings, ["PHONE_LEADING_ZERO_RESTORED"]);
    assert.deepEqual(byLine.get(4)!.reasons, ["NAME_MISSING"]);
    assert.equal(byLine.get(5)!.status, "DUPLICATE_IN_FILE");
    assert.equal(byLine.get(5)!.firstLine, 2);
    assert.deepEqual(byLine.get(6)!.reasons, ["SHEET_ERROR_CELL"]);

    await rejectsCode(() => directory.importCommit({ csv: SHEET, mapping, previewDigest: preview.previewDigest, acceptSkippedRows: false }), "IMPORT_HAS_SKIPPED_ROWS");
    assert.equal((await directory.list()).customers.length, 0);
    const committed = await directory.importCommit({ csv: SHEET, mapping, previewDigest: preview.previewDigest, acceptSkippedRows: true });
    assert.equal(committed.status, "IMPORTED");
    const list = await directory.list();
    assert.equal(list.customers.length, 2);
    const alice = list.customers.find(item => item.name === "Alice Tan")!;
    assert.equal(alice.phone, "+60123456789");
    assert.equal(alice.email, "alice@example.test");
    assert.equal(alice.submittedAt, "2026-11-05T14:30:00");
    assert.equal(alice.notes, "Prefers mornings, weekdays");
    assert.deepEqual(alice.custom, { "Interested service": "Facial" });
    assert.equal(alice.status, "NEW");
    assert.equal(alice.origin, "CSV_IMPORT");
    assert.equal(list.customers.find(item => item.name === "Bob Lee")!.notes, "Said \"call me\"");
    assert.deepEqual(list.settings.customFields, ["Interested service"]);
    assert.deepEqual(await tables(database), before, "no table was added");

    // Same file again, skip mode: nothing new, and the Owner is told it was imported before.
    const again = await directory.importHeaders({ csv: SHEET });
    assert.ok(again.previouslyImportedAt);
    const skip = await directory.importPreview({ csv: SHEET, mapping });
    assert.equal(skip.summary.SKIP_DUPLICATE, 2);
    assert.equal(skip.summary.CREATE, 0);
    await directory.importCommit({ csv: SHEET, mapping, previewDigest: skip.previewDigest, acceptSkippedRows: true });
    assert.equal((await directory.list()).customers.length, 2);
  } finally { await database.close(); }
});

test("import update mode overwrites non-empty values and keeps status; conflicts are never written", async () => {
  const { database, directory } = await fresh();
  try {
    const alice = await directory.create({ name: "Alice", phone: "0123456789", email: "alice@example.test", notes: "old note" });
    const bob = await directory.create({ name: "Bob", phone: "0129876543" });
    await directory.update(alice.id, { name: "Alice", phone: "0123456789", email: "alice@example.test", notes: "old note", status: "BOOKED", revision: 1 });
    const csv = "Name,Phone,Email,Notes,Budget\nAlice T,+60123456789,,new note,RM500\nMix,0129876543,alice@example.test,,\nDan,0170000000,dan@example.test,,\n";
    const mapping = { targets: ["name", "phone", "email", "notes", "custom"], dateOrder: "DMY", duplicateMode: "UPDATE" };
    const preview = await directory.importPreview({ csv, mapping });
    assert.deepEqual(preview.rows.map(row => row.status), ["UPDATE", "CONFLICT", "CREATE"]);
    assert.equal(preview.rows[0]!.matchedBy, "phone");
    await directory.importCommit({ csv, mapping, previewDigest: preview.previewDigest, acceptSkippedRows: true });
    const list = await directory.list();
    const updated = list.customers.find(item => item.id === alice.id)!;
    assert.equal(updated.name, "Alice T");
    assert.equal(updated.email, "alice@example.test", "an empty cell does not erase");
    assert.equal(updated.notes, "new note");
    assert.equal(updated.status, "BOOKED", "status is kept");
    assert.deepEqual(updated.custom, { Budget: "RM500" });
    assert.equal(updated.revision, 3);
    assert.equal(list.customers.find(item => item.id === bob.id)!.email, null, "conflict row changed nothing");
    assert.equal(list.customers.length, 3);
  } finally { await database.close(); }
});

test("a commit whose data changed after preview is rolled back completely", async () => {
  const { database, directory } = await fresh();
  try {
    const csv = "Name,Phone\nFirst,0111111111\nSecond,0122222222\n";
    const mapping = { targets: ["name", "phone"], dateOrder: "DMY", duplicateMode: "SKIP" };
    const preview = await directory.importPreview({ csv, mapping });
    assert.equal(preview.summary.CREATE, 2);
    await directory.create({ name: "Typed by hand", phone: "+60122222222" });
    const rowsBefore = (await database.query<{ count: number }>("SELECT count(*)::int AS count FROM activity_events")).rows[0]!.count;
    await rejectsCode(() => directory.importCommit({ csv, mapping, previewDigest: preview.previewDigest, acceptSkippedRows: false }), "IMPORT_PREVIEW_STALE");
    const rowsAfter = (await database.query<{ count: number }>("SELECT count(*)::int AS count FROM activity_events")).rows[0]!.count;
    assert.equal(rowsAfter, rowsBefore, "nothing from the batch was kept");
    assert.deepEqual((await directory.list()).customers.map(item => item.name), ["Typed by hand"]);
  } finally { await database.close(); }
});

test("a customer edited after the preview makes the commit stale, in update and skip mode; settings changes too", async () => {
  const { database, directory } = await fresh();
  try {
    const alice = await directory.create({ name: "Alice", phone: "0123456789", notes: "typed by Owner" });
    const csv = "Name,Phone,Notes\nAlice CSV,0123456789,from csv\nNew,0130000000,\n";
    const update = { targets: ["name", "phone", "notes"], dateOrder: "DMY", duplicateMode: "UPDATE" };
    const preview = await directory.importPreview({ csv, mapping: update });
    assert.equal(preview.rows[0]!.status, "UPDATE");
    assert.equal(preview.rows[0]!.matchedRevision, 1);
    // The Owner edits Alice after seeing the preview: the old preview must not overwrite that edit.
    await directory.update(alice.id, { name: "Alice", phone: "0123456789", notes: "edited after preview", revision: 1 });
    const rowsBefore = (await database.query<{ count: number }>("SELECT count(*)::int AS count FROM activity_events")).rows[0]!.count;
    await rejectsCode(() => directory.importCommit({ csv, mapping: update, previewDigest: preview.previewDigest, acceptSkippedRows: false }), "IMPORT_PREVIEW_STALE");
    const kept = (await directory.list()).customers.find(item => item.id === alice.id)!;
    assert.deepEqual([kept.name, kept.notes, kept.revision], ["Alice", "edited after preview", 2]);
    assert.equal((await database.query<{ count: number }>("SELECT count(*)::int AS count FROM activity_events")).rows[0]!.count, rowsBefore, "the new row was not written either");

    // A fresh preview carries the new revision and commits.
    const again = await directory.importPreview({ csv, mapping: update });
    assert.equal(again.rows[0]!.matchedRevision, 2);
    assert.notEqual(again.previewDigest, preview.previewDigest);
    await directory.importCommit({ csv, mapping: update, previewDigest: again.previewDigest, acceptSkippedRows: false });
    assert.equal((await directory.list()).customers.find(item => item.id === alice.id)!.notes, "from csv");

    // Skip mode is bound the same way, and so is a settings change (custom field names).
    const skip = { ...update, duplicateMode: "SKIP" };
    const skipPreview = await directory.importPreview({ csv, mapping: skip });
    const current = (await directory.list()).customers.find(item => item.id === alice.id)!;
    await directory.update(alice.id, { name: "Alice", phone: "0123456789", status: "WON", revision: current.revision });
    await rejectsCode(() => directory.importCommit({ csv, mapping: skip, previewDigest: skipPreview.previewDigest, acceptSkippedRows: false }), "IMPORT_PREVIEW_STALE");
    const beforeSettings = await directory.importPreview({ csv, mapping: skip });
    await directory.updateSettings({ revision: 0, addCustomFields: ["Budget"] });
    await rejectsCode(() => directory.importCommit({ csv, mapping: skip, previewDigest: beforeSettings.previewDigest, acceptSkippedRows: false }), "IMPORT_PREVIEW_STALE");
  } finally { await database.close(); }
});

test("custom fields: a CSV header or manual key that differs only in case lands in the existing field", async () => {
  const { database, directory } = await fresh();
  try {
    await directory.updateSettings({ revision: 0, addCustomFields: ["Budget"], visibleColumns: ["custom:Budget"] });
    const csv = "Name,Phone,budget,BUDGET\nAli,0140000000,RM900,second column\n";
    const mapping = { targets: ["name", "phone", "custom", "custom"], dateOrder: "DMY", duplicateMode: "SKIP" };
    const preview = await directory.importPreview({ csv, mapping });
    await directory.importCommit({ csv, mapping, previewDigest: preview.previewDigest, acceptSkippedRows: false });
    const list = await directory.list();
    const ali = list.customers[0]!;
    assert.deepEqual(ali.custom, { Budget: "RM900", "BUDGET (2)": "second column" });
    assert.deepEqual(list.settings.customFields, ["Budget", "BUDGET (2)"], "no second 'budget' field");
    assert.ok(list.settings.visibleColumns.includes("custom:Budget"));
    const manual = await directory.create({ name: "Manual", phone: "0140000001", custom: { BUDGET: "RM100" } });
    assert.deepEqual(manual.custom, { Budget: "RM100" });
  } finally { await database.close(); }
});

test("list: server-side pages, status and text filter, totals", async () => {
  const { database, directory } = await fresh();
  try {
    for (let index = 0; index < 7; index += 1) {
      await directory.create({ name: `Customer ${index}`, phone: `012-300 000${index}`, email: `c${index}@example.test`, status: index % 2 ? "WON" : "NEW" });
      await new Promise(resolve => setTimeout(resolve, 5)); // distinct created times, so "newest first" is fixed
    }
    const first = await directory.list({ pageSize: "3" });
    assert.deepEqual([first.customers.length, first.total, first.totalAll, first.page, first.pageCount], [3, 7, 7, 1, 3]);
    assert.equal(first.customers[0]!.name, "Customer 6", "newest first");
    const last = await directory.list({ page: "3", pageSize: "3" });
    assert.deepEqual(last.customers.map(item => item.name), ["Customer 0"]);
    const beyond = await directory.list({ page: "9", pageSize: "3" });
    assert.deepEqual([beyond.customers.length, beyond.total], [0, 7]);
    const won = await directory.list({ status: "WON" });
    assert.deepEqual([won.total, won.totalAll], [3, 7]);
    assert.ok(won.customers.every(item => item.status === "WON"));
    assert.equal((await directory.list({ q: "customer 4" })).total, 1);
    assert.equal((await directory.list({ q: "C5@EXAMPLE" })).total, 1);
    assert.equal((await directory.list({ q: "012-3000002" })).customers[0]!.name, "Customer 2", "phone search by digits");
    assert.equal((await directory.list({ q: "%" })).total, 0, "no wildcard");
    assert.equal((await directory.list({ q: "customer", status: "NEW", pageSize: "2" })).total, 4);
    await assert.rejects(() => directory.list({ pageSize: "500" }));
    await assert.rejects(() => directory.list({ status: "DELETED" }));
  } finally { await database.close(); }
});

test("manual add, duplicate refusal, edit with revision, phone change frees the old number, delete", async () => {
  const { database, directory } = await fresh();
  try {
    const first = await directory.create({ name: "Mei", phone: "012-345 6789", email: "Mei@Example.test", submittedAt: "2026-11-05 10:00", status: "CONTACTED" });
    assert.equal(first.phone, "+60123456789");
    assert.equal(first.email, "mei@example.test");
    assert.equal(first.status, "CONTACTED");
    await assert.rejects(() => directory.create({ name: "Other", phone: "+60123456789" }),
      (error: unknown) => error instanceof CustomerError && error.code === "CUSTOMER_DUPLICATE" && JSON.stringify(error.details) === JSON.stringify({ matchedBy: "phone" }));
    await rejectsCode(() => directory.create({ name: "Other", email: "MEI@example.test" }), "CUSTOMER_DUPLICATE");
    await rejectsCode(() => directory.create({ name: "No contact" }), "NO_CONTACT");
    await rejectsCode(() => directory.create({ name: "Bad", phone: "12+3" }), "PHONE_INVALID");
    await rejectsCode(() => directory.create({ name: "X", phone: "0100000000", custom: { Unknown: "1" } }), "CUSTOM_FIELD_UNKNOWN");

    const edited = await directory.update(first.id, { name: "Mei Ling", phone: "0199999999", email: "mei@example.test", revision: 1 });
    assert.equal(edited.revision, 2);
    assert.equal(edited.status, "CONTACTED");
    await rejectsCode(() => directory.update(first.id, { name: "Stale", phone: "0199999999", revision: 1 }), "CUSTOMER_REVISION_CONFLICT");
    const reuse = await directory.create({ name: "New owner of old number", phone: "0123456789" });
    assert.equal(reuse.phone, "+60123456789");
    await assert.rejects(() => directory.update(reuse.id, { name: "Steal", phone: "0199999999", revision: 1 }),
      (error: unknown) => error instanceof CustomerError && error.code === "CUSTOMER_DUPLICATE" && JSON.stringify(error.details) === JSON.stringify({ matchedBy: "phone" }));

    await rejectsCode(() => directory.remove(first.id, { revision: 1 }), "CUSTOMER_REVISION_CONFLICT");
    assert.deepEqual(await directory.remove(first.id, { revision: 2 }), { status: "DELETED", id: first.id });
    await rejectsCode(() => directory.remove(first.id, { revision: 2 }), "CUSTOMER_NOT_FOUND");
    assert.equal((await directory.create({ name: "Takes freed number", phone: "0199999999", email: "mei@example.test" })).name, "Takes freed number");

    // Key and audit rows carry no personal data.
    const support = (await database.query<{ payload: unknown }>(
      "SELECT payload FROM activity_events WHERE aggregate_type IN ('CUSTOMER_KEY','CUSTOMER_AUDIT')")).rows.map(row => JSON.stringify(row.payload)).join("\n");
    assert.doesNotMatch(support, /Mei|6012|6019|example\.test/);
  } finally { await database.close(); }
});

test("two simultaneous adds with the same phone: exactly one wins", async () => {
  const { database, directory } = await fresh();
  try {
    const results = await Promise.allSettled([
      directory.create({ name: "A", phone: "0151111111" }), directory.create({ name: "B", phone: "+60151111111" }),
    ]);
    assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
    const rejected = results.find(result => result.status === "rejected") as PromiseRejectedResult;
    assert.ok(rejected.reason instanceof CustomerError && rejected.reason.code === "CUSTOMER_DUPLICATE");
    assert.equal((await directory.list()).customers.length, 1);
  } finally { await database.close(); }
});

test("settings: rename statuses, choose columns, add custom fields, revision protected", async () => {
  const { database, directory } = await fresh();
  try {
    const saved = await directory.updateSettings({ revision: 0, statusLabels: { NEW: "刚报名", LOST: null },
      visibleColumns: ["phone", "status", "custom:Budget"], addCustomFields: ["Budget"] });
    assert.equal(saved.revision, 1);
    assert.deepEqual(saved.statusLabels, { NEW: "刚报名" });
    assert.deepEqual(saved.visibleColumns, ["name", "phone", "status", "custom:Budget"]);
    assert.deepEqual(saved.customFields, ["Budget"]);
    await rejectsCode(() => directory.updateSettings({ revision: 0, statusLabels: { NEW: "x" } }), "SETTINGS_REVISION_CONFLICT");
    await rejectsCode(() => directory.updateSettings({ revision: 1, visibleColumns: ["password"] }), "COLUMN_UNKNOWN");
    const customer = await directory.create({ name: "With budget", phone: "0160000000", custom: { Budget: "RM1k" } });
    assert.deepEqual(customer.custom, { Budget: "RM1k" });
  } finally { await database.close(); }
});

test("HTTP: Owner only, fixed error codes, body limit", async () => {
  const { database } = await fresh();
  let owner = false;
  const routes = customerHttp(database, () => owner);
  const server = createServer((request, response) => {
    void routes(request, response, new URL(request.url ?? "/", "http://127.0.0.1")).then(handled => { if (!handled) { response.writeHead(404); response.end(); } });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (path: string, body?: unknown) => fetch(`${base}${path}`, body === undefined ? {} : { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
  try {
    assert.equal((await call("/api/customers")).status, 403);
    assert.deepEqual(await (await call("/api/customers", { name: "x", phone: "0100000000" })).json(), { code: "CUSTOMER_OWNER_REQUIRED" });
    owner = true;
    assert.equal((await call("/api/customers")).status, 200);
    const created = await call("/api/customers", { name: "Http", phone: "0100000000" });
    assert.equal(created.status, 201);
    const duplicate = await call("/api/customers", { name: "Again", phone: "0100000000" });
    assert.equal(duplicate.status, 409);
    assert.deepEqual(await duplicate.json(), { code: "CUSTOMER_DUPLICATE", matchedBy: "phone" }, "no id or name of the existing customer");
    for (let index = 0; index < 4; index += 1) assert.equal((await call("/api/customers", { name: `Paged ${index}`, phone: `011000000${index}` })).status, 201);
    const paged = (await (await call("/api/customers?page=2&pageSize=2&q=paged")).json()) as { customers: unknown[]; total: number; totalAll: number; page: number; pageCount: number };
    assert.deepEqual([paged.customers.length, paged.total, paged.totalAll, paged.page, paged.pageCount], [2, 4, 5, 2, 2]);
    assert.equal((await call("/api/customers?pageSize=999")).status, 400);
    assert.equal((await call("/api/customers?sql=1")).status, 400);
    const invalid = await call("/api/customers", { name: "x", password: "nope" });
    assert.equal(invalid.status, 400);
    assert.equal(((await invalid.json()) as { code: string }).code, "CUSTOMER_INPUT_INVALID");
    assert.equal((await call("/api/customers", "{not json")).status, 400);
    const big = await call("/api/customers/import/headers", { csv: "a\n" + "x".repeat(3_100_000) });
    assert.equal(big.status, 413);
    const malformed = await call("/api/customers/import/headers", { csv: "a,b\n\"open\n" });
    assert.deepEqual(await malformed.json(), { code: "IMPORT_CSV_MALFORMED", line: 2 });
    assert.equal((await call("/api/customers/not-a-uuid/delete", { revision: 1 })).status, 404);
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await database.close();
  }
});
