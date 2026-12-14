import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

import { PortableRelativePathSchema } from "../../schemas/common/v1/common.schema.js";
import { assertNoSecrets } from "../agent-runtime/secret-guard.js";
import {
  AgentPackageManifestV1Schema,
  AgentPackageSlotSchema,
  LoadedAgentPackageV1Schema,
  type LoadedAgentPackageV1,
} from "./agent-package.schema.js";
import { validateAgentPackageProvenance } from "./provenance-validator.js";

const supportedExtensions = new Set([".md", ".json", ".ts", ".py", ".yaml", ".yml"]);
const requiredSlots = AgentPackageSlotSchema.options;

export class AgentPackageLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentPackageLoadError";
  }
}

function extension(path: string): string {
  const index = path.lastIndexOf(".");
  return index < 0 ? "" : path.slice(index);
}

export class AgentPackageLoader {
  constructor(
    readonly projectRoot: string,
    readonly sensitiveValues: readonly string[] = [],
  ) {}

  async load(packagePath: string): Promise<LoadedAgentPackageV1> {
    const portablePath = PortableRelativePathSchema.parse(packagePath.replaceAll("\\", "/"));
    if (isAbsolute(portablePath)) throw new AgentPackageLoadError("Agent package path must be portable.");
    const absolutePackagePath = resolve(this.projectRoot, portablePath);
    const escaped = relative(resolve(this.projectRoot), absolutePackagePath);
    if (escaped.startsWith(`..${sep}`) || escaped === "..") {
      throw new AgentPackageLoadError("Agent package path escapes the project root.");
    }

    let manifestText: string;
    try {
      manifestText = await readFile(resolve(absolutePackagePath, "manifest", "manifest.json"), "utf8");
    } catch {
      throw new AgentPackageLoadError(`Missing manifest for ${portablePath}.`);
    }
    assertNoSecrets(manifestText, "Agent Package manifest", this.sensitiveValues);
    const manifest = AgentPackageManifestV1Schema.parse(JSON.parse(manifestText) as unknown);
    let provenance = null;
    if (manifest.implementationStatus === "READY") {
      const record = await validateAgentPackageProvenance(absolutePackagePath, manifest);
      provenance = {
        sourceMaster: record.sourceMaster,
        eligibleSourceFiles: record.eligibleSourceFileCount,
        excludedSourceFiles: record.excludedFileCount,
        aggregateSha256: record.eligibleSourceAggregateSha256,
      };
    }

    const slots = {} as Record<
      (typeof requiredSlots)[number],
      Array<{ path: string; content: string; sha256: string }>
    >;
    const readinessIssues: string[] = [];
    for (const slot of requiredSlots) {
      const slotPath = resolve(absolutePackagePath, slot);
      let entries;
      try {
        entries = await readdir(slotPath, { withFileTypes: true, recursive: true });
      } catch {
        readinessIssues.push(`Missing package slot: ${slot}`);
        slots[slot] = [];
        continue;
      }
      const files: Array<{ path: string; content: string; sha256: string }> = [];
      for (const entry of entries) {
        if (!entry.isFile()) continue;
        const parentPath = "parentPath" in entry ? entry.parentPath : slotPath;
        const absoluteFile = resolve(parentPath, entry.name);
        const relativeFile = relative(absolutePackagePath, absoluteFile).replaceAll("\\", "/");
        if (!supportedExtensions.has(extension(relativeFile))) continue;
        const bytes = await readFile(absoluteFile);
        const content = bytes.toString("utf8");
        assertNoSecrets(content, `Agent Package file ${relativeFile}`, this.sensitiveValues);
        files.push({
          path: PortableRelativePathSchema.parse(relativeFile),
          content,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        });
      }
      files.sort((left, right) => left.path.localeCompare(right.path));
      slots[slot] = files;
      if (files.length === 0) readinessIssues.push(`Empty package slot: ${slot}`);
    }
    if (manifest.implementationStatus !== "READY") {
      readinessIssues.push(`Manifest implementation status is ${manifest.implementationStatus}.`);
    }
    if (manifest.implementationStatus === "READY" && (!manifest.source || !manifest.migration)) {
      readinessIssues.push("Runtime-ready package is missing source provenance.");
    }

    return LoadedAgentPackageV1Schema.parse({
      manifest,
      packagePath: portablePath,
      slots,
      readyForRuntime: readinessIssues.length === 0 && manifest.status === "LIVE",
      readinessIssues,
      provenance,
    });
  }
}
