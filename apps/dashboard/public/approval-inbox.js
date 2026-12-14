import { outputDisplayName } from "./output-display.js";
import { escapeHtml as esc } from "./approval-renderers/shared.js";

// Presentation-only extension point. A future installed employee can add a filter.
export const ApprovalInboxFilterRegistry = new Map([
  ["all", { label: "inbox.all", matches: () => true }],
  ["marketing", { label: "inbox.marketing", matches: item => item.agentId === "marketing-manager" || item.outputType === "campaign-brief" }],
  ["brand", { label: "inbox.brand", matches: item => item.agentId === "brand-ambassador" || ['creative-package','creative-asset'].includes(item.outputType) }],
  ["ads", { label: "inbox.ads", matches: item => item.agentId === "ads-specialist" || item.outputType === "ads-setup-package" }],
]);
export function pendingInboxItems(rows, filter = "all") {
  const definition = ApprovalInboxFilterRegistry.get(filter) || ApprovalInboxFilterRegistry.get("all");
  return rows.filter(item => item.status === "PENDING" && definition.matches(item))
    .sort((first, second) => new Date(second.requestedAt).getTime() - new Date(first.requestedAt).getTime() || String(first.id).localeCompare(String(second.id)));
}
export function compactApprovalCard(item, { t, employeeName, fmtDate, pill }) {
  if(item.subjectType==='ASSET'&&!item.campaignId)item={...item,campaignName:t('asset.standalone')};
  return `<article class="card approval-inbox-card"><div class="inbox-card-copy"><p class="eyebrow">${esc(item.agentId ? employeeName(item.agentId) : item.agentName || t("common.system"))}</p><h3>${esc(outputDisplayName(item.outputType, t))}</h3><p class="inbox-campaign"><span>${esc(t("common.campaign"))}:</span> ${esc(item.campaignName)}</p><div class="inbox-card-meta"><span>${esc(t("approvals.createdTime"))}: ${fmtDate(item.requestedAt)}</span>${item.versionNumber ? `<span>${esc(t("review.version", { number: item.versionNumber }))}</span>` : ""}${pill(item.status, "waiting")}</div></div><a class="button ghost inbox-review" href="#/approvals/${esc(item.id)}">${esc(t("inbox.review"))} →</a></article>`;
}
export function approvalInboxContent(rows, helpers, filter = "all") {
  const { t } = helpers;
  const items = pendingInboxItems(rows, filter);
  return `<nav class="filter-bar" aria-label="${esc(t("inbox.filter"))}">${[...ApprovalInboxFilterRegistry].map(([key, definition]) => `<button class="filter ${key === filter ? "active" : ""}" data-approval-filter="${esc(key)}" aria-pressed="${key === filter}">${esc(t(definition.label))}</button>`).join("")}</nav><p class="meta">${esc(t("inbox.visibleCount", { count: items.length }))}</p><section class="approval-inbox-list">${items.length ? items.map(item => compactApprovalCard(item, helpers)).join("") : `<p class="empty">${esc(t("inbox.empty"))}</p>`}</section>`;
}
