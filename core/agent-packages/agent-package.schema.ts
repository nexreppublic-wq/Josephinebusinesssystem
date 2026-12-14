import { z } from "zod";

import { PortableRelativePathSchema, SemverSchema, SlugSchema } from "../../schemas/common/v1/common.schema.js";

export const AgentPackageManifestV1Schema = z
  .object({
    schemaVersion: z.literal("1.0.0"),
    packageVersion: SemverSchema,
    agentId: SlugSchema,
    displayName: z.string().trim().min(1).max(200),
    status: z.enum(["LIVE", "NOT_INSTALLED", "DISABLED"]),
    implementationStatus: z.enum(["READY", "SCAFFOLD_ONLY", "AWAITING_MASTER_TEMPLATE_IMPORT"]),
    architectureVersion: z.literal("V1.0"),
    source: z
      .object({
        masterName: z.string().trim().min(1),
        masterVersion: z.string().trim().min(1),
        status: z.string().trim().min(1),
      })
      .strict()
      .optional(),
    migration: z
      .object({
        date: z.iso.date(),
        manifestVersion: SemverSchema,
        eligibleSourceFiles: z.number().int().nonnegative(),
        excludedSourceFiles: z.number().int().nonnegative(),
        provenancePath: PortableRelativePathSchema,
        instructionCompositionPath: PortableRelativePathSchema,
      })
      .strict()
      .optional(),
    supportedTaskTypes: z.array(SlugSchema).default([]),
    capabilities: z.array(SlugSchema).default([]),
    forbiddenCapabilities: z.array(SlugSchema).default([]),
    inputContractRegistry: PortableRelativePathSchema.optional(),
    outputContractRegistry: PortableRelativePathSchema.optional(),
    approvalRequirements: z.array(z.string().trim().min(1)).default([]),
    handoffRoutes: z
      .array(
        z
          .object({
            toAgentId: SlugSchema,
            contract: SlugSchema,
            status: z.enum(["AVAILABLE", "COMPATIBILITY_ONLY"]),
          })
          .strict(),
      )
      .default([]),
    toolReferences: z.array(PortableRelativePathSchema).default([]),
    skillReferences: z.array(PortableRelativePathSchema).default([]),
  })
  .strict();

export const AgentPackageFileV1Schema = z
  .object({
    path: PortableRelativePathSchema,
    content: z.string().max(1_000_000),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

export const AgentPackageSlotSchema = z.enum([
  "system-instructions",
  "role-boundaries",
  "sop",
  "rules",
  "input-schema",
  "output-schema",
  "handoff-contract",
  "approval-rules",
  "tools",
  "skills",
]);

export const LoadedAgentPackageV1Schema = z
  .object({
    manifest: AgentPackageManifestV1Schema,
    packagePath: PortableRelativePathSchema,
    slots: z.record(AgentPackageSlotSchema, z.array(AgentPackageFileV1Schema)),
    readyForRuntime: z.boolean(),
    readinessIssues: z.array(z.string().min(1)),
    provenance: z
      .object({
        sourceMaster: z.string().trim().min(1),
        eligibleSourceFiles: z.number().int().nonnegative(),
        excludedSourceFiles: z.number().int().nonnegative(),
        aggregateSha256: z.string().regex(/^[0-9a-f]{64}$/),
      })
      .strict()
      .nullable(),
  })
  .strict();

export type LoadedAgentPackageV1 = z.infer<typeof LoadedAgentPackageV1Schema>;
export type AgentPackageManifestV1 = z.infer<typeof AgentPackageManifestV1Schema>;
