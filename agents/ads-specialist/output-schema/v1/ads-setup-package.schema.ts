import { z } from "zod";
import { AdsHumanInputFieldSchema } from "../../../../core/missing-input/ads-human-input-authority.js";

const ShortText = z.string().trim().min(1).max(500);
const Text = z.string().trim().min(1).max(5_000);
const RecommendationSchema = z.object({
  recommendation: Text,
  rationale: Text,
  requiresHumanDecision: z.boolean(),
}).strict();

const AdsChecklistEvidenceReferenceV1Schema = z.object({
  sourceOutputId: z.uuid(),
  sourcePath: ShortText,
}).strict();

const checklistHumanReadableFields = {
  item: ShortText,
  note: Text,
};

// Keep the three variants in one Zod contract. z.union() intentionally converts
// to a nested JSON Schema anyOf, so the Provider sees the same state-dependent
// null/required rules that the Domain enforces after generation.
export const AdsChecklistItemV1Schema = z.union([
  z.object({
    ...checklistHumanReadableFields,
    status: z.literal("READY"),
    fieldKey: z.null(),
    reasonCode: z.null(),
    evidenceReference: z.null(),
  }).strict(),
  z.object({
    ...checklistHumanReadableFields,
    status: z.literal("BLOCKED"),
    fieldKey: AdsHumanInputFieldSchema,
    reasonCode: z.literal("MISSING_REQUIRED_INPUT"),
    evidenceReference: z.null(),
  }).strict(),
  z.object({
    ...checklistHumanReadableFields,
    status: z.literal("BLOCKED"),
    fieldKey: AdsHumanInputFieldSchema,
    reasonCode: z.literal("NEW_SEMANTIC_CONFLICT"),
    evidenceReference: AdsChecklistEvidenceReferenceV1Schema,
  }).strict(),
]);

export const AdsSetupPackagePayloadV1Schema = z.object({
  contractVersion: z.literal("1.0.0"),
  sourceChecks: z.object({
    companyBrain: z.literal("checked"),
    approvedCampaignBrief: z.literal("checked"),
    approvedCampaignBriefOutputId: z.uuid(),
    approvedCreativePackage: z.literal("checked"),
    approvedCreativePackageOutputId: z.uuid(),
    agentPackageVersion: z.literal("1.0.0"),
  }).strict(),
  adsSetup: z.object({
    campaignObjective: Text,
    proposedStructure: z.array(ShortText).min(1).max(20),
    destinationRecommendation: RecommendationSchema,
    trackingAndMeasurementPlan: z.array(Text).min(1).max(20),
    namingConvention: ShortText,
  }).strict(),
  audienceAndTargeting: z.object({
    approvedAudienceTranslation: Text,
    segments: z.array(RecommendationSchema).min(1).max(20),
    exclusions: z.array(ShortText).max(20),
    strategicChangesEscalated: z.literal(true),
  }).strict(),
  budget: z.object({
    currency: z.string().trim().regex(/^[A-Z]{3}$/),
    recommendedDailyMinimum: z.number().nonnegative(),
    recommendedDailyMaximum: z.number().nonnegative(),
    durationDays: z.number().int().positive().max(365),
    allocationRationale: Text,
    spendAuthorized: z.literal(false),
  }).strict(),
  placements: z.object({
    recommendations: z.array(RecommendationSchema).min(1).max(20),
    finalSelectionRequiresHumanApproval: z.literal(true),
  }).strict(),
  biddingAndOptimization: z.object({
    deliveryObjective: ShortText,
    biddingRecommendation: RecommendationSchema,
    optimizationLogic: z.array(Text).min(1).max(20),
    automaticChangesAuthorized: z.literal(false),
  }).strict(),
  launchPreparation: z.object({
    readiness: z.enum(["READY_FOR_HUMAN_REVIEW", "BLOCKED_MISSING_INPUT"]),
    checklist: z.array(AdsChecklistItemV1Schema).min(1).max(30),
    metaWrite: z.literal("NOT_EXECUTED"),
    realAdsCreated: z.literal(false),
    realBudgetSpent: z.literal(false),
  }).strict(),
  monitoringAndKpi: z.object({
    approvedBusinessKpiPreserved: z.literal(true),
    primaryKpi: ShortText,
    diagnosticMetrics: z.array(ShortText).min(1).max(30),
    reportingCadence: ShortText,
    measurementLimitations: z.array(Text).max(20),
  }).strict(),
  optimizationRecommendations: z.array(RecommendationSchema).min(1).max(20),
  capabilityBoundary: z.object({
    dashboardAgentRuntime: z.literal("LIVE"),
    metaRead: z.enum(["NOT_REQUESTED", "PENDING_RUNTIME_CONFIGURATION", "AVAILABLE_READ_ONLY"]),
    metaWrite: z.literal("NOT_ENABLED"),
    metaLaunch: z.literal("NOT_ENABLED"),
  }).strict(),
  approvalGate: z.object({
    type: z.literal("HUMAN_ADS_LAUNCH_APPROVAL"),
    status: z.literal("REQUIRED"),
    stopBeforeExecution: z.literal(true),
  }).strict(),
}).strict().superRefine((value, context) => {
  if (value.budget.recommendedDailyMaximum < value.budget.recommendedDailyMinimum) {
    context.addIssue({
      code: "custom",
      path: ["budget", "recommendedDailyMaximum"],
      message: "Maximum budget must not be below minimum budget.",
    });
  }
  if (value.launchPreparation.readiness === "READY_FOR_HUMAN_REVIEW" && value.launchPreparation.checklist.some((item) => item.status === "BLOCKED")) {
    context.addIssue({
      code: "custom",
      path: ["launchPreparation", "readiness"],
      message: "A blocked checklist item prevents review readiness.",
    });
  }
  value.launchPreparation.checklist.forEach((item,index)=>{
    if(item.status==="BLOCKED"&&(!item.fieldKey||!item.reasonCode))context.addIssue({
      code:"custom",path:["launchPreparation","checklist",index],message:"Blocked Ads issue requires normalized fieldKey and reasonCode.",
    });
    if(item.status==="READY"&&(item.fieldKey!==null||item.reasonCode!==null||item.evidenceReference!==null))context.addIssue({
      code:"custom",path:["launchPreparation","checklist",index],message:"Ready checklist items must not declare unresolved-field evidence.",
    });
    if(item.reasonCode==="NEW_SEMANTIC_CONFLICT"&&!item.evidenceReference)context.addIssue({
      code:"custom",path:["launchPreparation","checklist",index,"evidenceReference"],message:"A new semantic conflict requires an approved source reference.",
    });
    if(item.reasonCode!=="NEW_SEMANTIC_CONFLICT"&&item.evidenceReference!==null)context.addIssue({
      code:"custom",path:["launchPreparation","checklist",index,"evidenceReference"],message:"Only a new semantic conflict may cite conflict evidence.",
    });
  });
});

export type AdsSetupPackagePayloadV1 = z.infer<typeof AdsSetupPackagePayloadV1Schema>;
