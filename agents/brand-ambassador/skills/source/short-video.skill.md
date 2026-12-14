import {
  assertSameScope,
  createEntityEnvelope,
  CreativeContractError,
  requireArray,
  requireText,
  unique,
  uniqueSourceReferences
} from "../core/creative/creative-contract.mjs";

export class ShortVideoSkill {
  constructor({ idFactory, now = () => new Date().toISOString() }) {
    this.idFactory = idFactory;
    this.now = now;
  }

  createScript({
    creativeBrief,
    copyPackage,
    targetDurationSeconds,
    hookTimingSeconds,
    sceneDrafts,
    ending,
    identityReference = {},
    rightsProfileIds = [],
    disclosureStatus = "DISCLOSURE_REVIEW_REQUIRED"
  }) {
    assertSameScope(copyPackage, {
      companyNamespace: creativeBrief.company_namespace,
      taskId: creativeBrief.task_id
    }, "copy package");
    requireArray(sceneDrafts, "scene drafts");
    if (!(targetDurationSeconds > 0) || !(hookTimingSeconds >= 0) || hookTimingSeconds > targetDurationSeconds) {
      throw new CreativeContractError("INVALID_VIDEO_TIMING", "Target duration and hook timing are invalid.");
    }
    let previousEnd = 0;
    const scenes = sceneDrafts.map((scene, index) => {
      const start = Number(scene.startSeconds);
      const end = Number(scene.endSeconds);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < previousEnd || end <= start || end > targetDurationSeconds) {
        throw new CreativeContractError("INVALID_SCENE_TIMING", `Scene ${index + 1} has invalid or overlapping timing.`, { index });
      }
      previousEnd = end;
      return {
        scene_id: requireText(scene.sceneId, `sceneDrafts[${index}].sceneId`),
        start_seconds: start,
        end_seconds: end,
        visual_action: requireText(scene.visualAction, `sceneDrafts[${index}].visualAction`),
        dialogue_or_voiceover: scene.dialogueOrVoiceover ?? null,
        on_screen_text: scene.onScreenText ?? null,
        camera_framing: scene.cameraFraming ?? null,
        transition_intention: scene.transitionIntention ?? null,
        audio_direction: scene.audioDirection ?? null
      };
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
          ...copyPackage.source_references
        ])
      }),
      creative_brief_id: creativeBrief.id,
      source_copy_package_id: copyPackage.id,
      claim_source_references: [...(copyPackage.claim_source_references ?? [])],
      video_objective: creativeBrief.marketing_objective,
      target_duration_seconds: targetDurationSeconds,
      hook_timing_seconds: hookTimingSeconds,
      identity_id: identityReference.identityId ?? null,
      avatar_id: identityReference.avatarId ?? null,
      scenes,
      cta: creativeBrief.locked_cta,
      ending: requireText(ending, "video ending"),
      platform_format: creativeBrief.format,
      rights_profile_ids: unique(rightsProfileIds),
      disclosure_status: disclosureStatus
    };
  }
}
