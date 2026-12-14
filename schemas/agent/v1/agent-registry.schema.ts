import { z } from "zod";

import {
  PortableRelativePathSchema,
  SCHEMA_VERSION_V1,
  SchemaVersionV1Schema,
  SemverSchema,
  SlugSchema,
  TimestampSchema,
} from "../../common/v1/common.schema.js";

export const AgentStatusSchema = z.enum(["LIVE", "NOT_INSTALLED", "DISABLED"]);

export const AgentRegistryEntryV1Schema = z
  .object({
    agentId: SlugSchema,
    displayName: z.string().trim().min(1).max(160),
    packageVersion: SemverSchema,
    manifestSchemaVersion: SchemaVersionV1Schema,
    packagePath: PortableRelativePathSchema,
    status: AgentStatusSchema,
    capabilities: z.array(SlugSchema).max(100).default([]),
    installedAt: TimestampSchema.optional(),
  })
  .strict()
  .check((context) => {
    const entry = context.value;
    if (entry.status === "NOT_INSTALLED" && entry.installedAt !== undefined) {
      context.issues.push({
        code: "custom",
        input: entry,
        message: "A NOT_INSTALLED agent cannot have installedAt.",
        path: ["installedAt"],
      });
    }
  });

export const AgentRegistryV1Schema = z
  .object({
    schemaVersion: z.literal(SCHEMA_VERSION_V1),
    agents: z.array(AgentRegistryEntryV1Schema).min(1),
    updatedAt: TimestampSchema,
  })
  .strict()
  .check((context) => {
    const seen = new Set<string>();
    for (const [index, agent] of context.value.agents.entries()) {
      if (seen.has(agent.agentId)) {
        context.issues.push({
          code: "custom",
          input: agent.agentId,
          message: "Agent IDs must be unique.",
          path: ["agents", index, "agentId"],
        });
      }
      seen.add(agent.agentId);
    }
  });

export type AgentStatus = z.infer<typeof AgentStatusSchema>;
export type AgentRegistryEntryV1 = z.infer<typeof AgentRegistryEntryV1Schema>;
export type AgentRegistryV1 = z.infer<typeof AgentRegistryV1Schema>;
