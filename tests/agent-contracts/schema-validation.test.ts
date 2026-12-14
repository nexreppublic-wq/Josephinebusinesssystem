import assert from "node:assert/strict";
import test from "node:test";

import { AgentRegistryV1Schema } from "../../schemas/agent/v1/agent-registry.schema.js";
import { AssetReferenceV1Schema } from "../../schemas/asset/v1/asset-reference.schema.js";
import { contractSchemas, type ContractName } from "../../schemas/registry.js";
import { ContractValidationError, validateContract } from "../../schemas/validate.js";
import { contractFixtures } from "../fixtures/contracts.js";

for (const contractName of Object.keys(contractSchemas) as ContractName[]) {
  test(`${contractName} accepts its V1 contract fixture`, () => {
    assert.doesNotThrow(() => validateContract(contractName, contractFixtures[contractName]));
  });
}

test("a V1 contract rejects an incompatible schema version", () => {
  const fixture = contractFixtures["campaign@1.0.0"];
  assert.throws(
    () => validateContract("campaign@1.0.0", { ...fixture, schemaVersion: "2.0.0" }),
    ContractValidationError,
  );
});

test("strict contracts reject undeclared fields", () => {
  const fixture = contractFixtures["task@1.0.0"];
  assert.throws(
    () => validateContract("task@1.0.0", { ...fixture, tenantId: "not-supported" }),
    ContractValidationError,
  );
});

test("agent registry accepts installed Sales Consultant and preserves the general NOT_INSTALLED invariant", () => {
  const fixture = structuredClone(contractFixtures["agent-registry@1.0.0"]);
  const salesAgent = fixture.agents.find((agent) => agent.agentId === "sales-consultant");
  assert.ok(salesAgent);
  assert.equal(AgentRegistryV1Schema.safeParse(fixture).success, true);
  salesAgent.status = "NOT_INSTALLED";
  assert.equal(AgentRegistryV1Schema.safeParse(fixture).success, false);
});

test("portable references reject machine-specific and traversal paths", () => {
  const fixture = contractFixtures["asset-reference@1.0.0"];
  const machinePath = ["C:", "Users", "owner", "asset.png"].join("\\");
  assert.equal(
    AssetReferenceV1Schema.safeParse({ ...fixture, objectKey: machinePath })
      .success,
    false,
  );
  assert.equal(
    AssetReferenceV1Schema.safeParse({ ...fixture, objectKey: "campaigns/../secrets.txt" })
      .success,
    false,
  );
});
