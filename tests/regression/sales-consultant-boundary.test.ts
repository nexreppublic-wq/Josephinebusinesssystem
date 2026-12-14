import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { AgentRegistryV1Schema } from "../../schemas/agent/v1/agent-registry.schema.js";

async function listRelativeFiles(root: string, current = root): Promise<string[]> {
  const entries = await readdir(current, { withFileTypes: true });
  const files: string[] = [];

  for (const entry of entries) {
    const absolute = `${current}/${entry.name}`;
    if (entry.isDirectory()) {
      files.push(...(await listRelativeFiles(root, absolute)));
    } else {
      files.push(absolute.slice(root.length + 1).replaceAll("\\", "/"));
    }
  }

  return files.sort();
}

test("checked-in Agent Registry installs the approved Sales Consultant v0.3.4 dependency", async () => {
  const registryUrl = new URL("../../config/agent-registry.json", import.meta.url);
  const registry = AgentRegistryV1Schema.parse(
    JSON.parse(await readFile(registryUrl, "utf8")) as unknown,
  );
  const salesAgent = registry.agents.find((agent) => agent.agentId === "sales-consultant");

  assert.ok(salesAgent);
  assert.equal(salesAgent.status, "LIVE");
  assert.equal(salesAgent.packageVersion, "0.3.4");
  assert.ok(salesAgent.installedAt);
  assert.ok(salesAgent.capabilities.includes("human-handoff"));
});

test("Sales Consultant package implements every standard Agent Package slot", async () => {
  const root = fileURLToPath(new URL("../../agents/sales-consultant/", import.meta.url)).replaceAll(
    "\\",
    "/",
  );
  const files = await listRelativeFiles(root);

  assert.ok(files.includes("manifest/manifest.json"));
  for (const slot of ["system-instructions", "role-boundaries", "sop", "rules", "input-schema", "output-schema", "handoff-contract", "approval-rules", "tools", "skills"]) {
    assert.ok(files.some((path) => path.startsWith(`${slot}/`)), slot);
  }
  assert.equal(files.some((path) => path.includes("placeholder") || path.startsWith("future-contracts/")), false);
});
