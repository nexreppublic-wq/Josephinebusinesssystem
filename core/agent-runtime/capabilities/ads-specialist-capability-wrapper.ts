import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import { z } from "zod";

const CapabilityCategorySchema = z.enum([
  "READ", "ANALYZE", "RECOMMEND", "PREPARE", "WRITE", "LAUNCH", "MONITOR", "OPTIMIZE",
]);

export const AdsCapabilitySchema = z.object({
  name: z.string().trim().min(1),
  category: CapabilityCategorySchema,
  canonicalStatus: z.string().trim().min(1),
  studentDeploymentStatus: z.string().trim().min(1),
  implementationEvidence: z.string().trim().min(1),
  dashboardRuntimeStatus: z.string().trim().min(1),
  requiredTool: z.string().trim().min(1),
  permissionLevel: z.enum(["READ", "PREPARE", "EXECUTE"]),
  approvalRequirement: z.string().trim().min(1),
  executable: z.boolean(),
}).strict();

export const AdsCapabilityManifestV1Schema = z.object({
  schemaVersion: z.literal("1.0.0"),
  packageVersion: z.literal("1.0.0"),
  agentId: z.literal("ads-specialist"),
  capabilities: z.array(AdsCapabilitySchema).min(1),
}).strict().superRefine((value, context) => {
  const names = value.capabilities.map((capability) => capability.name);
  if (new Set(names).size !== names.length) {
    context.addIssue({ code: "custom", path: ["capabilities"], message: "Capability names must be unique." });
  }
  for (const capability of value.capabilities) {
    if (["WRITE", "LAUNCH"].includes(capability.category) && capability.executable) {
      context.addIssue({
        code: "custom",
        path: ["capabilities", names.indexOf(capability.name), "executable"],
        message: "Ads Package 1.0.0 cannot expose executable WRITE or LAUNCH capability.",
      });
    }
  }
});

const PublicToolSchema = z.object({
  tool: z.string().trim().min(1),
  mode: z.string().trim().min(1),
  executable: z.boolean(),
  reason: z.string().trim().min(1).optional(),
}).strict();

export const AdsPublicToolAllowlistV1Schema = z.object({
  schemaVersion: z.literal("1.0.0"),
  packageVersion: z.literal("1.0.0"),
  allowed: z.array(PublicToolSchema).min(1),
  excluded: z.array(z.string().trim().min(1)).min(1),
}).strict().superRefine((value, context) => {
  const prohibited = /write|create|launch|sandbox|diagnostic|development/i;
  value.allowed.forEach((tool, index) => {
    if (tool.executable && prohibited.test(`${tool.tool} ${tool.mode}`)) {
      context.addIssue({
        code: "custom",
        path: ["allowed", index],
        message: "Public allowlist cannot expose executable diagnostic, development, Sandbox, WRITE, or LAUNCH tools.",
      });
    }
  });
});

const capabilityPath = fileURLToPath(new URL("../../../agents/ads-specialist/tools/capability-manifest.v1.json", import.meta.url));
const allowlistPath = fileURLToPath(new URL("../../../agents/ads-specialist/tools/public-tool-allowlist.v1.json", import.meta.url));

export async function loadAdsCapabilityWrapper() {
  const [capabilities, allowlist] = await Promise.all([
    readFile(capabilityPath, "utf8"),
    readFile(allowlistPath, "utf8"),
  ]);
  return Object.freeze({
    manifest: AdsCapabilityManifestV1Schema.parse(JSON.parse(capabilities) as unknown),
    publicToolAllowlist: AdsPublicToolAllowlistV1Schema.parse(JSON.parse(allowlist) as unknown),
  });
}

export async function assertAdsDashboardCapabilityAllowed(capabilityName: string): Promise<void> {
  const wrapper = await loadAdsCapabilityWrapper();
  const capability = wrapper.manifest.capabilities.find((item) => item.name === capabilityName);
  if (!capability?.executable) {
    throw new Error(`Ads Dashboard capability is not executable: ${capabilityName}`);
  }
}
