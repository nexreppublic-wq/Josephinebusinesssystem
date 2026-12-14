import type {
  AgentAdapter,
  AgentExecutionContext,
} from "./agent-adapter.js";

export class FakeBrandAgent implements AgentAdapter {
  readonly agentId = "brand-ambassador";

  async run(context: AgentExecutionContext) {
    return Promise.resolve({
      outputType: "creative-package",
      payload: {
        contractVersion: "1.0.0",
        sourceChecks: {
          companyBrain: "checked",
          approvedCampaignBrief: "checked",
          approvedCampaignBriefOutputId: "00000000-0000-4000-8000-000000000001",
          agentPackageVersion: "1.0.0",
        },
        creativePlan: {
          hooks: [`A clear opening for ${context.campaignName}`],
          copyVariants: [{
            headline: "Synthetic headline",
            body: "Synthetic copy for contract verification.",
            cta: "Learn more",
            channel: "Example channel",
          }],
          scripts: [{
            title: "Synthetic script",
            targetDurationSeconds: 15,
            hook: "Synthetic hook",
            scenes: ["Opening", "Core message", "Call to action"],
            cta: "Learn more",
          }],
          storyboard: [{ sequence: 1, visual: "Opening", copy: "Synthetic hook", durationSeconds: 5 }],
          socialContent: [{
            channel: "Example channel",
            format: "Example format",
            caption: "Synthetic caption.",
            cta: "Learn more",
          }],
          visualDirection: {
            concept: "Synthetic concept",
            artDirection: "Clear and responsible",
            composition: "Simple hierarchy",
            brandElements: [],
            prohibitedElements: ["Unsupported claims"],
          },
        },
        rightsAndConsent: {
          mediaReferences: [],
          gateStatus: "NOT_APPLICABLE",
          productionBlocked: true,
          notes: ["Planning-only test; no media supplied."],
        },
        productionRelease: {
          currentStage: "PLANNING_ONLY",
          actualMediaGeneration: "NOT_EXECUTED",
          editing: "NOT_EXECUTED",
          productionApproval: "REQUIRED_BEFORE_GENERATION",
          releaseApproval: "REQUIRED_SEPARATELY",
          finalQa: "REQUIRED_BEFORE_RELEASE",
        },
        revision: { sequence: 1, previousOutputId: null, humanFeedbackApplied: false },
        downstream: { adsHandoff: "NOT_CREATED", externalPublishing: "NOT_AUTHORIZED" },
      },
      summary: "Fake Creative Package created for workflow contract verification.",
    });
  }
}
