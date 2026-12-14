import { z } from "zod";

function documentWith(requiredMarkers: readonly string[]) {
  return z
    .object({ contractVersion: z.literal("1.0.0"), document: z.string().trim().min(1).max(200_000) })
    .strict()
    .superRefine((value, context) => {
      for (const marker of requiredMarkers) {
        if (!value.document.includes(marker)) {
          context.addIssue({ code: "custom", path: ["document"], message: `Missing required section: ${marker}` });
        }
      }
    });
}

export const MarketingStrategyActionPlanPayloadV1Schema = documentWith([
  "Marketing Goal", "Current Situation", "Key Problem / Opportunity", "Strategy",
  "Priority Actions", "Content Direction", "Campaign Direction", "KPI",
  "Human Approval Required", "Next Action",
]);

export const KpiPlanPayloadV1Schema = documentWith([
  "Marketing Goal", "KPI Name", "Business Meaning", "Primary Data Source", "Limitations",
]);

export const ContentDirectionPayloadV1Schema = documentWith([
  "Strategic Purpose", "Direction", "Plan", "Handoff", "not authorization to publish",
]);

export const AiEmployeeTaskBriefPayloadV1Schema = documentWith([
  "Control", "Objective", "Confirmed Inputs", "Deliverables", "Boundaries", "Review and Approval",
]);

export const MarketingContentPackPayloadV1Schema = documentWith([
  "Campaign Brief", "Copywriting Pack", "Poster Creative Brief", "AI Image Prompt",
  "Short Video Concept", "Short Video Script", "Scene Breakdown", "AI Video Prompt",
  "Self-Check", "Approval Status", "Publishing: Not authorized",
]);

export const WeeklyMarketingManagerReportPayloadV1Schema = z
  .object({
    contractVersion: z.literal("1.0.0"),
    marketingGoalProgress: z.string().trim().min(1),
    kpiReview: z.array(z.string().trim().min(1)),
    campaignAndChannelPerformance: z.array(z.string().trim().min(1)),
    working: z.array(z.string().trim().min(1)),
    needsAttention: z.array(z.string().trim().min(1)),
    uncertainties: z.array(z.string().trim().min(1)),
    nextThreePriorityActions: z.array(z.string().trim().min(1)).max(3),
    campaignContentApprovalAndHandoffStatus: z.array(z.string().trim().min(1)),
    humanApprovalRequired: z.array(z.string().trim().min(1)),
  })
  .strict();
