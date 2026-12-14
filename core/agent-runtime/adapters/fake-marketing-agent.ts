import type {
  AgentAdapter,
  AgentExecutionContext,
} from "./agent-adapter.js";

export class FakeMarketingAgent implements AgentAdapter {
  readonly agentId = "marketing-manager";

  async run(context: AgentExecutionContext) {
    return Promise.resolve({
      outputType: "campaign-brief",
      payload: {
        source_checks: {
          company_brain: "checked",
          operating_sop: "checked",
          current_campaign: "checked",
          company_identity: "SYNTHETIC_WORKFLOW_FIXTURE",
          reference_fallback_used: false,
        },
        campaign_name: context.campaignName,
        campaign_type: "Synthetic workflow verification",
        marketing_goal: context.campaignObjective,
        relationship_to_current_goal: "support",
        target_audience: "Synthetic target audience",
        customer_journey_stage: "Synthetic journey stage",
        content_angle: "Synthetic content angle",
        core_message: `Campaign direction for ${context.campaignName}`,
        cta_text: "Synthetic call to action",
        cta_destination: "Synthetic approved destination",
        offer: {
          product_or_service: "Synthetic confirmed offering",
          price_or_no_public_price: "No public price confirmed",
          availability_or_no_limit: "No limit claim confirmed",
          commercial_terms_or_not_applicable: "Not applicable confirmed",
        },
        schedule: {
          date_or_not_applicable: "Not applicable confirmed",
          time_or_not_applicable: "Not applicable confirmed",
          location_or_not_applicable: "Not applicable confirmed",
          deadline_or_no_deadline: "No deadline confirmed",
        },
        channels: ["Synthetic owned channel"],
        formats: ["Synthetic format"],
        language: "English",
        claims_confirmation: "Synthetic test claims confirmed",
        confirmed_claims: [],
        prohibited_claims: [],
        asset_authorization: { status: "Confirmed", assets: [] },
        brand_guidelines: {
          tone: "Synthetic tone",
          visual: "Synthetic visual rule",
          asset_rule: "Synthetic asset rule",
        },
        kpi: { status: "Confirmed", definitions: ["Synthetic objective progress"] },
        dependencies: [],
        approval_owner: "Synthetic human reviewer",
        brief_status: "Draft",
        external_execution: "Not authorized",
      },
      summary: "Fake Campaign Brief created for workflow contract verification.",
    });
  }
}
