// Owner's extension area: lists the extensions in extensions/ and opens each page in a new tab.
// Names come from the student's own extension.json, so everything is escaped (text and attributes).

const text = {
  zh: {
    title: "扩展区", subtitle: "你用自己的 Codex 或 Claude Code 在 extensions/ 加的页面和功能。点「开启」会在新分页打开。",
    open: "开启", noPage: "这个扩展没有首页（pages/index.html）", active: "使用中", disabled: "已停用",
    disabledHint: "这些扩展有错，已自动停用；系统和其他扩展照常运作。把错误码交给你的 Codex 修正，重新部署后会再检查一次。",
    unnamed: "（名称不合规则）", empty: "还没有扩展。说明见 docs/extensions/EXTENSION_AREA_FOR_CODEX_ZH.md。",
    cloudOnly: "扩展区只在云端版本（Railway）开启。本机预览不会载入扩展。", employees: n => `${n} 位 AI 员工`, code: "错误码",
  },
  en: {
    title: "Extensions", subtitle: "Pages and features you added in extensions/ with your own Codex or Claude Code. Open runs in a new tab.",
    open: "Open", noPage: "This extension has no start page (pages/index.html)", active: "Active", disabled: "Disabled",
    disabledHint: "These extensions have an error and were disabled; the system and the other extensions keep running. Give the code to your Codex, fix it and redeploy.",
    unnamed: "(invalid name)", empty: "No extensions yet. See docs/extensions/EXTENSION_AREA_FOR_CODEX_ZH.md.",
    cloudOnly: "The extension area runs in the cloud version (Railway) only. Local preview does not load extensions.", employees: n => `${n} AI employees`, code: "Code",
  },
};

function h(value) {
  return String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[char]);
}

// Only same-site extension pages are linked: /extensions/<id>/ with a valid id.
const pageHref = item => typeof item.page === "string" && /^\/extensions\/[a-z][a-z0-9-]{0,47}\/$/.test(item.page) ? item.page : null;

export function extensionAreaMarkup(data, lang = "zh") {
  const L = text[lang] ?? text.zh;
  const head = `<header class="page-head"><div><p class="eyebrow">${h(L.title)}</p><h1>${h(L.title)}</h1><p>${h(L.subtitle)}</p></div></header>`;
  if (!data) return `${head}<p class="notice">${h(L.cloudOnly)}</p>`;
  const active = (data.extensions ?? []).map(item => {
    const href = pageHref(item);
    return `<article class="card"><div class="list-row-top"><h3>${h(item.displayName)}</h3><span class="status-pill live">${h(L.active)}</span></div>
      <p class="meta">${h(item.id)}${item.employees?.length ? ` · ${h(L.employees(item.employees.length))}` : ""}</p>
      ${href ? `<a class="button accent" href="${h(href)}" target="_blank" rel="noopener noreferrer">${h(L.open)} ↗</a>` : `<p class="meta">${h(L.noPage)}</p>`}</article>`;
  }).join("");
  const disabled = (data.disabled ?? []).map(item => `<div class="list-row"><div><h3>${h(item.id ?? L.unnamed)}</h3><div class="meta">${h(L.code)}: <code>${h(item.code)}</code></div></div>
    <span class="status-pill offline">${h(L.disabled)}</span></div>`).join("");
  if (!active && !disabled) return `${head}<p class="notice">${h(L.empty)}</p>`;
  return `${head}${active ? `<section class="campaign-grid">${active}</section>` : ""}
    ${disabled ? `<section><p class="notice warn">${h(L.disabledHint)}</p><div class="detail-list">${disabled}</div></section>` : ""}`;
}

export async function mountExtensionArea({ app, api, language }) {
  const lang = language === "en" ? "en" : "zh";
  let data = null;
  try { data = await api("/api/extensions"); } catch (error) { if (error?.status !== 404) throw error; }
  app.innerHTML = extensionAreaMarkup(data, lang);
}
