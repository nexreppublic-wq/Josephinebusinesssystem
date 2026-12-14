import { z } from "zod";

const Text = z.string().trim().min(1).max(5_000);
const ShortText = z.string().trim().min(1).max(500);

const ProductionPromptSchema = z.object({
  kind: z.enum(["IMAGE_PROMPT", "VIDEO_PROMPT"]),
  prompt: z.string().trim().min(1).max(2_000),
}).strict();

const CopyVariantSchema = z.object({
  headline: ShortText,
  body: Text,
  cta: ShortText,
  channel: ShortText,
}).strict();

const ScriptSchema = z.object({
  title: ShortText,
  targetDurationSeconds: z.number().positive().max(600),
  hook: ShortText,
  scenes: z.array(Text).min(1).max(30),
  cta: ShortText,
}).strict();

const StoryboardItemSchema = z.object({
  sequence: z.number().int().positive(),
  visual: Text,
  copy: z.string().max(5_000),
  durationSeconds: z.number().positive().max(600),
}).strict();

const RightsReferenceSchema = z.object({
  type: z.enum([
    "REAL_IDENTITY", "SYNTHETIC_IDENTITY", "VOICE", "IMAGE", "VIDEO", "MUSIC",
    "REFERENCE_ASSET", "PRODUCT_ASSET", "BRAND_ASSET",
  ]),
  referenceId: z.string().trim().min(1).max(500).nullable(),
  rightsStatus: z.enum([
    "RIGHTS_VERIFIED", "RIGHTS_UNVERIFIED", "NEEDS_RIGHTS_CONFIRMATION", "RIGHTS_EXPIRED",
  ]),
  consentEvidenceRequired: z.boolean(),
}).strict();

export const CreativePackagePayloadV1Schema = z.object({
  contractVersion: z.literal("1.0.0"),
  sourceChecks: z.object({
    companyBrain: z.literal("checked"),
    approvedCampaignBrief: z.literal("checked"),
    approvedCampaignBriefOutputId: z.uuid(),
    agentPackageVersion: z.literal("1.0.0"),
  }).strict(),
  creativePlan: z.object({
    hooks: z.array(ShortText).min(1).max(20),
    copyVariants: z.array(CopyVariantSchema).min(1).max(20),
    scripts: z.array(ScriptSchema).min(1).max(10),
    storyboard: z.array(StoryboardItemSchema).min(1).max(50),
    socialContent: z.array(z.object({
      channel: ShortText,
      format: ShortText,
      caption: Text,
      cta: ShortText,
    }).strict()).min(1).max(20),
    visualDirection: z.object({
      concept: Text,
      artDirection: Text,
      composition: Text,
      brandElements: z.array(ShortText).max(30),
      prohibitedElements: z.array(ShortText).max(30),
    }).strict(),
  }).strict(),
  rightsAndConsent: z.object({
    mediaReferences: z.array(RightsReferenceSchema).max(30),
    gateStatus: z.enum(["NOT_APPLICABLE", "VERIFIED", "BLOCKED_PENDING_VERIFICATION"]),
    productionBlocked: z.literal(true),
    notes: z.array(Text).max(20),
  }).strict(),
  productionRelease: z.object({
    currentStage: z.literal("PLANNING_ONLY"),
    actualMediaGeneration: z.literal("NOT_EXECUTED"),
    editing: z.literal("NOT_EXECUTED"),
    productionApproval: z.literal("REQUIRED_BEFORE_GENERATION"),
    releaseApproval: z.literal("REQUIRED_SEPARATELY"),
    finalQa: z.literal("REQUIRED_BEFORE_RELEASE"),
  }).strict(),
  // A Creative Package may prepare bounded text prompts for a later, separately
  // approved Human-controlled production step. It never contains generated
  // media. Defaults keep historical v1 packages readable while the Provider
  // contract requires these fields for every new formal workflow output.
  productionPrompts: z.array(ProductionPromptSchema).max(12).default([]),
  assetsGenerated: z.literal(false).default(false),
  revision: z.object({
    sequence: z.number().int().positive(),
    previousOutputId: z.uuid().nullable(),
    humanFeedbackApplied: z.boolean(),
  }).strict(),
  downstream: z.object({
    adsHandoff: z.literal("NOT_CREATED"),
    externalPublishing: z.literal("NOT_AUTHORIZED"),
  }).strict(),
}).strict().superRefine((value, context) => {
  const references = value.rightsAndConsent.mediaReferences;
  const allVerified = references.every((item) => item.rightsStatus === "RIGHTS_VERIFIED");
  const expected = references.length === 0 ? "NOT_APPLICABLE" : allVerified ? "VERIFIED" : "BLOCKED_PENDING_VERIFICATION";
  if (value.rightsAndConsent.gateStatus !== expected) {
    context.addIssue({
      code: "custom",
      path: ["rightsAndConsent", "gateStatus"],
      message: `Rights gate must be ${expected} for the declared media references.`,
    });
  }
  const revising = value.revision.previousOutputId !== null;
  if (value.revision.sequence === 1 && revising) {
    context.addIssue({ code: "custom", path: ["revision"], message: "Version 1 cannot reference a previous output." });
  }
  if (value.revision.sequence > 1 && (!revising || !value.revision.humanFeedbackApplied)) {
    context.addIssue({ code: "custom", path: ["revision"], message: "A revision must reference prior output and apply Human feedback." });
  }
});

export type CreativePackagePayloadV1 = z.infer<typeof CreativePackagePayloadV1Schema>;
