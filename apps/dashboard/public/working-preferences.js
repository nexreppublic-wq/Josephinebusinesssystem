const scopes = ["GLOBAL", "MARKETING", "BRAND", "ADS", "SALES", "WORKFLOW"];

export async function mountWorkingPreferences({ app, api, t, esc, fmtDate, notify }) {
  const employeeScopes={"marketing-manager":"MARKETING","brand-ambassador":"BRAND","ads-specialist":"ADS","sales-consultant":"SALES"};
  const candidate=location.hash.split('/')[2],agentId=employeeScopes[candidate]?candidate:null;
  const employeeName=agentId?t(`employee.${employeeScopes[agentId].toLowerCase()}.name`):null;
  const data = await api(`/api/working-preferences${agentId?`?agentId=${encodeURIComponent(agentId)}`:''}`);
  app.innerHTML = `<header class="page-head"><div><h1>${esc(agentId?t("preferences.employeeTitle",{employee:employeeName}):t("preferences.title"))}</h1><p>${esc(t("preferences.subtitle"))}</p>${agentId?`<a class="button ghost" href="#/chat/${esc(agentId)}">${esc(t("preferences.returnChat",{employee:employeeName}))}</a>`:''}</div></header>
    ${data.activeCompanyBrainRequired?`<section class="notice warn" role="status"><strong>${esc(t("preferences.brainRequired"))}</strong> <a class="button ghost" href="#/brain">${esc(t("preferences.openBrain"))}</a></section>`:""}
    <section class="preference-priority"><h2>${esc(t("preferences.precedence"))}</h2><ol>${data.precedence.map(item => `<li>${esc(t(`preferences.priority.${item}`))}</li>`).join("")}</ol></section>
    ${data.proposals.length ? `<section class="preference-section"><h2>${esc(t("preferences.pending"))}</h2><div class="preference-list">${data.proposals.map(item => `<article class="preference-row"><div><strong>${esc(item.scope)}</strong><p>${esc(item.instruction)}</p></div><div class="preference-actions"><button class="button accent" data-proposal-confirm="${esc(item.id)}">${esc(t("preferences.confirm"))}</button><button class="button ghost" data-proposal-reject="${esc(item.id)}">${esc(t("preferences.reject"))}</button></div></article>`).join("")}</div></section>` : ""}
    <section class="preference-section"><div class="preference-heading"><h2>${esc(t("preferences.saved"))}</h2><button class="button accent" id="preference-add" ${data.activeCompanyBrainRequired?'disabled':''}>${esc(t("preferences.add"))}</button></div>
      <div class="preference-list">${data.preferences.length ? data.preferences.map(item => `<article class="preference-row"><div><span class="status-pill neutral">${esc(item.scope)}</span><h3>${esc(item.instruction)}</h3><p>${esc(t("preferences.version", { version: item.versionNumber }))} · ${esc(fmtDate(item.createdAt))}</p><details><summary>${esc(t("preferences.history"))}</summary>${item.history.map(version => `<p>V${esc(version.versionNumber)} · ${esc(version.status)} · ${esc(version.instruction)}</p>`).join("")}</details></div><div class="preference-actions"><button class="button ghost" data-preference-edit="${esc(item.id)}" data-scope="${esc(item.scope)}" data-instruction="${esc(item.instruction)}">${esc(t("preferences.edit"))}</button>${item.status === "ACTIVE" ? `<button class="button ghost" data-preference-disable="${esc(item.id)}">${esc(t("preferences.disable"))}</button>` : ""}<button class="button ghost" data-preference-delete="${esc(item.id)}">${esc(t("preferences.delete"))}</button></div></article>`).join("") : `<div class="empty">${esc(t("preferences.empty"))}</div>`}</div>
    </section>`;

  const reload = () => mountWorkingPreferences({ app, api, t, esc, fmtDate, notify });
  const reason = () => t("preferences.dashboardConfirmation");
  document.querySelectorAll("[data-proposal-confirm]").forEach(button => button.addEventListener("click", async () => {
    button.disabled = true;
    try { await api(`/api/working-preference-proposals/${button.dataset.proposalConfirm}/confirm`, { method: "POST", body: JSON.stringify({ confirmed: true, confirmationReason: reason() }) }); notify(t("preferences.savedNotice")); await reload(); }
    catch (error) { notify(error.message); button.disabled = false; }
  }));
  document.querySelectorAll("[data-proposal-reject]").forEach(button => button.addEventListener("click", async () => {
    button.disabled = true;
    try { await api(`/api/working-preference-proposals/${button.dataset.proposalReject}/reject`, { method: "POST", body: "{}" }); await reload(); }
    catch (error) { notify(error.message); button.disabled = false; }
  }));
  document.querySelector("#preference-add")?.addEventListener("click", async () => {
    const instruction = prompt(t("preferences.instructionPrompt"))?.trim(); if (!instruction) return;
    const scope = agentId?employeeScopes[agentId]:prompt(t("preferences.scopePrompt"), "GLOBAL")?.trim().toUpperCase(); if (!scopes.includes(scope)) { notify(t("preferences.invalidScope")); return; }
    if(!confirm(`${t('preferences.confirm')}\n${instruction}`))return;
    await api("/api/working-preferences", { method: "POST", body: JSON.stringify({ scope, agentId, workflowContext: null, instruction, confirmed: true, confirmationReason: reason() }) }); await reload();
  });
  document.querySelectorAll("[data-preference-edit]").forEach(button => button.addEventListener("click", async () => {
    const instruction = prompt(t("preferences.instructionPrompt"), button.dataset.instruction)?.trim(); if (!instruction) return;
    if(!confirm(`${t('preferences.confirm')}\n${instruction}`))return;
    const previous=data.preferences.find(item=>item.id===button.dataset.preferenceEdit);
    await api(`/api/working-preferences/${button.dataset.preferenceEdit}/revise`, { method: "POST", body: JSON.stringify({ scope: previous.scope, agentId: previous.agentId, workflowContext: previous.workflowContext, instruction, confirmed: true, confirmationReason: reason() }) }); await reload();
  }));
  document.querySelectorAll("[data-preference-disable]").forEach(button => button.addEventListener("click", async () => {
    if (!confirm(t("preferences.confirm.disable"))) return;
    await api(`/api/working-preferences/${button.dataset.preferenceDisable}/disable`, { method: "POST", body: JSON.stringify({ confirmed: true, confirmationReason: reason() }) }); await reload();
  }));
  document.querySelectorAll("[data-preference-delete]").forEach(button => button.addEventListener("click", async () => {
    if (!confirm(t("preferences.confirm.delete"))) return;
    await api(`/api/working-preferences/${button.dataset.preferenceDelete}/delete`, { method: "POST", body: JSON.stringify({ confirmed: true, confirmationReason: reason() }) }); await reload();
  }));
}
