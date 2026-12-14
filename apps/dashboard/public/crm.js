import { mountCustomers } from "./customers.js";

function value(value, fallback = "—") { return value === null || value === undefined || value === "" ? fallback : String(value); }

// Two tabs: the Owner's own customer list (default) and the AI sales conversations.
let crmTab = "customers";

export async function mountCrm(context) {
  const { app, api, t, esc, fmtDate } = context;
  const zh=document.documentElement.lang.startsWith('zh');
  const head = `<header class="page-head"><div><h1>${esc(t("crm.title"))}</h1><p>${esc(t("crm.subtitle"))}</p></div></header>`;
  const tab = (key, label) => `<button type="button" class="button${crmTab === key ? "" : " ghost"}" data-crm-tab="${key}" aria-pressed="${crmTab === key}">${esc(label)}</button>`;
  app.innerHTML = `${head}<nav class="crm-tabs" style="display:flex;gap:8px;margin:8px 0">${tab("customers", zh ? "客户名单" : "Customers")}${tab("conversations", zh ? "AI 对话线索" : "AI conversation leads")}</nav><div data-crm-body></div>`;
  app.querySelectorAll("[data-crm-tab]").forEach(button => button.addEventListener("click", () => { crmTab = button.dataset.crmTab; void mountCrm(context); }));
  const body = app.querySelector("[data-crm-body]");
  if (crmTab === "customers") return mountCustomers({ root: body, api, fmtDate, zh });
  return mountConversations({ ...context, app: body, zh });
}

async function mountConversations({ app, api, t, esc, fmtDate, pill, zh }) {
  const rows = await api("/api/crm");
  if (!rows.length) {
    app.innerHTML = `<section class="crm-empty"><h2>${esc(t("crm.emptyTitle"))}</h2><p>${esc(t("crm.emptyCopy"))}</p></section>`;
    return;
  }
  app.innerHTML = `<section class="crm-list" aria-label="${esc(t("crm.title"))}">${rows.map(row => `<article class="crm-row">
    <div class="crm-identity"><h2>${esc(row.name)}</h2><p>${esc(row.contact)}</p><span>${esc(value(row.source))}${row.campaignAttribution ? ` · ${esc(value(row.campaignAttribution))}` : ""}</span></div>
    <dl><div><dt>${esc(t("crm.stage"))}</dt><dd>${esc(value(row.leadStage))}</dd></div><div><dt>${esc(t("crm.intent"))}</dt><dd>${esc(value(row.intent))}</dd></div><div><dt>${esc(t("crm.owner"))}</dt><dd>${pill(row.ownerMode, row.ownerMode === "HUMAN" ? "waiting" : "live")}</dd></div><div><dt>${esc(t("crm.followup"))}</dt><dd>${esc(value(row.followupStatus))}</dd></div></dl>
    <div class="crm-summary"><p>${esc(value(row.conversationSummary, t("crm.noSummary")))}</p><small>${esc(t("crm.lastContact"))}: ${esc(fmtDate(row.lastContact))} · ${esc(t("common.updated"))} ${esc(fmtDate(row.updatedAt))}</small>
    ${row.replyMode?`<p>${zh?'回复模式':'Reply mode'}: ${esc(row.replyMode)} · ${esc(value(row.replyStatus))}${row.deliveryStatus?` · ${esc(row.deliveryStatus)}`:''}</p><a class="button ghost" href="#/sales-center/${encodeURIComponent(row.id)}">${zh?'打开对话及回复控制':'Open conversation and reply controls'}</a>`:''}</div>
  </article>`).join("")}</section>`;
}
