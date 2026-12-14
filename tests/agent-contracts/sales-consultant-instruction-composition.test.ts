import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { resolve } from "node:path";

import { AgentInstructionComposer } from "../../core/agent-packages/instruction-composer.js";
import { AgentPackageLoader } from "../../core/agent-packages/agent-package-loader.js";
import type { LoadedAgentPackageV1 } from "../../core/agent-packages/agent-package.schema.js";

const root = resolve(import.meta.dirname, "../..");
const compositionPath = "system-instructions/instruction-composition.v1.json";
const expectedFiles = [
  ["system-instructions/master-release-candidate-v0.3.1.md", "107101af2a8d20a44759d6261c848b672b7786be9c423da8c67caa1962e4abfb"],
  ["role-boundaries/student-boundary.md", "caca4abf6689ecfa7e267f0721738cbd2547af09f2b23dbdb0f7515d5bd2418f"],
  ["sop/student-runtime-sop.md", "bd2d8a86f007dd55f5514792016c18f33f57ff6d3e098881f0a2a9f9e9295d44"],
  ["rules/channel-truth.md", "4df383aa7e1fa8437cb265f76c7327b406ad1c46b03903eade9b61bab13e6ee8"],
  ["approval-rules/human-approval-boundary.md", "d60d0048e2872582492ccca6539554e3bb9890ba452259d3b435344f66290c5a"],
] as const;

function clonePackage(value: LoadedAgentPackageV1): LoadedAgentPackageV1 {
  return structuredClone(value);
}

function allFiles(value: LoadedAgentPackageV1) {
  return Object.values(value.slots).flat();
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

test("Sales v0.3.1 instruction composition is canonical, checksum-verified, and deterministic", async () => {
  const loaded = await new AgentPackageLoader(root).load("agents/sales-consultant");
  const composer = new AgentInstructionComposer();
  const first = composer.compose(loaded);
  const second = composer.compose(loaded);

  assert.equal(first.packageVersion, "0.3.1");
  assert.equal(first.sourceMaster, "AI Sales Consultant Master");
  assert.deepEqual(first.includedFiles.map(({ order, path, sha256 }) => [order, path, sha256]),
    expectedFiles.map(([path, digest], index) => [index + 1, path, digest]));

  for (const [path, digest] of expectedFiles) {
    const source = allFiles(loaded).find((file) => file.path === path);
    assert.ok(source, `Missing composed Sales instruction source: ${path}`);
    assert.equal(source.sha256, digest);
    assert.equal(sha256(source.content), digest);
  }

  assert.equal(first.content, second.content);
  assert.equal(sha256(first.content), sha256(second.content));
  assert.equal((first.content.match(/<!-- SOURCE_BOUNDARY /g) ?? []).length, expectedFiles.length);
});

test("Sales instruction composition fails closed for changed, missing, or wrongly digested sources", async () => {
  const loaded = await new AgentPackageLoader(root).load("agents/sales-consultant");
  const composer = new AgentInstructionComposer();

  const changed = clonePackage(loaded);
  const changedSource = allFiles(changed).find((file) => file.path === expectedFiles[0][0]);
  assert.ok(changedSource);
  changedSource.content += "\nchanged";
  changedSource.sha256 = sha256(changedSource.content);
  assert.throws(() => composer.compose(changed), /checksum mismatch/i);

  const missing = clonePackage(loaded);
  missing.slots["system-instructions"] = missing.slots["system-instructions"]
    .filter((file) => file.path !== expectedFiles[0][0]);
  assert.throws(() => composer.compose(missing), /source is missing/i);

  const wrongDigest = clonePackage(loaded);
  const config = allFiles(wrongDigest).find((file) => file.path === compositionPath);
  assert.ok(config);
  const metadata = JSON.parse(config.content) as { includedFiles: Array<{ sha256: string }> };
  metadata.includedFiles[0]!.sha256 = "0".repeat(64);
  config.content = JSON.stringify(metadata);
  config.sha256 = sha256(config.content);
  assert.throws(() => composer.compose(wrongDigest), /checksum mismatch/i);
});
