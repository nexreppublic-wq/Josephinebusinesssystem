import { z } from "zod";

import { UuidSchema } from "../../common/v1/common.schema.js";
import {
  EditDecisionV1Schema,
  EditingRawAssetBindingV1Schema,
} from "./editing-package.schema.js";
import { BrandRenderProfileV1Schema } from "./brand-render-profile.schema.js";

export const EditingPlanSourceAssetV1Schema = EditingRawAssetBindingV1Schema.extend({
  sourceOrder: z.number().int().positive(),
  duration: z.object({
    seconds: z.number().positive().max(86_400),
    evidence: z.object({
      source: z.enum(["FFPROBE", "APPROVED_ASSET_METADATA"]),
      reference: z.string().trim().min(1).max(500),
    }).strict(),
  }).strict(),
}).strict();

export const EditingPlanTransitionPolicyV1Schema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("CUT"), durationFrames: z.literal(0) }).strict(),
  z.object({ type: z.literal("FADE"), durationFrames: z.number().int().positive().max(300) }).strict(),
]);

const PendingPlanApprovalSchema = z.object({
  requiresHumanApproval: z.literal(true),
  approvalId: UuidSchema,
  status: z.literal("PENDING"),
  decidedBy: z.null(),
  decidedAt: z.null(),
  decisionNote: z.null(),
}).strict();

const ApprovedPlanApprovalSchema = z.object({
  requiresHumanApproval: z.literal(true),
  approvalId: UuidSchema,
  status: z.literal("APPROVED"),
  decidedBy: z.string().trim().min(1).max(120),
  decidedAt: z.iso.datetime({ offset: true }),
  decisionNote: z.string().trim().max(2_000).nullable(),
}).strict();

const RevisionRequestedPlanApprovalSchema = z.object({
  requiresHumanApproval: z.literal(true),
  approvalId: UuidSchema,
  status: z.literal("REQUEST_REVISION"),
  decidedBy: z.string().trim().min(1).max(120),
  decidedAt: z.iso.datetime({ offset: true }),
  decisionNote: z.string().trim().min(1).max(2_000),
}).strict();

export const EditingPlanHumanApprovalV1Schema = z.discriminatedUnion("status", [
  PendingPlanApprovalSchema,
  ApprovedPlanApprovalSchema,
  RevisionRequestedPlanApprovalSchema,
]);

export const EditingPlanV1Schema = z.object({
  contractVersion: z.literal("1.0.0"),
  planId: UuidSchema,
  campaignId: UuidSchema,
  creativePackage: z.object({
    outputId: UuidSchema,
    contractVersion: z.literal("1.0.0"),
    revisionSequence: z.number().int().positive(),
  }).strict(),
  storyPreservationMode: z.literal("STORY_PRESERVE_FULL_CLIPS"),
  sourceAssets: z.array(EditingPlanSourceAssetV1Schema).min(1).max(100),
  edl: z.array(EditDecisionV1Schema).min(1).max(100),
  clipOrder: z.array(UuidSchema).min(1).max(100),
  transitionPolicy: EditingPlanTransitionPolicyV1Schema,
  subtitleConfiguration: z.object({
    enabled: z.boolean(),
    language: z.string().trim().min(2).max(40),
    whisperModel: z.enum(["tiny", "base", "small", "medium"]),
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
  rationale: z.array(z.string().trim().min(1).max(1_000)).min(1).max(20),
  provenance: z.object({
    planner: z.literal("STORY_PRESERVING_V1"),
    sourceOrder: z.literal("APPROVED_RAW_ASSET_ORDER"),
    durationPolicy: z.literal("PROVEN_FULL_CLIP_DURATION"),
    cutPointPolicy: z.literal("FULL_CLIP_BOUNDARIES_ONLY"),
    brandingSource: z.literal("COMPANY_BRAIN_RENDER_PROFILE"),
    ctaSource: z.enum(["CREATIVE_PACKAGE", "NONE"]),
  }).strict(),
  humanApproval: EditingPlanHumanApprovalV1Schema,
}).strict().superRefine((value, context) => {
  const sourceIds = value.sourceAssets.map((asset) => asset.assetVersionId);
  const uniqueSourceIds = new Set(sourceIds);
  if (uniqueSourceIds.size !== sourceIds.length) {
    context.addIssue({ code: "custom", path: ["sourceAssets"], message: "Approved source asset versions must be unique." });
  }
  value.sourceAssets.forEach((asset, index) => {
    if (asset.sourceOrder !== index + 1) {
      context.addIssue({ code: "custom", path: ["sourceAssets", index, "sourceOrder"], message: "Source order must be consecutive and preserve approved input order." });
    }
  });
  if (JSON.stringify(sourceIds) !== JSON.stringify(value.clipOrder)) {
    context.addIssue({ code: "custom", path: ["clipOrder"], message: "Clip order must preserve every approved source asset exactly once." });
  }
  if (value.edl.length !== value.sourceAssets.length) {
    context.addIssue({ code: "custom", path: ["edl"], message: "Story preservation cannot drop approved clips." });
  }

  let expectedTimelineSeconds = 0;
  value.sourceAssets.forEach((asset, index) => {
    const decision = value.edl[index];
    if (!decision) return;
    if (decision.order !== index + 1 || decision.rawAssetVersionId !== asset.assetVersionId) {
      context.addIssue({ code: "custom", path: ["edl", index], message: "EDL must preserve the approved source order." });
    }
    if (decision.sourceInSeconds !== 0 || decision.sourceOutSeconds !== asset.duration.seconds) {
      context.addIssue({ code: "custom", path: ["edl", index], message: "Story-preserving V1 must use the proven full clip duration without invented cut points." });
    }
    if (Math.abs(decision.timelinePositionSeconds - expectedTimelineSeconds) > 1e-9) {
      context.addIssue({ code: "custom", path: ["edl", index, "timelinePositionSeconds"], message: "Timeline position does not match the declared transition overlap." });
    }
    if (index === 0) {
      if (decision.transition.type !== "CUT" || decision.transition.durationFrames !== 0) {
        context.addIssue({ code: "custom", path: ["edl", index, "transition"], message: "The first clip must start with a zero-duration CUT." });
      }
    } else if (decision.transition.type !== value.transitionPolicy.type || decision.transition.durationFrames !== value.transitionPolicy.durationFrames) {
      context.addIssue({ code: "custom", path: ["edl", index, "transition"], message: "EDL transition must match the plan transition policy." });
    }
    const overlapSeconds = index + 1 < value.sourceAssets.length && value.transitionPolicy.type === "FADE"
      ? value.transitionPolicy.durationFrames / value.render.fps
      : 0;
    expectedTimelineSeconds += asset.duration.seconds - overlapSeconds;
  });

  const rightsIds = new Set(value.rightsAndConsentEvidence.assetApprovalIds);
  if (value.sourceAssets.some((asset) => !rightsIds.has(asset.rightsApprovalId)) || rightsIds.size !== value.sourceAssets.length) {
    context.addIssue({ code: "custom", path: ["rightsAndConsentEvidence", "assetApprovalIds"], message: "Rights evidence must exactly cover every approved source asset." });
  }
});

export type EditingPlanV1 = z.infer<typeof EditingPlanV1Schema>;
export type EditingPlanSourceAssetV1 = z.infer<typeof EditingPlanSourceAssetV1Schema>;
export type EditingPlanTransitionPolicyV1 = z.infer<typeof EditingPlanTransitionPolicyV1Schema>;
