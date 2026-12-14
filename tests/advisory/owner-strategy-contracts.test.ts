import assert from "node:assert/strict";
import test from "node:test";

import {
  OwnerStrategyContextV1Schema,
  OwnerStrategyContributionRecordV1Schema,
  OwnerStrategySessionV1Schema,
  StrategyContributionV1Schema,
} from "../../schemas/index.js";
import { contractFixtures, IDS, NOW } from "../fixtures/contracts.js";

test("Owner Strategy Session remains campaign-independent and read-only", () => {
  const session = structuredClone(contractFixtures["owner-strategy-session@1.0.0"]);
  assert.equal(OwnerStrategySessionV1Schema.safeParse(session).success, true);
  assert.equal("campaignId" in session, false);
  assert.equal("taskId" in session, false);
  assert.equal("approvalId" in session, false);
});

test("successful and converted sessions require persisted final references", () => {
  const session = structuredClone(contractFixtures["owner-strategy-session@1.0.0"]);
  assert.equal(
    OwnerStrategySessionV1Schema.safeParse({ ...session, status: "SUCCEEDED" }).success,
    false,
  );
  assert.equal(
    OwnerStrategySessionV1Schema.safeParse({
      ...session,
      status: "CONVERTED",
      finalContributionId: IDS.strategyMarketingContribution,
      finalResponseMessageId: IDS.responseMessage,
      completedAt: NOW,
      conversionId: null,
    }).success,
    false,
  );
});

test("contribution record attribution is employee-specific", () => {
  const contribution = structuredClone(
    contractFixtures["owner-strategy-contribution-record@1.0.0"],
  );
  assert.equal(
    OwnerStrategyContributionRecordV1Schema.safeParse({
      ...contribution,
      agentId: "marketing-manager",
    }).success,
    false,
  );
});

test("advisory context cannot claim Meta evidence without a REAL saved snapshot", () => {
  const context = {
    ...structuredClone(contractFixtures["owner-strategy-context@1.0.0"]),
    metaEvidence: {
      used: true,
      snapshotId: IDS.output,
      dateRange: { since: "2026-09-01", until: "2026-09-30" },
      freshness: "FRESH",
      evidenceKind: "REAL",
    },
  };
  assert.equal(OwnerStrategyContextV1Schema.safeParse(context).success, false);
});

test("Ads evidence contract forbids Meta write claims", () => {
  const contribution = structuredClone(contractFixtures["strategy-contribution@1.0.0"]);
  assert.equal(
    StrategyContributionV1Schema.safeParse({
      ...contribution,
      writeCapabilityUsed: true,
    }).success,
    false,
  );
  assert.equal(
    StrategyContributionV1Schema.safeParse({
      ...contribution,
      metaActionsExecuted: true,
    }).success,
    false,
  );
});
