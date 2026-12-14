// Owner edits the ACTIVE Company Brain in the Dashboard: edit → preview the differences → create a
// new draft version → review and activate it in the existing panel above. Text is escaped everywhere.

const text = {
  zh: {
    title: "在 Dashboard 修改公司大脑", intro: "只开放常改的栏位。改完先预览差异，再建立新版本草稿；草稿要在上方「审核」并「启用」后才会生效，旧版本随时可以还原。",
    groups: { products: "产品与服务", pricing: "价格", schedule: "课程日期与时间", faq: "常见问题", intro: "公司介绍", selling: "卖点" },
    listHint: "一行一项", priceTag: "价格（已由你本人确认）", priceConfirm: "我本人确认这个价格是正确的（AI 会照这个价格回答客户）",
    preview: "预览差异", stage: "建立新版本草稿", cancel: "继续修改", before: "原本", after: "修改后", noChanges: "没有任何修改。",
    staged: rev => `已建立新版本草稿（${rev}）。请在上方「审核」并「启用」。`, revision: rev => `新版本编号：${rev}`,
    dashboardOrigin: "目前启用中的公司大脑已在 Dashboard 修改过。从 Portal 导入新档案，会盖掉这些 Dashboard 修改。",
    portalOrigin: "第一次请用 Portal 建立公司大脑；之后以 Dashboard 为准，在这里修改。", missing: "Portal 档案里没有的栏位不会显示；要新增请先在 Portal 补上再导入一次。",
    errors: {
      COMPANY_BRAIN_PRICE_CONFIRMATION_REQUIRED: "修改价格需要勾选「我本人确认」。", COMPANY_BRAIN_EDIT_STALE: "公司大脑刚换了版本，这次没有建立草稿。请重新整理后再改。",
      COMPANY_BRAIN_EDIT_NO_CHANGES: "没有任何修改。", COMPANY_BRAIN_EDIT_VALUE_EMPTY: "栏位不能是空的。", COMPANY_BRAIN_EDIT_VALUE_TOO_LONG: "内容太长。",
      COMPANY_BRAIN_EDIT_VALUE_INVALID: "内容含有不允许的字元，或列表的一项里有换行。", COMPANY_BRAIN_EDIT_FIELD_NOT_EDITABLE: "这个栏位不能在 Dashboard 修改。",
      COMPANY_BRAIN_EDIT_NO_ACTIVE_PORTABLE_BRAIN: "还没有启用中的公司大脑。请先用 Portal 导出的档案导入并启用。",
      SECURITY_VIOLATION: "内容看起来含有密码、金钥或其他敏感资料，没有储存。", UNAUTHORIZED_REVIEWER: "请先以 Owner 登录。",
    },
    failed: "操作失败。",
  },
  en: {
    title: "Edit Company Brain in the Dashboard", intro: "Only the fields that change often. Preview the differences, then create a new draft version; it takes effect after you review and activate it above, and older versions can be restored.",
    groups: { products: "Products and services", pricing: "Prices", schedule: "Course dates and times", faq: "FAQ", intro: "Company introduction", selling: "Selling points" },
    listHint: "One item per line", priceTag: "price (confirmed by you)", priceConfirm: "I confirm this price myself (the AI will quote it to customers)",
    preview: "Preview changes", stage: "Create new draft version", cancel: "Keep editing", before: "Before", after: "After", noChanges: "Nothing changed.",
    staged: rev => `New draft version created (${rev}). Review and activate it above.`, revision: rev => `New version: ${rev}`,
    dashboardOrigin: "The ACTIVE Company Brain was edited in the Dashboard. Importing a new Portal file will replace those Dashboard edits.",
    portalOrigin: "Create the Company Brain with the Portal the first time; after that the Dashboard is the source of truth, edit it here.", missing: "Fields that are not in the Portal file are not shown; add them in the Portal and import once more.",
    errors: {
      COMPANY_BRAIN_PRICE_CONFIRMATION_REQUIRED: "Tick \"I confirm\" to change a price.", COMPANY_BRAIN_EDIT_STALE: "The Company Brain version just changed; no draft was created. Refresh and edit again.",
      COMPANY_BRAIN_EDIT_NO_CHANGES: "Nothing changed.", COMPANY_BRAIN_EDIT_VALUE_EMPTY: "A field cannot be empty.", COMPANY_BRAIN_EDIT_VALUE_TOO_LONG: "Too long.",
      COMPANY_BRAIN_EDIT_VALUE_INVALID: "Contains characters that are not allowed, or a list item has a line break.", COMPANY_BRAIN_EDIT_FIELD_NOT_EDITABLE: "This field cannot be edited in the Dashboard.",
      COMPANY_BRAIN_EDIT_NO_ACTIVE_PORTABLE_BRAIN: "No ACTIVE Company Brain yet. Import and activate a Portal file first.",
      SECURITY_VIOLATION: "The text looks like it contains a password, key or other sensitive data; nothing was saved.", UNAUTHORIZED_REVIEWER: "Sign in as the Owner first.",
    },
    failed: "The request failed.",
  },
};

function h(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[char]);
}
const style = `<style>.brain-editor-group{border:1px solid rgba(127,127,127,.25);border-radius:10px;padding:10px 14px;margin:10px 0;display:grid;gap:8px}
.brain-editor-table{width:100%;border-collapse:collapse;font-size:14px}.brain-editor-table th,.brain-editor-table td{border-bottom:1px solid rgba(127,127,127,.25);padding:8px;text-align:left;vertical-align:top}</style>`;
const asText = value => Array.isArray(value) ? value.join("\n") : String(value ?? "");
const fromInput = (kind, raw) => kind === "list" ? raw.split(/\r?\n/).map(item => item.trim()).filter(Boolean) : raw;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function companyBrainEditorMarkup(data, lang = "zh") {
  const L = text[lang] ?? text.zh;
  const groups = Object.keys(L.groups).map(group => {
    const fields = data.fields.filter(field => field.group === group);
    if (!fields.length) return "";
    return `<fieldset class="brain-editor-group"><legend>${h(L.groups[group])}</legend>${fields.map(field => `<label class="form-label">${h(field.question)}${field.kind === "list" ? ` <small class="meta">${h(L.listHint)}</small>` : ""}
      <textarea class="form-control" data-brain-field="${h(field.ref)}" data-kind="${h(field.kind)}" rows="${field.kind === "list" ? Math.min(8, Math.max(3, field.value.length + 1)) : 3}">${h(asText(field.value))}</textarea></label>
      ${field.price ? `<label class="meta"><input type="checkbox" data-price-confirm="${h(field.ref)}"> ${h(L.priceConfirm)}</label>` : ""}`).join("")}</fieldset>`;
  }).join("");
  return `${style}<section class="card brain-editor" id="brain-editor"><div class="brain-section-heading"><div><p class="eyebrow">Dashboard</p><h2>${h(L.title)}</h2><p>${h(L.intro)}</p></div></div>
    <p class="notice">${h(data.origin === "DASHBOARD" ? L.dashboardOrigin : L.portalOrigin)}</p><p class="meta">${h(L.missing)}</p>
    <form data-brain-editor>${groups}<div class="ask-actions"><button class="button accent" type="submit">${h(L.preview)}</button></div></form>
    <div id="brain-editor-message" class="notice warn" role="alert" hidden></div><div id="brain-editor-preview"></div></section>`;
}

export function companyBrainDiffMarkup(preview, lang = "zh") {
  const L = text[lang] ?? text.zh;
  const cell = value => Array.isArray(value) ? `<ul>${value.map(item => `<li>${h(item)}</li>`).join("")}</ul>` : `<p style="white-space:pre-wrap">${h(value)}</p>`;
  return `<div class="brain-editor-diff"><p class="meta">${h(L.revision(preview.newBrainRevision))}</p><table class="brain-editor-table"><thead><tr><th></th><th>${h(L.before)}</th><th>${h(L.after)}</th></tr></thead><tbody>
    ${preview.changes.map(change => `<tr><th>${h(L.groups[change.group] ?? change.group)} · ${h(change.question)}${change.price ? ` · ${h(L.priceTag)}` : ""}</th><td>${cell(change.before)}</td><td>${cell(change.after)}</td></tr>`).join("")}
    </tbody></table><div class="ask-actions"><button class="button ghost" type="button" data-brain-editor-cancel>${h(L.cancel)}</button><button class="button accent" type="button" data-brain-editor-stage>${h(L.stage)}</button></div></div>`;
}

export async function mountCompanyBrainEditor({ root, api, notify, refresh, language }) {
  const lang = language === "en" ? "en" : "zh", L = text[lang];
  let data;
  try { data = await api("/api/company-brain/editor"); } catch { return; } // no ACTIVE Portable brain yet, or not the Owner
  const importPanel = root.querySelector("#brain-import-panel");
  if (data.origin === "DASHBOARD" && importPanel) importPanel.insertAdjacentHTML("beforeend", `<p class="notice warn" data-dashboard-edits-warning>${h(L.dashboardOrigin)}</p>`);
  (importPanel ?? root.lastElementChild ?? root).insertAdjacentHTML("afterend", companyBrainEditorMarkup(data, lang));
  const section = root.querySelector("#brain-editor"), message = section.querySelector("#brain-editor-message"), previewTarget = section.querySelector("#brain-editor-preview");
  const show = error => { message.hidden = false; message.textContent = L.errors[error?.code] ?? error?.message ?? L.failed; message.scrollIntoView({ behavior: "smooth", block: "center" }); };
  const request = () => {
    const changes = [];
    section.querySelectorAll("[data-brain-field]").forEach(input => {
      const field = data.fields.find(item => item.ref === input.dataset.brainField);
      const value = fromInput(input.dataset.kind, input.value);
      if (!field || same(value, field.value) || (input.dataset.kind === "text" && value.trim() === String(field.value).trim())) return;
      const confirm = section.querySelector(`[data-price-confirm="${CSS.escape(field.ref)}"]`);
      changes.push({ ref: field.ref, value, ...(field.price ? { priceConfirmed: Boolean(confirm?.checked) } : {}) });
    });
    return { baseVersionId: data.base.versionId, basePackageDigest: data.base.packageDigest, changes };
  };
  section.querySelector("[data-brain-editor]").addEventListener("submit", async event => {
    event.preventDefault(); message.hidden = true; previewTarget.innerHTML = "";
    const body = request();
    if (!body.changes.length) { show({ code: "COMPANY_BRAIN_EDIT_NO_CHANGES" }); return; }
    try {
      const preview = await api("/api/company-brain/editor/preview", { method: "POST", body: JSON.stringify(body) });
      previewTarget.innerHTML = companyBrainDiffMarkup(preview, lang);
      previewTarget.querySelector("[data-brain-editor-cancel]").addEventListener("click", () => { previewTarget.innerHTML = ""; });
      previewTarget.querySelector("[data-brain-editor-stage]").addEventListener("click", async stageEvent => {
        stageEvent.currentTarget.disabled = true;
        try {
          const staged = await api("/api/company-brain/editor/stage", { method: "POST", body: JSON.stringify(body) });
          notify?.(L.staged(staged.brainRevision)); await refresh?.();
        } catch (error) { stageEvent.currentTarget.disabled = false; show(error); }
      });
    } catch (error) { show(error); }
  });
}
