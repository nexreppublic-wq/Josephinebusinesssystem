import type {
  AgentAdapter,
  AgentExecutionContext,
} from "./agent-adapter.js";

export class FakeAdsAgent implements AgentAdapter {
  readonly agentId = "ads-specialist";

  async run(context: AgentExecutionContext) {
    return Promise.resolve({
      outputType: "ads-setup-package",
      payload: {
        contractVersion: "1.0.0",
        sourceChecks: {
          companyBrain: "checked",
          approvedCampaignBrief: "checked",
          approvedCampaignBriefOutputId: "00000000-0000-4000-8000-000000000001",
          approvedCreativePackage: "checked",
          approvedCreativePackageOutputId: "00000000-0000-4000-8000-000000000002",
          agentPackageVersion: "1.0.0",
        },
        adsSetup: {
          campaignObjective: context.campaignObjective,
          proposedStructure: ["One campaign", "One initial ad set", "Approved creative variants"],
          destinationRecommendation: { recommendation: "Use the approved destination", rationale: "Preserves approved campaign intent.", requiresHumanDecision: true },
          trackingAndMeasurementPlan: ["Confirm destination tracking before any launch"],
          namingConvention: "Campaign | Audience | Creative | Version",
        },
        audienceAndTargeting: {
          approvedAudienceTranslation: "Translate only the approved audience into platform controls.",
          segments: [{ recommendation: "Begin with the approved core audience", rationale: "Avoids unapproved strategy expansion.", requiresHumanDecision: true }],
          exclusions: ["Known ineligible audiences"], strategicChangesEscalated: true,
        },
        budget: { currency: "USD", recommendedDailyMinimum: 10, recommendedDailyMaximum: 25, durationDays: 7, allocationRationale: "Bounded learning recommendation only.", spendAuthorized: false },
        placements: { recommendations: [{ recommendation: "Use suitable feed placements", rationale: "Matches the supplied creative format.", requiresHumanDecision: true }], finalSelectionRequiresHumanApproval: true },
        biddingAndOptimization: { deliveryObjective: "Approved campaign outcome", biddingRecommendation: { recommendation: "Use lowest-cost delivery initially", rationale: "Creates a simple learning baseline.", requiresHumanDecision: true }, optimizationLogic: ["Review delivery evidence before recommending changes"], automaticChangesAuthorized: false },
        launchPreparation: { readiness: "READY_FOR_HUMAN_REVIEW", checklist: [{ item: "Approved inputs", status: "READY", note: "Campaign Brief and Creative Package are approved.", fieldKey: null, reasonCode: null, evidenceReference: null }], metaWrite: "NOT_EXECUTED", realAdsCreated: false, realBudgetSpent: false },
        monitoringAndKpi: { approvedBusinessKpiPreserved: true, primaryKpi: "Approved campaign KPI", diagnosticMetrics: ["Delivery", "Click-through rate"], reportingCadence: "Daily review after launch", measurementLimitations: ["No live platform data in this preparation run."] },
        optimizationRecommendations: [{ recommendation: "Collect sufficient evidence before changing delivery settings", rationale: "Avoids reacting to insufficient data.", requiresHumanDecision: true }],
        capabilityBoundary: { dashboardAgentRuntime: "LIVE", metaRead: "NOT_REQUESTED", metaWrite: "NOT_ENABLED", metaLaunch: "NOT_ENABLED" },
        approvalGate: { type: "HUMAN_ADS_LAUNCH_APPROVAL", status: "REQUIRED", stopBeforeExecution: true },
      },
      summary: "Fake Ads Setup Package created; launch remains unexecuted.",
    });
  }
}
