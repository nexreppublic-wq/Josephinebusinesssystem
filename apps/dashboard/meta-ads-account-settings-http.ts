import type { IncomingMessage, ServerResponse } from "node:http";

import type { OwnerMetaAdsControlledWriteManager } from "../../integrations/meta-ads/owner-controlled-write.js";
import { U4bApprovedPlanResolver } from "../../integrations/meta-ads/u4b-approved-plan.js";
import { U4bMvpError, U4bSettingsCheckError, type AccountAdSettingsInput, type MetaAdAccountAsset, type U4bMvpManager,
  type U4bRegionalIdentitySuggestion, type U4bSettingsIssue, type U4bTokenPageAccess, U4B_PAGE_TOKEN_SCOPES,
  u4bTokenOwnerLabel } from "../../integrations/meta-ads/u4b-mvp.js";
import { U4bStagingAdapter, u4bStagingFailureCode } from "../../integrations/meta-ads/u4b-staging.js";

function esc(value: unknown) { return String(value).replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!); }
function page(response: ServerResponse, status: number, content: string) {
  response.writeHead(status, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store",
    "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "same-origin",
    "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" });
  response.end(`<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>广告设定</title><style>body{font:16px system-ui;background:#0b1720;color:#eef7f7;margin:0;padding:2rem}main{max-width:1050px;margin:auto}fieldset,article{border:1px solid #456;padding:1rem;margin:1rem 0}label{display:block;margin:.8rem 0}input,select,textarea{box-sizing:border-box;width:100%;padding:.7rem;background:#111f29;color:#fff;border:1px solid #567}textarea{min-height:6rem}button{padding:.7rem 1rem;background:#ef853c;border:0;font-weight:700}.warn{color:#ffd59a}.ok{color:#8fe0bd}table{border-collapse:collapse;width:100%}th,td{border:1px solid #456;padding:.6rem;vertical-align:top}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:1rem}</style><main>${content}</main></html>`);
}
async function form(request: IncomingMessage) {
  const chunks: Buffer[] = []; let bytes = 0;
  for await (const chunk of request) { const value = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk); bytes += value.length;
    if (bytes > 32_768) throw new Error("U4B_INPUT_TOO_LARGE"); chunks.push(value); }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}
function asset(id: string | null, name: string | null): MetaAdAccountAsset {
  return { id: id?.trim() ?? "", name: name?.trim() ?? "" };
}
function assets(value: string | null): MetaAdAccountAsset[] {
  return (value ?? "").split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const [id, ...name] = line.split("|"); return asset(id ?? null, name.join("|") || null);
  });
}
function locations(value: string | null): AccountAdSettingsInput["locations"] {
  return (value ?? "").split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const [key, label, latitude, longitude, radiusKm] = line.split("|");
    return { key: key ?? "", label: label ?? "", latitude: Number(latitude), longitude: Number(longitude), radiusKm: Number(radiusKm) };
  });
}
function code(error: unknown) {
  const value = error instanceof U4bMvpError ? error.code : error instanceof Error ? error.message : "U4B_OPERATION_REJECTED";
  return /^[A-Z0-9_]{3,100}$/.test(value) ? value : u4bStagingFailureCode(error);
}
function redirect(response: ServerResponse, result: string) { response.writeHead(303, { location: `/owner/meta-ads-settings?result=${encodeURIComponent(result)}`, "cache-control": "no-store" }); response.end(); }

// v2.3.3: a rejected save names its fixed code, check (step) and form fields. Only fixed tokens reach Deploy Logs;
// the page also shows what Meta returned (`actual`: an asset name, URL, CTA or account ID), never a token or key.
type SettingsFailure = { code: string; step: string | null; issues: readonly U4bSettingsIssue[]; reason: string | null; actual: string | null };
const TOKEN = /^[A-Za-z0-9_.:-]{1,80}$/;
const token = (value: string | null | undefined) => typeof value === "string" && TOKEN.test(value) ? value : null;
function failureOf(error: unknown): SettingsFailure {
  if (error instanceof U4bSettingsCheckError) {
    return { code: code(error), step: token(error.step), reason: token(error.reason), actual: error.actual,
      issues: error.issues.flatMap(issue => token(issue.field) && token(issue.reason) ? [issue] : []) };
  }
  return { code: code(error), step: null, issues: [], reason: null, actual: null };
}
export function metaAdsSettingsRejectionLine(action: string | null, failure: SettingsFailure): string {
  const safeAction = typeof action === "string" && /^[a-z][a-z-]{0,39}$/.test(action) ? action : "other";
  const fields = failure.issues.map(issue => `${issue.field}:${issue.reason}`).join(",");
  return `[meta-ads-settings] rejected action=${safeAction} code=${failure.code}`
    + (failure.step ? ` step=${failure.step}` : "") + (fields ? ` fields=${fields}` : "") + (failure.reason ? ` reason=${failure.reason}` : "");
}
/** PAGE-CHECK: one Deploy Logs line when the page permission GET could not run (fixed tokens only). */
export function pageCheckUnavailableLine(action: string, reason: string): string {
  return `[meta-ads-settings] page-check unavailable action=${action} reason=${TOKEN.test(reason) ? reason : "OTHER"}`;
}
const FIELD_LABELS: Record<string, string> = { adAccountId: "Ad Account ID", destinationUrl: "Landing Page URL", "pixel.id": "Pixel ID",
  "pixel.name": "Pixel名称", "creativeZh.id": "中文Creative ID", "creativeZh.name": "中文Creative名称", "creativeEn.id": "英文Creative ID",
  "creativeEn.name": "英文Creative名称", ageMin: "年龄下限", ageMax: "年龄上限", genders: "性别", "genders.0": "性别",
  formalDailyBudgetMyr: "正式每日预算", accountHardCapMyr: "账户硬上限", namingTemplate: "命名模板", locations: "地点",
  includedAudiences: "包含Custom Audience", excludedAudiences: "排除Custom Audience", forbiddenCopyTerms: "账户额外禁用词",
  confirmation: "确认句", advertiserIdentityId: "广告主身份 ID", payerIdentityId: "付款方身份 ID" };
const PART_LABELS: Record<string, string> = { key: "key", label: "名称", latitude: "纬度", longitude: "经度", radiusKm: "半径km", id: "ID", name: "名称" };
function fieldLabel(field: string) {
  const row = /^(locations|includedAudiences|excludedAudiences|forbiddenCopyTerms)\.(\d+)(?:\.([A-Za-z]+))?$/.exec(field);
  if (row) return `${FIELD_LABELS[row[1]!]}第${Number(row[2]) + 1}行${row[3] ? ` ${PART_LABELS[row[3]] ?? row[3]}` : ""}`;
  return FIELD_LABELS[field] ?? field;
}
const STEP_LABELS: Record<string, string> = { FORM: "表单格式", ACCOUNT: "广告账户 GET", PIXEL: "Pixel GET", CREATIVE_ZH: "中文Creative GET",
  CREATIVE_EN: "英文Creative GET", SAVE: "写入设定档", IDENTITY_SUGGEST: "读取现有广告组的广告主／付款方（只读 GET）",
  PAGE_ADVERTISE: "专页「广告」权限（只读 GET me/accounts）", TOKEN_SCOPE: "Token 专页权限（只读 GET me/permissions）",
  TOKEN_CHECK: "读取 Token 身份和权限（只读 GET）" };
function stepLabel(step: string) {
  const audience = /^AUDIENCE_(INCLUDED|EXCLUDED)_(\d+)$/.exec(step);
  if (audience) return `${audience[1] === "INCLUDED" ? "包含" : "排除"}Custom Audience第${audience[2]}行 GET`;
  return STEP_LABELS[step] ?? step;
}
const REASON_LABELS: Record<string, string> = { INVALID_TYPE: "不是数字或格式不对", TOO_SMALL: "太小、太短或空白", TOO_BIG: "太大或太长",
  INVALID_FORMAT: "格式不对", INVALID_VALUE: "不是允许的值", UNRECOGNIZED_KEYS: "有多余栏位", CUSTOM: "不符合规则",
  AGE_MAX_BELOW_AGE_MIN: "年龄上限低于下限", BUDGET_ABOVE_HARD_CAP: "每日预算高于账户硬上限",
  NAMING_TEMPLATE_NEEDS_LANGUAGE: "必须含 {language}", NAMING_TEMPLATE_NEEDS_OBJECT: "必须含 {object}",
  AUDIENCE_INCLUDED_AND_EXCLUDED: "同一个受众不能同时包含和排除", CONFIRMATION_MISMATCH: "要一字不差输入 SAVE ACCOUNT AD SETTINGS",
  READ_NOT_READ_ONLY: "Meta READ 不是 READ_ONLY", READ_ACCOUNT_DIFFERS: "和 Meta READ 设定里的广告账户不同",
  READ_CURRENCY_NOT_MYR: "Meta READ 设定的币种不是 MYR", GRAPH_ACCOUNT_ID_DIFFERS: "Meta 回传的账户 ID 不同",
  GRAPH_CURRENCY_NOT_MYR: "广告账户币种不是 MYR", GRAPH_DATA_MISSING: "Meta 回传内容不完整",
  NAME_MISMATCH: "名称和 Meta 上的不一样（大小写、空格都算）", NOT_FOUND_IN_ACCOUNT: "这个广告账户里找不到这个 ID",
  DESTINATION_URL_MISMATCH: "Creative 的连结和 Landing Page URL 不一样", CTA_MISMATCH: "Creative 的按钮不是 LEARN_MORE（了解详情）",
  ACCOUNT_EVIDENCE_INVALID: "账户核验结果不完整", ASSET_EVIDENCE_INVALID: "资产核验结果不完整",
  REGIONAL_IDENTITY_REQUIRED: "必须填写（Meta 要求马来西亚广告提供已验证的广告主和付款方）",
  LOCATION_NOT_MALAYSIA: "地点不在马来西亚（目前只支持马来西亚的地点）", INVALID_STRING: "格式不对（只能是数字）",
  NO_MALAYSIA_IDENTITY_FOUND: "这个账户现有的广告组里找不到马来西亚广告主身份，请手动填写",
  PAGE_ADVERTISE_MISSING: "这个 Creative 的专页没有「广告」权限：请在 Business Manager 把专页分给系统用户，并开「广告」权限",
  TOKEN_PAGE_SCOPE_MISSING: "请重新生成 Token 并勾选 pages_manage_ads（同时勾选 pages_read_engagement、pages_show_list），再贴回网站",
  SCOPE_NOT_GRANTED: "Token 没有这个权限" };
function reasonLabel(reason: string) {
  const graph = /^GRAPH_HTTP_(\d+)(?:_META_(\d+))?$/.exec(reason);
  if (graph) return `Meta GET 回 HTTP ${graph[1]}${graph[2] ? `（Meta 错误码 ${graph[2]}）` : ""}`;
  return REASON_LABELS[reason] ?? `非预期错误（${reason}）`;
}
// STAGE-DONE / PAGE-CHECK (Owner 2026-11-10): results that are not a success get a plain Chinese explanation, not "Result: CODE".
const RESULT_WARNINGS: Record<string, string> = {
  U4B_TOKEN_PAGE_SCOPE_REQUIRED: "请重新生成 Token 并勾选 pages_manage_ads（同时勾选 pages_read_engagement、pages_show_list），再贴回网站。这次没有送出，也没有花写入次数。可以按「检查 Token」看缺哪一项。",
  U4B_TOKEN_CHECK_GET_FAILED: "读取 Token 身份和权限失败（只读 GET），没有改变任何设定。请稍后再试。",
  U4B_TOKEN_CHECK_UNAVAILABLE: "这个版本无法读取 Token 身份和权限，没有改变任何设定。",
  OWNER_META_WRITE_OBJECT_ALREADY_FAILED: "此对象上次已失败（Meta 没有建立任何东西），同一份草稿不能再送。请存新 Revision 并重新生成草稿。",
  OWNER_META_WRITE_OBJECT_ALREADY_VERIFIED: "此对象已建立并核实，不需要再送。",
  OWNER_META_WRITE_OBJECT_ALREADY_SENT_UNVERIFIED: "此对象上次已送出，但结果没有核实，Meta 上可能已经建立。同一份草稿不能再送：请先到 Ads Manager 核对，再存新 Revision 并重新生成草稿。",
  OWNER_META_WRITE_OBJECT_IN_PROGRESS: "此对象已在审批或执行中，不要重送。请稍候重新整理；若一直如此请回报。",
  U4B_PAGE_ADVERTISE_PERMISSION_REQUIRED: "Creative 用的专页没有「广告」权限：请在 Business Manager 把专页分给系统用户，并开「广告」权限。这次没有送出，也没有花写入次数。",
  U4B_ACCOUNT_SETTINGS_SAVED_PAGE_CHECK_UNAVAILABLE: "设定已保存，但 Token 和专页的「广告」权限没检查到（只读 GET 失败）。如果之后建 Ad 被拒，请在 Business Manager 把专页分给系统用户，并开「广告」权限。",
  U4B_OBJECT_STAGED_PAGE_CHECK_UNAVAILABLE: "已送审，但 Token 和专页的「广告」权限没检查到（只读 GET 失败）。如果建 Ad 被拒，请在 Business Manager 把专页分给系统用户，并开「广告」权限。",
};
function resultBox(result: string) {
  const warning = RESULT_WARNINGS[result];
  if (warning) return `<div class="warn" role="alert"><p><strong>${esc(warning)}</strong></p><p><code>${esc(result)}</code></p></div>`;
  return `<p class="ok">Result: ${esc(result)}</p>`;
}
/** TOKEN-SCOPE: result of the read-only "check Token" button. */
function tokenBox(token: U4bTokenPageAccess) {
  const owner = u4bTokenOwnerLabel(token.id, token.name);
  const rows = U4B_PAGE_TOKEN_SCOPES.map(scope => `<li><code>${esc(scope)}</code>：${token.missingScopes.includes(scope) ? "没有" : "有"}</li>`).join("");
  return `<div class="${token.missingScopes.length ? "warn" : "ok"}" role="status"><p><strong>Token 属于：${owner ? esc(owner) : "Meta 没有回传（只读 GET me 失败）"}</strong>（只读 GET，没有保存任何东西）</p><ul>${rows}</ul>`
    + (token.missingScopes.length ? `<p>请重新生成 Token 并勾选 pages_manage_ads（同时勾选 pages_read_engagement、pages_show_list），再贴回网站。</p>` : "")
    + `</div>`;
}
function failureBox(failure: SettingsFailure) {
  const items = failure.issues.map(issue => `<li>${esc(fieldLabel(issue.field))}：${esc(reasonLabel(issue.reason))} <code>${esc(issue.field)} ${esc(issue.reason)}</code></li>`).join("");
  return `<div class="warn" role="alert"><p><strong>${failure.step === "IDENTITY_SUGGEST" ? "读取建议值失败" : "保存失败"}：${esc(failure.code)}</strong>（设定没有改变；下面保留你刚才填的值）</p>`
    + (failure.step ? `<p>没过的检查：${esc(stepLabel(failure.step))} <code>${esc(failure.step)}</code></p>` : "")
    + (items ? `<ul>${items}</ul>` : "")
    + (failure.reason ? `<p>原因：${esc(reasonLabel(failure.reason))} <code>${esc(failure.reason)}</code></p>` : "")
    + (failure.actual !== null ? `<p>${failure.reason === "READ_ACCOUNT_DIFFERS" ? "Meta READ 设定里的账户是" : failure.reason === "TOKEN_PAGE_SCOPE_MISSING" ? "Token 属于" : "Meta 上现在是"}：<code>${esc(failure.actual)}</code></p>` : "")
    + `</div>`;
}

export function metaAdsAccountSettingsHttp(input: {
  manager: U4bMvpManager; controlled: OwnerMetaAdsControlledWriteManager; publicOrigin: string; ownerActor: string;
  // v2.3.3 M1 (Student company partition): the one plan resolver shared with the write composition.
  plans?: U4bApprovedPlanResolver;
  // v2.3.3: one Deploy Logs line per rejected action (fixed codes only).
  log?: (line: string) => void;
}) {
  const plans = input.plans ?? new U4bApprovedPlanResolver(input.controlled.database, input.controlled.vault);
  const staging = new U4bStagingAdapter(input.manager, input.controlled, input.ownerActor, undefined, plans);
  const log = input.log ?? (line => console.warn(line));
  const render = async (response: ServerResponse, httpStatus: number, result: string, failure?: SettingsFailure, prefill?: URLSearchParams,
    suggestions?: readonly U4bRegionalIdentitySuggestion[], token?: U4bTokenPageAccess) => {
      const [status, control, eligible, draftSets] = await Promise.all([input.manager.status(), input.controlled.status(), plans.list(), input.manager.draftSets()]);
      // v2.3.3: after a rejected save the form keeps what the Owner typed (escaped); a GET shows it empty as before.
      const value = (name: string) => { const raw = prefill?.get(name); return raw ? ` value="${esc(raw)}"` : ""; };
      const text = (name: string) => esc(prefill?.get(name) ?? "");
      const gender = (option: string) => prefill?.get("gender") === option ? " selected" : "";
      const current = status.state === "CONFIGURED" ? await input.manager.currentSettings() : null;
      // TOKEN-SCOPE (Owner 2026-11-10): which system user the vault Token belongs to (read-only GET me on each view).
      const tokenOwner = await input.manager.tokenOwnerLabel();
      const tokenOwnerLine = tokenOwner === undefined ? "" : tokenOwner
        ? `<p class="ok">Token 属于：${esc(tokenOwner)}（只读 GET me）</p>`
        : `<p class="warn">Token 属于：读不到（只读 GET me 失败，或还没有连接 Meta READ）</p>`;
      const settingsSummary = current ? `<p class="ok">Revision ${current.revision} · MYR ${current.settings.formalDailyBudgetMyr}/Campaign/day · ${current.settings.locations.length} location(s) · assets verified by GET</p>`
          + (current.settings.advertiserIdentityId && current.settings.payerIdentityId
            ? `<p class="ok">广告主身份 ID ${esc(current.settings.advertiserIdentityId)} · 付款方身份 ID ${esc(current.settings.payerIdentityId)}</p>`
            : `<p class="warn">这个 Revision 没有广告主／付款方身份 ID：请填好后保存新 Revision，再重新生成草稿（否则 Meta 会拒绝 Ad Set）。</p>`)
        : `<p class="warn">NOT_CONFIGURED：安全空白状态；没有账户ID、预算、受众、Pixel或地点。</p>`;
      // REGIONAL-ID: read-only suggestions from this account's existing Ad Sets; never saved until the Owner saves the form.
      const suggestionBox = suggestions?.length ? `<div class="ok" role="status"><p><strong>从本账户现有广告组读到的广告主／付款方</strong>（只读 GET；已填进下面空白的两格，请核对后再保存）：</p><ul>${suggestions.map(item => `<li>广告主 <code>${esc(item.beneficiaryId)}</code> · 付款方 <code>${esc(item.payerId)}</code> · ${esc(item.adSetCount)} 个广告组在用</li>`).join("")}</ul></div>` : "";
      // U4b-FIX2: a set counts as approved only when its six exact request templates were frozen too;
      // an older approval without them shows the approval form again (re-approval only adds the template record).
      const approvalPairs = await Promise.all(draftSets.map(async set => [set.draftSetId,
        await input.manager.draftApproval(set.draftSetId) && await input.manager.requestAuthorizationRecord(set.draftSetId)
          && await input.manager.draftApprovalAnchored(set.draftSetId)] as const));
      const approvals = new Map(approvalPairs);
      const draftRows = draftSets.flatMap(set => set.drafts.map(draft => {
        const approved = approvals.get(set.draftSetId);
        const controls = approved ? (["CAMPAIGN_CREATE", "ADSET_CREATE", "AD_CREATE"] as const).map(action => `<form method="post"><input type="hidden" name="action" value="stage"><input type="hidden" name="draftSetId" value="${esc(set.draftSetId)}"><input type="hidden" name="language" value="${esc(draft.language)}"><input type="hidden" name="stageAction" value="${action}"><label>Type STAGE U4B PAUSED ${action} ${esc(set.draftSetId)} ${esc(draft.language.toUpperCase())}<input name="confirmation" required></label><button type="submit">Stage ${action}</button></form>`).join("")
          : `<form method="post"><input type="hidden" name="action" value="approve-drafts"><input type="hidden" name="draftSetId" value="${esc(set.draftSetId)}"><label>Type APPROVE BILINGUAL PAUSED DRAFTS ${esc(set.draftSetId)}<input name="confirmation" required></label><button type="submit">Approve this bilingual draft set</button></form>`;
        const immutableSummary = { language: draft.language, names: { campaign: draft.campaign.name, adSet: draft.adSet.name, ad: draft.ad.name },
          accountId: draft.accountBinding.adAccountId, objective: draft.campaign.objective,
          conversionLocation: draft.conversionLocation, destinationUrl: draft.destinationUrl,
          pixel: draft.adSet.promotedObject, locations: draft.adSet.targeting.custom_locations,
          age: [draft.adSet.targeting.age_min, draft.adSet.targeting.age_max], genders: draft.adSet.targeting.genders,
          includedAudiences: draft.adSet.targeting.custom_audiences, excludedAudiences: draft.adSet.targeting.excluded_custom_audiences,
          creative: { id: draft.ad.existingCreativeId, actualUrl: draft.ad.creativeEvidence.destinationUrl,
            actualCta: draft.ad.creativeEvidence.cta, copySha256: draft.ad.creativeEvidence.copySha256 },
          budget: { currency: "MYR", dailyMinorUnits: draft.effectiveDailyBudgetMinorUnits },
          advertiserAndPayer: draft.adSet.regionalRegulation ?? "MISSING_REGENERATE_REQUIRED",
          startAt: draft.schedule.startAt, status: "PAUSED" };
        return `<tr><td>${esc(set.taskId)}</td><td>${esc(draft.language.toUpperCase())}</td><td colspan="5"><details><summary>${esc(draft.campaign.name)} · MYR ${esc((draft.effectiveDailyBudgetMinorUnits / 100).toFixed(2))} · PAUSED</summary><pre>${esc(JSON.stringify(immutableSummary, null, 2))}</pre></details></td><td>${controls}</td></tr>`;
      })).join("") || `<tr><td colspan="8">No generated drafts.</td></tr>`;
      const planOptions = eligible.map(plan => `<option value="${esc(plan.taskId)}">${esc(plan.campaignName)} · ${esc(plan.taskId)}</option>`).join("");
      page(response, httpStatus, `<p><a href="/#/ads-center">← 广告中心</a></p><h1>广告设定 · U4b MVP</h1><p>账户级共享契约；设定、草稿与外部对象证据只写入Volume私有控制目录。无数据库表、无migration。</p>${failure ? failureBox(failure) : result ? resultBox(result) : ""}${suggestionBox}${token ? tokenBox(token) : ""}${tokenOwnerLine}${settingsSummary}
      <form method="post"><input type="hidden" name="action" value="token-check"><button type="submit">检查 Token 属于哪个系统用户、有没有专页权限（只读 GET，不保存）</button></form>
      <fieldset><legend>1. 账户广告设定（保存前全部资产只读GET归属核验）</legend><form method="post" autocomplete="off"><input type="hidden" name="action" value="save-settings"><div class="grid"><label>Ad Account ID<input name="adAccountId"${value("adAccountId")} inputmode="numeric" required></label><label>Landing Page URL<input name="destinationUrl"${value("destinationUrl")} type="url" placeholder="https://…" required></label><label>Pixel ID<input name="pixelId"${value("pixelId")} inputmode="numeric" required></label><label>Pixel名称<input name="pixelName"${value("pixelName")} required></label><label>中文Creative ID<input name="creativeZhId"${value("creativeZhId")} inputmode="numeric" required></label><label>中文Creative名称<input name="creativeZhName"${value("creativeZhName")} required></label><label>英文Creative ID<input name="creativeEnId"${value("creativeEnId")} inputmode="numeric" required></label><label>英文Creative名称<input name="creativeEnName"${value("creativeEnName")} required></label><label>年龄下限<input name="ageMin"${value("ageMin")} inputmode="numeric" required></label><label>年龄上限<input name="ageMax"${value("ageMax")} inputmode="numeric" required></label><label>性别<select name="gender"><option value="ALL"${gender("ALL")}>全部</option><option value="MALE"${gender("MALE")}>男性</option><option value="FEMALE"${gender("FEMALE")}>女性</option></select></label><label>正式每日预算／Campaign (MYR)<input name="formalDailyBudgetMyr"${value("formalDailyBudgetMyr")} inputmode="numeric" required></label><label>账户硬上限／Campaign (MYR)<input name="accountHardCapMyr"${value("accountHardCapMyr")} inputmode="numeric" required></label><label>命名模板<input name="namingTemplate"${value("namingTemplate")} placeholder="{date}_{location}_{language}_{conversion}_{object}" required></label></div><label>地点（每行 key|名称|纬度|经度|半径km；可多行）<textarea name="locations" required>${text("locations")}</textarea></label><label>包含Custom Audience（每行 ID|名称；可留空）<textarea name="includedAudiences">${text("includedAudiences")}</textarea></label><label>排除Custom Audience（每行 ID|名称；可留空）<textarea name="excludedAudiences">${text("excludedAudiences")}</textarea></label><label>账户额外禁用词（每行一项；系统底线始终叠加）<textarea name="forbiddenCopyTerms">${text("forbiddenCopyTerms")}</textarea></label><fieldset><legend>广告主和付款方（马来西亚规定，Meta 必填）</legend><p>Meta 要求马来西亚的广告组注明「已验证的广告主」和「付款方」，没填 Meta 会拒绝建立 Ad Set（缺少广告主）。这里填的是 Meta 身份 ID（一串数字），不是名字。地点目前只支持马来西亚。</p><p>怎样找到自己的 ID：最简单是按下面的「从现有广告组读取建议值」，系统会只读 GET 你这个广告账户里已有的广告组，把它们用的广告主／付款方 ID 填进来，你核对后再保存。也可以用 Graph API Explorer 只读 GET <code>act_你的广告账户ID/adsets?fields=name,regional_regulation_identities</code>，<code>universal_beneficiary</code> 是广告主、<code>universal_payer</code> 是付款方。如果账户里还没有任何广告组：先在 Ads Manager 手动建一个广告组，在「广告信息公示 → 选定地区 → 广告主和付款方」选你自己，再回来读取。</p><div class="grid"><label>广告主身份 ID<input name="advertiserIdentityId"${value("advertiserIdentityId")} inputmode="numeric" required></label><label>付款方身份 ID<input name="payerIdentityId"${value("payerIdentityId")} inputmode="numeric" required></label></div></fieldset><label>Type SAVE ACCOUNT AD SETTINGS<input name="confirmation"${value("confirmation")} required></label><button type="submit">GET核验并保存新revision（Write仍OFF）</button> <button type="submit" name="intent" value="suggest-identity" formnovalidate>从现有广告组读取建议值（只读 GET，不保存）</button></form></fieldset>
      <fieldset><legend>2. 已批准package → 双语草稿</legend>${eligible.length && current ? `<form method="post"><input type="hidden" name="action" value="generate"><label>已批准Ads Setup Package<select name="taskId" required>${planOptions}</select></label><label>本轮Owner批准预算上限／Campaign (MYR)<input name="approvedRunMaximumMyr" inputmode="numeric" required></label><label>开始时间（ISO 8601）<input name="startAt" placeholder="2026-11-01T09:00:00+08:00" required></label><label>结束时间（ISO 8601）<input name="endAt" placeholder="2026-11-07T20:00:00+08:00" required></label><label>Type GENERATE BILINGUAL PAUSED DRAFTS<input name="confirmation" required></label><button type="submit">生成中文＋英文草稿（不会调用Meta）</button></form>` : `<p class="warn">需先有账户设定与合格已批准package。</p>`}<p>控制上限当前 MYR ${esc(control.maximumDailyMyr)}；有效上限为账户硬上限、控制上限、本轮批准值三者最小。</p></fieldset>
      <h2>Owner审阅队列</h2><p>每个语言固定 Campaign → Ad Set → Ad，共6个外部写入；只有后续每个对象的单次审批才可执行。上传／新建Creative、WhatsApp转化及兴趣选择器不在MVP。</p><table><thead><tr><th>Task</th><th>语言</th><th>Campaign</th><th>Ad Set</th><th>Ad</th><th>CBO预算</th><th>幂等键</th><th>状态</th></tr></thead><tbody>${draftRows}</tbody></table>`);
  };
  return async (request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> => {
    if (url.pathname !== "/owner/meta-ads-settings") return false;
    if (request.method === "GET") {
      await render(response, 200, url.searchParams.get("result")?.replace(/[^A-Z0-9_]/g, "") ?? "");
      return true;
    }
    if (request.method !== "POST") { page(response, 405, "Method not allowed."); return true; }
    if (request.headers.origin !== input.publicOrigin || request.headers["sec-fetch-site"] === "cross-site") { page(response, 403, "Cross-origin request rejected."); return true; }
    let submitted: URLSearchParams | null = null;
    try {
      const values = await form(request), action = values.get("action"); submitted = values;
      if (action === "save-settings" && values.get("intent") === "suggest-identity") {
        // REGIONAL-ID: read-only GET; fills only the empty identity fields of the same form. Nothing is saved.
        const suggestions = await input.manager.suggestRegionalIdentities(values.get("adAccountId")?.trim());
        const prefill = new URLSearchParams(values); prefill.delete("intent");
        if (!prefill.get("advertiserIdentityId")?.trim()) prefill.set("advertiserIdentityId", suggestions[0]!.beneficiaryId);
        if (!prefill.get("payerIdentityId")?.trim()) prefill.set("payerIdentityId", suggestions[0]!.payerId);
        await render(response, 200, "", undefined, prefill, suggestions); return true;
      }
      if (action === "token-check") {
        // TOKEN-SCOPE: read-only GET me/permissions + me; shows the result, saves nothing.
        await render(response, 200, "", undefined, undefined, undefined, await input.manager.tokenCheck()); return true;
      }
      if (action === "save-settings") {
        if (values.get("confirmation") !== "SAVE ACCOUNT AD SETTINGS") {
          throw new U4bSettingsCheckError("U4B_SETTINGS_CONFIRMATION_REQUIRED", "FORM", [{ field: "confirmation", reason: "CONFIRMATION_MISMATCH" }]);
        }
        const saved = await input.manager.saveSettingsChecked({ adAccountId: values.get("adAccountId"), currency: "MYR", conversionLocation: "WEBSITE_PIXEL_LEAD",
          destinationUrl: values.get("destinationUrl"), pixel: asset(values.get("pixelId"), values.get("pixelName")),
          locations: locations(values.get("locations")), ageMin: Number(values.get("ageMin")), ageMax: Number(values.get("ageMax")),
          genders: [values.get("gender")], includedAudiences: assets(values.get("includedAudiences")),
          excludedAudiences: assets(values.get("excludedAudiences")), creativeZh: asset(values.get("creativeZhId"), values.get("creativeZhName")),
          creativeEn: asset(values.get("creativeEnId"), values.get("creativeEnName")), namingTemplate: values.get("namingTemplate"),
          forbiddenCopyTerms: (values.get("forbiddenCopyTerms") ?? "").split(/\r?\n/).map(value => value.trim()).filter(Boolean),
          formalDailyBudgetMyr: Number(values.get("formalDailyBudgetMyr")), accountHardCapMyr: Number(values.get("accountHardCapMyr")),
          advertiserIdentityId: values.get("advertiserIdentityId")?.trim() || undefined,
          payerIdentityId: values.get("payerIdentityId")?.trim() || undefined });
        // PAGE-CHECK: the page permission GET failing never blocks the save; the page and Deploy Logs say it was not checked.
        if (saved.pageCheck.state === "UNAVAILABLE") {
          log(pageCheckUnavailableLine("save-settings", saved.pageCheck.reason));
          redirect(response, "U4B_ACCOUNT_SETTINGS_SAVED_PAGE_CHECK_UNAVAILABLE"); return true;
        }
        redirect(response, "U4B_ACCOUNT_SETTINGS_SAVED_VERIFIED"); return true;
      }
      if (action === "generate") {
        if (values.get("confirmation") !== "GENERATE BILINGUAL PAUSED DRAFTS") throw new Error("U4B_DRAFT_CONFIRMATION_REQUIRED");
        const plan = (await plans.list()).find(value => value.taskId === values.get("taskId"));
        if (!plan) throw new Error("U4B_APPROVED_PACKAGE_NOT_FOUND");
        const control = await input.controlled.status(); const approved = Number(values.get("approvedRunMaximumMyr"));
        await input.manager.generateDrafts({ taskId: plan.taskId, adsOutputId: plan.adsOutputId,
          adsPlanApprovalId: plan.adsPlanApprovalId, package: plan.package, controlMaximumDailyMinorUnits: control.maximumDailyMinorUnits,
          approvedRunMaximumDailyMinorUnits: Math.round(approved * 100), startAt: values.get("startAt") ?? "", endAt: values.get("endAt") ?? "" });
        redirect(response, "U4B_BILINGUAL_DRAFTS_READY_FOR_OWNER_REVIEW"); return true;
      }
      if (action === "approve-drafts") {
        // U4b-FIX2: approval freezes the exact request template of all six writes (see U4bStagingAdapter).
        await staging.approveDraftSet(values.get("draftSetId") ?? "", values.get("confirmation") ?? "");
        redirect(response, "U4B_DRAFT_SET_APPROVED"); return true;
      }
      if (action === "stage") {
        const language = values.get("language"), stageAction = values.get("stageAction");
        if (!(["zh", "en"] as const).includes(language as "zh" | "en")
          || !(["CAMPAIGN_CREATE", "ADSET_CREATE", "AD_CREATE"] as const).includes(stageAction as "CAMPAIGN_CREATE" | "ADSET_CREATE" | "AD_CREATE")) {
          throw new Error("U4B_STAGE_INPUT_INVALID");
        }
        const staged = await staging.stageChecked({ draftSetId: values.get("draftSetId") ?? "", language: language as "zh" | "en",
          action: stageAction as "CAMPAIGN_CREATE" | "ADSET_CREATE" | "AD_CREATE", confirmation: values.get("confirmation") ?? "" });
        if (staged.pageCheck?.state === "UNAVAILABLE") {
          log(pageCheckUnavailableLine("stage", staged.pageCheck.reason));
          redirect(response, "U4B_OBJECT_STAGED_PAGE_CHECK_UNAVAILABLE"); return true;
        }
        redirect(response, "U4B_OBJECT_STAGED_FOR_SINGLE_USE_APPROVAL"); return true;
      }
      throw new Error("U4B_ACTION_INVALID");
    } catch (error) {
      const failure = failureOf(error), action = submitted?.get("action") ?? null;
      log(metaAdsSettingsRejectionLine(action, failure));
      if (action === "save-settings" && submitted) {
        // Nothing was saved: show the reason above the same form, still holding what the Owner typed.
        try { await render(response, 422, "", failure, submitted); return true; } catch { /* fall back to the plain redirect */ }
      }
      redirect(response, failure.code); return true;
    }
  };
}
