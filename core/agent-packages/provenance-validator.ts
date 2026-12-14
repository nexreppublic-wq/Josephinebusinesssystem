import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";

import type { AgentPackageManifestV1 } from "./agent-package.schema.js";
import { AgentPackageProvenanceV1Schema, type AgentPackageProvenanceV1 } from "./provenance.schema.js";

function contained(root: string, path: string): string {
  const absolute = resolve(root, path);
  const escaped = relative(resolve(root), absolute);
  if (escaped === ".." || escaped.startsWith(`..${sep}`)) {
    throw new Error(`Package provenance path escapes package root: ${path}`);
  }
  return absolute;
}

export async function validateAgentPackageProvenance(
  packageRoot: string,
  manifest: AgentPackageManifestV1,
): Promise<AgentPackageProvenanceV1> {
  const provenancePath = manifest.migration?.provenancePath;
  if (!provenancePath) throw new Error("Agent Package manifest has no provenance path.");
  const record = AgentPackageProvenanceV1Schema.parse(
    JSON.parse(await readFile(contained(packageRoot, provenancePath), "utf8")) as unknown,
  );
  if (record.sourceMaster !== manifest.source?.masterName) {
    throw new Error("Provenance source master does not match manifest.");
  }
  if (record.migrationManifestVersion !== manifest.migration?.manifestVersion) {
    throw new Error("Provenance migration version does not match manifest.");
  }
  const aggregateInput = record.sourceFiles
    .map((source) => `${source.sourcePath}\t${source.sha256}`)
    .join("\n");
  const aggregate = createHash("sha256").update(aggregateInput).digest("hex");
  if (aggregate !== record.eligibleSourceAggregateSha256) {
    throw new Error("Provenance aggregate checksum mismatch.");
  }
  for (const source of record.sourceFiles) {
    const bytes = await readFile(contained(packageRoot, source.targetPath));
    const checksum = createHash("sha256").update(bytes).digest("hex");
    if (checksum !== source.sha256) throw new Error(`Migrated source checksum mismatch: ${source.targetPath}`);
  }
  const migratedSources = new Set(record.sourceFiles.map((source) => source.sourcePath));
  for (const excluded of record.excludedFiles) {
    if (migratedSources.has(excluded.sourcePath)) {
      throw new Error(`Excluded source was migrated: ${excluded.sourcePath}`);
    }
  }
  return record;
}
