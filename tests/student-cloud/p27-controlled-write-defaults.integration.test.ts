import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { PGliteDatabase } from "../../database/dev/pglite-database.js";
import {
  OwnerMetaAdsControlledWriteError,
  OwnerMetaAdsControlledWriteManager,
  type MetaAdsControlledWriteVault,
} from "../../integrations/meta-ads/owner-controlled-write.js";

const fakeVault: MetaAdsControlledWriteVault = {
  binding: {
    workspaceId: "student-workspace",
    companyId: "student-company",
    activeVersionId: "student-brain-v1",
  },
  async status() {
    return { configured: true, state: "READ_ONLY", activeBrainVerified: true };
  },
  async readConfiguration() {
    return {
      state: "READ_ONLY",
      connectionId: "student-meta-read",
      referenceId: "student-meta-token-ref",
      credentialRevision: "c".repeat(64),
      adAccountId: "act_test",
      businessId: "business_test",
      graphApiVersion: "v24.0",
    };
  },
  async withToken() {
    throw new Error("TEST_TOKEN_ACCESS_PROHIBITED");
  },
};

test("Student P27 controlled write starts OFF with emergency stop and fixed limits", async () => {
  const database = await PGliteDatabase.memory();
  const root = join(process.env.STUDENT_TEST_TEMP_ROOT ?? process.cwd(), ".student-test-tmp", `p27-${process.pid}-${Date.now()}`);
  await mkdir(root, { recursive: true });
  try {
    const manager = new OwnerMetaAdsControlledWriteManager(database, fakeVault, root, "U4B_ONLY");
    const status = await manager.initialize();
    assert.deepEqual(
      {
        mode: status.mode,
        emergencyOff: status.emergencyOff,
        writeCapability: status.writeCapability,
        currency: status.currency,
        maximumDailyMinorUnits: status.maximumDailyMinorUnits,
        maximumWritesPerDay: status.maximumWritesPerDay,
        secretValuesReturned: status.secretValuesReturned,
      },
      {
        mode: "OFF",
        emergencyOff: true,
        writeCapability: false,
        currency: "MYR",
        maximumDailyMinorUnits: 1_000,
        maximumWritesPerDay: 3,
        secretValuesReturned: false,
      },
    );
    await assert.rejects(
      manager.enable("ENABLE PAUSED META ADS WRITE"),
      (error: unknown) => error instanceof OwnerMetaAdsControlledWriteError
        && error.code === "OWNER_META_WRITE_PERMISSION_STALE",
    );
  } finally {
    await database.close();
    await rm(root, { recursive: true, force: true });
  }
});
