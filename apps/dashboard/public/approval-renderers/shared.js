export const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, character => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]);
export const label = (pair, language) => pair[language === "en" ? 1 : 0];
export const at = (value, path) => path.split(".").reduce((current, key) => current?.[key], value);
const technicalKey = /(?:^id$|ids$|Id$|_id$|internal|schemaVersion|contractVersion|previousOutput|sourceChecks|source_checks|metadata|trace|provider|runtime|humanFeedbackApplied|strategicChangesEscalated|approvedBusinessKpiPreserved|stopBeforeExecution)/;
const uuid = /\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/gi;
const fieldOrder = ["title", "headline", "hook", "channel", "format", "targetDurationSeconds", "sequence", "durationSeconds", "body", "copy", "visual", "scenes", "cta", "recommendation", "rationale", "requiresHumanDecision"];
const names = {
  headline: ["标题", "Headline"], body: ["正文", "Copy"], cta: ["行动呼吁", "CTA"], channel: ["渠道", "Channel"],
  title: ["标题", "Title"], hook: ["开场吸引点", "Hook"], scenes: ["场景", "Scenes"], sequence: ["顺序", "Sequence"],
  targetDurationSeconds: ["目标时长（秒）", "Target duration (seconds)"], durationSeconds: ["时长（秒）", "Duration (seconds)"],
  visual: ["画面", "Visual"], copy: ["文案", "Copy"], format: ["内容形式", "Format"], caption: ["发布文案", "Caption"],
  concept: ["创意概念", "Creative concept"], artDirection: ["美术方向", "Art direction"], composition: ["画面构图", "Composition"],
  brandElements: ["品牌元素", "Brand elements"], prohibitedElements: ["禁止元素", "Prohibited elements"],
  type: ["素材类型", "Asset type"], rightsStatus: ["授权状态", "Rights status"], consentEvidenceRequired: ["是否需要同意证明", "Consent evidence required"],
  status: ["状态", "Status"], assets: ["素材", "Assets"], definitions: ["指标定义", "KPI definitions"],
  recommendation: ["建议", "Recommendation"], rationale: ["理由", "Rationale"], requiresHumanDecision: ["是否需要人工决定", "Human decision required"],
  item: ["检查项目", "Checklist item"], note: ["说明", "Note"], name: ["名称", "Name"], description: ["说明", "Description"],
  product_or_service: ["产品／服务", "Product / service"], price_or_no_public_price: ["价格", "Price"],
  availability_or_no_limit: ["供应／名额", "Availability"], commercial_terms_or_not_applicable: ["商业条款", "Commercial terms"],
  date_or_not_applicable: ["日期", "Date"], time_or_not_applicable: ["时间", "Time"], location_or_not_applicable: ["地点", "Location"],
  deadline_or_no_deadline: ["截止时间", "Deadline"], tone: ["语气", "Tone"], asset_rule: ["素材使用规则", "Asset usage rules"],
};
const statuses = {
  "Not authorized": ["尚未授权", "Not authorized"],
  NOT_AUTHORIZED: ["尚未授权", "Not authorized"], NOT_CREATED: ["尚未创建", "Not created"],
  NOT_EXECUTED: ["尚未执行", "Not executed"], NOT_ENABLED: ["未启用", "Not enabled"],
  NOT_APPLICABLE: ["不适用", "Not applicable"], VERIFIED: ["已核实", "Verified"],
  RIGHTS_VERIFIED: ["授权已核实", "Rights verified"], RIGHTS_UNVERIFIED: ["授权未核实", "Rights unverified"],
  NEEDS_RIGHTS_CONFIRMATION: ["需要确认授权", "Rights confirmation required"], RIGHTS_EXPIRED: ["授权已过期", "Rights expired"],
  BLOCKED_PENDING_VERIFICATION: ["等待核实，暂不能制作", "Blocked pending verification"],
  PLANNING_ONLY: ["仅完成策划", "Planning only"], REQUIRED_BEFORE_GENERATION: ["制作前需要审批", "Approval required before generation"],
  REQUIRED_SEPARATELY: ["需要单独审批", "Separate approval required"], REQUIRED_BEFORE_RELEASE: ["发布前需要完成", "Required before release"],
  READY_FOR_HUMAN_REVIEW: ["可供人工审核", "Ready for human review"], BLOCKED_MISSING_INPUT: ["缺少资料，暂不能继续", "Blocked: missing information"],
  READY: ["已准备好", "Ready"], BLOCKED: ["暂不能继续", "Blocked"], REQUIRED: ["必须完成", "Required"],
  NOT_REQUESTED: ["尚未请求连接", "Not requested"], PENDING_RUNTIME_CONFIGURATION: ["等待连接配置", "Connection configuration pending"],
  AVAILABLE_READ_ONLY: ["仅可读取", "Read-only available"],
  REAL_IDENTITY: ["真人身份", "Real identity"], SYNTHETIC_IDENTITY: ["合成身份", "Synthetic identity"],
  VOICE: ["声音", "Voice"], IMAGE: ["图片", "Image"], VIDEO: ["视频", "Video"], MUSIC: ["音乐", "Music"],
  REFERENCE_ASSET: ["参考素材", "Reference asset"], PRODUCT_ASSET: ["产品素材", "Product asset"], BRAND_ASSET: ["品牌素材", "Brand asset"],
};
export function businessStatus(value, language) {
  if (typeof value === "boolean") return label(value ? ["是", "Yes"] : ["否", "No"], language);
  return statuses[value] ? label(statuses[value], language) : String(value ?? "");
}
export function readableValue(value, language, key = "") {
  if (value == null || technicalKey.test(key)) return "";
  if (Array.isArray(value)) {
    const items = value.map(item => readableValue(item, language, key)).filter(Boolean);
    return items.length ? `<ol class="review-items">${items.map(item => `<li>${item}</li>`).join("")}</ol>` : "";
  }
  if (typeof value === "object") {
    const rank = name => fieldOrder.includes(name) ? fieldOrder.indexOf(name) : fieldOrder.length;
    const entries = Object.entries(value).filter(([name]) => !technicalKey.test(name)).sort(([first], [second]) => rank(first) - rank(second)).map(([name, item]) => {
      const content = readableValue(item, language, name);
      const title = names[name] ? label(names[name], language) : name.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " ");
      return content ? `<div class="review-field"><dt>${escapeHtml(title)}</dt><dd>${content}</dd></div>` : "";
    }).join("");
    return entries ? `<dl class="review-fields">${entries}</dl>` : "";
  }
  const text = String(value).replace(uuid, "").trim();
  if (!text) return "";
  // Translate contract status/boolean values only; generated prose stays verbatim.
  const translated = typeof value === "boolean" || ["status", "rightsStatus", "type", "consentEvidenceRequired", "requiresHumanDecision"].includes(key);
  return `<p class="review-text">${escapeHtml(translated ? businessStatus(value, language) : text)}</p>`;
}
export function sections(payload, specifications, language) {
  return specifications.map(([path, title, mode]) => {
    const value = at(payload, path);
    if (value == null) return "";
    const content = mode === "status" ? `<p class="review-text">${escapeHtml(businessStatus(value, language))}</p>` : readableValue(value, language);
    return content ? `<section class="review-section"><h4>${escapeHtml(label(title, language))}</h4>${content}</section>` : "";
  }).join("");
}
