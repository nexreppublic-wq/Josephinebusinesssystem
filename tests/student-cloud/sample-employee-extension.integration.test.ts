import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import test from "node:test";

import type { Booking } from "../../deploy/railway/classroom/booking.js";
import type { BookingPort } from "../../deploy/railway/classroom/contracts.js";
import { ClassroomExtensionHost } from "../../deploy/railway/classroom/host.js";

// Sample AI employee through the real extension host: FAQ chat, read-only booking report, no AI, no writes.
// Synthetic bookings only; HTTP only on 127.0.0.1.
const repoRoot = resolve(import.meta.dirname, "../..");
const soon = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();
const bookings: Booking[] = [
  { id: "00000000-0000-4000-8000-000000000001", serviceName: "Synthetic consult", contactName: "Private Person", notes: "private note",
    startsAt: soon(26), endsAt: soon(27), timezone: "Asia/Singapore", status: "CONFIRMED", revision: 1 },
  { id: "00000000-0000-4000-8000-000000000002", serviceName: "Cancelled consult", contactName: "Other Person", notes: "",
    startsAt: soon(30), endsAt: soon(31), timezone: "Asia/Singapore", status: "CANCELLED", revision: 2 },
];
let writes = 0;
const booking: BookingPort = {
  list: async () => bookings, get: async () => bookings[0]!,
  create: async () => { writes += 1; throw new Error("WRITE_NOT_EXPECTED"); },
  update: async () => { writes += 1; throw new Error("WRITE_NOT_EXPECTED"); },
  cancel: async () => { writes += 1; throw new Error("WRITE_NOT_EXPECTED"); },
};

test("sample employee: page, profile, FAQ chat and a read-only booking report; no AI and no writes", async () => {
  const host = await ClassroomExtensionHost.open(repoRoot, booking, { run: work => work() });
  assert.deepEqual(host.list().extensions.find(entry => entry.id === "sample-employee"),
    { id: "sample-employee", displayName: "范本 AI 员工 / Sample AI employee", status: "ACTIVE", page: "/extensions/sample-employee/", employees: ["sample-helper"] });
  const server = createServer((request, response) => { void host.handle(request, response).then(handled => { if (!handled) { response.writeHead(599); response.end(); } }); });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown) => fetch(`${base}/api/extensions/sample-employee${path}`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const page = await fetch(`${base}/extensions/sample-employee/`);
    assert.equal(page.status, 200);
    for (const asset of ["employee.js", "employee.css"]) assert.equal((await fetch(`${base}/extensions/sample-employee/${asset}`)).status, 200, asset);

    const intro: any = await (await fetch(`${base}/api/extensions/sample-employee/`)).json();
    assert.equal(intro.name.zh, "小帮手");
    assert.equal(intro.aiUsed, false);
    assert.equal(intro.mode, "NO_AI_SETTINGS_ONLY");

    const answer: any = await (await post("/chat", { message: "你会做什么？", language: "zh" })).json();
    assert.equal(answer.matched, true);
    assert.equal(answer.aiUsed, false);
    assert.match(answer.reply, /不会发消息/);
    const unknown: any = await (await post("/chat", { message: "Tell me a joke about quarks", language: "en" })).json();
    assert.equal(unknown.matched, false);
    assert.match(unknown.reply, /api\/settings\.js/);
    assert.equal((await post("/chat", { message: "" })).status, 400);
    assert.equal((await post("/chat", { message: "hi", admin: true })).status, 400);
    assert.equal((await fetch(`${base}/api/extensions/sample-employee/chat`)).status, 405);

    const report: any = await (await post("/report", { language: "en" })).json();
    assert.equal(report.total, 1, "only confirmed bookings in the window");
    assert.match(report.text, /Synthetic consult/);
    assert.doesNotMatch(report.text, /Private Person|private note|Cancelled consult/);
    assert.equal(report.writePerformed, false);
    assert.equal(writes, 0, "the sample employee never writes a booking");
    assert.equal((await fetch(`${base}/api/extensions/sample-employee/nothing`)).status, 404);
  } finally {
    await new Promise<void>(done => server.close(() => done()));
  }
});
