import { z } from "zod";

import { PortableRelativePathSchema, UuidSchema } from "../../common/v1/common.schema.js";
import { BrandRenderProfileV1Schema } from "./brand-render-profile.schema.js";

const ChecksumSchema = z.string().regex(/^[a-f0-9]{64}$/);

export const EditingRawAssetBindingV1Schema = z.object({
  assetId: UuidSchema,
  assetVersionId: UuidSchema,
  version: z.number().int().positive(),
  checksumSha256: ChecksumSchema,
  mediaType: z.literal("video/mp4"),
  storageReference: z.object({
    adapter: z.string().trim().min(1).max(100),
    objectKey: PortableRelativePathSchema,
  }).strict(),
  rightsApprovalId: UuidSchema,
}).strict();

export const EditDecisionV1Schema = z.object({
  order: z.number().int().positive(),
  rawAssetVersionId: UuidSchema,
  sourceInSeconds: z.number().nonnegative(),
  sourceOutSeconds: z.number().positive(),
  timelinePositionSeconds: z.number().nonnegative(),
  audio: z.object({
    preserveSourceAudio: z.boolean(),
    volume: z.number().min(0).max(2),
    fadeInFrames: z.number().int().nonnegative().max(300),
    fadeOutFrames: z.number().int().nonnegative().max(300),
  }).strict(),
  subtitle: z.object({ enabled: z.boolean() }).strict(),
  transition: z.object({
    type: z.enum(["CUT", "FADE"]),
    durationFrames: z.number().int().nonnegative().max(300),
  }).strict(),
}).strict().refine((value) => value.sourceOutSeconds > value.sourceInSeconds, {
  message: "EDL source out must follow source in.",
});

export const EditingPackageV1Schema = z.object({
  contractVersion: z.literal("1.0.0"),
  editingPackageId: UuidSchema,
  editingJobId: UuidSchema,
  campaignId: UuidSchema,
  creativePackage: z.object({
    outputId: UuidSchema,
    contractVersion: z.literal("1.0.0"),
    revisionSequence: z.number().int().positive(),
  }).strict(),
  editingPlanApproval: z.object({
    planId: UuidSchema,
    contractVersion: z.literal("1.0.0"),
    storyPreservationMode: z.literal("STORY_PRESERVE_FULL_CLIPS"),
    approvalId: UuidSchema,
    status: z.literal("APPROVED"),
    approvedBy: z.string().trim().min(1).max(120),
    approvedAt: z.iso.datetime({ offset: true }),
  }).strict(),
  rawAssets: z.array(EditingRawAssetBindingV1Schema).min(1).max(100),
  edl: z.array(EditDecisionV1Schema).min(1).max(500),
  clipOrder: z.array(UuidSchema).min(1).max(500),
  subtitleConfiguration: z.object({
    enabled: z.boolean(),
    language: z.string().trim().min(2).max(40).default("auto"),
    whisperModel: z.enum(["tiny", "base", "small", "medium"]).default("small"),
  }).strict(),
  render: z.object({
    width: z.number().int().min(320).max(4096),
    height: z.number().int().min(320).max(4096),
    fps: z.number().int().min(15).max(60),
    ctaText: z.string().trim().max(500).nullable(),
    ctaDurationSeconds: z.number().nonnegative().max(30),
  }).strict(),
  renderProfile: BrandRenderProfileV1Schema,
  rightsAndConsentEvidence: z.object({
    status: z.literal("VERIFIED"),
    assetApprovalIds: z.array(UuidSchema).min(1),
    notes: z.array(z.string().max(2_000)).max(50),
  }).strict(),
  productionApproval: z.object({
    approvalId: UuidSchema,
    status: z.literal("APPROVED"),
    approvedBy: z.string().trim().min(1).max(120),
    approvedAt: z.iso.datetime({ offset: true }),
  }).strict(),
  workspace: z.object({
    jobDirectory: PortableRelativePathSchema,
  }).strict(),
}).strict().superRefine((value, context) => {
  const assets = new Set(value.rawAssets.map((asset) => asset.assetVersionId));
  const order = value.edl.map((entry) => entry.rawAssetVersionId);
  if (value.edl.some((entry) => !assets.has(entry.rawAssetVersionId))) {
    context.addIssue({ code: "custom", path: ["edl"], message: "Every EDL entry must bind an exact Raw Asset version." });
  }
  if (JSON.stringify(order) !== JSON.stringify(value.clipOrder)) {
    context.addIssue({ code: "custom", path: ["clipOrder"], message: "Clip order must exactly match the ordered EDL." });
  }
  value.edl.forEach((entry, index) => {
    if (entry.order !== index + 1) context.addIssue({ code: "custom", path: ["edl", index, "order"], message: "EDL order must be consecutive." });
  });
  const approvalIds = new Set(value.rightsAndConsentEvidence.assetApprovalIds);
  if (value.rawAssets.some((asset) => !approvalIds.has(asset.rightsApprovalId)) || approvalIds.size !== value.rawAssets.length) {
    context.addIssue({ code: "custom", path: ["rightsAndConsentEvidence", "assetApprovalIds"], message: "Rights evidence must exactly cover every bound Raw Asset version." });
  }
});

export type EditingPackageV1 = z.infer<typeof EditingPackageV1Schema>;
