import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";

import {
  AdsHumanInputResolutionEvidenceV1Schema,
  adsHumanFieldConflictTriggers,
  buildAdsAuthorizedHumanResolutions,
  createAdsHumanInputResolutionEvidence,
  definitiveAdsHumanResolutionConflicts,
} from "../../core/missing-input/ads-human-input-authority.js";
import { AdsHumanInputAuthorityError, MissingBusinessInputError, reconcileProviderAdsChecklist } from "../../core/agent-runtime/provider-request-boundary.js";
import { MissingInputService, reportedMissingFields } from "../../core/missing-input/missing-input.service.js";
import { AdsSpecialistRuntimeAdapter } from "../../core/agent-runtime/adapters/ads-specialist-runtime.adapter.js";
import { FakeMarketingAgent } from "../../core/agent-runtime/adapters/fake-marketing-agent.js";
import { FakeBrandAgent } from "../../core/agent-runtime/adapters/fake-brand-agent.js";
import { FakeAdsAgent } from "../../core/agent-runtime/adapters/fake-ads-agent.js";
import { ControlledTestProviderAdapter } from "../../core/agent-runtime/providers/controlled-test-provider.adapter.js";
import { AgentPackageLoader } from "../../core/agent-packages/agent-package-loader.js";
import { CompanyBrainRuntimeService } from "../../core/company-brain/services/company-brain-runtime.service.js";
import { capturedMissingInputEvidence } from "../fixtures/phase-09-missing-input.js";
import { companyBrainContent } from "../fixtures/phase-04.js";
import { createTestDatabase, createBaseWorkflow, markTestOpenAIConnected } from "../helpers/workflow-test-context.js";
import { taskDetailMarkup } from "../../apps/dashboard/public/task-detail.js";
import { createDashboardServer } from "../../apps/dashboard/server.js";
import { StudentCloudConfigurationContract } from "../../core/deployment-config/student-cloud-contract.js";
import { CloudUpgradeCoordinator } from "../../core/student-update/cloud-coordination.js";

// Owner decision 2026-11-07 (v2.3.3 design change): the Owner's hand-filled
// creative authorization is final. Marketing / Brand rights prose is reference
// only. Fail closed only when the Owner did not tick it, when a structured asset
// ID upstream is not in the Owner list, or when a structured whole-value
// rejection status names an asset that is in the Owner list.

const root = fileURLToPath(new URL("../../", import.meta.url));
const taskId = "11111111-1111-4111-8111-111111111111";
const sourceRunId = "22222222-2222-4222-8222-222222222222";
const ownerCreativeIds = ["1613465430556150", "1676359870860393"];

// Captured read-only on 2026-11-07 from the v2.3.3 candidate 3d2fe74 site,
// Campaign d8ae094f-41de-475f-9a7b-fa240003b715, blocked Ads Task
// 26caee49-5657-4fd6-b0af-020856eee927: the Owner's saved creative answer, the
// approved Marketing Manager Campaign Brief asset_authorization and the
// approved text-only Brand Ambassador rightsAndConsent, verbatim.
const ownerCreative = { scope: "NexRep AI Studio 自有素材，Owner 授权用于 Meta 付费广告", confirmed: true,
  assetReferences: ["Meta Creative 1613465430556150 中文「学会用AI打造你的第一支AI团队」", "Meta Creative 1676359870860393 英文「Build your first AI team」"] };
const realMarketingSentence = "未提供本次Campaign的素材或授权证明；不得使用未确认授权的学员、客户或公司素材。";
const realCampaignAssetAuthorization: Record<string, unknown> = { assets: [], status: realMarketingSentence };
const realBrandRightsAndConsent: Record<string, unknown> = {
  notes: [
    "本次输入未提供图片、视频、声音、Logo或其他媒体素材，因此未登记媒体引用；不代表任何素材权利或同意已验证。",
    "Campaign Brief状态为Draft，尚非已批准Brief。推广课程或服务、核心信息、CTA、网站Lead页面、广告平台及品牌素材仍待确认。",
    "本Package仅为创意规划草稿。不得据此制作或发布广告；有关价格、课程、安排及任何事实性主张须先确认并获相应审批。",
    "没有生产审批；Actual Media Generation与Editing均未执行。",
  ],
  gateStatus: "NOT_APPLICABLE", mediaReferences: [], productionBlocked: true,
};

function authorityFor(upstream: Array<{ id: string; outputType: string; payload: unknown }>, answer: unknown = ownerCreative) {
  const answers = { creative_paid_ads_authorization: answer };
  const waiting = createAdsHumanInputResolutionEvidence({ taskId,
    request: { schemaVersion: "1.0.0", reason: "BLOCKED_MISSING_INPUT", fields: ["creative_paid_ads_authorization"],
      sourceRunId, resolved: false }, answers, resolvedAt: "2026-11-07T08:00:00.000Z" });
  const evidence = AdsHumanInputResolutionEvidenceV1Schema.parse({ ...waiting, authorizationStatus: "AUTHORIZED",
    authorizedBy: "synthetic-owner", authorizedAt: "2026-11-07T08:01:00.000Z" });
  return buildAdsAuthorizedHumanResolutions({ taskId, answers, evidence, approvedUpstreamOutputs: upstream as any })!;
}
const brandNotes = (notes: string[], mediaReferences: unknown[] = []) => [{ id: randomUUID(), outputType: "creative-package",
  payload: { rightsAndConsent: { mediaReferences, gateStatus: mediaReferences.length ? "BLOCKED_PENDING_VERIFICATION" : "NOT_APPLICABLE",
    productionBlocked: true, notes } } }];
const brief = (status: unknown, assets: unknown[] = []) => [{ id: randomUUID(), outputType: "campaign-brief",
  payload: { asset_authorization: { status, assets } } }];
const triggersOf = (authority: ReturnType<typeof authorityFor>) => adsHumanFieldConflictTriggers("creative_paid_ads_authorization",
  ownerCreative, authority.entries[0]!.conflictingEvidence[0]!.value);

test("real 3d2fe74 Brand and Marketing text is reference only and resolves to the Owner creative authorization", () => {
  const upstream = [
    { id: randomUUID(), outputType: "campaign-brief", payload: { asset_authorization: realCampaignAssetAuthorization } },
    { id: randomUUID(), outputType: "creative-package", payload: { rightsAndConsent: realBrandRightsAndConsent } },
  ];
  const authority = authorityFor(upstream);
  assert.deepEqual(authority.conflictFields, [], JSON.stringify(authority.entries[0]?.conflictingEvidence));
  assert.equal(authority.entries[0]?.state, "RESOLVED_BY_HUMAN");
  // Both prose rows are superseded for the Provider, so it cannot restore them as a conflict.
  assert.deepEqual(authority.entries[0]?.supersededPendingEvidence.map(row => row.sourcePath), ["asset_authorization", "rightsAndConsent"]);
});

test("the Marketing sentence and any rewording are reference only; structured assets beside it are judged by the Owner list", () => {
  for (const status of [
    realMarketingSentence,
    " 未提供本次 Campaign 的素材或授权证明; 不得使用未确认授权的学员,客户或公司素材. ",
    `${realMarketingSentence}附加限定`,
    `注意：${realMarketingSentence}`,
    `${realMarketingSentence}；Creative 1613465430556150 不得使用`,
    `未提供本次Campaign的素材或授权证明；不得使用未确认授权的学员、客户或公司素材及 Logo MainBrand。`,
    "不得使用未确认授权的学员、客户或公司素材。",
    "不得使用未授权的素材",
  ]) {
    assert.deepEqual(authorityFor(brief(status)).conflictFields, [], status);
  }
  assert.deepEqual(authorityFor(brief(realMarketingSentence, ownerCreativeIds)).conflictFields, []);
  const outside = authorityFor(brief(realMarketingSentence, ["1999999999999999"]));
  assert.deepEqual(outside.conflictFields, ["creative_paid_ads_authorization"]);
  assert.deepEqual(triggersOf(outside), [{ kind: "UNAUTHORIZED_REFERENCE", text: "1999999999999999", reference: "1999999999999999" }]);
});

test("account-operation sentences and unquoted named-asset refusals in prose do not block", () => {
  for (const sentence of [
    "本方案只提供文字与制作 Prompt；广告保持 PAUSED、不发布、不产生花费，不授权任何广告账户操作。",
    "未授权发布、上线或产生花费；Ads handoff 由后续步骤另行处理。",
    "Not authorized to publish, launch or spend; the campaign stays PAUSED.",
    // Reviewer 2 examples (2026-11-07): prose only, so reference only under the Owner decision.
    "未授权投放春季主视觉",
    "Not authorized to publish Spring Hero",
    "广告保持 PAUSED、不发布；未授权的素材不得使用。",
    "Not authorized to publish creative 1999999999999999; PAUSED.",
    "PAUSED; do not use the \"Spring Hero\" video for publishing",
    "肖像权未授权，不得发布",
    "未授权在 Meta 发布「春季主视觉」",
  ]) {
    assert.deepEqual(authorityFor(brandNotes([sentence])).conflictFields, [], sentence);
  }
});

test("a structured rejection blocks only when the rejected asset is in the Owner list", () => {
  const listed = authorityFor(brandNotes([], [{ type: "IMAGE", referenceId: ownerCreativeIds[0], rightsStatus: "RIGHTS_EXPIRED", consentEvidenceRequired: false }]));
  assert.deepEqual(listed.conflictFields, ["creative_paid_ads_authorization"]);
  assert.deepEqual(triggersOf(listed), [{ kind: "STRUCTURED_REJECTION", text: "1613465430556150: RIGHTS_EXPIRED",
    reference: "1613465430556150", status: "RIGHTS_EXPIRED" }]);
  assert.deepEqual(authorityFor(brief("DENIED", [`Meta Creative ${ownerCreativeIds[1]}`])).conflictFields, ["creative_paid_ads_authorization"]);
  // Unrelated rejections are reference only.
  assert.deepEqual(authorityFor(brandNotes([], [{ type: "IMAGE", referenceId: "1999999999999999", rightsStatus: "RIGHTS_EXPIRED", consentEvidenceRequired: false }])).conflictFields, []);
  assert.deepEqual(authorityFor(brief("REJECTED", ["1999999999999999"])).conflictFields, []);
  assert.deepEqual(authorityFor(brief("Draft; DENIED pending review", ownerCreativeIds)).conflictFields, []);
  // Pending structured states on Owner assets do not block either.
  for (const rightsStatus of ["RIGHTS_UNVERIFIED", "NEEDS_RIGHTS_CONFIRMATION", "RIGHTS_VERIFIED"]) {
    assert.deepEqual(authorityFor(brandNotes([], [{ type: "IMAGE", referenceId: ownerCreativeIds[0], rightsStatus, consentEvidenceRequired: true }])).conflictFields, [], rightsStatus);
  }
});

test("a structured asset outside the Owner list blocks and names the asset as written upstream", () => {
  for (const [upstream, reference] of [
    [brandNotes([], [{ type: "IMAGE", referenceId: "1999999999999999", rightsStatus: "RIGHTS_VERIFIED", consentEvidenceRequired: false }]), "1999999999999999"],
    [brief("Draft", ["春季主视觉"]), "春季主视觉"],
    [brief("Draft", [{ assetId: "Spring Hero" }]), "Spring Hero"],
  ] as const) {
    const authority = authorityFor([...upstream]);
    assert.deepEqual(authority.conflictFields, ["creative_paid_ads_authorization"], reference);
    assert.deepEqual(triggersOf(authority).map(item => [item.kind, item.reference]), [["UNAUTHORIZED_REFERENCE", reference]]);
  }
  // Two different non-Latin names never collapse to the same key.
  const named = { ...ownerCreative, assetReferences: ["春季主视觉"] };
  assert.deepEqual(authorityFor(brief("Draft", ["春季主视觉"]), named).conflictFields, []);
  assert.deepEqual(authorityFor(brief("Draft", ["夏季主视觉"]), named).conflictFields, ["creative_paid_ads_authorization"]);
});

test("mixed Chinese/English and Chinese-number names with the same Latin suffix stay different assets (Reviewer 2 HIGH, bec2e7c)", () => {
  const conflict = ["creative_paid_ads_authorization"];
  for (const [listed, outside] of [
    ["春季Hero", "夏季Hero"],
    ["一号Hero", "二号Hero"],
    ["春季Hero 01", "夏季Hero 01"],
    ["主视觉A版 Spring", "副视觉A版 Spring"],
  ] as const) {
    const owner = { ...ownerCreative, assetReferences: [listed] };
    const triggersFor = (authority: ReturnType<typeof authorityFor>) => adsHumanFieldConflictTriggers("creative_paid_ads_authorization",
      owner, authority.entries[0]!.conflictingEvidence[0]!.value);
    // The listed asset itself still matches, ignoring case, spacing and punctuation.
    assert.deepEqual(authorityFor(brief("Draft", [listed]), owner).conflictFields, [], listed);
    assert.deepEqual(authorityFor(brief("Draft", [` ${listed.toUpperCase()}。`]), owner).conflictFields, [], `${listed} spacing`);
    // A different name with the same Latin part is outside the list and blocks, named as written upstream.
    for (const upstream of [brief("Draft", [outside]), brief("Draft", [{ assetId: outside }]),
      brandNotes([], [{ type: "IMAGE", referenceId: outside, rightsStatus: "RIGHTS_VERIFIED", consentEvidenceRequired: false }])]) {
      const authority = authorityFor(upstream, owner);
      assert.deepEqual(authority.conflictFields, conflict, `${listed} / ${outside}`);
      assert.deepEqual(triggersFor(authority).map(item => [item.kind, item.reference]), [["UNAUTHORIZED_REFERENCE", outside]]);
    }
    // A structured rejection of the listed name blocks; one of the other name is an unrelated rejection (reference only,
    // as for unlisted IDs above) and must not be mistaken for the listed asset.
    const rejected = authorityFor(brief("DENIED", [listed]), owner);
    assert.deepEqual(rejected.conflictFields, conflict, `${listed} DENIED`);
    assert.deepEqual(triggersFor(rejected).map(item => item.kind), ["STRUCTURED_REJECTION"]);
    assert.deepEqual(authorityFor(brief("DENIED", [outside]), owner).conflictFields, [], `${outside} DENIED`);
  }
  // Both names in the Owner list: both authorized, neither blocks.
  const both = { ...ownerCreative, assetReferences: ["春季Hero", "夏季Hero"] };
  assert.deepEqual(authorityFor(brief("Draft", ["春季Hero", "夏季Hero"]), both).conflictFields, []);
  // A long numeric ID still decides on its own, as before.
  assert.deepEqual(authorityFor(brief("Draft", [`夏季Hero ${ownerCreativeIds[0]}`])).conflictFields, []);
});

const taskContext = { language: "zh", t: (value: string) => value, taskDisplayName: (value: any) => value.title ?? "AI 广告投手",
  employeeName: (value: string) => value, fmtDate: (value: string) => value, pill: (value: string) => value } as any;

test("blocked task page states the reason in both languages and shows upstream rights prose as escaped reference text", () => {
  const failure = { code: "ADS_HUMAN_INPUT_UPSTREAM_CONFLICT", fields: ["creative_paid_ads_authorization"], triggers: [
    { field: "creative_paid_ads_authorization", outputType: "creative-package", sourcePath: "rightsAndConsent",
      kind: "UNAUTHORIZED_REFERENCE", text: "1234<b>", reference: "1234<b>" },
    { field: "creative_paid_ads_authorization", outputType: "campaign-brief", sourcePath: "asset_authorization",
      kind: "STRUCTURED_REJECTION", text: "1613465430556150: DENIED", reference: "1613465430556150", status: "DENIED" }] };
  const assetRightsReference = [{ outputType: "campaign-brief", sourcePath: "asset_authorization", text: `${realMarketingSentence}<script>x</script>` }];
  for (const language of ["zh", "en"] as const) {
    const html = taskDetailMarkup({ id: randomUUID(), campaignId: randomUUID(), campaignName: "Synthetic Campaign",
      assignedAgentId: "ads-specialist", status: "BLOCKED", canRun: false, createdAt: "2026-11-07T00:00:00.000Z",
      updatedAt: "2026-11-07T00:00:00.000Z", priority: "NORMAL", blockers: [], upstream: [],
      requiresRealResumeAuthorization: true, missingInputRequest: { resolved: true }, inputAuthorityFailure: failure, assetRightsReference,
      latestAdsValidationFailure: { stage: "ADS_OUTPUT_VALIDATION", code: "ADS_HUMAN_INPUT_UPSTREAM_CONFLICT",
        validator: "ADS_EFFECTIVE_INPUT_CONTRACT", fields: ["creative_paid_ads_authorization"] } }, { ...taskContext, language });
    assert.match(html, /ADS_OUTPUT_VALIDATION \/ ADS_HUMAN_INPUT_UPSTREAM_CONFLICT/);
    assert.match(html, /data-conflict-triggers/);
    assert.match(html, language === "zh" ? /方案使用的素材 1234&lt;b&gt; 不在你的授权清单/ : /Asset 1234&lt;b&gt; used by the plan is not in your authorization list/);
    assert.match(html, language === "zh" ? /你授权清单里的素材 1613465430556150 在上游被标为 DENIED/ : /Asset 1613465430556150 in your authorization list is marked DENIED upstream/);
    assert.match(html, /data-asset-rights-reference/);
    assert.match(html, language === "zh" ? /仅供参考，不影响判定/ : /reference only/);
    assert.match(html, /不得使用未确认授权的学员、客户或公司素材。&lt;script&gt;x&lt;\/script&gt;/);
    assert.doesNotMatch(html, /<script>x<\/script>|<b>|data-authorize-missing-input|data-run-task/);
  }
});

async function blockedAdsTask(notes: { brand: Record<string, unknown>; campaign: Record<string, unknown>;
  dependencies?: unknown[]; tracking?: unknown; blockedField?: string }, creative: unknown = ownerCreative) {
  const db = await createTestDatabase();
  const base = await createBaseWorkflow(db), brain = new CompanyBrainRuntimeService(db);
  const draft = await brain.createDraft(base.companyBrainId, companyBrainContent("SYNTHETIC: Ads Owner asset authorization"));
  await brain.activate(base.companyBrainId, draft.versionNumber);
  const patched = (agent: any, patch: (payload: any) => void) => ({ agentId: agent.agentId,
    async run(context: any) { const out = await agent.run(context); patch(out.payload); return out; } });
  const marketing = await base.engine.runAgentTask(base.marketingTaskId,
    patched(new FakeMarketingAgent(), payload => { payload.asset_authorization = notes.campaign;
      if (notes.dependencies) payload.dependencies = notes.dependencies; }) as any);
  const marketingDecision = await base.engine.decideApproval(marketing.approvalId, "APPROVED", "synthetic-owner");
  const brand = await base.engine.runAgentTask(marketingDecision.nextTaskId!,
    patched(new FakeBrandAgent(), payload => { payload.rightsAndConsent = notes.brand; }) as any);
  const brandDecision = await base.engine.decideApproval(brand.approvalId, "APPROVED", "synthetic-owner");
  const adsTaskId = brandDecision.nextTaskId!;
  const adapter = new AdsSpecialistRuntimeAdapter(db, new AgentPackageLoader(root), "agents/ads-specialist", new ControlledTestProviderAdapter(async () => {
    const fake = await new FakeAdsAgent().run({ agentRunId: "00000000-0000-4000-8000-000000000001", campaignId: base.campaign.campaignId,
      campaignName: "Synthetic", campaignObjective: "Ads Owner asset authorization", taskId: adsTaskId, taskTitle: "Ads", attempt: 1 });
    const payload: any = fake.payload; payload.budget.currency = "MYR";
    payload.launchPreparation.readiness = capturedMissingInputEvidence.readiness;
    payload.launchPreparation.checklist = structuredClone(capturedMissingInputEvidence.checklist);
    payload.sourceChecks.approvedCampaignBriefOutputId = marketing.outputId; payload.sourceChecks.approvedCreativePackageOutputId = brand.outputId;
    return payload;
  }));
  await assert.rejects(() => base.engine.runAgentTask(adsTaskId, adapter), MissingBusinessInputError);
  const run = (await db.query<{ id: string }>("SELECT id FROM agent_runs WHERE task_id=$1", [adsTaskId])).rows[0]!;
  const keys = reportedMissingFields(capturedMissingInputEvidence.checklist);
  const service = new MissingInputService(db); await service.register(adsTaskId, run.id, keys);
  const answers = {
    cta_destination: { type: "WEBSITE", value: "https://example.test/development-only" },
    campaign_schedule: { start: "2026-11-08T00:00:00+08:00", end: "2026-11-15T23:59:00+08:00" },
    creative_paid_ads_authorization: creative,
    tracking_configuration: notes.tracking ?? { type: "META_PIXEL", details: "development-only tracking fixture" },
  };
  const provided = await service.provide(adsTaskId, answers);
  await markTestOpenAIConnected(db);
  const server = createDashboardServer(db, undefined, { productionMode: true, ownerAuthorized: () => true,
    cloudConfiguration: new StudentCloudConfigurationContract(db, new CloudUpgradeCoordinator({ assertReady() {} })) });
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const authorizeUrl = `${origin}/api/tasks/${adsTaskId}/missing-input/authorize`;
  if (provided.ready) {
    const first = await fetch(authorizeUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirmed: true }) });
    assert.equal(first.status, 200);
    // Same persisted state as the real site: the Ads run stopped at the effective-input gate.
    await db.query("UPDATE tasks SET status='BLOCKED' WHERE id=$1", [adsTaskId]);
    await db.query("UPDATE campaign_stages SET status='BLOCKED' WHERE id=(SELECT campaign_stage_id FROM tasks WHERE id=$1)", [adsTaskId]);
    await db.query("UPDATE agent_runs SET error=$2::jsonb WHERE id=(SELECT id FROM agent_runs WHERE task_id=$1 ORDER BY attempt DESC LIMIT 1)", [
      adsTaskId, JSON.stringify({ code: "AGENT_EXECUTION_FAILED", message: "synthetic pre-provider block", details: {
        adsValidation: { validator: "ADS_EFFECTIVE_INPUT_CONTRACT", reasonCode: "ADS_HUMAN_INPUT_UPSTREAM_CONFLICT",
          normalizedFields: [notes.blockedField ?? "creative_paid_ads_authorization"], providerOutputValidated: false } } })]);
  }
  return { db, server, origin, adsTaskId, answers, authorizeUrl, service, provided };
}

const counts = (db: any) => db.query("SELECT (SELECT count(*)::int FROM campaigns) campaigns,(SELECT count(*)::int FROM tasks) tasks,(SELECT count(*)::int FROM approvals) approvals,(SELECT count(*)::int FROM agent_runs) runs").then((r: any) => r.rows[0]);
const authorize = (fetchImpl: typeof fetch, url: string) => fetchImpl(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ confirmed: true }) });

async function withBlockedTask(notes: Parameters<typeof blockedAdsTask>[0], check: (ctx: Awaited<ReturnType<typeof blockedAdsTask>>, nativeFetch: typeof fetch) => Promise<void>, creative?: unknown) {
  const nativeFetch = globalThis.fetch;
  const ctx = await blockedAdsTask(notes, creative);
  try { await check(ctx, nativeFetch); } finally {
    globalThis.fetch = nativeFetch;
    await new Promise<void>(done => ctx.server.close(() => done())); await ctx.db.close();
  }
}

async function assertRecoversOnce(ctx: Awaited<ReturnType<typeof blockedAdsTask>>, nativeFetch: typeof fetch) {
  const before = await counts(ctx.db);
  const shown = await (await nativeFetch(`${ctx.origin}/api/tasks/${ctx.adsTaskId}`)).json() as any;
  assert.equal(shown.status, "BLOCKED");
  assert.equal(shown.inputAuthorityFailure, null, JSON.stringify(shown.inputAuthorityFailure));
  assert.equal(shown.authorizedBlockedRecoveryReady, true);
  const html = taskDetailMarkup(shown, taskContext);
  assert.match(html, /data-authorize-missing-input/);
  assert.match(html, /data-asset-rights-reference/);
  const recover = await authorize(nativeFetch, ctx.authorizeUrl);
  assert.equal(recover.status, 200);
  const recovered = await recover.json() as any;
  assert.equal(recovered.resumed, true); assert.equal(recovered.agentExecuted, false);
  const runnable = await (await nativeFetch(`${ctx.origin}/api/tasks/${ctx.adsTaskId}`)).json() as any;
  assert.equal(runnable.status, "READY"); assert.equal(runnable.canRun, true);
  assert.deepEqual((await ctx.service.view(ctx.adsTaskId)).answers, ctx.answers);
  assert.deepEqual(await counts(ctx.db), before);
  return shown;
}

test("the already blocked Ads task (real 26caee49 text) recovers with one Authorize Resume, keeping the saved answers and creating no task", async () => {
  await withBlockedTask({ brand: realBrandRightsAndConsent, campaign: realCampaignAssetAuthorization }, async (ctx, nativeFetch) => {
    const shown = await assertRecoversOnce(ctx, nativeFetch);
    // The real Marketing sentence is still visible, as reference only.
    assert.ok(shown.assetRightsReference.some((row: any) => row.outputType === "campaign-brief" && row.text === realMarketingSentence),
      JSON.stringify(shown.assetRightsReference));
  });
});

test("a Brand prose refusal that used to block now recovers the same way", async () => {
  await withBlockedTask({ brand: { mediaReferences: [], gateStatus: "NOT_APPLICABLE", productionBlocked: true,
    notes: ["广告保持 PAUSED、不发布；客户证言素材未授权，不得使用。"] }, campaign: realCampaignAssetAuthorization }, assertRecoversOnce);
});

test("a structured upstream asset outside the Owner list stays blocked, states the reason and cannot be resumed", async () => {
  await withBlockedTask({ brand: { mediaReferences: [{ type: "IMAGE", referenceId: "1999999999999999", rightsStatus: "RIGHTS_VERIFIED",
    consentEvidenceRequired: false }], gateStatus: "VERIFIED", productionBlocked: true, notes: [] }, campaign: realCampaignAssetAuthorization },
  async (ctx, nativeFetch) => {
    const shown = await (await nativeFetch(`${ctx.origin}/api/tasks/${ctx.adsTaskId}`)).json() as any;
    assert.equal(shown.authorizedBlockedRecoveryReady, false);
    assert.deepEqual(shown.inputAuthorityFailure.fields, ["creative_paid_ads_authorization"]);
    assert.deepEqual(shown.inputAuthorityFailure.triggers.map((item: any) => [item.outputType, item.sourcePath, item.kind, item.reference]),
      [["creative-package", "rightsAndConsent", "UNAUTHORIZED_REFERENCE", "1999999999999999"]]);
    const html = taskDetailMarkup(shown, taskContext);
    assert.match(html, /方案使用的素材 1999999999999999 不在你的授权清单/); assert.doesNotMatch(html, /data-authorize-missing-input/);
    assert.notEqual((await authorize(nativeFetch, ctx.authorizeUrl)).status, 200);
    assert.equal((await (await nativeFetch(`${ctx.origin}/api/tasks/${ctx.adsTaskId}`)).json() as any).status, "BLOCKED");
  });
});

test("without the Owner tick the creative authorization stays missing and nothing can be authorized", async () => {
  await withBlockedTask({ brand: realBrandRightsAndConsent, campaign: realCampaignAssetAuthorization }, async (ctx, nativeFetch) => {
    assert.equal(ctx.provided.ready, false);
    assert.ok(ctx.provided.missingFields.includes("creative_paid_ads_authorization"));
    const shown = await (await nativeFetch(`${ctx.origin}/api/tasks/${ctx.adsTaskId}`)).json() as any;
    assert.equal(shown.authorizedBlockedRecoveryReady, false);
    assert.notEqual((await authorize(nativeFetch, ctx.authorizeUrl)).status, 200);
    assert.notEqual((await (await nativeFetch(`${ctx.origin}/api/tasks/${ctx.adsTaskId}`)).json() as any).status, "READY");
  }, { ...ownerCreative, confirmed: false });
});

// Owner decision 2026-11-08: the creative rule above now covers every missing-input
// field (tracking, CTA, schedule, creative). The Owner answer is final; upstream free
// text (dependencies, notes, reminders) is reference only. Only a structured,
// explicit upstream value that contradicts the answer blocks.
// Real text from the new Owner site, blocked Ads Task 8541463a: the approved Campaign
// Brief dependency and the Owner's saved tracking answer (Meta Pixel 949621548090508).
const realDependency = "提供并确认网站报名页面 URL、Lead 表单及追踪配置";
const ownerTracking = { type: "META_PIXEL", details: "949621548090508" };
const ownerAnswers = {
  cta_destination: { type: "WEBSITE", value: "https://ai-course.nexrepai.com/business-system2/" },
  campaign_schedule: { start: "2026-11-10T00:00:00+08:00", end: "2026-11-16T23:59:00+08:00" },
  creative_paid_ads_authorization: ownerCreative,
  tracking_configuration: ownerTracking,
};
const allFields = Object.keys(ownerAnswers) as Array<keyof typeof ownerAnswers>;
function authorityForAnswers(upstream: Array<{ id: string; outputType: string; payload: unknown }>, answers: Record<string, unknown> = ownerAnswers) {
  const fields = Object.keys(answers) as any;
  const waiting = createAdsHumanInputResolutionEvidence({ taskId,
    request: { schemaVersion: "1.0.0", reason: "BLOCKED_MISSING_INPUT", fields, sourceRunId, resolved: false },
    answers, resolvedAt: "2026-11-08T08:00:00.000Z" });
  const evidence = AdsHumanInputResolutionEvidenceV1Schema.parse({ ...waiting, authorizationStatus: "AUTHORIZED",
    authorizedBy: "synthetic-owner", authorizedAt: "2026-11-08T08:01:00.000Z" });
  return buildAdsAuthorizedHumanResolutions({ taskId, answers, evidence, approvedUpstreamOutputs: upstream as any })!;
}
const briefWith = (payload: Record<string, unknown>) => [{ id: randomUUID(), outputType: "campaign-brief", payload }];

test("8541463a: the real dependency sentence is reference only and the Owner Pixel answer resolves tracking", () => {
  for (const tracking of [ownerTracking, { type: "META_PIXEL", details: "Meta Pixel 949621548090508 / NexRepAI" }]) {
    const authority = authorityForAnswers(briefWith({ dependencies: [realDependency] }), { tracking_configuration: tracking });
    assert.deepEqual(authority.conflictFields, [], JSON.stringify(authority.entries[0]?.conflictingEvidence));
    assert.equal(authority.entries[0]?.state, "RESOLVED_BY_HUMAN");
    // The sentence stays as superseded reference for the Provider, so it cannot be restored as a conflict.
    assert.deepEqual(authority.entries[0]?.supersededPendingEvidence.map(row => [row.sourcePath, row.value]), [["dependencies", [realDependency]]]);
  }
  // All four Owner answers together, with the real sentence and other free text in every upstream field.
  const all = authorityForAnswers(briefWith({ dependencies: [realDependency, "Lead 表单与 WhatsApp 追踪待确认；Meta Pixel 111111111111111 Purchase"],
    cta_destination: "网站报名页面 https://other.example/old 待确认", schedule: { date_or_not_applicable: "12月某周（待定）" },
    asset_authorization: realCampaignAssetAuthorization, notes: ["待办提醒：确认追踪配置与 Lead 表单"] }));
  assert.deepEqual(all.conflictFields, [], JSON.stringify(all.entries.map(entry => entry.conflictingEvidence)));
  assert.deepEqual(all.entries.map(entry => entry.state), allFields.map(() => "RESOLVED_BY_HUMAN"));
});

test("8541463a: structured, explicit upstream values that contradict the Owner answer still block, per field", () => {
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ["tracking_configuration", { dependencies: [realDependency, { item: "Tracking", trackingType: "LEAD_FORM" }] }, "LEAD_FORM"],
    ["tracking_configuration", { dependencies: [{ item: "Tracking", pixelId: "111111111111111" }] }, "111111111111111"],
    ["tracking_configuration", { dependencies: [{ item: "Tracking", metaPixelId: 222222222222222 }] }, "222222222222222"],
    ["cta_destination", { cta_destination: "https://other.example/old" }, "https://other.example/old"],
    ["campaign_schedule", { schedule: { start: "2026-12-01T00:00:00+08:00", end: "2026-12-07T23:59:00+08:00" } }, "2026-11-30T16:00:00.000Z – 2026-12-07T15:59:00.000Z"],
    ["creative_paid_ads_authorization", { asset_authorization: { status: realMarketingSentence, assets: ["1999999999999999"] } }, "1999999999999999"],
  ];
  for (const [field, payload, shown] of cases) {
    const authority = authorityForAnswers(briefWith(payload));
    assert.deepEqual(authority.conflictFields, [field], JSON.stringify(payload));
    const entry = authority.entries.find(item => item.field === field)!;
    assert.deepEqual(adsHumanFieldConflictTriggers(entry.field, entry.value, entry.conflictingEvidence[0]!.value).map(item => item.text), [shown]);
  }
  // A structured event differs only from an event the Owner actually wrote.
  const purchase = briefWith({ dependencies: [{ item: "Tracking", metaPixelId: 949621548090508, conversionEvent: "PURCHASE" }] });
  assert.deepEqual(authorityForAnswers(purchase).conflictFields, []);
  assert.deepEqual(authorityForAnswers(purchase, { tracking_configuration: { type: "META_PIXEL", details: "949621548090508 Lead" } }).conflictFields,
    ["tracking_configuration"]);
  // The same Pixel as the Owner's, written as a structured value, matches.
  assert.deepEqual(authorityForAnswers(briefWith({ dependencies: [{ item: "Tracking", trackingType: "META_PIXEL", pixelId: "949621548090508" }] })).conflictFields, []);
  // A structured value explicitly marked pending is not explicit and never blocks.
  assert.deepEqual(authorityForAnswers(briefWith({ dependencies: [{ item: "Tracking", trackingType: "LEAD_FORM", status: "PENDING" }],
    schedule: { start: "2026-12-01T00:00:00+08:00", end: "2026-12-07T23:59:00+08:00", status: "PENDING" } })).conflictFields, []);
});

test("R2 NO-GO 04f061a: an event-only structured dependency is compared, not dropped by a text filter", () => {
  const ownerLead = { type: "META_PIXEL", details: "949621548090508 Lead" };
  // No item/tracking/pixel words: only the structured event key.
  for (const key of ["event", "conversionEvent", "optimizationEvent", "pixelEvent", "trackingEvent", "conversion_event"]) {
    for (const dependencies of [[{ [key]: "PURCHASE" }], [realDependency, { [key]: "PURCHASE" }], [{ step: "Optimize", settings: { [key]: "PURCHASE" } }]]) {
      const upstream = briefWith({ dependencies });
      const label = JSON.stringify(dependencies);
      // A different event than the one the Owner wrote blocks and names the value.
      const blocked = authorityForAnswers(upstream, { tracking_configuration: ownerLead });
      assert.deepEqual(blocked.conflictFields, ["tracking_configuration"], label);
      assert.equal(blocked.entries[0]!.state, "CONFLICT", label);
      assert.deepEqual(adsHumanFieldConflictTriggers("tracking_configuration", ownerLead, blocked.entries[0]!.conflictingEvidence[0]!.value)
        .map(item => item.text), ["PURCHASE"], label);
      // The re-check on an already resolved entry finds it too.
      const resolved = authorityForAnswers(upstream, { tracking_configuration: ownerTracking });
      assert.deepEqual(definitiveAdsHumanResolutionConflicts({ authorizedHumanResolutions: { ...resolved,
        entries: resolved.entries.map(entry => ({ ...entry, value: ownerLead })) }, approvedUpstreamOutputs: upstream as any }),
      ["tracking_configuration"], label);
      // The Owner did not write an event: the upstream event is not compared.
      assert.deepEqual(resolved.conflictFields, [], label);
      assert.equal(resolved.entries[0]!.state, "RESOLVED_BY_HUMAN", label);
      // The same event as the Owner's matches.
      assert.deepEqual(authorityForAnswers(briefWith({ dependencies: dependencies.map(item => typeof item === "string" ? item
        : JSON.parse(JSON.stringify(item).replace("PURCHASE", "LEAD"))) }), { tracking_configuration: ownerLead }).conflictFields, [], label);
    }
  }
  // An event-only row marked pending is not explicit and does not block.
  assert.deepEqual(authorityForAnswers(briefWith({ dependencies: [{ conversionEvent: "PURCHASE", status: "PENDING" }] }),
    { tracking_configuration: ownerLead }).conflictFields, []);
  // The Provider boundary fails closed on the same event-only contradiction.
  const briefId = randomUUID();
  const upstream = [{ id: briefId, outputType: "campaign-brief", payload: { dependencies: [{ conversionEvent: "PURCHASE" }] } }];
  const authority = authorityForAnswers(upstream, { tracking_configuration: ownerLead });
  const context: any = { agentId: "ads-specialist", task: { authorizedHumanResolutions: authority, currentEffectiveAdsTaskInput: {
    authorityEvidenceId: authority.entries[0]!.resolutionEvidenceId, authorityDigest: "8".repeat(64),
    allowedUnresolvedFields: [], historicalEvidenceReferences: [] } }, approvedUpstreamOutputs: upstream };
  assert.throws(() => reconcileProviderAdsChecklist(context, []), error => error instanceof AdsHumanInputAuthorityError
    && error.code === "ADS_HUMAN_INPUT_UPSTREAM_CONFLICT" && error.fields.includes("tracking_configuration"));
});

test("8541463a: a Provider conflict that cites dependencies or notes free text is superseded, not a new conflict", () => {
  const briefId = randomUUID();
  const upstream = [{ id: briefId, outputType: "campaign-brief", payload: { dependencies: [realDependency], notes: ["待办提醒：确认追踪配置与 Lead 表单"] } }];
  const authority = authorityForAnswers(upstream);
  const context: any = { agentId: "ads-specialist", task: { authorizedHumanResolutions: authority, currentEffectiveAdsTaskInput: {
    authorityEvidenceId: authority.entries[0]!.resolutionEvidenceId, authorityDigest: "8".repeat(64),
    allowedUnresolvedFields: [], historicalEvidenceReferences: [] } }, approvedUpstreamOutputs: upstream };
  for (const sourcePath of ["dependencies", "notes"]) {
    const reconciled = reconcileProviderAdsChecklist(context, [{ item: "追踪配置", note: realDependency, status: "BLOCKED",
      fieldKey: "tracking_configuration", reasonCode: "NEW_SEMANTIC_CONFLICT", evidenceReference: { sourceOutputId: briefId, sourcePath } }]);
    assert.equal(reconciled[0]!.status, "READY", sourcePath);
    assert.equal(reconciled[0]!.note, "SUPERSEDED_BY_AUTHORIZED_HUMAN_RESOLUTION:tracking_configuration");
  }
  // A structured differing Pixel still fails closed.
  const structured = [{ id: briefId, outputType: "campaign-brief", payload: { dependencies: [{ item: "Tracking", pixelId: "111111111111111" }] } }];
  const blocked = authorityForAnswers(structured);
  assert.throws(() => reconcileProviderAdsChecklist({ ...context, task: { ...context.task, authorizedHumanResolutions: blocked },
    approvedUpstreamOutputs: structured }, []), error => error instanceof AdsHumanInputAuthorityError
    && error.code === "ADS_HUMAN_INPUT_UPSTREAM_CONFLICT" && error.fields.includes("tracking_configuration"));
});

test("the already blocked Ads task 8541463a (real dependency text, Owner Pixel) recovers with one Authorize Resume", async () => {
  await withBlockedTask({ brand: realBrandRightsAndConsent, campaign: realCampaignAssetAuthorization, dependencies: [realDependency],
    tracking: ownerTracking, blockedField: "tracking_configuration" }, async (ctx, nativeFetch) => {
    await assertRecoversOnce(ctx, nativeFetch);
  });
});

test("a structured upstream tracking type that differs stays blocked, names the value and cannot be resumed", async () => {
  await withBlockedTask({ brand: realBrandRightsAndConsent, campaign: realCampaignAssetAuthorization,
    dependencies: [realDependency, { item: "Tracking", trackingType: "LEAD_FORM" }], tracking: ownerTracking, blockedField: "tracking_configuration" },
  async (ctx, nativeFetch) => {
    const shown = await (await nativeFetch(`${ctx.origin}/api/tasks/${ctx.adsTaskId}`)).json() as any;
    assert.equal(shown.authorizedBlockedRecoveryReady, false);
    assert.deepEqual(shown.inputAuthorityFailure.fields, ["tracking_configuration"]);
    assert.deepEqual(shown.inputAuthorityFailure.triggers.map((item: any) => [item.sourcePath, item.text]), [["dependencies", "LEAD_FORM"]]);
    assert.doesNotMatch(taskDetailMarkup(shown, taskContext), /data-authorize-missing-input/);
    assert.notEqual((await authorize(nativeFetch, ctx.authorizeUrl)).status, 200);
    assert.equal((await (await nativeFetch(`${ctx.origin}/api/tasks/${ctx.adsTaskId}`)).json() as any).status, "BLOCKED");
  });
});
