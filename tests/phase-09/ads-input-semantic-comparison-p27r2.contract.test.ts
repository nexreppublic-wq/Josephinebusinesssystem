import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

import {
  AdsHumanInputResolutionEvidenceV1Schema,
  adsHumanFieldConflictTriggers,
  buildAdsAuthorizedHumanResolutions,
  createAdsHumanInputResolutionEvidence,
  type AdsHumanInputField,
} from "../../core/missing-input/ads-human-input-authority.js";
import {
  AdsHumanInputAuthorityError,
  assertAdsHumanInputAuthorityReady,
  assertProviderDidNotRepeatResolvedAdsInputs,
  reconcileProviderAdsChecklist,
} from "../../core/agent-runtime/provider-request-boundary.js";
import { buildCurrentEffectiveAdsTaskInput,providerCurrentDecisionContext } from "../../core/missing-input/ads-effective-input.js";

const taskId = "11111111-1111-4111-8111-111111111111";
const sourceRunId = "22222222-2222-4222-8222-222222222222";
const answers = {
  cta_destination: { type: "WHATSAPP", value: "+1 202-555-0143" },
  campaign_schedule: { start: "2026-11-01T09:00:00+08:00", end: "2026-11-07T20:00:00+08:00" },
  creative_paid_ads_authorization: { confirmed: true,
    assetReferences: ["Meta Creative ID 555555555555555"],
    scope: "Synthetic student-owned asset; internal PAUSED test only." },
  tracking_configuration: { type: "WHATSAPP", details: "Meta Ads Manager WhatsApp conversation count." },
} as const;
const fields = Object.keys(answers) as AdsHumanInputField[];

function evidence(requested = fields, selectedAnswers: unknown = answers) {
  const waiting = createAdsHumanInputResolutionEvidence({ taskId,
    request: { schemaVersion: "1.0.0", reason: "BLOCKED_MISSING_INPUT", fields: requested,
      sourceRunId, resolved: false }, answers: selectedAnswers, resolvedAt: "2026-10-28T16:00:00.000Z" });
  return AdsHumanInputResolutionEvidenceV1Schema.parse({ ...waiting, authorizationStatus: "AUTHORIZED",
    authorizedBy: "preview-owner", authorizedAt: "2026-10-28T16:19:17.000Z" });
}

function runtimeContext(selectedAnswers:Record<string,unknown>,upstream:Array<{id:string;outputType:string;payload:any}>=[]){
  const selectedFields=Object.keys(selectedAnswers) as AdsHumanInputField[];
  const authority=buildAdsAuthorizedHumanResolutions({taskId,answers:selectedAnswers,
    evidence:evidence(selectedFields,selectedAnswers),approvedUpstreamOutputs:upstream})!;
  return {agentId:"ads-specialist",task:{authorizedHumanResolutions:authority,currentEffectiveAdsTaskInput:{
    authorityEvidenceId:authority.entries[0]!.resolutionEvidenceId,authorityDigest:"7".repeat(64),
    allowedUnresolvedFields:[],historicalEvidenceReferences:[],
  }},approvedUpstreamOutputs:upstream} as any;
}

test("all four Owner-resolved fields supersede Provider missing while concrete differing values fail closed",()=>{
  const resolvedAnswers={
    cta_destination:{type:"WEBSITE",value:"https://owner.example/landing"},
    campaign_schedule:{start:"2026-11-03T00:00:00Z",end:"2026-11-10T23:59:59Z"},
    creative_paid_ads_authorization:{confirmed:true,assetReferences:["1613465430556150"],scope:"This asset only."},
    tracking_configuration:{type:"META_PIXEL",details:"Meta Pixel 949621548090508; Lead event"},
  } as const;
  const context=runtimeContext(resolvedAnswers);
  for(const field of Object.keys(resolvedAnswers) as AdsHumanInputField[]){
    const reconciled=reconcileProviderAdsChecklist(context,[{item:`${field} missing`,note:"missing or unverified",
      status:"BLOCKED",fieldKey:field,reasonCode:"MISSING_REQUIRED_INPUT",evidenceReference:null}]);
    assert.equal(reconciled[0]!.status,"READY",field);
    assert.equal(reconciled[0]!.note,`SUPERSEDED_BY_AUTHORIZED_HUMAN_RESOLUTION:${field}`);
  }
  const conflicts=[
    ["cta_destination",{cta_destination:"https://other.example/landing"}],
    ["campaign_schedule",{schedule:{start:"2026-12-01T00:00:00Z",end:"2026-12-10T23:59:59Z"}}],
    ["creative_paid_ads_authorization",{asset_authorization:{assets:["1999999999999999"]}}],
    // Owner decision 2026-11-08: only structured, explicit upstream values block.
    ["tracking_configuration",{dependencies:[{item:"Tracking",pixelId:"111111111111111"}]}],
    ["tracking_configuration",{dependencies:[{item:"Tracking",conversionEvent:"PURCHASE"}]}],
  ] as const;
  for(const [field,payload] of conflicts){
    const upstream=[{id:randomUUID(),outputType:"campaign-brief",payload}];
    const conflictContext=runtimeContext(resolvedAnswers,upstream);
    assert.throws(()=>reconcileProviderAdsChecklist(conflictContext,[]),error=>error instanceof AdsHumanInputAuthorityError
      &&error.code==="ADS_HUMAN_INPUT_UPSTREAM_CONFLICT"&&error.fields.includes(field),field);
  }
  // The same differing values written as free text are reference only.
  for(const payload of [{dependencies:["Meta Pixel 111111111111111; Purchase event"]},
    {cta_destination:"Use https://other.example/landing for this campaign"}]){
    const proseContext=runtimeContext(resolvedAnswers,[{id:randomUUID(),outputType:"campaign-brief",payload}]);
    assert.deepEqual(proseContext.task.authorizedHumanResolutions.conflictFields,[],JSON.stringify(payload));
    assert.doesNotThrow(()=>reconcileProviderAdsChecklist(proseContext,[]));
  }
});

test("P27R2 SYNTHETIC: heterogeneous Campaign Brief and Creative Package summaries do not conflict with exact Human fields", () => {
  const result = buildAdsAuthorizedHumanResolutions({ taskId, answers, evidence: evidence(), approvedUpstreamOutputs: [
    { id: randomUUID(), outputType: "campaign-brief", payload: {
      cta_destination: "WhatsApp destination pending confirmation",
      schedule: { date_or_not_applicable: "1–7 November 2026", time_or_not_applicable: "Owner-selected window",
        location_or_not_applicable: "Online", deadline_or_no_deadline: "No public deadline" },
      asset_authorization: { status: "Confirmed", assets: [] },
      dependencies: ["WhatsApp conversation tracking; Owner confirmation of the attribution method."],
    } },
    { id: randomUUID(), outputType: "creative-package", payload: { rightsAndConsent: {
      mediaReferences: [{ type: "REFERENCE_ASSET", referenceId: "555555555555555",
        rightsStatus: "RIGHTS_VERIFIED", consentEvidenceRequired: false }],
      gateStatus: "VERIFIED", productionBlocked: true, notes: ["Planning only"] } } },
  ] })!;
  assert.deepEqual(result.conflictFields, []);
  assert.equal(result.entries.every(entry => entry.state === "RESOLVED_BY_HUMAN"), true);
});

test("P27R2 SYNTHETIC: semantically equal concrete schedule and creative reference match", () => {
  const selected = { campaign_schedule: answers.campaign_schedule,
    creative_paid_ads_authorization: answers.creative_paid_ads_authorization };
  const result = buildAdsAuthorizedHumanResolutions({ taskId, answers: selected,
    evidence: evidence(["campaign_schedule", "creative_paid_ads_authorization"], selected), approvedUpstreamOutputs: [
      { id: randomUUID(), outputType: "campaign-brief", payload: { schedule: {
        startAt: "2026-11-01T01:00:00.000Z", endAt: "2026-11-07T12:00:00.000Z" },
        asset_authorization: { status: "Confirmed", assets: ["555555555555555"] } } },
    ] })!;
  assert.deepEqual(result.conflictFields, []);
});

test("P27R2 SYNTHETIC: true schedule and rights contradictions still fail closed", () => {
  const selected = { campaign_schedule: answers.campaign_schedule,
    creative_paid_ads_authorization: answers.creative_paid_ads_authorization };
  const result = buildAdsAuthorizedHumanResolutions({ taskId, answers: selected,
    evidence: evidence(["campaign_schedule", "creative_paid_ads_authorization"], selected), approvedUpstreamOutputs: [
      { id: randomUUID(), outputType: "campaign-brief", payload: { schedule: {
        start: "2026-12-01T09:00:00+08:00", end: "2026-12-07T20:00:00+08:00" } } },
      { id: randomUUID(), outputType: "creative-package", payload: { rightsAndConsent: {
        mediaReferences: [{ referenceId: "555555555555555", rightsStatus: "RIGHTS_EXPIRED" }],
        gateStatus: "BLOCKED_PENDING_VERIFICATION" } } },
    ] })!;
  assert.deepEqual(new Set(result.conflictFields), new Set(["campaign_schedule", "creative_paid_ads_authorization"]));
  assert.throws(() => assertAdsHumanInputAuthorityReady({ agentId: "ads-specialist", task: {
    authorizedHumanResolutions: result,
    currentEffectiveAdsTaskInput: { authorityEvidenceId: result.entries[0]!.resolutionEvidenceId,
      authorityDigest: "a".repeat(64) },
  } } as never), error => error instanceof AdsHumanInputAuthorityError
    && error.code === "ADS_HUMAN_INPUT_UPSTREAM_CONFLICT"
    && new Set(error.fields).size === 2);
});

test("P27R2 SYNTHETIC: comparable CTA and tracking values are field-level, not whole-JSON comparisons", () => {
  const selected = { cta_destination: answers.cta_destination, tracking_configuration: answers.tracking_configuration };
  const result = buildAdsAuthorizedHumanResolutions({ taskId, answers: selected,
    evidence: evidence(["cta_destination", "tracking_configuration"], selected), approvedUpstreamOutputs: [
      { id: randomUUID(), outputType: "campaign-brief", payload: {
        cta_destination: "+12025550143",
        dependencies: ["Confirmed tracking configuration: WhatsApp conversation attribution"],
      } },
    ] })!;
  assert.deepEqual(result.conflictFields, []);
});

test("Owner-resolved CTA and creative authorization supersede Draft/pending prose but preserve concrete conflicts",()=>{
  const selected={
    cta_destination:{type:"WEBSITE",value:"https://ai-course.nexrepai.com/business-system2/"},
    creative_paid_ads_authorization:{confirmed:true,assetReferences:["1613465430556150","1676359870860393"],
      scope:"Exact selected Meta creatives for this PAUSED task only."},
  } as const;
  const briefId=randomUUID(),creativeId=randomUUID();
  const upstream=[
    {id:briefId,outputType:"campaign-brief",payload:{brief_status:"Draft",
      cta_destination:"该网址尚未核实其归属或授权；不得作为已确认目的地使用。",
      asset_authorization:{status:"未提供已授权广告素材"}}},
    {id:creativeId,outputType:"creative-package",payload:{creativePlan:{
      scripts:[{cta:"不适用；待批准的 CTA 与目的地尚未提供。"}],
      storyboard:[{visual:"暂不制定广告画面；尚无已授权素材。"}]},
      rightsAndConsent:{gateStatus:"NOT_APPLICABLE",mediaReferences:[],notes:["Landing Page 与素材授权待确认"]}}},
  ];
  const authority=buildAdsAuthorizedHumanResolutions({taskId,answers:selected,
    evidence:evidence(["cta_destination","creative_paid_ads_authorization"],selected),approvedUpstreamOutputs:upstream})!;
  assert.deepEqual(authority.conflictFields,[]);
  const effective=buildCurrentEffectiveAdsTaskInput({authority,taskAnswers:selected,
    activeBrainVersionId:randomUUID(),projectionDigest:"a".repeat(64)});
  const projected=providerCurrentDecisionContext({agentId:"ads-specialist",task:{input:{},authorizedHumanResolutions:authority,
    currentEffectiveAdsTaskInput:effective},approvedUpstreamOutputs:upstream} as any);
  const serialized=JSON.stringify(projected.approvedUpstreamOutputs);
  assert.match(serialized,/SUPERSEDED_BY_AUTHORIZED_HUMAN_RESOLUTION:cta_destination/);
  assert.match(serialized,/SUPERSEDED_BY_AUTHORIZED_HUMAN_RESOLUTION:creative_paid_ads_authorization/);
  assert.doesNotMatch(serialized,/待批准的 CTA|尚无已授权素材|Landing Page 与素材授权待确认/);

  const pendingContext:any={agentId:"ads-specialist",task:{authorizedHumanResolutions:authority,
    currentEffectiveAdsTaskInput:effective},approvedUpstreamOutputs:upstream};
  assert.throws(()=>assertProviderDidNotRepeatResolvedAdsInputs(pendingContext,[{item:"stale",note:"stale",
    fieldKey:"cta_destination",reasonCode:"NEW_SEMANTIC_CONFLICT",
    evidenceReference:{sourceOutputId:briefId,sourcePath:"cta_destination"}}]),error=>
      error instanceof AdsHumanInputAuthorityError&&error.code==="RESOLVED_FIELD_REPORTED_MISSING");

  // A sentence that mentions another URL is reference only (Owner decision 2026-11-08) ...
  const proseContext:any={...pendingContext,approvedUpstreamOutputs:[{id:briefId,payload:{
    cta_destination:"Use https://example.com/different for this campaign"}}]};
  assert.throws(()=>assertProviderDidNotRepeatResolvedAdsInputs(proseContext,[{item:"different",note:"different",
    fieldKey:"cta_destination",reasonCode:"NEW_SEMANTIC_CONFLICT",
    evidenceReference:{sourceOutputId:briefId,sourcePath:"cta_destination"}}]),error=>
      error instanceof AdsHumanInputAuthorityError&&error.code==="RESOLVED_FIELD_REPORTED_MISSING");
  // ... while a CTA value that is wholly a different URL stays a concrete conflict.
  const concreteContext:any={...pendingContext,approvedUpstreamOutputs:[{id:briefId,payload:{
    cta_destination:"https://example.com/different"}}]};
  assert.throws(()=>assertProviderDidNotRepeatResolvedAdsInputs(concreteContext,[{item:"different",note:"different",
    fieldKey:"cta_destination",reasonCode:"NEW_SEMANTIC_CONFLICT",
    evidenceReference:{sourceOutputId:briefId,sourcePath:"cta_destination"}}]),error=>
      error instanceof AdsHumanInputAuthorityError&&error.code==="NEW_SEMANTIC_CONFLICT_REQUIRES_HUMAN");
});

test("Provider READY cannot hide a different structured CTA URL; a URL inside pending prose is reference only",()=>{
  const selected={cta_destination:{type:"WEBSITE",value:"https://owner.example/current"}} as const;
  // Owner decision 2026-11-08: the Owner answer is final over free text that mentions another URL.
  const prose=buildAdsAuthorizedHumanResolutions({taskId,answers:selected,evidence:evidence(["cta_destination"],selected),
    approvedUpstreamOutputs:[{id:randomUUID(),outputType:"campaign-brief",payload:{
      cta_destination:"Draft pending Owner confirmation: use https://different.example/landing"}}]})!;
  assert.deepEqual(prose.conflictFields,[]);
  const sourceOutputId=randomUUID();
  const upstream=[{id:sourceOutputId,outputType:"campaign-brief",payload:{
    cta_destination:"https://different.example/landing",
  }}];
  const authority=buildAdsAuthorizedHumanResolutions({taskId,answers:selected,
    evidence:evidence(["cta_destination"],selected),approvedUpstreamOutputs:upstream})!;
  assert.deepEqual(authority.conflictFields,["cta_destination"]);

  // Empty checklist represents a Provider READY response. The deterministic
  // post-response guard still fails closed if a malformed context reached it.
  const malformedAuthority={...authority,conflictFields:[],entries:authority.entries.map(entry=>({
    ...entry,state:"RESOLVED_BY_HUMAN" as const,conflictingEvidence:[],
  }))};
  assert.throws(()=>assertProviderDidNotRepeatResolvedAdsInputs({agentId:"ads-specialist",task:{
    authorizedHumanResolutions:malformedAuthority,
    currentEffectiveAdsTaskInput:{authorityEvidenceId:authority.entries[0]!.resolutionEvidenceId,
      authorityDigest:"d".repeat(64),allowedUnresolvedFields:[],historicalEvidenceReferences:[]},
  },approvedUpstreamOutputs:upstream} as any,[]),error=>error instanceof AdsHumanInputAuthorityError
    &&error.code==="ADS_HUMAN_INPUT_UPSTREAM_CONFLICT"
    &&error.fields[0]==="cta_destination");
});

// Owner decision 2026-11-07 (v2.3.3 design change): upstream rights prose is
// reference only. The former prose hard cases below are kept as regression
// tests under the new rule, next to their structured fail-closed counterparts.
type CreativeUpstream=Array<{id:string;outputType:string;payload:any}>;
const twoOwnerAssets={creative_paid_ads_authorization:{confirmed:true,
  assetReferences:["1613465430556150","1676359870860393"],scope:"These assets only."}} as const;
function creativeAuthority(selected:Record<string,unknown>,upstream:CreativeUpstream){
  return buildAdsAuthorizedHumanResolutions({taskId,answers:selected,
    evidence:evidence(["creative_paid_ads_authorization"],selected),approvedUpstreamOutputs:upstream})!;
}
function gateContext(authority:ReturnType<typeof creativeAuthority>,upstream:CreativeUpstream,digestCharacter:string){
  return {agentId:"ads-specialist",task:{authorizedHumanResolutions:authority,
    currentEffectiveAdsTaskInput:{authorityEvidenceId:authority.entries[0]!.resolutionEvidenceId,
      authorityDigest:digestCharacter.repeat(64),allowedUnresolvedFields:[],historicalEvidenceReferences:[]},
  },approvedUpstreamOutputs:upstream} as any;
}
/** Both gates: the deterministic authority and the post-Provider recheck of a forged clean authority. */
function expectCreativeConflictAtBothGates(selected:Record<string,unknown>,upstream:CreativeUpstream,label:string,digestCharacter:string){
  const authority=creativeAuthority(selected,upstream);
  assert.deepEqual(authority.conflictFields,["creative_paid_ads_authorization"],label);
  const malformedAuthority={...authority,conflictFields:[],entries:authority.entries.map(entry=>({
    ...entry,state:"RESOLVED_BY_HUMAN" as const,conflictingEvidence:[],
  }))};
  assert.throws(()=>assertProviderDidNotRepeatResolvedAdsInputs(gateContext(malformedAuthority,upstream,digestCharacter),[]),
    error=>error instanceof AdsHumanInputAuthorityError&&error.code==="ADS_HUMAN_INPUT_UPSTREAM_CONFLICT",label);
  return authority;
}
function expectCreativeReferenceOnly(selected:Record<string,unknown>,upstream:CreativeUpstream,label:string,digestCharacter:string){
  const authority=creativeAuthority(selected,upstream);
  assert.deepEqual(authority.conflictFields,[],label);
  assert.equal(authority.entries[0]?.state,"RESOLVED_BY_HUMAN",label);
  // Prose is superseded for the Provider, not a decision it may restore.
  assert.equal(authority.entries[0]?.supersededPendingEvidence.length,upstream.length,label);
  assert.doesNotThrow(()=>assertProviderDidNotRepeatResolvedAdsInputs(gateContext(authority,upstream,digestCharacter),[]),label);
}
const brandNotes=(notes:string[]):CreativeUpstream=>[{id:randomUUID(),outputType:"creative-package",payload:{rightsAndConsent:{notes}}}];
const briefAssets=(status:unknown,assets:unknown[]):CreativeUpstream=>[{id:randomUUID(),outputType:"campaign-brief",
  payload:{asset_authorization:{status,assets}}}];
const brandMedia=(mediaReferences:unknown[]):CreativeUpstream=>[{id:randomUUID(),outputType:"creative-package",
  payload:{rightsAndConsent:{gateStatus:"BLOCKED_PENDING_VERIFICATION",mediaReferences,productionBlocked:true,notes:[]}}}];

test("an extra creative ID in Draft prose is reference only; the same ID in a structured list fails closed",()=>{
  expectCreativeReferenceOnly(twoOwnerAssets,[{id:randomUUID(),outputType:"creative-package",payload:{rightsAndConsent:{
    gateStatus:"Draft pending Owner confirmation",
    notes:["Pending selection includes creative ID 1613465430556150 and extra creative ID 1999999999999999"],
  }}}],"prose ID","1");
  expectCreativeConflictAtBothGates(twoOwnerAssets,brandMedia([
    {type:"IMAGE",referenceId:"1613465430556150",rightsStatus:"NEEDS_RIGHTS_CONFIRMATION",consentEvidenceRequired:false},
    {type:"IMAGE",referenceId:"1999999999999999",rightsStatus:"NEEDS_RIGHTS_CONFIRMATION",consentEvidenceRequired:false},
  ]),"structured ID","2");
});

test("pure Draft and pending evidence remains superseded by exact Owner authorization",()=>{
  const selected={cta_destination:{type:"WEBSITE",value:"https://owner.example/current"},
    creative_paid_ads_authorization:{confirmed:true,assetReferences:["1613465430556150"],scope:"This asset only."}} as const;
  const authority=buildAdsAuthorizedHumanResolutions({taskId,answers:selected,
    evidence:evidence(["cta_destination","creative_paid_ads_authorization"],selected),approvedUpstreamOutputs:[{
      id:randomUUID(),outputType:"creative-package",payload:{cta_destination:"Draft; destination pending confirmation",
        asset_authorization:{status:"Pending; no authorized asset has been provided yet"}},
    }]})!;
  assert.deepEqual(authority.conflictFields,[]);
  assert.equal(authority.entries.every(entry=>entry.state==="RESOLVED_BY_HUMAN"),true);
});

test("written refusal variants are reference only; a structured whole-value rejection of an Owner-listed asset fails closed at both gates",()=>{
  for(const denial of ["NOT_AUTHORIZED","Not authorized","not-authorized","UNAUTHORIZED","DENIED","REJECTED",
    "未授权","不授权","拒绝","不得使用"]){
    expectCreativeReferenceOnly(twoOwnerAssets,[{id:randomUUID(),outputType:"creative-package",payload:{rightsAndConsent:{
      gateStatus:`Draft pending review; ${denial}`,
    }}}],denial,"e");
  }
  for(const status of ["NOT_AUTHORIZED","not-authorized","UNAUTHORIZED","DENIED","REJECTED","REVOKED","RIGHTS_EXPIRED","expired"]){
    const authority=expectCreativeConflictAtBothGates(twoOwnerAssets,brandMedia([
      {type:"IMAGE",referenceId:"1613465430556150",rightsStatus:status,consentEvidenceRequired:false},
    ]),`mediaReferences ${status}`,"e");
    assert.deepEqual(adsHumanFieldConflictTriggers("creative_paid_ads_authorization",twoOwnerAssets.creative_paid_ads_authorization,
      authority.entries[0]!.conflictingEvidence[0]!.value).map(item=>[item.kind,item.reference]),
      [["STRUCTURED_REJECTION","1613465430556150"]],status);
    // A parent status applies to the assets the same object lists.
    expectCreativeConflictAtBothGates(twoOwnerAssets,briefAssets(status,["Meta Creative 1676359870860393"]),`asset_authorization ${status}`,"e");
  }
  // The same rejection of an asset outside the Owner list is reference only.
  expectCreativeReferenceOnly(twoOwnerAssets,brandMedia([
    {type:"IMAGE",referenceId:"1999999999999999",rightsStatus:"RIGHTS_EXPIRED",consentEvidenceRequired:false},
  ]),"rejection outside the Owner list","e");
  expectCreativeReferenceOnly(twoOwnerAssets,briefAssets("DENIED",["1999999999999999"]),"parent rejection outside the Owner list","e");
  // A rejection without an asset ID cannot be tied to the Owner list.
  expectCreativeReferenceOnly(twoOwnerAssets,brandMedia([
    {type:"IMAGE",referenceId:null,rightsStatus:"RIGHTS_EXPIRED",consentEvidenceRequired:false},
  ]),"rejection without an ID","e");
});

test("mixed pending and written refusal wording is reference only before and after Provider READY",()=>{
  for(const denial of ["未核实其归属或授权；不得使用","not yet authorized; do not use"]){
    expectCreativeReferenceOnly(twoOwnerAssets,[{id:randomUUID(),outputType:"creative-package",payload:{rightsAndConsent:{
      gateStatus:denial,
    }}}],denial,"f");
  }
});

test("real pending authorization wording is not misclassified as an explicit denial",()=>{
  const selected={creative_paid_ads_authorization:{confirmed:true,
    assetReferences:["1613465430556150"],scope:"This asset only."}} as const;
  for(const pending of ["未核实其归属或授权","未提供已授权广告素材","尚无已授权素材"]){
    const authority=buildAdsAuthorizedHumanResolutions({taskId,answers:selected,
      evidence:evidence(["creative_paid_ads_authorization"],selected),approvedUpstreamOutputs:[{
        id:randomUUID(),outputType:"creative-package",payload:{rightsAndConsent:{gateStatus:"Draft",notes:[pending]}},
      }]})!;
    assert.deepEqual(authority.conflictFields,[],pending);
  }
});

test("Run6 Ads-account execution denial is not misclassified as a creative asset denial",()=>{
  const selected={creative_paid_ads_authorization:{confirmed:true,
    assetReferences:["1613465430556150","1676359870860393"],scope:"These assets only."}} as const;
  const upstream=[
    {id:randomUUID(),outputType:"campaign-brief",payload:{asset_authorization:{
      assets:[],status:"未提供授权素材；不得使用或投放素材。需确认每项素材及其使用权限。",
    }}},
    {id:randomUUID(),outputType:"creative-package",payload:{rightsAndConsent:{
      gateStatus:"NOT_APPLICABLE",mediaReferences:[],productionBlocked:true,notes:[
        "未提供媒体素材、身份、声音或权利/同意证明；未创建或生成任何媒体。",
        "不创建 Ads handoff；PAUSED、不发布和不产生花费的要求不授权广告账户操作。",
      ],
    }}},
  ];
  const authority=buildAdsAuthorizedHumanResolutions({taskId,answers:selected,
    evidence:evidence(["creative_paid_ads_authorization"],selected),approvedUpstreamOutputs:upstream})!;
  assert.deepEqual(authority.conflictFields,[]);
  assert.equal(authority.entries[0]?.state,"RESOLVED_BY_HUMAN");
  assert.doesNotThrow(()=>assertProviderDidNotRepeatResolvedAdsInputs({agentId:"ads-specialist",task:{
    authorizedHumanResolutions:authority,
    currentEffectiveAdsTaskInput:{authorityEvidenceId:authority.entries[0]!.resolutionEvidenceId,
      authorityDigest:"9".repeat(64),allowedUnresolvedFields:[],historicalEvidenceReferences:[]},
  },approvedUpstreamOutputs:upstream} as any,[]));
});

test("the Run6 account sentence with an appended written asset refusal is reference only; a structured ID beside it is judged by the list",()=>{
  for(const denial of [
    "不授权广告账户操作；PAUSED；1999999999999999 不得使用",
    "not authorized for ad account operations; PAUSED; do not use MainBrand",
  ]){
    expectCreativeReferenceOnly(twoOwnerAssets,brandNotes([denial]),denial,"8");
  }
  const authority=expectCreativeConflictAtBothGates(twoOwnerAssets,
    briefAssets("不授权广告账户操作；PAUSED；1999999999999999 不得使用",["1999999999999999"]),"structured ID beside the sentence","8");
  assert.deepEqual(adsHumanFieldConflictTriggers("creative_paid_ads_authorization",twoOwnerAssets.creative_paid_ads_authorization,
    authority.entries[0]!.conflictingEvidence[0]!.value),
    [{kind:"UNAUTHORIZED_REFERENCE",text:"1999999999999999",reference:"1999999999999999"}]);
});

test("conditional asset rules and every written refusal are reference only once the Owner list decides",()=>{
  for(const prose of [
    "未提供授权素材；不得使用或投放素材。需确认每项素材及其使用权限。",
    "不得使用未提供或未授权的 Logo、客户照片、证言或其他素材。",
    " 未提供授权素材 ; 不得使用或投放素材 . 需确认每项素材及其使用权限 . ",
    "不得使用未提供或未授权的 Logo, 客户照片, 证言或其他素材.",
    "不得使用未经批准的素材",
    "不得使用未授权的素材",
    "不得使用未获授权的素材",
    "Creative 1613465430556150 不得使用",
    "素材已被拒绝",
    "未核实其归属或授权；不得使用",
    "未提供授权素材；不得使用或投放素材；Creative 1613465430556150 不得使用",
    "未提供授权素材；不得使用或投放素材。需确认每项素材及其使用权限。附加限定",
  ]){
    expectCreativeReferenceOnly(twoOwnerAssets,briefAssets(prose,[]),prose,"a");
  }
  expectCreativeConflictAtBothGates(twoOwnerAssets,briefAssets("REJECTED",["Creative 1613465430556150"]),"structured rejection","a");
  expectCreativeConflictAtBothGates(twoOwnerAssets,briefAssets("未提供授权素材；不得使用或投放素材。",["1999999999999999"]),"structured outside ID","a");
});

test("named assets in prose are reference only; named assets in a structured list outside the Owner authorization fail closed at both gates",()=>{
  for(const denial of [
    "不得使用未授权的 Logo MainBrand",
    "do not use unauthorized asset TestimonialA",
    "不得使用未授权的 客户照片 春季主视觉",
    "未授权投放春季主视觉",
    "Not authorized to publish Spring Hero",
  ]){
    expectCreativeReferenceOnly(twoOwnerAssets,brandNotes([denial]),denial,"c");
  }
  for(const [upstream,reference] of [
    [briefAssets("Draft",["Logo MainBrand"]),"Logo MainBrand"],
    [briefAssets("Draft",["春季主视觉"]),"春季主视觉"],
    [brandMedia([{type:"REFERENCE_ASSET",referenceId:"TestimonialA",rightsStatus:"RIGHTS_VERIFIED",consentEvidenceRequired:true}]),"TestimonialA"],
  ] as const){
    const authority=expectCreativeConflictAtBothGates(twoOwnerAssets,[...upstream],reference,"c");
    assert.deepEqual(adsHumanFieldConflictTriggers("creative_paid_ads_authorization",twoOwnerAssets.creative_paid_ads_authorization,
      authority.entries[0]!.conflictingEvidence[0]!.value).map(item=>item.reference),[reference]);
  }
});

test("asset IDs in prose are reference only; structured asset IDs outside the Owner authorization fail closed at both gates",()=>{
  for(const upstream of [
    briefAssets("不得使用未授权的 Logo ID 1999999999999999",[]),
    brandNotes(["do not use unauthorized asset testimonial-A"]),
    brandNotes(["logo brand-mark-A is pending"]),
    brandNotes(["photo hero-photo-B is pending"]),
    brandNotes(["video launch-video-C is pending"]),
    brandNotes(["testimonial customer-proof-D is pending"]),
  ]){
    expectCreativeReferenceOnly(twoOwnerAssets,upstream,JSON.stringify(upstream[0]!.payload),"b");
  }
  for(const upstream of [
    briefAssets("未提供授权素材；不得使用或投放素材。",["1999999999999999"]),
    briefAssets("Draft",[{assetId:"brand-mark-A"}]),
    brandMedia([{type:"VIDEO",referenceId:"launch-video-C",rightsStatus:"NEEDS_RIGHTS_CONFIRMATION",consentEvidenceRequired:false}]),
    [{id:randomUUID(),outputType:"creative-package",payload:{rightsAndConsent:{assetReferences:["customer-proof-D"]}}}],
  ]){
    expectCreativeConflictAtBothGates(twoOwnerAssets,upstream,JSON.stringify(upstream[0]!.payload),"b");
  }
});

test("matching structured assets plus generic pending wording remain Owner-resolvable",()=>{
  const selected={creative_paid_ads_authorization:{confirmed:true,
    assetReferences:["1613465430556150","1676359870860393"],scope:"These assets only."}} as const;
  const authority=buildAdsAuthorizedHumanResolutions({taskId,answers:selected,
    evidence:evidence(["creative_paid_ads_authorization"],selected),approvedUpstreamOutputs:[{
      id:randomUUID(),outputType:"campaign-brief",payload:{asset_authorization:{
        status:"未提供授权素材；不得使用或投放素材。需确认每项素材及其使用权限。",
        assets:["1613465430556150","1676359870860393"],
      }},
    }]})!;
  assert.deepEqual(authority.conflictFields,[]);
});

test("dates and phone numbers are not treated as creative IDs without an explicit ID label",()=>{
  const selected={creative_paid_ads_authorization:{confirmed:true,
    assetReferences:["1613465430556150"],scope:"This asset only."}} as const;
  const authority=buildAdsAuthorizedHumanResolutions({taskId,answers:selected,
    evidence:evidence(["creative_paid_ads_authorization"],selected),approvedUpstreamOutputs:[{
      id:randomUUID(),outputType:"creative-package",payload:{rightsAndConsent:{gateStatus:"Draft",
        notes:["Creative review date 20261102","asset support phone 60123456789","authorization pending"]}},
    }]})!;
  assert.deepEqual(authority.conflictFields,[]);
});
