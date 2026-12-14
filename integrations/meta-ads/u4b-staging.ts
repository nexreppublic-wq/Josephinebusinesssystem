import { randomUUID } from "node:crypto";

import { buildAdExecutionRequest, materializeAdCreate, type HumanApprovedAdConfiguration } from "./write-execution/ad-execution.js";
import { buildAdSetExecutionRequest, materializeAdSetCreate, type AdSetConfigurationDraft, type AdSetFieldAuthority } from "./write-execution/adset-execution.js";
import { buildCampaignExecutionRequest, materializeCampaignCreate, type HumanApprovedCampaignConfiguration } from "./write-execution/campaign-execution.js";
import { computeMetaExecutionAuthorizationDigest, type AdsPlanApprovalBinding, type JsonValue,
  type MetaExecutionAuthorization, type MetaExecutionConfigurationInput, type MetaParentObjectIds,
  type MetaWriteConnectionBinding } from "./write-execution/contracts.js";
import type { OwnerMetaAdsControlledWriteManager } from "./owner-controlled-write.js";
import { U4bApprovedPlanResolver, type U4bApprovedPlan } from "./u4b-approved-plan.js";
import { U4B_REQUEST_ACTIONS, U4B_TEMPLATE_PARENT_ADSET_ID, U4B_TEMPLATE_PARENT_CAMPAIGN_ID, U4bMvpError, u4bDraftHasRegionalIdentity,
  type U4bDraft, type U4bDraftSet, type U4bLanguage, type U4bMvpManager, type U4bRequestAction,
  type U4bRequestTemplate } from "./u4b-mvp.js";

export class U4bStagingError extends Error {
  constructor(readonly code: string) { super("U4b staging rejected the operation."); this.name = "U4bStagingError"; }
}
function fail(code: string): never { throw new U4bStagingError(code); }

type AccountTriple = Pick<MetaWriteConnectionBinding, "connectionId" | "adAccountId" | "graphVersion">;
type Parents = { campaignId: string | null; adSetId: string | null };

function approval(plan: U4bApprovedPlan): AdsPlanApprovalBinding {
  return { approvalType: "ADS_PLAN_APPROVAL", approvalId: plan.adsPlanApprovalId, adsOutputId: plan.adsOutputId,
    adsOutputVersion: plan.adsOutputVersion, approvedBy: plan.approvedBy, approvedAt: plan.approvedAt, status: "APPROVED" };
}
function provenance(plan: U4bApprovedPlan) {
  return { classification: "HUMAN_APPROVED" as const, authority: plan.adsPlanApprovalId, approvedBy: plan.approvedBy,
    approvedAt: plan.approvedAt, sourceEvidence: `database:approvals/${plan.adsPlanApprovalId}` };
}
function authority(plan: U4bApprovedPlan, label: string): AdSetFieldAuthority {
  return { classification: "HUMAN_APPROVED", authority: `${plan.adsPlanApprovalId}:${label}`, approvedBy: plan.approvedBy,
    approvedAt: plan.approvedAt, sourceEvidence: `database:approvals/${plan.adsPlanApprovalId}` };
}
function approved<T extends JsonValue>(plan: U4bApprovedPlan, label: string, value: T) {
  return { state: "APPROVED" as const, value, authority: authority(plan, label) };
}
function omitted(plan: U4bApprovedPlan, label: string) {
  return { state: "APPROVED_OMISSION" as const, value: null, authority: authority(plan, label) };
}

function campaignConfiguration(plan: U4bApprovedPlan, draft: U4bDraft, account: AccountTriple): HumanApprovedCampaignConfiguration {
  return { binding: { schemaVersion: "1.0.0",
    internalCampaignId: `u4b-${draft.language}-${plan.taskId}`, taskId: plan.taskId,
    adsOutput: { id: plan.adsOutputId, version: plan.adsOutputVersion },
    activeBrain: { versionId: plan.activeBrainVersionId, digestSha256: plan.activeBrainDigestSha256 },
    adsPlanApprovalId: plan.adsPlanApprovalId, adAccountId: account.adAccountId, campaignName: draft.campaign.name,
    objective: draft.campaign.objective, status: "PAUSED", specialAdCategories: draft.campaign.specialAdCategories,
    isAdSetBudgetSharingEnabled: false, campaignBudgetUsed: true, provenance: provenance(plan) },
    connection: { connectionId: account.connectionId, adAccountId: account.adAccountId, graphVersion: account.graphVersion },
    planApproval: approval(plan), campaignContext: { cta: "LEARN_MORE", destination: draft.destinationUrl,
      schedule: structuredClone(draft.schedule), dailyBudgetMinorUnits: draft.effectiveDailyBudgetMinorUnits,
      trackingLimitation: "U4b Owner-approved CBO Campaign CREATE only; PAUSED; no activation or automatic retry." } };
}

function adSetConfiguration(plan: U4bApprovedPlan, draft: U4bDraft, account: AccountTriple, campaignId: string): AdSetConfigurationDraft {
  return { schemaVersion: "1.0.0", internalAdSetId: `u4b-${draft.idempotencyKey.slice(0, 32)}-adset`,
    realCampaignId: campaignId, taskId: plan.taskId, adsOutput: { id: plan.adsOutputId, version: plan.adsOutputVersion },
    activeBrain: { versionId: plan.activeBrainVersionId, digestSha256: plan.activeBrainDigestSha256 },
    adsPlanApprovalId: plan.adsPlanApprovalId, adAccountId: account.adAccountId, adSetName: draft.adSet.name,
    optimizationGoal: draft.adSet.optimizationGoal, billingEvent: draft.adSet.billingEvent,
    bidStrategy: draft.adSet.bidStrategy, bidAmount: omitted(plan, "bid-amount"),
    // NO-DEST: never send destination_type, also for drafts that stored "WEBSITE" (Owner 11/09).
    destinationType: null,
    baseTargeting: { countries: [], customLocations: draft.adSet.targeting.custom_locations,
      ageMin: draft.adSet.targeting.age_min, ageMax: draft.adSet.targeting.age_max, genders: draft.adSet.targeting.genders,
      customAudiences: draft.adSet.targeting.custom_audiences,
      excludedCustomAudiences: draft.adSet.targeting.excluded_custom_audiences,
      publisherPlatforms: draft.adSet.targeting.publisher_platforms },
    budgetBoundary: { currency: "MYR", maximumDailyMinorUnits: draft.effectiveDailyBudgetMinorUnits,
      maximumLifetimeMinorUnits: null, spendAuthorized: false },
    decisions: { budgetType: approved(plan, "budget-type", "CAMPAIGN_CBO"),
      budgetMinorUnits: approved(plan, "budget-amount", 0), startTime: approved(plan, "schedule-start", draft.schedule.startAt),
      endTime: approved(plan, "schedule-end", draft.schedule.endAt),
      targetingAutomation: approved(plan, "targeting-automation", "DISABLED"),
      attributionSpec: omitted(plan, "attribution"), facebookPositions: approved(plan, "facebook-positions", ["feed"]),
      devicePlatforms: approved(plan, "device-platforms", ["mobile", "desktop"]),
      promotedObject: approved(plan, "promoted-object", draft.adSet.promotedObject) },
    status: "PAUSED", provenance: provenance(plan),
    // REGIONAL-ID: the Malaysia advertiser and payer from the draft (Meta 3858634 without them).
    ...(draft.adSet.regionalRegulation ? { regionalRegulation: structuredClone(draft.adSet.regionalRegulation) } : {}),
    connection: { connectionId: account.connectionId, adAccountId: account.adAccountId, graphVersion: account.graphVersion },
    planApproval: approval(plan), campaignContext: { cta: "LEARN_MORE", destination: draft.destinationUrl,
      trackingLimitation: "U4b Owner-approved Ad Set CREATE only; inherits CBO; PAUSED; no activation or automatic retry." } };
}

function adConfiguration(plan: U4bApprovedPlan, draft: U4bDraft, account: AccountTriple,
  campaignId: string, adSetId: string): HumanApprovedAdConfiguration {
  return { schemaVersion: "1.0.0", internalAdId: `u4b-${draft.idempotencyKey.slice(0, 32)}-ad`, taskId: plan.taskId,
    adsOutput: { id: plan.adsOutputId, version: plan.adsOutputVersion },
    activeBrain: { versionId: plan.activeBrainVersionId, digestSha256: plan.activeBrainDigestSha256 },
    adsPlanApprovalId: plan.adsPlanApprovalId, adAccountId: account.adAccountId,
    realCampaignId: campaignId, realAdSetId: adSetId, realCreativeId: draft.ad.existingCreativeId,
    adName: draft.ad.name, status: "PAUSED", provenance: provenance(plan),
    connection: { connectionId: account.connectionId, adAccountId: account.adAccountId, graphVersion: account.graphVersion },
    planApproval: approval(plan), adContext: { cta: "LEARN_MORE", destination: draft.destinationUrl,
      schedule: structuredClone(draft.schedule), trackingLimitation: "U4b Owner-approved existing-Creative Ad CREATE only; PAUSED; no activation or automatic retry." } };
}

/** Materializes one U4b write. Stage and draft approval share this single source of the request configuration. */
function materialize(plan: U4bApprovedPlan, draft: U4bDraft, account: AccountTriple, action: U4bRequestAction, parents: Parents, now: Date) {
  if (action === "CAMPAIGN_CREATE") return materializeCampaignCreate(campaignConfiguration(plan, draft, account));
  if (!parents.campaignId) fail("U4B_VERIFIED_CAMPAIGN_REQUIRED");
  if (action === "ADSET_CREATE") {
    const materialized = materializeAdSetCreate(adSetConfiguration(plan, draft, account, parents.campaignId), now);
    if (materialized.state !== "READY") fail("U4B_ADSET_NOT_READY");
    return materialized;
  }
  if (!parents.adSetId) fail("U4B_VERIFIED_ADSET_REQUIRED");
  return materializeAdCreate(adConfiguration(plan, draft, account, parents.campaignId, parents.adSetId));
}

/**
 * The exact request configuration of all six writes, frozen when the Owner approves the draft set.
 * Parents use fixed placeholders that only verified same-language lineage IDs may replace later.
 */
export function buildU4bRequestTemplates(set: U4bDraftSet, plan: U4bApprovedPlan, now: Date): U4bRequestTemplate[] {
  if (plan.taskId !== set.taskId || plan.adsOutputId !== set.adsOutputId || plan.adsPlanApprovalId !== set.adsPlanApprovalId) {
    fail("U4B_APPROVED_PACKAGE_NOT_FOUND");
  }
  const account: AccountTriple = { connectionId: set.accountBinding.connectionId, adAccountId: set.accountBinding.adAccountId,
    graphVersion: set.accountBinding.graphApiVersion };
  const placeholders: Parents = { campaignId: U4B_TEMPLATE_PARENT_CAMPAIGN_ID, adSetId: U4B_TEMPLATE_PARENT_ADSET_ID };
  return set.drafts.flatMap(draft => U4B_REQUEST_ACTIONS.map(action => ({ language: draft.language, action,
    configuration: structuredClone(materialize(plan, draft, account, action, placeholders, now).configurationInput) as MetaExecutionConfigurationInput })));
}

export type U4bApprovedPlanSource = Pick<U4bApprovedPlanResolver, "list">;

/** The original human-approved Ads plan of a draft set (database approval), or fail closed. */
export async function resolveU4bApprovedPlan(plans: U4bApprovedPlanSource, set: U4bDraftSet): Promise<U4bApprovedPlan> {
  const plan = (await plans.list()).find(value => value.taskId === set.taskId && value.adsOutputId === set.adsOutputId
    && value.adsPlanApprovalId === set.adsPlanApprovalId);
  if (!plan) fail("U4B_APPROVED_PACKAGE_NOT_FOUND");
  return plan;
}

/**
 * The authoritative template rebuilder: immutable draft set + original approved plan through the same
 * materializer that Stage uses. Draft approval and every admission check use only this rebuild.
 */
export function u4bAuthoritativeTemplateRebuilder(plans: U4bApprovedPlanSource, now: () => Date = () => new Date()) {
  return async (set: U4bDraftSet): Promise<U4bRequestTemplate[]> =>
    buildU4bRequestTemplates(set, await resolveU4bApprovedPlan(plans, set), now());
}

export class U4bStagingAdapter {
  readonly plans: U4bApprovedPlanResolver;
  constructor(readonly manager: U4bMvpManager, readonly controlled: OwnerMetaAdsControlledWriteManager,
    readonly ownerActor: string, readonly now: () => Date = () => new Date(), plans?: U4bApprovedPlanResolver) {
    this.plans = plans ?? new U4bApprovedPlanResolver(controlled.database, controlled.vault);
  }

  private async planFor(set: U4bDraftSet): Promise<U4bApprovedPlan> {
    return resolveU4bApprovedPlan(this.plans, set);
  }

  /** Owner approval of the bilingual drafts; the manager rebuilds and freezes the six request templates itself. */
  async approveDraftSet(draftSetId: string, confirmation: string) {
    return this.manager.approveDraftSet(draftSetId, this.ownerActor, confirmation);
  }

  async stage(input: { draftSetId: string; language: U4bLanguage; action: "CAMPAIGN_CREATE" | "ADSET_CREATE" | "AD_CREATE"; confirmation: string }) {
    return (await this.stageChecked(input)).proposal;
  }

  /** PAGE-CHECK: stage() plus the page result for AD_CREATE (null for the other actions), so the page can warn. */
  async stageChecked(input: { draftSetId: string; language: U4bLanguage; action: "CAMPAIGN_CREATE" | "ADSET_CREATE" | "AD_CREATE"; confirmation: string }) {
    if (input.confirmation !== `STAGE U4B PAUSED ${input.action} ${input.draftSetId} ${input.language.toUpperCase()}`) fail("U4B_STAGE_CONFIRMATION_REQUIRED");
    const set = await this.manager.draftSet(input.draftSetId), draftApproval = await this.manager.draftApproval(input.draftSetId);
    this.manager.assertApprovalBinding(set, draftApproval);
    const draft = set.drafts.find(value => value.language === input.language); if (!draft) fail("U4B_DRAFT_LANGUAGE_INVALID");
    // FIX7: drafts made before FIX7 (budget-sharing flag true) are never staged; regenerate and re-approve.
    if (draft.campaign.isAdSetBudgetSharingEnabled !== false) fail("U4B_DRAFT_REGENERATE_REQUIRED_FIX7");
    // CBO-BID: drafts made before CBO-BID (no explicit Campaign bid strategy) are never staged; regenerate and re-approve.
    if (draft.campaign.bidStrategy !== "LOWEST_COST_WITHOUT_CAP") fail("U4B_DRAFT_REGENERATE_REQUIRED_CBO_BID");
    // REGIONAL-ID: drafts made before REGIONAL-ID (no Malaysia advertiser / payer) are never staged; regenerate and re-approve.
    if (!u4bDraftHasRegionalIdentity(draft)) fail("U4B_DRAFT_REGENERATE_REQUIRED_REGIONAL_ID");
    const plan = await this.planFor(set);
    const control = await this.controlled.status();
    await this.manager.revalidateDraft({ set, draft, currentControlMaximumDailyMinorUnits: control.maximumDailyMinorUnits });
    const connection = await this.controlled.writeConnection();
    if (connection.connectionId !== set.accountBinding.connectionId || connection.adAccountId !== set.accountBinding.adAccountId
      || connection.graphVersion !== set.accountBinding.graphApiVersion) fail("U4B_CURRENT_ACCOUNT_BINDING_DRIFT");
    let parents: Parents = { campaignId: null, adSetId: null };
    if (input.action !== "CAMPAIGN_CREATE") {
      const lineage = await this.controlled.verifiedLineageFor(plan.taskId, plan.adsOutputId, draft.idempotencyKey);
      if (!lineage.campaignId) fail("U4B_VERIFIED_CAMPAIGN_REQUIRED");
      if (input.action === "AD_CREATE" && !lineage.adSetId) fail("U4B_VERIFIED_ADSET_REQUIRED");
      parents = { campaignId: lineage.campaignId, adSetId: input.action === "AD_CREATE" ? lineage.adSetId : null };
    }
    // PAGE-CHECK (Owner 2026-11-10): before an Ad is staged, read-only GET whether the Creative's page has ADVERTISE.
    // Missing -> nothing is staged, no write is spent. The GET failing only warns.
    const pageCheck = input.action === "AD_CREATE" ? await this.manager.pageAdvertiseCheck([{
      field: input.language === "zh" ? "creativeZh.id" : "creativeEn.id", creativeId: draft.ad.existingCreativeId }]) : null;
    if (pageCheck?.state === "SCOPE_MISSING") fail("U4B_TOKEN_PAGE_SCOPE_REQUIRED");
    if (pageCheck?.state === "MISSING") fail("U4B_PAGE_ADVERTISE_PERMISSION_REQUIRED");
    const request = this.build(plan, draft, connection, input.action, parents);
    // controlled.stage() re-checks the request against the template frozen at approval (exact digest).
    return { proposal: await this.controlled.stage(request, this.approvalSummary(draft, request)), pageCheck };
  }

  private build(plan: U4bApprovedPlan, draft: U4bDraft, connection: MetaWriteConnectionBinding, action: U4bRequestAction, parents: Parents) {
    // One clock reading for materialization, the authorization window and the request check (FIX6).
    const now = this.now(), materialized = materialize(plan, draft, connection, action, parents, now);
    const authorization = this.authorization({ plan, draft, action, connection,
      configurationDigestSha256: materialized.configurationDigestSha256,
      parentObjectIds: materialized.configurationInput.parentObjectIds }, now);
    if (action === "CAMPAIGN_CREATE") {
      return buildCampaignExecutionRequest(materialized as ReturnType<typeof materializeCampaignCreate>, connection, authorization, now);
    }
    if (action === "ADSET_CREATE") {
      return buildAdSetExecutionRequest(materialized as Extract<ReturnType<typeof materializeAdSetCreate>, { state: "READY" }>,
        connection, authorization, now);
    }
    return buildAdExecutionRequest(materialized as ReturnType<typeof materializeAdCreate>, connection, authorization, now);
  }

  private approvalSummary(draft: U4bDraft, request: import("./write-execution/contracts.js").MetaExecutionRequest) {
    return { language: draft.language, names: { campaign: draft.campaign.name, adSet: draft.adSet.name, ad: draft.ad.name },
      accountId: draft.accountBinding.adAccountId, parents: structuredClone(request.parentObjectIds),
      objective: draft.campaign.objective, conversionLocation: draft.conversionLocation,
      destination: draft.destinationUrl, pixel: structuredClone(draft.adSet.promotedObject),
      locations: structuredClone(draft.adSet.targeting.custom_locations), age: { min: draft.adSet.targeting.age_min, max: draft.adSet.targeting.age_max },
      genders: structuredClone(draft.adSet.targeting.genders), audiences: {
        included: structuredClone(draft.adSet.targeting.custom_audiences),
        excluded: structuredClone(draft.adSet.targeting.excluded_custom_audiences) },
      creative: { id: draft.ad.existingCreativeId, actualUrl: draft.ad.creativeEvidence.destinationUrl,
        actualCta: draft.ad.creativeEvidence.cta, copySha256: draft.ad.creativeEvidence.copySha256 },
      budget: { dailyMinorUnits: draft.effectiveDailyBudgetMinorUnits, currency: "MYR", mode: "CAMPAIGN_CBO" },
      ...(draft.adSet.regionalRegulation ? { advertiserAndPayer: structuredClone(draft.adSet.regionalRegulation) } : {}),
      startAt: draft.schedule.startAt, endAt: draft.schedule.endAt, status: "PAUSED" };
  }

  private authorization(input: { plan: U4bApprovedPlan; draft: U4bDraft; action: MetaExecutionAuthorization["action"];
    connection: MetaWriteConnectionBinding; configurationDigestSha256: string; parentObjectIds: MetaParentObjectIds }, now: Date) {
    const authorizedAt = now, expiresAt = new Date(authorizedAt.getTime() + 14 * 60_000);
    const body: Omit<MetaExecutionAuthorization, "authorizationDigestSha256"> = { approvalType: "META_EXECUTION_AUTHORIZATION",
      authorizationId: randomUUID(), purpose: "CREATE_NON_DELIVERING", taskId: input.plan.taskId,
      adsOutputId: input.plan.adsOutputId, adsOutputVersion: input.plan.adsOutputVersion,
      brainVersionId: input.plan.activeBrainVersionId, brainDigestSha256: input.plan.activeBrainDigestSha256,
      connectionId: input.connection.connectionId, adAccountId: input.connection.adAccountId, action: input.action,
      configurationDigestSha256: input.configurationDigestSha256, parentObjectIds: structuredClone(input.parentObjectIds),
      idempotencyKey: `${input.draft.idempotencyKey}:${input.action}`, authorizedBy: this.ownerActor,
      authorizedAt: authorizedAt.toISOString(), notBefore: authorizedAt.toISOString(), expiresAt: expiresAt.toISOString(),
      singleUse: true, automaticRetryAllowed: false };
    return { ...body, authorizationDigestSha256: computeMetaExecutionAuthorizationDigest(body) };
  }
}

export function u4bStagingFailureCode(error: unknown): string {
  if (error instanceof U4bStagingError || error instanceof U4bMvpError) return error.code;
  const value = error instanceof Error ? ("code" in error ? String((error as { code?: unknown }).code ?? "") : error.message) : "";
  return /^[A-Z0-9_]{3,100}$/.test(value) ? value : "U4B_STAGE_REJECTED";
}
