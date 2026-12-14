const text = { type: "string", minLength: 1, maxLength: 5_000 } as const;
const shortText = { type: "string", minLength: 1, maxLength: 500 } as const;
const nullableShortText = { type: ["string", "null"], minLength: 1, maxLength: 500 } as const;

export function marketingCampaignBriefProviderSchema(approvedSchema: Record<string, unknown>): Record<string, unknown> {
  const schema = structuredClone(approvedSchema);
  delete schema.$schema;
  const properties = schema.properties as Record<string, Record<string, unknown>>;
  properties.relationship_to_current_goal = { type: "string", enum: ["replace", "support", "unrelated"] };
  for (const key of ["channels", "formats", "confirmed_claims", "prohibited_claims", "dependencies"]) {
    properties[key] = {
      type: "array",
      ...(key === "channels" || key === "formats" ? { minItems: 1 } : {}),
      items: { type: "string" },
    };
  }
  properties.offer = {
    type: "object", additionalProperties: false,
    properties: {
      product_or_service: { type: "string" }, price_or_no_public_price: { type: "string" },
      availability_or_no_limit: { type: "string" }, commercial_terms_or_not_applicable: { type: "string" },
    },
    required: ["product_or_service", "price_or_no_public_price", "availability_or_no_limit", "commercial_terms_or_not_applicable"],
  };
  properties.schedule = {
    type: "object", additionalProperties: false,
    properties: {
      date_or_not_applicable: { type: "string" }, time_or_not_applicable: { type: "string" },
      location_or_not_applicable: { type: "string" }, deadline_or_no_deadline: { type: "string" },
    },
    required: ["date_or_not_applicable", "time_or_not_applicable", "location_or_not_applicable", "deadline_or_no_deadline"],
  };
  properties.asset_authorization = {
    type: "object", additionalProperties: false,
    properties: { status: { type: "string" }, assets: { type: "array", items: { type: "string" } } },
    required: ["status", "assets"],
  };
  properties.brand_guidelines = {
    type: "object", additionalProperties: false,
    properties: { tone: { type: "string" }, visual: { type: "string" }, asset_rule: { type: "string" } },
    required: ["tone", "visual", "asset_rule"],
  };
  properties.kpi = {
    type: "object", additionalProperties: false,
    properties: { status: { type: "string" }, definitions: { type: "array", items: { type: "string" } } },
    required: ["status", "definitions"],
  };
  const sourceChecks = properties.source_checks!.properties as Record<string, Record<string, unknown>>;
  sourceChecks.company_brain = { type: "string", const: "checked" };
  sourceChecks.operating_sop = { type: "string", const: "checked" };
  sourceChecks.current_campaign = { type: "string", const: "checked" };
  sourceChecks.reference_fallback_used = { type: "boolean", const: false };
  properties.brief_status = { type: "string", const: "Draft" };
  properties.external_execution = { type: "string", const: "Not authorized" };
  return schema;
}

export const BRAND_CREATIVE_PACKAGE_PROVIDER_SCHEMA: Record<string, unknown> = {
  type: "object", additionalProperties: false,
  required: ["contractVersion", "sourceChecks", "creativePlan", "rightsAndConsent", "productionRelease", "productionPrompts", "assetsGenerated", "revision", "downstream"],
  properties: {
    contractVersion: { type: "string", const: "1.0.0" },
    sourceChecks: {
      type: "object", additionalProperties: false,
      required: ["companyBrain", "approvedCampaignBrief", "approvedCampaignBriefOutputId", "agentPackageVersion"],
      properties: {
        companyBrain: { type: "string", const: "checked" }, approvedCampaignBrief: { type: "string", const: "checked" },
        approvedCampaignBriefOutputId: { type: "string", format: "uuid" }, agentPackageVersion: { type: "string", const: "1.0.0" },
      },
    },
    creativePlan: {
      type: "object", additionalProperties: false,
      required: ["hooks", "copyVariants", "scripts", "storyboard", "socialContent", "visualDirection"],
      properties: {
        hooks: { type: "array", minItems: 1, maxItems: 20, items: shortText },
        copyVariants: { type: "array", minItems: 1, maxItems: 20, items: {
          type: "object", additionalProperties: false, required: ["headline", "body", "cta", "channel"],
          properties: { headline: shortText, body: text, cta: shortText, channel: shortText },
        } },
        scripts: { type: "array", minItems: 1, maxItems: 10, items: {
          type: "object", additionalProperties: false, required: ["title", "targetDurationSeconds", "hook", "scenes", "cta"],
          properties: { title: shortText, targetDurationSeconds: { type: "number", exclusiveMinimum: 0, maximum: 600 }, hook: shortText, scenes: { type: "array", minItems: 1, maxItems: 30, items: text }, cta: shortText },
        } },
        storyboard: { type: "array", minItems: 1, maxItems: 50, items: {
          type: "object", additionalProperties: false, required: ["sequence", "visual", "copy", "durationSeconds"],
          properties: { sequence: { type: "integer", minimum: 1 }, visual: text, copy: { type: "string", maxLength: 5_000 }, durationSeconds: { type: "number", exclusiveMinimum: 0, maximum: 600 } },
        } },
        socialContent: { type: "array", minItems: 1, maxItems: 20, items: {
          type: "object", additionalProperties: false, required: ["channel", "format", "caption", "cta"],
          properties: { channel: shortText, format: shortText, caption: text, cta: shortText },
        } },
        visualDirection: {
          type: "object", additionalProperties: false,
          required: ["concept", "artDirection", "composition", "brandElements", "prohibitedElements"],
          properties: { concept: text, artDirection: text, composition: text, brandElements: { type: "array", maxItems: 30, items: shortText }, prohibitedElements: { type: "array", maxItems: 30, items: shortText } },
        },
      },
    },
    rightsAndConsent: {
      type: "object", additionalProperties: false,
      required: ["mediaReferences", "gateStatus", "productionBlocked", "notes"],
      properties: {
        mediaReferences: { type: "array", maxItems: 30, items: {
          type: "object", additionalProperties: false,
          required: ["type", "referenceId", "rightsStatus", "consentEvidenceRequired"],
          properties: {
            type: { type: "string", enum: ["REAL_IDENTITY", "SYNTHETIC_IDENTITY", "VOICE", "IMAGE", "VIDEO", "MUSIC", "REFERENCE_ASSET", "PRODUCT_ASSET", "BRAND_ASSET"] },
            referenceId: nullableShortText,
            rightsStatus: { type: "string", enum: ["RIGHTS_VERIFIED", "RIGHTS_UNVERIFIED", "NEEDS_RIGHTS_CONFIRMATION", "RIGHTS_EXPIRED"] },
            consentEvidenceRequired: { type: "boolean" },
          },
        } },
        gateStatus: { type: "string", enum: ["NOT_APPLICABLE", "VERIFIED", "BLOCKED_PENDING_VERIFICATION"] },
        productionBlocked: { type: "boolean", const: true }, notes: { type: "array", maxItems: 20, items: text },
      },
    },
    productionRelease: {
      type: "object", additionalProperties: false,
      required: ["currentStage", "actualMediaGeneration", "editing", "productionApproval", "releaseApproval", "finalQa"],
      properties: {
        currentStage: { type: "string", const: "PLANNING_ONLY" }, actualMediaGeneration: { type: "string", const: "NOT_EXECUTED" },
        editing: { type: "string", const: "NOT_EXECUTED" }, productionApproval: { type: "string", const: "REQUIRED_BEFORE_GENERATION" },
        releaseApproval: { type: "string", const: "REQUIRED_SEPARATELY" }, finalQa: { type: "string", const: "REQUIRED_BEFORE_RELEASE" },
      },
    },
    productionPrompts: {
      type: "array", minItems: 1, maxItems: 12,
      items: {
        type: "object", additionalProperties: false,
        required: ["kind", "prompt"],
        properties: {
          kind: { type: "string", enum: ["IMAGE_PROMPT", "VIDEO_PROMPT"] },
          prompt: { type: "string", minLength: 1, maxLength: 2_000 },
        },
      },
    },
    assetsGenerated: { type: "boolean", const: false },
    revision: {
      type: "object", additionalProperties: false, required: ["sequence", "previousOutputId", "humanFeedbackApplied"],
      properties: { sequence: { type: "integer", minimum: 1 }, previousOutputId: { type: ["string", "null"], format: "uuid" }, humanFeedbackApplied: { type: "boolean" } },
    },
    downstream: {
      type: "object", additionalProperties: false, required: ["adsHandoff", "externalPublishing"],
      properties: { adsHandoff: { type: "string", const: "NOT_CREATED" }, externalPublishing: { type: "string", const: "NOT_AUTHORIZED" } },
    },
  },
};
