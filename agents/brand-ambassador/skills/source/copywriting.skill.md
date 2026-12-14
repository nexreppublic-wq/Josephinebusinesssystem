import {
  assertSameScope,
  createEntityEnvelope,
  requireText,
  unique,
  uniqueSourceReferences
} from "../core/creative/creative-contract.mjs";

export class CopywritingSkill {
  constructor({ claimTraceability, idFactory, now = () => new Date().toISOString() }) {
    this.claims = claimTraceability;
    this.idFactory = idFactory;
    this.now = now;
  }

  createCopy({
    creativeBrief,
    contentIdea,
    draft,
    claimEvidenceMap = null,
    intendedUsage,
    lengthLimit = null,
    platformAdaptation = {}
  }) {
    assertSameScope(contentIdea, {
      companyNamespace: creativeBrief.company_namespace,
      taskId: creativeBrief.task_id
    }, "content idea");
    const claimIds = unique([...(contentIdea.claim_ids ?? []), ...(draft.claimIds ?? [])]);
    const grounded = this.claims.resolve({
      claimIds,
      claimEvidenceMap,
      companyNamespace: creativeBrief.company_namespace,
      taskId: creativeBrief.task_id,
      intendedUsage,
      allowedOverrideIds: creativeBrief.task_fact_override_ids ?? []
    });
    const id = this.idFactory();
    return {
      ...createEntityEnvelope({
        id,
        companyNamespace: creativeBrief.company_namespace,
        companyId: creativeBrief.company_id,
        brandId: creativeBrief.brand_id,
        taskId: creativeBrief.task_id,
        status: "DRAFT",
        createdAt: this.now(),
        sourceReferences: uniqueSourceReferences([
          ...creativeBrief.source_references,
          ...contentIdea.source_references,
          ...grounded.sourceReferences
        ])
      }),
      creative_brief_id: creativeBrief.id,
      objective: creativeBrief.marketing_objective,
      audience_context: creativeBrief.approved_audience,
      primary_message: creativeBrief.locked_core_message,
      hook: requireText(draft.hook ?? contentIdea.hook, "copy hook"),
      body_copy: requireText(draft.bodyCopy, "body copy"),
      proof_support: grounded.claims.map((claim) => claim.text),
      cta: creativeBrief.locked_cta,
      tone: creativeBrief.brand_tone,
      language: creativeBrief.language,
      platform_adaptation: structuredClone(platformAdaptation),
      length_limit: lengthLimit,
      claim_source_references: grounded.claimSourceReferences,
      prohibited_wording: [...(creativeBrief.prohibited_elements ?? [])]
    };
  }
}
