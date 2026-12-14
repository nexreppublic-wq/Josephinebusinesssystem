import {
  assertSameScope,
  createEntityEnvelope,
  requireArray,
  requireText,
  unique,
  uniqueSourceReferences
} from "../core/creative/creative-contract.mjs";

export class ContentEngineSkill {
  constructor({ claimTraceability, idFactory, now = () => new Date().toISOString() }) {
    this.claims = claimTraceability;
    this.idFactory = idFactory;
    this.now = now;
  }

  createIdeas({ creativeBrief, candidates, claimEvidenceMap = null, intendedUsage }) {
    requireArray(candidates, "content idea candidates");
    return candidates.map((candidate, index) => {
      const claimIds = unique(candidate.claimIds ?? []);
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
            ...grounded.sourceReferences
          ])
        }),
        creative_brief_id: creativeBrief.id,
        angle: requireText(candidate.angle, `candidates[${index}].angle`),
        hook: requireText(candidate.hook, `candidates[${index}].hook`),
        value: requireText(candidate.value, `candidates[${index}].value`),
        proof: grounded.claims.map((claim) => claim.text),
        claim_ids: claimIds,
        cta: creativeBrief.locked_cta,
        format: creativeBrief.format,
        recommendation_rank: candidate.recommendationRank ?? index + 1
      };
    });
  }

  assertIdeaScope(idea, creativeBrief) {
    assertSameScope(idea, {
      companyNamespace: creativeBrief.company_namespace,
      taskId: creativeBrief.task_id
    }, "content idea");
  }
}
