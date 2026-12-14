import { renderApprovalOutput } from "./approval-renderers/registry.js";
import { escapeHtml as esc } from "./approval-renderers/shared.js";
import { outputDisplayName } from "./output-display.js";
export const feedbackRequired = (action, note) => action !== "APPROVE" && !String(note ?? "").trim();
export function approvalReviewCard(item, { language, t, employeeName, fmtDate, pill }) {
  if(item.outputType==='creative-asset'&&!item.campaignId)item={...item,campaignName:language==='zh'?'独立素材／素材授权审核':'Standalone asset / Asset Rights Review'};
  if(item.outputType==='creative-asset')return `<article class="card approval-card" data-approval-review="${esc(item.id)}"><h3>${esc(outputDisplayName(item.outputType,t))}</h3><p>${esc(item.campaignName)}</p>${renderApprovalOutput(item,language)}${item.status==='PENDING'?`<textarea class="decision-note" maxlength="2000" placeholder="${esc(t('approvals.note'))}"></textarea><p class="notice warn decision-validation" role="alert" hidden></p><div class="approval-actions"><button class="button accent" data-decision="APPROVE" data-id="${esc(item.id)}">${esc(t('approvals.approve'))}</button><button class="button secondary" data-decision="REQUEST_REVISION" data-id="${esc(item.id)}">${esc(t('approvals.revision'))}</button></div>`:`<p>${esc(item.decisionNote||t('review.recorded'))}</p>`}</article>`;
  const pending = item.status === "PENDING";
  const version = item.payload?.revision?.sequence || item.versionNumber || 1;
  const previous = item.previousVersions || [];
  return `<article class="card approval-card" data-approval-review="${esc(item.id)}">
    <div class="list-row-top"><div><p class="eyebrow">${esc(item.agentId ? employeeName(item.agentId) : item.agentName || "")}</p><h3>${esc(outputDisplayName(item.outputType, t))}</h3><p class="meta">${esc(item.campaignName)} · ${fmtDate(item.requestedAt)}</p></div>${pill(item.status, pending ? "waiting" : item.status === "APPROVED" ? "live" : "offline")}</div>
    <div class="review-mode"><strong>${esc(t("review.humanView"))}</strong><span>${esc(t("review.version", { number: version }))}</span></div>
    ${item.summary ? `<p class="review-summary">${esc(item.summary)}</p>` : ""}${renderApprovalOutput(item, language)}
    ${previous.length ? `<details class="previous-versions"><summary>${esc(t("review.previousVersion"))}</summary>${previous.map((output, index) => `<section class="previous-version"><h4>${esc(t("review.version", { number: output.payload?.revision?.sequence || index + 1 }))}</h4>${renderApprovalOutput(output, language)}</section>`).join("")}</details>` : ""}
    <details class="json-details review-raw"><summary>${esc(t("review.rawData"))} · ${esc(t("review.advanced"))}</summary><pre>${esc(JSON.stringify({ approvalId: item.id, outputId: item.outputId, taskId: item.taskId, campaignId: item.campaignId, outputType: item.outputType, payload: item.payload }, null, 2))}</pre></details>
    <section class="approval-decision"><h4>${esc(t("review.decision"))}</h4>${pending ? `<label class="review-feedback-label">${esc(t("approvals.note"))}<textarea class="decision-note" maxlength="2000" placeholder="${esc(t("approvals.note"))}"></textarea></label><p class="notice warn decision-validation" role="alert" hidden></p><div class="approval-actions"><button class="button accent" data-decision="APPROVE" data-id="${esc(item.id)}">${esc(t("approvals.approve"))}</button><button class="button secondary" data-decision="REQUEST_REVISION" data-id="${esc(item.id)}">${esc(t("approvals.revision"))}</button><button class="button danger" data-decision="REJECT" data-id="${esc(item.id)}">${esc(t("approvals.reject"))}</button></div>` : `<p class="review-text">${esc(item.decisionNote || t("review.recorded"))}</p>`}</section>
  </article>`;
}
export function bindApprovalDecisions({ root, t, api, confirmApproval, notify, errorText, refresh }) {
  root.querySelectorAll("[data-decision]").forEach(button => button.addEventListener("click", async () => {
    const action = button.dataset.decision;
    const card = button.closest("article");
    const feedback = card.querySelector(".decision-note");
    const validation = card.querySelector(".decision-validation");
    const note = feedback.value.trim();
    validation.hidden = !feedbackRequired(action, note);
    validation.textContent = validation.hidden ? "" : t("approvals.noteRequired");
    if (!validation.hidden) { feedback.setAttribute("aria-invalid", "true"); feedback.focus(); return; }
    feedback.removeAttribute("aria-invalid");
    if (action === "APPROVE" && !confirmApproval(t("approvals.confirm"))) return;
    const buttons = card.querySelectorAll("[data-decision]");
    if (button.disabled) return;
    buttons.forEach(item => { item.disabled = true; });
    try { await api(`/api/approvals/${button.dataset.id}/decision`, { method: "POST", body: JSON.stringify({ action, note }) }); notify(t("approvals.recorded")); await refresh(); }
    catch (error) { notify(errorText(error)); buttons.forEach(item => { item.disabled = false; }); }
  }));
}
