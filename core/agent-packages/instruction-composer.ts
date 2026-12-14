import { z } from "zod";

import { PortableRelativePathSchema, SemverSchema } from "../../schemas/common/v1/common.schema.js";
import type { LoadedAgentPackageV1 } from "./agent-package.schema.js";

export const InstructionCompositionV1Schema = z
  .object({
    schemaVersion: z.literal("1.0.0"),
    packageVersion: SemverSchema,
    sourceMaster: z.string().trim().min(1),
    compositionPolicy: z.string().trim().min(1),
    separator: z.literal("SOURCE_BOUNDARY"),
    includedFiles: z
      .array(
        z
          .object({
            order: z.number().int().positive(),
            path: PortableRelativePathSchema,
            sha256: z.string().regex(/^[0-9a-f]{64}$/),
          })
          .strict(),
      )
      .min(1),
  })
  .strict();

export interface ComposedAgentInstructions {
  packageVersion: string;
  sourceMaster: string;
  includedFiles: Array<{ order: number; path: string; sha256: string }>;
  content: string;
}

export class AgentInstructionComposer {
  compose(agentPackage: LoadedAgentPackageV1): ComposedAgentInstructions {
    const compositionPath = agentPackage.manifest.migration?.instructionCompositionPath;
    if (!compositionPath) throw new Error("Agent Package has no instruction composition path.");
    const files = Object.values(agentPackage.slots).flat();
    const configFile = files.find((file) => file.path === compositionPath);
    if (!configFile) throw new Error(`Instruction composition file is missing: ${compositionPath}`);
    const composition = InstructionCompositionV1Schema.parse(JSON.parse(configFile.content) as unknown);
    if (composition.packageVersion !== agentPackage.manifest.packageVersion) {
      throw new Error("Instruction composition package version does not match manifest.");
    }
    const ordered = [...composition.includedFiles].sort((left, right) => left.order - right.order);
    if (ordered.some((entry, index) => entry.order !== index + 1)) {
      throw new Error("Instruction composition order must be contiguous and start at 1.");
    }
    const content = ordered
      .map((entry) => {
        const source = files.find((file) => file.path === entry.path);
        if (!source) throw new Error(`Instruction source is missing: ${entry.path}`);
        if (source.sha256 !== entry.sha256) {
          throw new Error(`Instruction source checksum mismatch: ${entry.path}`);
        }
        return `<!-- SOURCE_BOUNDARY ${entry.order}: ${entry.path} (${entry.sha256}) -->\n${source.content}`;
      })
      .join("\n\n");
    return {
      packageVersion: composition.packageVersion,
      sourceMaster: composition.sourceMaster,
      includedFiles: ordered,
      content,
    };
  }
}
