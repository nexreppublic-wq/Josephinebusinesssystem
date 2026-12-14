import { z } from "zod";

import { PortableRelativePathSchema, SemverSchema } from "../../schemas/common/v1/common.schema.js";

export const AgentPackageProvenanceV1Schema = z
  .object({
    schemaVersion: z.literal("1.0.0"),
    migrationManifestVersion: SemverSchema,
    sourceMaster: z.string().trim().min(1),
    sourceStatus: z.string().trim().min(1),
    sourceMasterVersion: z.string().trim().min(1),
    migrationDate: z.iso.date(),
    eligibleSourceFileCount: z.number().int().nonnegative(),
    excludedFileCount: z.number().int().nonnegative(),
    eligibleSourceAggregateSha256: z.string().regex(/^[0-9a-f]{64}$/),
    sourceFiles: z.array(
      z.object({
        sourcePath: PortableRelativePathSchema,
        targetPath: PortableRelativePathSchema,
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
      }).strict(),
    ),
    excludedFiles: z.array(
      z.object({
        sourcePath: PortableRelativePathSchema,
        reason: z.string().trim().min(1),
      }).strict(),
    ),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.sourceFiles.length !== value.eligibleSourceFileCount) {
      context.addIssue({ code: "custom", path: ["sourceFiles"], message: "Eligible source count mismatch." });
    }
    if (value.excludedFiles.length !== value.excludedFileCount) {
      context.addIssue({ code: "custom", path: ["excludedFiles"], message: "Excluded source count mismatch." });
    }
  });

export type AgentPackageProvenanceV1 = z.infer<typeof AgentPackageProvenanceV1Schema>;
