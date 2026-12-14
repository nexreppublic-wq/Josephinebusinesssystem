import { z } from "zod";

import { JsonValueSchema } from "../../../../schemas/common/v1/common.schema.js";

const RequiredTextSchema = z.string().trim().min(1);

export const CampaignBriefPayloadV1Schema = z
  .object({
    source_checks: z
      .object({
        company_brain: z.literal("checked"),
        operating_sop: z.literal("checked"),
        current_campaign: z.literal("checked"),
        company_identity: RequiredTextSchema,
        reference_fallback_used: z.literal(false),
      })
      .strict(),
    campaign_name: RequiredTextSchema,
    campaign_type: RequiredTextSchema,
    marketing_goal: RequiredTextSchema,
    relationship_to_current_goal: z.enum(["replace", "support", "unrelated"]),
    target_audience: RequiredTextSchema,
    customer_journey_stage: RequiredTextSchema,
    content_angle: RequiredTextSchema,
    core_message: RequiredTextSchema,
    cta_text: RequiredTextSchema,
    cta_destination: RequiredTextSchema,
    offer: z
      .object({
        product_or_service: JsonValueSchema,
        price_or_no_public_price: JsonValueSchema,
        availability_or_no_limit: JsonValueSchema,
        commercial_terms_or_not_applicable: JsonValueSchema,
      })
      .catchall(JsonValueSchema),
    schedule: z
      .object({
        date_or_not_applicable: JsonValueSchema,
        time_or_not_applicable: JsonValueSchema,
        location_or_not_applicable: JsonValueSchema,
        deadline_or_no_deadline: JsonValueSchema,
      })
      .catchall(JsonValueSchema),
    channels: z.array(JsonValueSchema).min(1),
    formats: z.array(JsonValueSchema).min(1),
    language: RequiredTextSchema,
    claims_confirmation: RequiredTextSchema,
    confirmed_claims: z.array(JsonValueSchema),
    prohibited_claims: z.array(JsonValueSchema),
    asset_authorization: z
      .object({ status: JsonValueSchema, assets: z.array(JsonValueSchema) })
      .catchall(JsonValueSchema),
    brand_guidelines: z
      .object({ tone: JsonValueSchema, visual: JsonValueSchema, asset_rule: JsonValueSchema })
      .catchall(JsonValueSchema),
    kpi: z
      .object({ status: JsonValueSchema, definitions: z.array(JsonValueSchema) })
      .catchall(JsonValueSchema),
    dependencies: z.array(JsonValueSchema),
    approval_owner: RequiredTextSchema,
    brief_status: z.literal("Draft"),
    external_execution: z.literal("Not authorized"),
  })
  .strict();

export type CampaignBriefPayloadV1 = z.infer<typeof CampaignBriefPayloadV1Schema>;
