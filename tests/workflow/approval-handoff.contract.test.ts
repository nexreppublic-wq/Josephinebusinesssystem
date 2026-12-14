import assert from "node:assert/strict";
import test from "node:test";

import { ApprovalV1Schema } from "../../schemas/approval/v1/approval.schema.js";
import { CampaignStageV1Schema } from "../../schemas/campaign/v1/campaign-stage.schema.js";
import { HandoffV1Schema } from "../../schemas/handoff/v1/handoff.schema.js";
import { IDS, NOW, contractFixtures } from "../fixtures/contracts.js";

test("a pending approval cannot contain a decision", () => {
  const fixture = contractFixtures["approval@1.0.0"];
  const result = ApprovalV1Schema.safeParse({
    ...fixture,
    decidedBy: { type: "HUMAN", id: "reviewer" },
    decidedAt: NOW,
  });
  assert.equal(result.success, false);
});

test("generic handoff contract remains compatible with reserved Sales Consultant", () => {
  const fixture = contractFixtures["handoff@1.0.0"];
  const result = HandoffV1Schema.safeParse({
    ...fixture,
    id: "00000000-0000-4000-8000-000000000014",
    fromAgentId: "ads-specialist",
    toAgentId: "sales-consultant",
    contract: { name: "future-lead", version: "1.0.0" },
    payload: { compatibilityOnly: true },
  });
  assert.equal(result.success, true);
});

test("a Sales campaign stage can exist only as data without installing a runtime", () => {
  const stage = CampaignStageV1Schema.parse({
    ...contractFixtures["campaign-stage@1.0.0"],
    id: IDS.stage,
    stageKey: "sales",
    name: "Sales",
    kind: "SALES",
    status: "NOT_AVAILABLE",
    assignedAgentId: "sales-consultant",
  });
  assert.equal(stage.kind, "SALES");
  assert.equal(stage.status, "NOT_AVAILABLE");
});
