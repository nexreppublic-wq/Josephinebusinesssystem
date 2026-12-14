import { OwnerMetaAdsControlledWriteError, type OwnerMetaAdsControlledWriteManager } from "./owner-controlled-write.js";
import { u4bDatabaseApprovalAnchorStore, u4bDatabaseExecutionAnchorStore } from "./u4b-approval-anchor.js";
import { U4bApprovedPlanResolver } from "./u4b-approved-plan.js";
import type { U4bMvpManager } from "./u4b-mvp.js";
import { u4bAuthoritativeTemplateRebuilder, type U4bApprovedPlanSource } from "./u4b-staging.js";

/**
 * The only supported wiring of U4b into the controlled-write manager.
 *
 * The manager must have been constructed with the U4B_ONLY policy. Every U4b request is then checked
 * against the exact template of its own {draftSetId, language, action} at four points: stage(), approval
 * (before any approval/claim file), again under the control lock right before the claim, and at the final
 * POST admission fence. The template is always rebuilt from the immutable draft set and its original
 * approved plan (database), never trusted from the stored record, and the draft set itself must match the
 * digest anchored in the database Owner approval record.
 * Parent IDs come only from the database execution anchor written insert-only after each verified write;
 * the private result.json receipt must exist and match it, or the chain is rejected.
 * `plans` defaults to the database resolver; only synthetic tests pass their own source.
 */
export function composeU4bControlledWrite(controlled: OwnerMetaAdsControlledWriteManager, u4b: U4bMvpManager,
  plans: U4bApprovedPlanSource = new U4bApprovedPlanResolver(controlled.database, controlled.vault)): void {
  if (controlled.writePolicy !== "U4B_ONLY") throw new OwnerMetaAdsControlledWriteError("OWNER_META_WRITE_POLICY_U4B_ONLY_REQUIRED");
  u4b.setLineageResolver(async (taskId, adsOutputId, draftIdempotencyKey) => {
    const lineage = await controlled.verifiedLineageFor(taskId, adsOutputId, draftIdempotencyKey);
    return { campaignId: lineage.campaignId, adSetId: lineage.adSetId };
  });
  u4b.setTemplateRebuilder(u4bAuthoritativeTemplateRebuilder(plans, u4b.now));
  u4b.setApprovalAnchorStore(u4bDatabaseApprovalAnchorStore(controlled.database));
  u4b.setExecutionAnchorStore(u4bDatabaseExecutionAnchorStore(controlled.database));
  controlled.setVerifiedExecutionRecorder((request, evidence) => u4b.recordVerifiedExecution(request, evidence));
  controlled.setExecutionAnchorReader(prefix => u4b.verifiedExecutionAnchors(prefix));
  controlled.setExactRequestValidator(async request => { await u4b.assertApprovedRequestExact(request); });
  controlled.setPreExecuteValidator((request, maximum) => u4b.revalidateBeforePost(request, maximum));
  controlled.setFinalPostAdmissionFence((request, maximum) => u4b.acquireFinalPostAdmission(request, maximum));
  controlled.setU4bControlAvailable(true);
}
