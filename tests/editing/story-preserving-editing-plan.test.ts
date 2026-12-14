import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import { buildBrandRenderProfile } from "../../core/editing/brand-render-profile.js";
import {
  buildEditingPackageFromApprovedPlan,
  createStoryPreservingEditingPlan,
  decideEditingPlan,
  plannedDurationSeconds,
} from "../../core/editing/story-preserving-editing-planner.js";
import { EditingPackageV1Schema } from "../../schemas/editing/v1/editing-package.schema.js";

const checksum = "a".repeat(64);

function sourceAsset(order: number, durationSeconds: number) {
  const assetId = randomUUID();
  const assetVersionId = randomUUID();
  return {
    assetId,
    assetVersionId,
    version: 1,
    checksumSha256: checksum,
    mediaType: "video/mp4" as const,
    storageReference: { adapter: "private-filesystem", objectKey: `media/${assetId}/${assetVersionId}.mp4` },
    rightsApprovalId: randomUUID(),
    sourceOrder: order,
    duration: {
      seconds: durationSeconds,
      evidence: { source: "FFPROBE" as const, reference: `asset-version:${assetVersionId}` },
    },
  };
}

function fixture(durations = [12, 12, 12]) {
  const creativePackageId = randomUUID();
  const sourceAssets = durations.map((duration, index) => sourceAsset(index + 1, duration));
  const renderProfile = buildBrandRenderProfile({
    companyName: "Portable Classroom Business",
    creativePackageId,
    companyBrainProjection: { profile: { displayName: "Portable Classroom Business" } },
    colors: { primary: "#123456", accent: "#ABCDEF" },
  });
  return {
    input: {
      planId: randomUUID(),
      approvalId: randomUUID(),
      campaignId: randomUUID(),
      creativePackage: { outputId: creativePackageId, contractVersion: "1.0.0" as const, revisionSequence: 1 },
      sourceAssets,
      transitionPolicy: { type: "FADE" as const, durationFrames: 8 },
      subtitleConfiguration: { enabled: true, language: "auto", whisperModel: "small" as const },
      render: { width: 1080, height: 1920, fps: 30, ctaText: "Start learning", ctaDurationSeconds: 1 },
      renderProfile,
      rightsAndConsentEvidence: {
        status: "VERIFIED" as const,
        assetApprovalIds: sourceAssets.map((asset) => asset.rightsApprovalId),
        notes: ["Every source is an approved RAW_VIDEO asset version."],
      },
    },
    sourceAssets,
  };
}

test("three approved 12-second clips remain full length and do not become a six-second fixture", () => {
  const { input, sourceAssets } = fixture();
  const plan = createStoryPreservingEditingPlan(input);
  assert.deepEqual(plan.clipOrder, sourceAssets.map((asset) => asset.assetVersionId));
  assert.deepEqual(plan.edl.map((entry) => entry.sourceInSeconds), [0, 0, 0]);
  assert.deepEqual(plan.edl.map((entry) => entry.sourceOutSeconds), [12, 12, 12]);
  assert.equal(plan.edl.length, 3);
  assert.ok(plannedDurationSeconds(plan) > 35);
  assert.notEqual(plannedDurationSeconds(plan), 6);
});

test("timeline uses only the declared fade overlap and preserves source order", () => {
  const { input, sourceAssets } = fixture([7.25, 12, 4.5]);
  const plan = createStoryPreservingEditingPlan(input);
  const overlap = 8 / 30;
  assert.equal(plan.edl[0]!.timelinePositionSeconds, 0);
  assert.ok(Math.abs(plan.edl[1]!.timelinePositionSeconds - (7.25 - overlap)) < 1e-9);
  assert.ok(Math.abs(plan.edl[2]!.timelinePositionSeconds - (7.25 + 12 - 2 * overlap)) < 1e-9);
  assert.deepEqual(plan.edl.map((entry) => entry.rawAssetVersionId), sourceAssets.map((asset) => asset.assetVersionId));
  assert.deepEqual(plan.edl.slice(1).map((entry) => entry.transition), [
    { type: "FADE", durationFrames: 8 },
    { type: "FADE", durationFrames: 8 },
  ]);
});

test("planner fails closed when actual source duration evidence is missing", () => {
  const { input } = fixture();
  const invalid = structuredClone(input) as typeof input & { sourceAssets: Array<Record<string, unknown>> };
  delete (invalid.sourceAssets[1]!.duration as Record<string, unknown>).evidence;
  assert.throws(() => createStoryPreservingEditingPlan(invalid), /evidence/);
});

test("pending or revision-requested plans cannot produce an EditingPackage", () => {
  const { input } = fixture();
  const pending = createStoryPreservingEditingPlan(input);
  const buildInput = {
    editingPackageId: randomUUID(),
    editingJobId: randomUUID(),
    productionApproval: { approvalId: randomUUID(), status: "APPROVED" as const, approvedBy: "creative-owner", approvedAt: "2026-10-02T10:00:00+08:00" },
    workspace: { jobDirectory: `storage/editing-jobs/${randomUUID()}` },
  };
  assert.throws(() => buildEditingPackageFromApprovedPlan(pending, buildInput), /Human approval/);
  assert.throws(() => decideEditingPlan(pending, { action: "REQUEST_REVISION", decidedBy: "human-owner", decidedAt: "2026-10-02T10:05:00+08:00", note: " " }), /revision instructions/);
  const revision = decideEditingPlan(pending, { action: "REQUEST_REVISION", decidedBy: "human-owner", decidedAt: "2026-10-02T10:05:00+08:00", note: "Use a cut instead of a fade." });
  assert.throws(() => buildEditingPackageFromApprovedPlan(revision, buildInput), /Human approval/);
});

test("Human approval converts the story-preserving plan into a valid EditingPackageV1", () => {
  const { input } = fixture();
  const pending = createStoryPreservingEditingPlan(input);
  const approved = decideEditingPlan(pending, {
    action: "APPROVE",
    decidedBy: "human-owner",
    decidedAt: "2026-10-02T10:05:00+08:00",
    note: "Approved without story changes.",
  });
  const pkg = buildEditingPackageFromApprovedPlan(approved, {
    editingPackageId: randomUUID(),
    editingJobId: randomUUID(),
    productionApproval: { approvalId: randomUUID(), status: "APPROVED", approvedBy: "creative-owner", approvedAt: "2026-10-02T10:00:00+08:00" },
    workspace: { jobDirectory: `storage/editing-jobs/${randomUUID()}` },
  });
  assert.deepEqual(EditingPackageV1Schema.parse(pkg), pkg);
  assert.equal(pkg.editingPlanApproval.status, "APPROVED");
  assert.equal(pkg.editingPlanApproval.planId, approved.planId);
  assert.deepEqual(pkg.clipOrder, approved.clipOrder);
});

test("Company Brain-derived branding stays portable and contains no legacy debug identity", () => {
  const { input } = fixture();
  const plan = createStoryPreservingEditingPlan(input);
  assert.equal(plan.renderProfile.companyName, "Portable Classroom Business");
  assert.match(plan.renderProfile.sources.companyBrainProjectionDigest!, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(plan), /NexRep|LESSON03|REAL MEDIA E2E|HUMAN REVIEW REQUIRED/i);
});
