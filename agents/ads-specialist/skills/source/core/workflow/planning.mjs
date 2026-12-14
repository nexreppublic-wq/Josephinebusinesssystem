import { assertCredentialFree, deepFreeze, isNonEmptyString, unique } from "./safety.mjs";

const REQUIRED_PLANNING_COMPONENTS = Object.freeze([
  "advertisingObjectiveRecommendation",
  "campaignArchitecture",
  "adSetArchitecture",
  "targetingRecommendation",
  "budgetRecommendation",
  "placementRecommendation",
  "biddingRecommendation",
  "optimizationRecommendation",
  "creativeRequirements",
]);

export function createAdvertisingPlanAssessment({ campaignId, authorityResult, planning } = {}) {
  assertCredentialFree({ campaignId, authorityResult, planning });
  const missingInputs = [];
  if (!isNonEmptyString(campaignId)) missingInputs.push("CAMPAIGN_ID");
  if (authorityResult?.status !== "VALIDATED") missingInputs.push("VALIDATED_AUTHORITATIVE_INPUTS");
  if (!planning || typeof planning !== "object") {
    missingInputs.push("PLANNING_INPUT");
  } else {
    for (const field of REQUIRED_PLANNING_COMPONENTS) {
      const value = planning[field];
      if (value === undefined || value === null
        || (typeof value === "string" && value.trim().length === 0)
        || (Array.isArray(value) && value.length === 0)) {
        missingInputs.push(`PLANNING_${field.toUpperCase()}`);
      }
    }
  }

  const objectiveRecommendation = planning?.advertisingObjectiveRecommendation ?? null;
  const objectiveApproval = planning?.objectiveApproval ?? null;
  const objectiveApproved = objectiveApproval?.status === "APPROVED"
    && objectiveApproval?.approvedValue === objectiveRecommendation
    && objectiveApproval?.owner === "AUTHORIZED_HUMAN";

  const ownershipViolations = [];
  const business = authorityResult?.immutableBusinessContext;
  if (planning?.businessKpi !== undefined && planning.businessKpi !== business?.businessKpi) {
    ownershipViolations.push("BUSINESS_KPI_REDEFINITION_ATTEMPT");
  }
  if (planning?.approvedAudienceStrategy !== undefined
    && planning.approvedAudienceStrategy !== business?.approvedAudienceStrategy) {
    ownershipViolations.push("AUDIENCE_STRATEGY_REDEFINITION_ATTEMPT");
  }
  if (planning?.offer !== undefined && planning.offer !== business?.offer) {
    ownershipViolations.push("OFFER_REDEFINITION_ATTEMPT");
  }
  if (planning?.coreMessage !== undefined && planning.coreMessage !== business?.coreMessage) {
    ownershipViolations.push("CORE_MESSAGE_REDEFINITION_ATTEMPT");
  }

  const status = ownershipViolations.length > 0
    ? "STRATEGIC_ESCALATION_REQUIRED"
    : missingInputs.length > 0
      ? "BLOCKED"
      : "PLAN_DRAFTED";

  return deepFreeze({
    resultType: "ADVERTISING_OBJECTIVE_AND_PLAN_ASSESSMENT",
    campaignId: campaignId ?? null,
    status,
    missingInputs: unique(missingInputs),
    ownershipViolations,
    immutableBusinessContext: business ?? null,
    objectiveAssessment: {
      approvedMarketingObjective: business?.marketingObjective ?? null,
      approvedCampaignBusinessOutcomeDirection: business?.campaignBusinessOutcomeDirection ?? null,
      recommendedAdvertisingObjective: objectiveRecommendation,
      decisionClass: objectiveApproved ? "APPROVED_CONFIGURATION" : "RECOMMENDATION",
      approvalStatus: objectiveApproved ? "APPROVED" : "HUMAN_REVIEW_REQUIRED",
      redefinesBusinessKpi: false,
    },
    recommendations: status === "BLOCKED" ? null : {
      campaignArchitecture: planning.campaignArchitecture,
      adSetArchitecture: planning.adSetArchitecture,
      targeting: planning.targetingRecommendation,
      budget: planning.budgetRecommendation,
      placements: planning.placementRecommendation,
      bidding: planning.biddingRecommendation,
      optimization: planning.optimizationRecommendation,
      creativeRequirements: planning.creativeRequirements,
    },
    requiredGates: ["A", "B", "C", "D", "E", "F"],
    executionStatus: "NOT_EXECUTED",
  });
}
