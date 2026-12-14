import {
  createEntityEnvelope,
  requireText,
  unique,
  uniqueSourceReferences
} from "../core/creative/creative-contract.mjs";

export class VisualCreativeSkill {
  constructor({ idFactory, now = () => new Date().toISOString() }) {
    this.idFactory = idFactory;
    this.now = now;
  }

  createDirection({ creativeBrief, draft, identityLocks = [], referenceRestrictions = [] }) {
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
        sourceReferences: uniqueSourceReferences(creativeBrief.source_references)
      }),
      creative_brief_id: creativeBrief.id,
      visual_concept: requireText(draft.visualConcept, "visual concept"),
      art_direction: requireText(draft.artDirection, "art direction"),
      color_direction: draft.colorDirection ?? null,
      lighting: draft.lighting ?? null,
      environment: draft.environment ?? null,
      props: [...(draft.props ?? [])],
      composition: requireText(draft.composition, "composition"),
      camera_angle: draft.cameraAngle ?? null,
      camera_movement: draft.cameraMovement ?? null,
      wardrobe: draft.wardrobe ?? null,
      expression: draft.expression ?? null,
      product_presentation: draft.productPresentation ?? null,
      text_safe_zone: draft.textSafeZone ?? null,
      platform_crop_safety: requireText(draft.platformCropSafety, "platform crop safety"),
      scene_continuity: [...(draft.sceneContinuity ?? [])],
      brand_elements: unique(draft.brandElements ?? []),
      identity_locks: unique(identityLocks),
      reference_restrictions: unique(referenceRestrictions),
      prohibited_visual_elements: unique([
        ...(creativeBrief.prohibited_elements ?? []),
        ...(draft.prohibitedVisualElements ?? [])
      ])
    };
  }
}
