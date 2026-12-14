import { randomUUID } from "node:crypto";

import { AdsSetupPackagePayloadV1Schema } from "../../agents/ads-specialist/output-schema/v1/ads-setup-package.schema.js";
import type { ApplicationDatabase } from "../../database/database.js";
import { OwnerMetaAdsControlledWriteError, type OwnerMetaAdsControlledWriteManager } from "./owner-controlled-write.js";
import {
  buildAdExecutionRequest,
  materializeAdCreate,
  type HumanApprovedAdConfiguration,
} from "./write-execution/ad-execution.js";
import {
  buildAdSetExecutionRequest,
  materializeAdSetCreate,
  type AdSetConfigurationDraft,
  type AdSetFieldAuthority,
} from "./write-execution/adset-execution.js";
import {
  buildCampaignExecutionRequest,
  materializeCampaignCreate,
  type HumanApprovedCampaignConfiguration,
} from "./write-execution/campaign-execution.js";
import {
  computeMetaExecutionAuthorizationDigest,
  type AdsPlanApprovalBinding,
  type JsonValue,
  type MetaExecutionAuthorization,
  type MetaExecutionRequest,
  type MetaParentObjectIds,
  type MetaWriteConnectionBinding,
} from "./write-execution/contracts.js";

const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/;
const META_ID = /^\d{1,40}$/;
const SHA256 = /^[a-f0-9]{64}$/;
const CAMPAIGN_OBJECTIVE = /^OUTCOME_[A-Z_]{2,80}$/;
const DELIVERY_VALUE = /^[A-Z][A-Z0-9_]{1,79}$/;

export type OwnerMetaAdsEligiblePlan = {
  taskId: string;
  campaignId: string;
  campaignName: string;
  adsOutputId: string;
  adsOutputVersion: string;
  adsPlanApprovalId: string;
  approvedBy: string;
  activeBrainVersionId: string;
  activeBrainDigestSha256: string;
  approvedAt: string;
};

export type OwnerMetaAdsStageInput = {
  action: "CAMPAIGN_CREATE" | "ADSET_CREATE" | "AD_CREATE";
  taskId: string;
  confirmation: string;
  name: string;
  destination: string;
  cta: string;
  startAt: string;
  endAt: string;
  objective?: string;
  dailyBudgetMyr?: string;
  country?: string;
  ageMin?: number;
  ageMax?: number;
  optimizationGoal?: string;
  billingEvent?: string;
  bidStrategy?: string;
  realCreativeId?: string;
};

type PlanRow = {
  taskId: string;
  campaignId: string;
  campaignName: string;
  taskStatus: string;
  adsOutputId: string;
  payload: unknown;
  adsPlanApprovalId: string;
  approvedBy: unknown;
  approvedAt: string | Date;
  traceBrainVersionId: string;
  activeBrainVersionId: string;
  activeBrainDigestSha256: string;
  workspaceId: string;
  companyId: string;
};

export class OwnerMetaAdsStagingError extends Error {
  constructor(readonly code: string) {
    super("Owner Meta Ads proposal staging was rejected by a deterministic safety contract.");
    this.name = "OwnerMetaAdsStagingError";
  }
}

function fail(code: string): never { throw new OwnerMetaAdsStagingError(code); }
function iso(value: string | Date, code: string): string {
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime())) fail(code);
  return parsed.toISOString();
}
function text(value: string, code: string, maximum = 255): string {
  const normalized = value.trim();
  if (!normalized || normalized !== value || normalized.length > maximum) fail(code);
  return normalized;
}
function https(value: string): string {
  let parsed: URL;
  try { parsed = new URL(value); } catch { fail("OWNER_META_STAGE_DESTINATION_INVALID"); }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.hash) fail("OWNER_META_STAGE_DESTINATION_INVALID");
  return parsed.toString();
}
function actorId(value: unknown): string {
  const id = value && typeof value === "object" && !Array.isArray(value)
    ? String((value as Record<string, unknown>).id ?? "") : "";
  if (!SAFE_ID.test(id)) fail("OWNER_META_STAGE_PLAN_APPROVAL_INVALID");
  return id;
}

export class OwnerMetaAdsStagingAdapter {
  constructor(
    readonly database: ApplicationDatabase,
    readonly controlled: OwnerMetaAdsControlledWriteManager,
    readonly ownerActor: string,
    readonly now: () => Date = () => new Date(),
  ) {
    if (!SAFE_ID.test(ownerActor)) fail("OWNER_META_STAGE_ACTOR_INVALID");
  }

  async eligiblePlans(): Promise<OwnerMetaAdsEligiblePlan[]> {
    const rows = await this.database.query<PlanRow>(
      `SELECT t.id::text AS "taskId",t.campaign_id::text AS "campaignId",c.name AS "campaignName",
        t.status AS "taskStatus",o.id::text AS "adsOutputId",o.payload,
        a.id::text AS "adsPlanApprovalId",a.decided_by AS "approvedBy",a.decided_at AS "approvedAt",
        trace.company_brain_version_id::text AS "traceBrainVersionId",
        brain.id::text AS "activeBrainVersionId",activation.brain_digest AS "activeBrainDigestSha256",
        activation.workspace_id::text AS "workspaceId",activation.company_id::text AS "companyId"
       FROM tasks t
       JOIN campaigns c ON c.id=t.campaign_id
       JOIN agent_outputs o ON o.task_id=t.id AND o.campaign_id=t.campaign_id
       JOIN approvals a ON a.subject_type='AGENT_OUTPUT' AND a.subject_id=o.id
        AND a.campaign_id=o.campaign_id AND a.status='APPROVED'
       JOIN agent_run_context_traces trace ON trace.agent_run_id=o.agent_run_id
       JOIN company_brain_versions brain ON brain.id=trace.company_brain_version_id AND brain.status='ACTIVE'
       JOIN portable_company_brain_activations activation ON activation.brain_version_id=brain.id
       JOIN meta_workspaces workspace ON workspace.id=activation.workspace_id AND workspace.deployment_default=true
       WHERE t.assigned_agent_id='ads-specialist' AND o.agent_id='ads-specialist'
        AND o.output_type='ads-setup-package' AND t.status<>'CANCELLED'
        AND c.status<>'CANCELLED' AND COALESCE(c.metadata->>'cleanupArchived','false')<>'true'
       ORDER BY o.created_at DESC,a.decided_at DESC,o.id`,
    );
    const result: OwnerMetaAdsEligiblePlan[] = [], seen = new Set<string>();
    for (const row of rows.rows) {
      if (seen.has(row.taskId)) continue;
      const parsed = AdsSetupPackagePayloadV1Schema.safeParse(row.payload);
      if (!parsed.success || parsed.data.launchPreparation.readiness !== "READY_FOR_HUMAN_REVIEW"
        || parsed.data.launchPreparation.checklist.some(item => item.status === "BLOCKED")) continue;
      if (row.traceBrainVersionId !== row.activeBrainVersionId
        || row.workspaceId !== this.controlled.vault.binding.workspaceId
        || row.companyId !== this.controlled.vault.binding.companyId
        || row.activeBrainVersionId !== this.controlled.vault.binding.activeVersionId
        || !SHA256.test(row.activeBrainDigestSha256)) continue;
      actorId(row.approvedBy);
      result.push({ taskId: row.taskId, campaignId: row.campaignId, campaignName: row.campaignName,
        adsOutputId: row.adsOutputId, adsOutputVersion: parsed.data.contractVersion,
        adsPlanApprovalId: row.adsPlanApprovalId, approvedBy: actorId(row.approvedBy), activeBrainVersionId: row.activeBrainVersionId,
        activeBrainDigestSha256: row.activeBrainDigestSha256, approvedAt: iso(row.approvedAt, "OWNER_META_STAGE_PLAN_APPROVAL_INVALID") });
      seen.add(row.taskId);
    }
    return result;
  }

  async stage(input: OwnerMetaAdsStageInput) {
    if (input.confirmation !== `STAGE PAUSED META ${input.action} ${input.taskId}`) fail("OWNER_META_STAGE_CONFIRMATION_REQUIRED");
    const plan = (await this.eligiblePlans()).find(value => value.taskId === input.taskId);
    if (!plan) fail("OWNER_META_STAGE_ELIGIBLE_PLAN_NOT_FOUND");
    if ((await this.controlled.proposals()).some(value => value.taskId === plan.taskId && value.action === input.action)) {
      fail("OWNER_META_STAGE_ACTION_ALREADY_EXISTS");
    }
    const connection = await this.controlled.writeConnection();
    const request = input.action === "CAMPAIGN_CREATE" ? this.campaign(plan, connection, input)
      : input.action === "ADSET_CREATE" ? await this.adSet(plan, connection, input)
      : await this.ad(plan, connection, input);
    return this.controlled.stage(request);
  }

  private approval(plan: OwnerMetaAdsEligiblePlan): AdsPlanApprovalBinding {
    return { approvalType: "ADS_PLAN_APPROVAL", approvalId: plan.adsPlanApprovalId,
      adsOutputId: plan.adsOutputId, adsOutputVersion: plan.adsOutputVersion,
      approvedBy: plan.approvedBy, approvedAt: plan.approvedAt, status: "APPROVED" };
  }

  private provenance(plan: OwnerMetaAdsEligiblePlan) {
    return { classification: "HUMAN_APPROVED" as const, authority: plan.adsPlanApprovalId,
      approvedBy: plan.approvedBy, approvedAt: plan.approvedAt,
      sourceEvidence: `database:approvals/${plan.adsPlanApprovalId}` };
  }

  private authorization(request: Omit<MetaExecutionAuthorization, "authorizationDigestSha256">): MetaExecutionAuthorization {
    return { ...request, authorizationDigestSha256: computeMetaExecutionAuthorizationDigest(request) };
  }

  private authorizationFor(input: { plan: OwnerMetaAdsEligiblePlan; connection: MetaWriteConnectionBinding;
    action: MetaExecutionAuthorization["action"]; configurationDigestSha256: string; parentObjectIds: MetaParentObjectIds }) {
    const authorizedAt = this.now(), expiresAt = new Date(authorizedAt.getTime() + 14 * 60_000);
    return this.authorization({ approvalType: "META_EXECUTION_AUTHORIZATION", authorizationId: randomUUID(),
      purpose: "CREATE_NON_DELIVERING", taskId: input.plan.taskId, adsOutputId: input.plan.adsOutputId,
      adsOutputVersion: input.plan.adsOutputVersion, brainVersionId: input.plan.activeBrainVersionId,
      brainDigestSha256: input.plan.activeBrainDigestSha256, connectionId: input.connection.connectionId,
      adAccountId: input.connection.adAccountId, action: input.action,
      configurationDigestSha256: input.configurationDigestSha256, parentObjectIds: structuredClone(input.parentObjectIds),
      idempotencyKey: randomUUID(), authorizedBy: this.ownerActor, authorizedAt: authorizedAt.toISOString(),
      notBefore: authorizedAt.toISOString(), expiresAt: expiresAt.toISOString(), singleUse: true,
      automaticRetryAllowed: false });
  }

  private common(input: OwnerMetaAdsStageInput) {
    const startAt = iso(input.startAt, "OWNER_META_STAGE_SCHEDULE_INVALID");
    const endAt = iso(input.endAt, "OWNER_META_STAGE_SCHEDULE_INVALID");
    if (Date.parse(endAt) <= Date.parse(startAt)) fail("OWNER_META_STAGE_SCHEDULE_INVALID");
    return { name: text(input.name, "OWNER_META_STAGE_NAME_INVALID"), destination: https(input.destination),
      cta: text(input.cta, "OWNER_META_STAGE_CTA_INVALID", 80), startAt, endAt };
  }

  private campaign(plan: OwnerMetaAdsEligiblePlan, connection: MetaWriteConnectionBinding, input: OwnerMetaAdsStageInput) {
    const common = this.common(input), objective = input.objective ?? "";
    if (!CAMPAIGN_OBJECTIVE.test(objective)) fail("OWNER_META_STAGE_OBJECTIVE_INVALID");
    const configuration: HumanApprovedCampaignConfiguration = { binding: { schemaVersion: "1.0.0",
      internalCampaignId: `student-${plan.campaignId}`, taskId: plan.taskId,
      adsOutput: { id: plan.adsOutputId, version: plan.adsOutputVersion },
      activeBrain: { versionId: plan.activeBrainVersionId, digestSha256: plan.activeBrainDigestSha256 },
      adsPlanApprovalId: plan.adsPlanApprovalId, adAccountId: connection.adAccountId,
      campaignName: common.name, objective, status: "PAUSED", specialAdCategories: [],
      isAdSetBudgetSharingEnabled: false, campaignBudgetUsed: false, provenance: this.provenance(plan) },
      connection: { connectionId: connection.connectionId, adAccountId: connection.adAccountId, graphVersion: connection.graphVersion },
      planApproval: this.approval(plan), campaignContext: { cta: common.cta, destination: common.destination,
        schedule: { startAt: common.startAt, endAt: common.endAt },
        trackingLimitation: "Owner-approved Campaign CREATE only; PAUSED; no delivery, activation or spend." } };
    const materialized = materializeCampaignCreate(configuration);
    return buildCampaignExecutionRequest(materialized, connection, this.authorizationFor({ plan, connection,
      action: "CAMPAIGN_CREATE", configurationDigestSha256: materialized.configurationDigestSha256,
      parentObjectIds: materialized.configurationInput.parentObjectIds }), this.now());
  }

  private approved<T extends JsonValue>(value: T, plan: OwnerMetaAdsEligiblePlan, label: string) {
    const authority: AdSetFieldAuthority = { classification: "HUMAN_APPROVED", authority: `${plan.adsPlanApprovalId}:${label}`,
      approvedBy: plan.approvedBy, approvedAt: plan.approvedAt, sourceEvidence: `database:approvals/${plan.adsPlanApprovalId}` };
    return { state: "APPROVED" as const, value, authority };
  }

  private omitted<T extends JsonValue>(plan: OwnerMetaAdsEligiblePlan, label: string) {
    const authority: AdSetFieldAuthority = { classification: "HUMAN_APPROVED", authority: `${plan.adsPlanApprovalId}:${label}`,
      approvedBy: plan.approvedBy, approvedAt: plan.approvedAt, sourceEvidence: `database:approvals/${plan.adsPlanApprovalId}` };
    return { state: "APPROVED_OMISSION" as const, value: null, authority };
  }

  private async adSet(plan: OwnerMetaAdsEligiblePlan, connection: MetaWriteConnectionBinding, input: OwnerMetaAdsStageInput) {
    const common = this.common(input), lineage = await this.controlled.verifiedLineage(plan.taskId, plan.adsOutputId);
    if (!lineage.campaignId) fail("OWNER_META_STAGE_VERIFIED_CAMPAIGN_REQUIRED");
    const myr = input.dailyBudgetMyr ?? "";
    if (!/^\d+(?:\.\d{1,2})?$/.test(myr)) fail("OWNER_META_STAGE_BUDGET_INVALID");
    const dailyMinorUnits = Math.round(Number(myr) * 100);
    if (!Number.isSafeInteger(dailyMinorUnits) || dailyMinorUnits <= 0 || dailyMinorUnits > 1_000) fail("OWNER_META_STAGE_BUDGET_INVALID");
    const country = input.country ?? "", optimizationGoal = input.optimizationGoal ?? "", billingEvent = input.billingEvent ?? "",
      bidStrategy = input.bidStrategy ?? "";
    if (!/^[A-Z]{2}$/.test(country) || !DELIVERY_VALUE.test(optimizationGoal)
      || !DELIVERY_VALUE.test(billingEvent) || !DELIVERY_VALUE.test(bidStrategy)) fail("OWNER_META_STAGE_DELIVERY_INVALID");
    if (!Number.isSafeInteger(input.ageMin) || !Number.isSafeInteger(input.ageMax)) fail("OWNER_META_STAGE_TARGETING_INVALID");
    const configuration: AdSetConfigurationDraft = { schemaVersion: "1.0.0", internalAdSetId: randomUUID(),
      realCampaignId: lineage.campaignId, taskId: plan.taskId,
      adsOutput: { id: plan.adsOutputId, version: plan.adsOutputVersion },
      activeBrain: { versionId: plan.activeBrainVersionId, digestSha256: plan.activeBrainDigestSha256 },
      adsPlanApprovalId: plan.adsPlanApprovalId, adAccountId: connection.adAccountId, adSetName: common.name,
      optimizationGoal, billingEvent, bidStrategy, bidAmount: this.omitted(plan, "bid-amount"), destinationType: "WEBSITE",
      baseTargeting: { countries: [country], ageMin: input.ageMin!, ageMax: input.ageMax!, publisherPlatforms: ["facebook"] },
      budgetBoundary: { currency: "MYR", maximumDailyMinorUnits: 1_000, maximumLifetimeMinorUnits: null, spendAuthorized: false },
      decisions: { budgetType: this.approved("DAILY", plan, "budget-type"),
        budgetMinorUnits: this.approved(dailyMinorUnits, plan, "budget-amount"),
        startTime: this.approved(common.startAt, plan, "schedule-start"), endTime: this.approved(common.endAt, plan, "schedule-end"),
        targetingAutomation: this.approved("DISABLED", plan, "targeting-automation"),
        attributionSpec: this.omitted(plan, "attribution"), facebookPositions: this.approved(["feed"], plan, "facebook-positions"),
        devicePlatforms: this.approved(["mobile", "desktop"], plan, "device-platforms"),
        promotedObject: this.omitted(plan, "promoted-object") }, status: "PAUSED", provenance: this.provenance(plan),
      connection: { connectionId: connection.connectionId, adAccountId: connection.adAccountId, graphVersion: connection.graphVersion },
      planApproval: this.approval(plan), campaignContext: { cta: common.cta, destination: common.destination,
        trackingLimitation: "Owner-approved Ad Set CREATE only; PAUSED; MYR 10 maximum; no delivery, activation or spend." } };
    const materialized = materializeAdSetCreate(configuration, this.now());
    if (materialized.state !== "READY") fail("OWNER_META_STAGE_ADSET_NOT_READY");
    return buildAdSetExecutionRequest(materialized, connection, this.authorizationFor({ plan, connection,
      action: "ADSET_CREATE", configurationDigestSha256: materialized.configurationDigestSha256,
      parentObjectIds: materialized.configurationInput.parentObjectIds }), this.now());
  }

  private async ad(plan: OwnerMetaAdsEligiblePlan, connection: MetaWriteConnectionBinding, input: OwnerMetaAdsStageInput) {
    const common = this.common(input), lineage = await this.controlled.verifiedLineage(plan.taskId, plan.adsOutputId);
    if (!lineage.campaignId || !lineage.adSetId) fail("OWNER_META_STAGE_VERIFIED_ADSET_REQUIRED");
    const creativeId = input.realCreativeId ?? "";
    if (!META_ID.test(creativeId)) fail("OWNER_META_STAGE_REAL_CREATIVE_REQUIRED");
    const configuration: HumanApprovedAdConfiguration = { schemaVersion: "1.0.0", internalAdId: randomUUID(),
      taskId: plan.taskId, adsOutput: { id: plan.adsOutputId, version: plan.adsOutputVersion },
      activeBrain: { versionId: plan.activeBrainVersionId, digestSha256: plan.activeBrainDigestSha256 },
      adsPlanApprovalId: plan.adsPlanApprovalId, adAccountId: connection.adAccountId,
      realCampaignId: lineage.campaignId, realAdSetId: lineage.adSetId, realCreativeId: creativeId,
      adName: common.name, status: "PAUSED", provenance: this.provenance(plan),
      connection: { connectionId: connection.connectionId, adAccountId: connection.adAccountId, graphVersion: connection.graphVersion },
      planApproval: this.approval(plan), adContext: { cta: common.cta, destination: common.destination,
        schedule: { startAt: common.startAt, endAt: common.endAt },
        trackingLimitation: "Owner-approved Ad CREATE only; PAUSED; no delivery, activation or spend." } };
    const materialized = materializeAdCreate(configuration);
    return buildAdExecutionRequest(materialized, connection, this.authorizationFor({ plan, connection,
      action: "AD_CREATE", configurationDigestSha256: materialized.configurationDigestSha256,
      parentObjectIds: materialized.configurationInput.parentObjectIds }), this.now());
  }
}

export function ownerMetaAdsStageFailureCode(error: unknown): string {
  if (error instanceof OwnerMetaAdsStagingError || error instanceof OwnerMetaAdsControlledWriteError) return error.code;
  return "OWNER_META_STAGE_REJECTED";
}
