import assert from "node:assert/strict";
import test from "node:test";

import { OwnerSalesReadService } from "../../apps/dashboard/owner-sales-read.service.js";
import { OwnerAnalyticsService } from "../../core/analytics/owner-analytics.service.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import { createBaseWorkflow, createTestDatabase, TEST_NOW } from "../helpers/workflow-test-context.js";
import { companyBrainContent } from "../fixtures/phase-04.js";

test("Owner UAT production read models use ACTIVE Brain, frozen Sales package, real persistence, and honest disconnected sources", async () => {
  const database = await createTestDatabase();
  try {
    const base = await createBaseWorkflow(database);
    const brain = new CompanyBrainRuntimeService(database, { now: () => TEST_NOW });
    const draft = await brain.createDraft(base.companyBrainId, companyBrainContent("Synthetic AI Studio"));
    await brain.activate(base.companyBrainId, draft.versionNumber);

    const sales = await new OwnerSalesReadService(database).status();
    assert.equal(sales.integration, "OWNER_UAT");
    assert.equal(sales.companyDisplayName, "Example Company Synthetic AI Studio");
    assert.equal(sales.companyBrain, "ACTIVE");
    assert.equal(sales.packageVersion, "0.3.4");
    assert.equal(sales.registry, "LIVE");
    assert.equal(sales.channel, "NOT_CONNECTED");
    assert.equal(sales.whatsappConnected, false);
    assert.equal(sales.localPreview, "DISABLED_IN_OWNER_UAT");
    assert.equal(sales.demo, null);

    const analytics = await new OwnerAnalyticsService(database).snapshot();
    assert.equal(analytics.sources.metaAds, "NOT_CONNECTED");
    assert.equal(analytics.sources.sales, "NO_DATA");
    assert.equal(analytics.revenue.status, "UNAVAILABLE");
    assert.equal(analytics.roas.status, "UNAVAILABLE");
    assert.equal(analytics.roi.status, "UNAVAILABLE");
    assert.equal(analytics.ads.leads.value, null);
    assert.equal(analytics.ads.cpl.value, null);
  } finally {
    await database.close();
  }
});
