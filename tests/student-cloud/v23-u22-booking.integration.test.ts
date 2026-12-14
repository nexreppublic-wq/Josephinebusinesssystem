import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { BookingService } from "../../deploy/railway/classroom/booking.js";
import { initializeFreshClassroomBookingBaseline } from "../../deploy/railway/classroom/baseline.js";
import { createTestDatabase } from "../helpers/workflow-test-context.js";

test("v2.3 + U22 keeps Booking baseline create/read/update/cancel on the migrated database", async () => {
  const database = await createTestDatabase();
  const booking = new BookingService(database, () => undefined, () => new Date("2026-10-30T04:00:00.000Z"));
  try {
    await initializeFreshClassroomBookingBaseline(database);
    const created = await booking.create({
      requestId: randomUUID(),
      serviceName: "Synthetic consultation",
      contactName: "Synthetic learner",
      startsAt: "2026-11-03T02:00:00.000Z",
      endsAt: "2026-11-03T03:00:00.000Z",
      timezone: "Asia/Singapore",
      notes: "Synthetic merge verification only",
      ownerConfirmed: true,
    });
    assert.equal(created.status, "CONFIRMED");
    assert.equal((await booking.list()).length, 1);
    assert.equal((await booking.get(created.id)).serviceName, "Synthetic consultation");

    const updated = await booking.update(created.id, {
      revision: created.revision,
      serviceName: "Synthetic consultation updated",
      contactName: "Synthetic learner",
      startsAt: "2026-11-03T03:00:00.000Z",
      endsAt: "2026-11-03T04:00:00.000Z",
      timezone: "Asia/Singapore",
      notes: "Synthetic merge verification only",
      ownerConfirmed: true,
    });
    assert.equal(updated.revision, 2);
    const cancelled = await booking.cancel(created.id, { revision: updated.revision, ownerConfirmed: true });
    assert.equal(cancelled.status, "CANCELLED");
    assert.equal(cancelled.revision, 3);
  } finally { await database.close(); }
});
