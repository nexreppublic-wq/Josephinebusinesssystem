import {
  assertSameScope,
  createEntityEnvelope,
  CreativeContractError,
  requireArray,
  requireText,
  uniqueSourceReferences
} from "../core/creative/creative-contract.mjs";

export class StoryboardSkill {
  constructor({ idFactory, now = () => new Date().toISOString() }) {
    this.idFactory = idFactory;
    this.now = now;
  }

  createStoryboard({ script, shotDrafts, continuityLocks = {} }) {
    requireArray(shotDrafts, "storyboard shot drafts");
    const scenes = new Map(script.scenes.map((scene) => [scene.scene_id, scene]));
    const shots = shotDrafts.map((shot, index) => {
      if (!scenes.has(shot.sceneId)) {
        throw new CreativeContractError("STORYBOARD_SCENE_MISMATCH", `Shot ${shot.shotId ?? index + 1} refers to an unknown scene.`, {
          sceneId: shot.sceneId
        });
      }
      if (!(Number(shot.durationSeconds) > 0)) {
        throw new CreativeContractError("INVALID_SHOT_DURATION", `Shot ${shot.shotId ?? index + 1} must have a positive duration.`);
      }
      const lockedDialogue = scenes.get(shot.sceneId).dialogue_or_voiceover ?? null;
      if (shot.dialogue !== undefined && shot.dialogue !== null && shot.dialogue !== lockedDialogue) {
        throw new CreativeContractError("SCRIPT_COPY_MISMATCH", `Shot ${shot.shotId ?? index + 1} changes the locked script dialogue.`);
      }
      return {
        shot_id: requireText(shot.shotId, `shotDrafts[${index}].shotId`),
        scene_id: shot.sceneId,
        description: requireText(shot.description, `shotDrafts[${index}].description`),
        duration_seconds: Number(shot.durationSeconds),
        camera: shot.camera ?? null,
        action: shot.action ?? null,
        dialogue: lockedDialogue,
        reference_asset_ids: [...(shot.referenceAssetIds ?? [])]
      };
    });
    const id = this.idFactory();
    return {
      ...createEntityEnvelope({
        id,
        companyNamespace: script.company_namespace,
        companyId: script.company_id,
        brandId: script.brand_id,
        taskId: script.task_id,
        status: "DRAFT",
        createdAt: this.now(),
        sourceReferences: script.source_references
      }),
      script_id: script.id,
      shots,
      continuity_locks: {
        identity: [...(continuityLocks.identity ?? [])],
        wardrobe: [...(continuityLocks.wardrobe ?? [])],
        product: [...(continuityLocks.product ?? [])],
        location: [...(continuityLocks.location ?? [])],
        lighting: [...(continuityLocks.lighting ?? [])],
        props: [...(continuityLocks.props ?? [])],
        voice: [...(continuityLocks.voice ?? [])],
        narrative_state: [...(continuityLocks.narrativeState ?? continuityLocks.narrative_state ?? [])]
      }
    };
  }

  assertScriptScope(script, creativeBrief) {
    assertSameScope(script, {
      companyNamespace: creativeBrief.company_namespace,
      taskId: creativeBrief.task_id
    }, "short video script");
  }
}
