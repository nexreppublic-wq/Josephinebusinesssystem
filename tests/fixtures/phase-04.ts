import type { CampaignBriefPayloadV1 } from "../../agents/marketing-manager/output-schema/v1/campaign-brief.schema.js";
import type { CompanyBrainContentV1 } from "../../schemas/company-brain/v1/company-brain-version.schema.js";

export function companyBrainContent(label = "One"): CompanyBrainContentV1 {
  return {
    identity: { name: `Example Company ${label}`, description: "A portable test company." },
    industry: "Example industry",
    markets: ["Example market"],
    productsAndServices: [
      { name: "Example service", description: "A test service.", pricing: null, delivery: "Online" },
    ],
    targetCustomers: ["Example customer"],
    customerProblems: ["Example problem"],
    desiredResults: ["Example result"],
    commonObjections: ["Example objection"],
    sellingPoints: ["Example selling point"],
    evidenceAndProof: ["Example evidence"],
    faq: [{ question: "Example question?", answer: "Example answer." }],
    brandVoice: {
      tone: ["Clear"],
      preferredLanguage: ["Plain language"],
      prohibitedLanguage: ["Unsupported guarantees"],
    },
    languages: ["English"],
    marketingPlatforms: ["Example platform"],
    businessGoals: ["Example goal"],
    callsToAction: ["Learn more"],
    restrictions: ["Human approval required"],
    pendingInformation: [],
  };
}

export function campaignBrief(label = "One"): CampaignBriefPayloadV1 {
  return {
    source_checks: {
      company_brain: "checked",
      operating_sop: "checked",
      current_campaign: "checked",
      company_identity: "CONTROLLED_TEST_COMPANY",
      reference_fallback_used: false,
    },
    campaign_name: `Controlled campaign ${label}`,
    campaign_type: "Controlled test",
    marketing_goal: `Validated test objective ${label}`,
    relationship_to_current_goal: "support",
    target_audience: "Controlled audience",
    customer_journey_stage: "Controlled stage",
    content_angle: "Controlled angle",
    core_message: `Controlled key message ${label}`,
    cta_text: "Controlled CTA",
    cta_destination: "Controlled destination",
    offer: {
      product_or_service: "Controlled offering",
      price_or_no_public_price: "No public price confirmed",
      availability_or_no_limit: "No limit confirmed",
      commercial_terms_or_not_applicable: "Not applicable confirmed",
    },
    schedule: {
      date_or_not_applicable: "Not applicable confirmed",
      time_or_not_applicable: "Not applicable confirmed",
      location_or_not_applicable: "Not applicable confirmed",
      deadline_or_no_deadline: "No deadline confirmed",
    },
    channels: ["Controlled channel"],
    formats: ["Controlled format"],
    language: "English",
    claims_confirmation: "Controlled claims confirmed",
    confirmed_claims: [],
    prohibited_claims: [],
    asset_authorization: { status: "Confirmed", assets: [] },
    brand_guidelines: { tone: "Clear", visual: "Controlled", asset_rule: "Approved only" },
    kpi: { status: "Confirmed", definitions: ["Controlled KPI"] },
    dependencies: [],
    approval_owner: "Controlled human reviewer",
    brief_status: "Draft",
    external_execution: "Not authorized",
  };
}
