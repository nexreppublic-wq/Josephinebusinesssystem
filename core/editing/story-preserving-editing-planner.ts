import type { EditingPackageV1 } from "../../schemas/editing/v1/editing-package.schema.js";
import { EditingPackageV1Schema } from "../../schemas/editing/v1/editing-package.schema.js";
import {
  EditingPlanSourceAssetV1Schema,
  EditingPlanV1Schema,
  type EditingPlanSourceAssetV1,
  type EditingPlanTransitionPolicyV1,
  type EditingPlanV1,
} from "../../schemas/editing/v1/editing-plan.schema.js";
import type { BrandRenderProfileV1 } from "../../schemas/editing/v1/brand-render-profile.schema.js";

export interface StoryPreservingEditingPlanInput {
  planId: string;
  approvalId: string;
  campaignId: string;
  creativePackage: EditingPlanV1["creativePackage"];
  sourceAssets: unknown[];
  transitionPolicy: EditingPlanTransitionPolicyV1;
  subtitleConfiguration: EditingPlanV1["subtitleConfiguration"];
  render: EditingPlanV1["render"];
  renderProfile: BrandRenderProfileV1;
  rightsAndConsentEvidence: EditingPlanV1["rightsAndConsentEvidence"];
}

export type EditingPlanDecision =
  | { action: "APPROVE"; decidedBy: string; decidedAt: string; note?: string | null }
  | { action: "REQUEST_REVISION"; decidedBy: string; decidedAt: string; note: string };

export function createStoryPreservingEditingPlan(input: StoryPreservingEditingPlanInput): EditingPlanV1 {
  const sourceAssets = EditingPlanSourceAssetV1Schema.array().min(1).max(100).parse(input.sourceAssets);
  const overlapSeconds = input.transitionPolicy.type === "FADE"
    ? input.transitionPolicy.durationFrames / input.render.fps
    : 0;
  let timelinePositionSeconds = 0;
  const edl = sourceAssets.map((asset, index) => {
    const decision = {
      order: index + 1,
      rawAssetVersionId: asset.assetVersionId,
      sourceInSeconds: 0,
      sourceOutSeconds: asset.duration.seconds,
      timelinePositionSeconds,
      audio: {
        preserveSourceAudio: true,
        volume: 1,
        fadeInFrames: index === 0 ? 0 : input.transitionPolicy.durationFrames,
        fadeOutFrames: index === sourceAssets.length - 1 ? 0 : input.transitionPolicy.durationFrames,
      },
      subtitle: { enabled: input.subtitleConfiguration.enabled },
      transition: index === 0
        ? { type: "CUT" as const, durationFrames: 0 }
        : input.transitionPolicy,
    };
    timelinePositionSeconds += asset.duration.seconds - (index < sourceAssets.length - 1 ? overlapSeconds : 0);
    return decision;
  });

  return EditingPlanV1Schema.parse({
    contractVersion: "1.0.0",
    planId: input.planId,
    campaignId: input.campaignId,
    creativePackage: input.creativePackage,
    storyPreservationMode: "STORY_PRESERVE_FULL_CLIPS",
    sourceAssets,
    edl,
    clipOrder: sourceAssets.map((asset) => asset.assetVersionId),
    transitionPolicy: input.transitionPolicy,
    subtitleConfiguration: input.subtitleConfiguration,
    render: input.render,
    renderProfile: input.renderProfile,
    rightsAndConsentEvidence: input.rightsAndConsentEvidence,
    rationale: [
      "Preserve every approved source clip in the approved order.",
      "Use each clip's proven full duration; no cut points were invented.",
      input.transitionPolicy.type === "FADE"
        ? "Apply only the declared fade overlap between adjacent clips."
        : "Join adjacent clips with cuts and no transition overlap.",
    ],
    provenance: {
      planner: "STORY_PRESERVING_V1",
      sourceOrder: "APPROVED_RAW_ASSET_ORDER",
      durationPolicy: "PROVEN_FULL_CLIP_DURATION",
      cutPointPolicy: "FULL_CLIP_BOUNDARIES_ONLY",
      brandingSource: "COMPANY_BRAIN_RENDER_PROFILE",
      ctaSource: input.render.ctaText === null ? "NONE" : "CREATIVE_PACKAGE",
    },
    humanApproval: {
      requiresHumanApproval: true,
      approvalId: input.approvalId,
      status: "PENDING",
      decidedBy: null,
      decidedAt: null,
      decisionNote: null,
    },
  });
}

export function decideEditingPlan(planInput: unknown, decision: EditingPlanDecision): EditingPlanV1 {
  const plan = EditingPlanV1Schema.parse(planInput);
  if (plan.humanApproval.status !== "PENDING") throw new Error("Editing Plan approval is no longer pending.");
  if (decision.action === "REQUEST_REVISION" && !decision.note.trim()) {
    throw new Error("Human revision instructions are required.");
  }
  return EditingPlanV1Schema.parse({
    ...plan,
    humanApproval: {
      requiresHumanApproval: true,
      approvalId: plan.humanApproval.approvalId,
      status: decision.action === "APPROVE" ? "APPROVED" : "REQUEST_REVISION",
      decidedBy: decision.decidedBy,
      decidedAt: decision.decidedAt,
      decisionNote: decision.note?.trim() || null,
    },
  });
}

export function buildEditingPackageFromApprovedPlan(
  planInput: unknown,
  input: {
    editingPackageId: string;
    editingJobId: string;
    productionApproval: EditingPackageV1["productionApproval"];
    workspace: EditingPackageV1["workspace"];
  },
): EditingPackageV1 {
  const plan = EditingPlanV1Schema.parse(planInput);
  if (plan.humanApproval.status !== "APPROVED") {
    throw new Error("Human approval of the Editing Plan is required before production render.");
  }
  const rawAssets = plan.sourceAssets.map(({ sourceOrder: _sourceOrder, duration: _duration, ...binding }) => binding);
  return EditingPackageV1Schema.parse({
    contractVersion: "1.0.0",
    editingPackageId: input.editingPackageId,
    editingJobId: input.editingJobId,
    campaignId: plan.campaignId,
    creativePackage: plan.creativePackage,
    editingPlanApproval: {
      planId: plan.planId,
      contractVersion: plan.contractVersion,
      storyPreservationMode: plan.storyPreservationMode,
      approvalId: plan.humanApproval.approvalId,
      status: plan.humanApproval.status,
      approvedBy: plan.humanApproval.decidedBy,
      approvedAt: plan.humanApproval.decidedAt,
    },
    rawAssets,
    edl: plan.edl,
    clipOrder: plan.clipOrder,
    subtitleConfiguration: plan.subtitleConfiguration,
    render: plan.render,
    renderProfile: plan.renderProfile,
    rightsAndConsentEvidence: plan.rightsAndConsentEvidence,
    productionApproval: input.productionApproval,
    workspace: input.workspace,
  });
}

export function plannedDurationSeconds(planInput: unknown): number {
  const plan = EditingPlanV1Schema.parse(planInput);
  return Math.max(...plan.edl.map((entry) => entry.timelinePositionSeconds + entry.sourceOutSeconds - entry.sourceInSeconds));
}

export type { EditingPlanSourceAssetV1 };
