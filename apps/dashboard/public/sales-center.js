import { mountWhatsAppInbox } from "./whatsapp-inbox.js";
import { playbookErrorText, playbookFormParse, playbookNoticeText } from "./sales-playbook-form.js";
function escapeHtml(value = "") {
  const element = document.createElement("span");
  element.textContent = String(value);
  return element.innerHTML;
}

function pretty(value) {
  return String(value ?? "—").replaceAll("_", " ").toLowerCase().replace(/\b\w/g, (character) => character.toUpperCase());
}

function valueLabel(value, t) {
  const key = `sales.value.${value}`;
  const result = t(key);
  return result === key ? pretty(value) : result;
}

function dateLabel(value, language) {
  if (!value) return "—";
  return new Intl.DateTimeFormat(language === "zh" ? "zh-MY" : "en-MY", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function statusPill(value, t, tone = "neutral") {
  return `<span class="status-pill ${tone}">${escapeHtml(valueLabel(value, t))}</span>`;
}

function statusCards(status, t) {
  const production = status.integration === "OWNER_UAT";
  return `<section class="sales-status-strip" aria-label="${escapeHtml(t(production ? "sales.productionReadiness" : "sales.previewReadiness"))}">
    <span class="sales-preview-badge">${escapeHtml(t(production ? "sales.ownerWorkspace" : "sales.localPreview"))}</span>
    <div><small>${escapeHtml(t("sales.masterCore"))}</small><strong>V1</strong></div>
    <div><small>${escapeHtml(t("sales.companyBrain"))}</small><strong>${escapeHtml(valueLabel(status.companyBrain, t))}</strong></div>
    <div><small>${escapeHtml(t("sales.workflow"))}</small><strong>${escapeHtml(valueLabel(status.workflowDisplay || status.salesWorkflow || status.workflow, t))}</strong></div>
    <div><small>${escapeHtml(t("sales.channel"))}</small><strong>${escapeHtml(valueLabel(status.channel, t))}</strong></div>
    ${production ? `<div><small>${escapeHtml(t("sales.whatsapp"))}</small><strong>${escapeHtml(valueLabel(status.whatsapp, t))}</strong></div>
    <div><small>${escapeHtml(t("sales.crm"))}</small><strong>${escapeHtml(valueLabel(status.crm, t))}</strong></div>
    <div><small>${escapeHtml(t("sales.humanHandoff"))}</small><strong>${escapeHtml(valueLabel(status.humanHandoff, t))}</strong></div>` : ""}
    <div class="sales-fictional-mark"><strong>${escapeHtml(production ? (status.companyDisplayName || t("sales.companyNotConfigured")) : status.demo.companyDisplayName)}</strong><small>${escapeHtml(t(production ? "sales.realWorkspaceData" : "sales.fictionalData"))}</small></div>
  </section>`;
}

const journeyMilestones = {
  A: ["newLead", "aiGreeting", "serviceQuestion", "groundedAnswer", "discovery", "qualificationEvidence", "qualified", "purchaseIntent", "salesReady", "waitingHuman", "handoffQueue", "customerSummary", "humanTakeover", "humanPaused"],
  B: ["safeLead", "discovery", "nurture", "followupScheduled", "pendingVisible", "customerReply", "followupCancelled", "staleSendZero", "aiContinues"],
};

function journeyProgress(journey, state, t) {
  return `<ol class="sales-demo-milestones" aria-label="${escapeHtml(t(`sales.journey${journey}`))}">${journeyMilestones[journey].map((key, index) => `<li class="${index + 1 <= state.presentationStep ? "done" : index + 1 === state.presentationStep + 1 ? "next" : ""}"><span>${String(index + 1).padStart(2, "0")}</span>${escapeHtml(t(`sales.milestone.${key}`))}</li>`).join("")}</ol>`;
}

function journeyControl(journey, state, t) {
  const isStarted = state.runtimeStep > 0;
  const action = isStarted ? `NEXT_${journey}` : `START_${journey}`;
  const coreComplete = journey === "A" ? state.presentationStep >= 12 : state.complete;
  return `<article class="sales-journey-card">
    <div class="sales-journey-head"><div><span class="sales-journey-letter">${journey}</span><h3>${escapeHtml(t(`sales.journey${journey}`))}</h3></div><strong>${state.presentationStep} / ${state.presentationTotal}</strong></div>
    <p>${escapeHtml(t(`sales.journey${journey}Copy`))}</p><div class="sales-progress"><span style="width:${Math.min(100, state.presentationStep / state.presentationTotal * 100)}%"></span></div>
    ${journeyProgress(journey, state, t)}
    ${coreComplete ? `<p class="sales-journey-note">${escapeHtml(t(journey === "A" && !state.complete ? "sales.finishTakeover" : "sales.journeyComplete"))}</p>` : `<button class="button accent" data-sales-demo="${action}">${escapeHtml(isStarted ? t("sales.runNextStep") : t("sales.startJourney"))}</button>`}
  </article>`;
}

function demoControls(status, t) {
  const demo = status.demo;
  return `<section class="card sales-demo-controls"><div class="sales-demo-toolbar"><div><p class="eyebrow">${escapeHtml(t("sales.demoLabel"))}</p><h2>${escapeHtml(t("sales.demoTitle"))}</h2><p>${escapeHtml(t("sales.demoCopy"))}</p></div><div class="sales-demo-options"><div class="sales-language-switch" role="group" aria-label="${escapeHtml(t("sales.demoLanguage"))}"><button class="${demo.language === "zh" ? "active" : ""}" data-sales-language="zh">中文 Demo</button><button class="${demo.language === "en" ? "active" : ""}" data-sales-language="en">English Demo</button></div><button class="button ghost" data-sales-demo="RESET">↻ ${escapeHtml(t("sales.resetDemo"))}</button></div></div>
    <div class="sales-journeys">${journeyControl("A", demo.journeys.A, t)}${journeyControl("B", demo.journeys.B, t)}</div>
    <details class="sales-rehearsal"><summary>${escapeHtml(t("sales.rehearsalChecklist"))}</summary><div><section><h3>${escapeHtml(t("sales.beforeDemo"))}</h3><p>${escapeHtml(t("sales.beforeDemoSteps"))}</p></section><section><h3>${escapeHtml(t("sales.duringDemo"))}</h3><p>${escapeHtml(t("sales.duringDemoSteps"))}</p></section><section><h3>${escapeHtml(t("sales.recovery"))}</h3><p>${escapeHtml(t("sales.recoverySteps"))}</p></section></div></details></section>`;
}

function workflowFlow(definition, t) {
  if (!definition) return "";
  const steps = definition.steps.map((step, index) => `<li><span>${index + 1}</span><strong>${escapeHtml(step.label)}</strong></li>`).join("");
  const branches = definition.branches.map((branch) => `<li><strong>${escapeHtml(branch.label)}</strong><span>${escapeHtml(branch.actions.map(pretty).join(" → "))}</span></li>`).join("");
  return `<div class="sales-workflow-preview"><ol>${steps}</ol><div><h4>${escapeHtml(t("sales.workflowBranches"))}</h4><ul>${branches}</ul></div></div>`;
}

function workflowActions(item, t) {
  const actions = [];
  if (item.status === "DRAFT") actions.push(`<button class="button ghost" data-workflow-action="preview" data-workflow-id="${escapeHtml(item.workflowId)}">${escapeHtml(t("sales.workflowPreview"))}</button>`);
  if (item.status === "PREVIEWED") actions.push(`<button class="button accent" data-workflow-action="approve" data-workflow-id="${escapeHtml(item.workflowId)}">${escapeHtml(t("sales.workflowApprove"))}</button>`);
  if (item.status === "HUMAN_APPROVED") actions.push(`<button class="button accent" data-workflow-action="activate" data-workflow-id="${escapeHtml(item.workflowId)}">${escapeHtml(t("sales.workflowActivate"))}</button>`);
  if (item.approvedAt && item.status === "SUPERSEDED") actions.push(`<button class="button ghost" data-workflow-action="restore" data-workflow-id="${escapeHtml(item.workflowId)}">${escapeHtml(t("sales.workflowRestore"))}</button>`);
  if (["DRAFT", "PREVIEWED"].includes(item.status)) actions.push(`<button class="button ghost" data-workflow-edit="${escapeHtml(item.workflowId)}">${escapeHtml(t("sales.workflowRevise"))}</button>`);
  return actions.join("");
}

function workflowSettings(workspace, status, t, error = null) {
  if (!workspace && status.companyBrain !== "ACTIVE") return `<section class="card sales-workflow-settings"><div class="section-head"><div><p class="eyebrow">${escapeHtml(t("sales.workflowSettings"))}</p><h2>${escapeHtml(t("sales.workflowUnavailable"))}</h2></div></div></section>`;
  if (!workspace) return `<section class="card sales-workflow-settings"><div class="section-head"><div><p class="eyebrow">${escapeHtml(t("sales.workflowSettings"))}</p><h2>${escapeHtml(t("sales.workflowStateUnavailable"))}</h2><p>${escapeHtml(error || t("sales.workflowStateUnavailableDetail"))}</p></div></div></section>`;
  if (!workspace.active && status.ownerAiRuntimeActive) return `<section class="card sales-workflow-settings"><div class="sales-workflow-header"><div><p class="eyebrow">${escapeHtml(t("sales.workflowSettings"))}</p><h2>${escapeHtml(t("sales.ownerAiRuntimeActive"))}</h2><p>${escapeHtml(t("sales.ownerAiRuntimeActiveDetail"))}</p></div>${statusPill("OWNER_AI_AUTO",t,"live")}</div></section>`;
  if (!workspace.active) return `<section class="card sales-workflow-settings"><div class="sales-workflow-header"><div><p class="eyebrow">${escapeHtml(t("sales.workflowSettings"))}</p><h2>${escapeHtml(t("sales.workflowNeedsConfiguration"))}</h2><p>${escapeHtml(t("sales.workflowNeedsConfigurationDetail"))}</p>${workspace.blocker?.code ? `<small>${escapeHtml(workspace.blocker.code)}</small>` : ""}</div>${statusPill("NOT_CONFIGURED",t,"waiting")}</div><a class="button ghost" href="#/brain">${escapeHtml(t("sales.reviewCompanyBrain"))}</a></section>`;
  const active = workspace.active;
  const history = workspace.history ?? [];
  const execution = workspace.execution;
  const executionVisibility = execution ? `<section class="sales-workflow-execution" aria-label="${escapeHtml(t("sales.workflowExecution"))}">
    <h3>${escapeHtml(t("sales.workflowExecution"))}</h3>
    <dl>
      <div><dt>${escapeHtml(t("sales.workflowActive"))}</dt><dd>${escapeHtml(execution.activeWorkflowName)}${execution.activeWorkflowVersion ? ` · v${escapeHtml(execution.activeWorkflowVersion)}` : ""}</dd></div>
      <div><dt>${escapeHtml(t("sales.workflowCurrentStep"))}</dt><dd>${escapeHtml(execution.currentStepId)}</dd></div>
      <div><dt>${escapeHtml(t("sales.workflowLastTransition"))}</dt><dd>${escapeHtml(execution.lastTransition)}</dd></div>
      <div><dt>${escapeHtml(t("sales.workflowNextAction"))}</dt><dd>${escapeHtml(execution.nextExpectedAction)}</dd></div>
      <div><dt>${escapeHtml(t("sales.workflowOwner"))}</dt><dd>${escapeHtml(execution.ownerMode)}</dd></div>
    </dl>
  </section>` : `<p class="meta sales-workflow-no-execution">${escapeHtml(t("sales.workflowNoExecution"))}</p>`;
  return `<section class="card sales-workflow-settings">
    <div class="sales-workflow-header"><div><p class="eyebrow">${escapeHtml(t("sales.workflowSettings"))}</p><h2>${escapeHtml(active.name)}</h2><p>${escapeHtml(t(active.source === "CUSTOM" ? "sales.workflowCustomActive" : "sales.workflowBrainDefault"))}</p>${active.fallback ? `<p class="notice warn" role="status" data-workflow-brain-changed>${escapeHtml(t("sales.workflowBrainChangedFallback", { name: active.fallback.name, version: active.fallback.version }))}</p>` : ""}</div>${statusPill(active.source === "CUSTOM" ? "ACTIVE" : "COMPANY_BRAIN_DEFAULT",t,active.source === "CUSTOM" ? "live" : "neutral")}</div>
    ${workflowFlow(active.definition,t)}
    ${executionVisibility}
    <details class="sales-workflow-builder"><summary>${escapeHtml(t("sales.workflowCreate"))}</summary><form data-workflow-form><label>${escapeHtml(t("sales.workflowName"))}<input name="name" required maxlength="120" value="${escapeHtml(t("sales.workflowNewName"))}"></label><label>${escapeHtml(t("sales.workflowDescribe"))}<textarea name="description" required minlength="10" maxlength="5000" placeholder="${escapeHtml(t("sales.workflowPlaceholder"))}"></textarea></label><input type="hidden" name="workflowId"><p>${escapeHtml(t("sales.workflowDraftOnly"))}</p><button class="button accent" type="submit">${escapeHtml(t("sales.workflowSaveDraft"))}</button></form></details>
    <div class="sales-workflow-toolbar"><h3>${escapeHtml(t("sales.workflowHistory"))}</h3><button class="button ghost" data-workflow-reset>${escapeHtml(t("sales.workflowReset"))}</button></div>
    <div class="sales-workflow-history">${history.length ? history.map((item) => `<article><div><strong>v${item.version} · ${escapeHtml(item.name)}</strong>${statusPill(item.status,t,item.status === "ACTIVE" ? "live" : "neutral")}</div><p>${escapeHtml(item.naturalLanguageIntent)}</p><small>${escapeHtml(dateLabel(item.createdAt,"en"))}</small><div class="sales-workflow-actions">${workflowActions(item,t)}</div></article>`).join("") : `<p class="meta">${escapeHtml(t("sales.workflowNoHistory"))}</p>`}</div>
  </section>`;
}

// ---- Sales playbook (1.1.0) for WhatsApp AI: 3 mode templates + the student's own settings -------------------------
const PLAYBOOK_MODES = ["DIRECT_CLOSE", "QA_GUIDE", "BOOKING", "CUSTOM"];
function playbookFormLines(playbook) {
  return {
    stages: (playbook?.stages ?? []).map((stage) => [stage.goal, ...(stage.questions.length ? [stage.questions.join("；")] : [])].join(" | ")).join("\n"),
    doNotTeachFree: (playbook?.doNotTeachFree ?? []).join("\n"),
    followUpMaxCount: String(playbook?.followUpMaxCount ?? 2),
    handoffs: (playbook?.handoffRules ?? []).map((rule) => `${rule.label}: ${rule.keywords.join(", ")}`).join("\n"),
  };
}
// Turns the plain-text form into { playbook, lines, notices } (tidied, see sales-playbook-form.js); the server validates again.
function playbookFromForm(data) { return playbookFormParse(data); }
// v2.3.3: a mode's example is shown as grey placeholder text, never mixed into what the Owner types.
const PLAYBOOK_TEXT_BOXES = ["stages", "doNotTeachFree", "handoffs"];
function playbookPlaceholders(form, template) {
  const example = playbookFormLines(template);
  for (const key of PLAYBOOK_TEXT_BOXES) form.elements[key].placeholder = template ? example[key] : "";
}
function playbookSummary(definition, t) {
  if (!definition) return "";
  const stages = definition.stages.map((stage, index) => `<li><span>${index + 1}</span><strong>${escapeHtml(stage.goal)}</strong>${stage.questions.length ? `<small>${escapeHtml(stage.questions.join(" · "))}</small>` : ""}</li>`).join("");
  return `<div class="sales-workflow-preview"><p><strong>${escapeHtml(t("sales.playbookMode"))}:</strong> ${escapeHtml(t(`sales.playbookMode.${definition.mode}`))} · <strong>${escapeHtml(t("sales.playbookFollowUpLabel"))}:</strong> ${escapeHtml(String(definition.followUpMaxCount))}</p><ol>${stages}</ol>${definition.handoffRules.length ? `<div><h4>${escapeHtml(t("sales.playbookHandoffLabel"))}</h4><ul>${definition.handoffRules.map((rule) => `<li><strong>${escapeHtml(rule.label)}</strong><span>${escapeHtml(rule.keywords.join(", "))}</span></li>`).join("")}</ul></div>` : ""}</div>`;
}
function playbookActions(item, t) {
  const id = escapeHtml(item.workflowId), actions = [];
  if (item.status === "DRAFT") actions.push(`<button class="button ghost" data-playbook-action="preview" data-playbook-id="${id}">${escapeHtml(t("sales.workflowPreview"))}</button>`);
  if (item.status === "PREVIEWED") actions.push(`<button class="button accent" data-playbook-action="approve" data-playbook-id="${id}">${escapeHtml(t("sales.workflowApprove"))}</button>`);
  if (item.status === "HUMAN_APPROVED") actions.push(`<button class="button accent" data-playbook-action="activate" data-playbook-id="${id}">${escapeHtml(t("sales.workflowActivate"))}</button>`);
  if (item.approvedAt && item.status === "SUPERSEDED") actions.push(`<button class="button ghost" data-playbook-action="restore" data-playbook-id="${id}">${escapeHtml(t("sales.workflowRestore"))}</button>`);
  if (["DRAFT", "PREVIEWED"].includes(item.status)) actions.push(`<button class="button ghost" data-playbook-edit="${id}">${escapeHtml(t("sales.workflowRevise"))}</button>`);
  return actions.join("");
}
function playbookSettings(workspace, t, error = null) {
  const head = `<p class="eyebrow">${escapeHtml(t("sales.playbookSettings"))}</p>`;
  if (!workspace) return `<section class="card sales-workflow-settings" data-playbook-settings><div class="section-head"><div>${head}<h2>${escapeHtml(t("sales.playbookStateUnavailable"))}</h2><p>${escapeHtml(error || "")}</p></div></div></section>`;
  const active = workspace.active, history = workspace.history ?? [];
  // STALE: the Company Brain changed after this playbook was confirmed. The form starts from it so the Owner can reconfirm.
  const health = ["STALE", "INVALID"].includes(workspace.activeHealth) ? workspace.activeHealth : null;
  const reconfirm = health === "STALE" && active ? active.definition : null;
  const initial = reconfirm ? playbookFormLines(reconfirm) : { stages: "", doNotTeachFree: "", handoffs: "", followUpMaxCount: "2" };
  const example = playbookFormLines(workspace.templates?.[reconfirm?.mode ?? "DIRECT_CLOSE"]);
  const healthNotice = health ? `<p class="notice warn" role="alert" data-playbook-health="${health}">${escapeHtml(t(health === "STALE" ? "sales.playbookStaleNotice" : "sales.playbookInvalidNotice"))}</p>` : "";
  return `<section class="card sales-workflow-settings" data-playbook-settings>
    <div class="sales-workflow-header"><div>${head}<h2>${escapeHtml(active ? active.name : t("sales.playbookNone"))}</h2><p>${escapeHtml(t("sales.playbookBoundary"))}</p></div>${statusPill(active ? "ACTIVE" : "NOT_CONFIGURED", t, active ? "live" : "neutral")}</div>
    ${healthNotice}
    ${active ? playbookSummary(active.definition, t) : ""}
    ${active ? `<button class="button ghost" data-playbook-deactivate>${escapeHtml(t("sales.playbookDeactivate"))}</button>` : ""}
    <details class="sales-workflow-builder"${reconfirm ? " open" : ""}><summary>${escapeHtml(t(reconfirm ? "sales.playbookReconfirm" : "sales.playbookCreate"))}</summary><form data-playbook-form>
      <label>${escapeHtml(t("sales.playbookName"))}<input name="name" required maxlength="120" value="${escapeHtml(t("sales.playbookNewName"))}"></label>
      <label>${escapeHtml(t("sales.playbookDescribe"))}<textarea name="description" maxlength="5000"></textarea></label>
      <label>${escapeHtml(t("sales.playbookMode"))}<select name="mode">${PLAYBOOK_MODES.map((mode) => `<option value="${mode}"${reconfirm?.mode === mode ? " selected" : ""}>${escapeHtml(t(`sales.playbookMode.${mode}`))}</option>`).join("")}</select></label>
      <label>${escapeHtml(t("sales.playbookStages"))}<textarea name="stages" rows="5" placeholder="${escapeHtml(example.stages)}">${escapeHtml(initial.stages)}</textarea></label>
      <label>${escapeHtml(t("sales.playbookDoNotTeach"))}<textarea name="doNotTeachFree" rows="3" placeholder="${escapeHtml(example.doNotTeachFree)}">${escapeHtml(initial.doNotTeachFree)}</textarea></label>
      <label>${escapeHtml(t("sales.playbookFollowUps"))}<input name="followUpMaxCount" type="number" min="0" max="5" required value="${escapeHtml(initial.followUpMaxCount)}"></label>
      <label>${escapeHtml(t("sales.playbookHandoffs"))}<textarea name="handoffs" rows="5" placeholder="${escapeHtml(example.handoffs)}">${escapeHtml(initial.handoffs)}</textarea></label>
      <p data-playbook-example-hint>${escapeHtml(t("sales.playbookExampleHint"))} <button class="button ghost" type="button" data-playbook-example>${escapeHtml(t("sales.playbookExample"))}</button></p>
      <input type="hidden" name="workflowId"><p>${escapeHtml(t("sales.playbookDraftOnly"))}</p>
      <button class="button accent" type="submit">${escapeHtml(t("sales.playbookSaveDraft"))}</button></form></details>
    <div class="sales-workflow-toolbar"><h3>${escapeHtml(t("sales.playbookHistory"))}</h3></div>
    <div class="sales-workflow-history">${history.length ? history.map((item) => `<article><div><strong>v${item.version} · ${escapeHtml(item.name)}</strong>${statusPill(item.status, t, item.status === "ACTIVE" ? "live" : "neutral")}</div><p>${escapeHtml(item.naturalLanguageIntent)} · ${escapeHtml(t(`sales.playbookMode.${item.definition.mode}`))}</p><small>${escapeHtml(dateLabel(item.createdAt, "en"))}</small><div class="sales-workflow-actions">${playbookActions(item, t)}</div></article>`).join("") : `<p class="meta">${escapeHtml(t("sales.playbookNoHistory"))}</p>`}</div>
  </section>`;
}
function bindPlaybookSettings({ app, api, t, notify, playbooks, reload }) {
  const form = app.querySelector("[data-playbook-form]");
  const fill = (playbook) => { const lines = playbookFormLines(playbook); for (const key of ["stages", "doNotTeachFree", "followUpMaxCount"]) form.elements[key].value = lines[key]; form.elements.handoffs.value = lines.handoffs; };
  // Changing the mode only changes the grey example; what was typed stays. The button copies the example into empty boxes.
  form?.elements.mode.addEventListener("change", () => playbookPlaceholders(form, playbooks?.templates?.[form.elements.mode.value]));
  form?.querySelector("[data-playbook-example]")?.addEventListener("click", () => { const template = playbooks?.templates?.[form.elements.mode.value]; if (!template) return; const lines = playbookFormLines(template); for (const key of PLAYBOOK_TEXT_BOXES) if (!form.elements[key].value.trim()) form.elements[key].value = lines[key]; });
  form?.addEventListener("submit", async (event) => { event.preventDefault(); const data = new FormData(form); const workflowId = String(data.get("workflowId") ?? ""); const target = workflowId ? `/api/sales/playbooks/${encodeURIComponent(workflowId)}/revise` : "/api/sales/playbooks"; const parsed = playbookFromForm(data); if (parsed.issue) { notify(playbookErrorText({ validation: parsed.issue }, t)); return; } try { await api(target, { method: "POST", body: JSON.stringify({ name: data.get("name"), description: data.get("description"), playbook: parsed.playbook }) }); notify([t("sales.playbookDraftSaved"), playbookNoticeText(parsed.notices, t)].filter(Boolean).join(" ")); await reload(); } catch (error) { notify(playbookErrorText(error, t, parsed.lines)); } });
  app.querySelectorAll("[data-playbook-action]").forEach((button) => button.addEventListener("click", async () => { button.disabled = true; try { const action = button.dataset.playbookAction; await api(`/api/sales/playbooks/${encodeURIComponent(button.dataset.playbookId)}/${action}`, { method: "POST", body: JSON.stringify(action === "approve" ? { note: t("sales.workflowApprovalNote") } : {}) }); notify(t(`sales.workflowAction.${action}`)); await reload(); } catch (error) { notify(error.message); button.disabled = false; } }));
  app.querySelectorAll("[data-playbook-edit]").forEach((button) => button.addEventListener("click", () => { const record = playbooks?.history?.find((item) => item.workflowId === button.dataset.playbookEdit); if (!record || !form) return; form.elements.name.value = record.name; form.elements.description.value = record.naturalLanguageIntent; form.elements.mode.value = record.definition.mode; fill(record.definition); form.elements.workflowId.value = record.workflowId; form.closest("details").open = true; form.elements.description.focus(); }));
  app.querySelector("[data-playbook-deactivate]")?.addEventListener("click", async (event) => { event.currentTarget.disabled = true; try { await api("/api/sales/playbooks/deactivate", { method: "POST", body: "{}" }); notify(t("sales.playbookDeactivated")); await reload(); } catch (error) { notify(error.message); event.currentTarget.disabled = false; } });
}

function stageRail(current, t) {
  const stages = ["NEW", "ENGAGED", "DISCOVERY", "QUALIFIED", "SALES_READY"];
  const currentIndex = stages.indexOf(current);
  return `<div class="sales-stage-rail" aria-label="${escapeHtml(t("sales.stageJourney"))}">${stages.map((stage, index) => `<span class="${current === stage ? "active" : currentIndex >= 0 && index < currentIndex ? "done" : ""}">${escapeHtml(valueLabel(stage, t))}</span>`).join("")}<span class="branch ${current === "NURTURE" ? "active" : ""}">${escapeHtml(valueLabel("NURTURE", t))}</span></div>`;
}

function leadCard(lead, t, language, real) {
  const tone = lead.owner_mode === "WAITING_HUMAN" ? "waiting" : lead.owner_mode === "HUMAN" ? "pending" : "live";
  return `<a class="card sales-lead-card ${lead.owner_mode === "WAITING_HUMAN" ? "needs-attention" : ""}" href="#/sales-center/${encodeURIComponent(lead.conversation_id)}"><div class="list-row-top"><div><small class="sales-demo-person">${escapeHtml(t(real ? "sales.realLead" : "sales.demoLead"))}</small><h3>${escapeHtml(lead.display_name)}</h3><p class="meta">${escapeHtml(t("sales.lastContact"))} · ${escapeHtml(dateLabel(lead.last_message_at, language))}</p></div>${statusPill(lead.owner_mode, t, tone)}</div>${stageRail(lead.lead_stage, t)}<div class="sales-lead-facts"><span>${escapeHtml(t("sales.intent"))}<strong>${escapeHtml(valueLabel(lead.intent, t))}</strong></span><span>${escapeHtml(t("sales.nextFollowUp"))}<strong>${escapeHtml(dateLabel(lead.next_follow_up_at, language))}</strong></span></div><div class="sales-card-footer"><span>${escapeHtml(t("sales.owner"))}: ${escapeHtml(valueLabel(lead.owner_mode, t))}</span><strong>${escapeHtml(t("sales.openConversation"))} →</strong></div></a>`;
}

function queueCard(item, t, language) {
  return `<a class="sales-queue-card" href="#/sales-center/${encodeURIComponent(item.lead.conversation_id)}"><div><span>${escapeHtml(t("sales.handoffRequired"))}</span><h3>${escapeHtml(item.lead.display_name)}</h3><p>${escapeHtml(valueLabel(item.reason_code, t))}</p><small>${escapeHtml(dateLabel(item.requested_at, language))}</small></div><strong>${escapeHtml(t("sales.reviewNow"))} →</strong></a>`;
}

function listView(leads, queue, t, language, real) {
  return `<section class="sales-columns"><div><div class="section-head"><h2>${escapeHtml(t("sales.leads"))}</h2><span class="meta">${escapeHtml(t("sales.leadCount", { count: leads.length }))}</span></div><div class="sales-lead-grid">${leads.length ? leads.map((lead) => leadCard(lead, t, language, real)).join("") : `<div class="empty">${escapeHtml(t("sales.emptyLeads"))}</div>`}</div></div><aside><div class="section-head"><h2>${escapeHtml(t("sales.handoffQueue"))}</h2><span class="status-pill ${queue.length ? "waiting" : "neutral"}">${queue.length}</span></div><div class="detail-list">${queue.length ? queue.map((item) => queueCard(item, t, language)).join("") : `<div class="empty">${escapeHtml(t("sales.emptyQueue"))}</div>`}</div></aside></section>`;
}

const lockedFields = ["contact_id", "conversation_id", "lead_stage", "intent", "owner_mode", "handoff_reason", "next_follow_up_at", "last_message_at"];

function summaryList(items, emptyText) {
  return items.length ? `<ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>` : `<p class="meta">${escapeHtml(emptyText)}</p>`;
}

function humanValue(value) {
  if (value === null || value === undefined) return "—";
  if (Array.isArray(value)) return value.map((item) => humanValue(item)).join(" · ");
  if (typeof value !== "object") return String(value);
  if ("amount" in value && value.currency === "MYR") return `RM${value.amount}`;
  return Object.entries(value).filter(([key]) => !key.includes("notice") && !key.endsWith("_id")).map(([key, item]) => `${pretty(key)}: ${humanValue(item)}`).join(" · ");
}

function previewMessageText(value, demoLanguage) {
  const text = String(value ?? "");
  if (demoLanguage !== "zh") return text;
  const localizedSource = /^“([^”]+)”/.exec(text);
  return localizedSource?.[1] ?? text;
}

function handoffBanner(detail, t) {
  if (!detail.ownership.can_take_over) return "";
  return `<section class="sales-handoff-alert"><div><span>${escapeHtml(t("sales.handoffRequired"))}</span><h2>${escapeHtml(valueLabel(detail.customer_summary.handoff_reason, t))}</h2><p>${escapeHtml(detail.customer_summary.suggested_human_next_step || t("sales.takeoverCopy"))}</p></div><button class="button accent" data-sales-takeover data-revision="${detail.lead.revision}">${escapeHtml(t("sales.takeover"))}</button></section>`;
}

function ownerPanel(detail, t) {
  if (detail.ownership.ai_paused) return `<section class="sales-owner-banner human"><div><span>${escapeHtml(t("sales.humanHandling"))}</span><strong>${escapeHtml(t("sales.aiPausedShort"))}</strong></div><form data-sales-return><label>${escapeHtml(t("sales.returnReason"))}<textarea required maxlength="500" name="reason" placeholder="${escapeHtml(t("sales.returnPlaceholder"))}"></textarea></label><button class="button ghost" type="submit">${escapeHtml(t("sales.returnToAi"))}</button></form></section>`;
  return `<section class="sales-owner-banner ai"><span>${escapeHtml(t("sales.aiHandling"))}</span><strong>${escapeHtml(t("sales.aiOwns"))}</strong></section>`;
}

function detailView(detail, t, language, demoLanguage) {
  const lead = detail.lead;
  const human = detail.ownership.ai_paused;
  return `<a class="button ghost sales-back" href="#/sales-center">← ${escapeHtml(t("sales.backToLeads"))}</a>${handoffBanner(detail, t)}${ownerPanel(detail, t)}
  <section class="sales-detail-head card selected"><div><p class="eyebrow">${escapeHtml(t("sales.selectedLead"))}</p><h2>${escapeHtml(lead.display_name)}</h2><p>${escapeHtml(t("sales.intent"))}: ${escapeHtml(valueLabel(lead.intent, t))}</p></div><div>${statusPill(lead.owner_mode, t, detail.ownership.can_take_over ? "waiting" : human ? "pending" : "live")}</div>${stageRail(lead.lead_stage, t)}</section>
  <section class="sales-detail-grid"><div class="card sales-conversation-card"><div class="section-head"><h2>${escapeHtml(t("sales.timeline"))}</h2><span class="meta">${detail.messages.length}</span></div><div class="sales-timeline">${detail.messages.map((message) => { const actorClass = message.actor === "CUSTOMER" ? "customer" : message.actor === "HUMAN" ? "human" : message.actor === "SYSTEM" ? "system" : "ai"; const actorLabel = message.actor === "CUSTOMER" ? t("sales.customer") : message.actor === "HUMAN" ? t("sales.human") : message.actor === "SYSTEM" ? t("sales.system") : t("sales.aiEmployee"); return `<article class="sales-message ${actorClass}"><header><strong>${escapeHtml(actorLabel)}</strong><small>${escapeHtml(dateLabel(message.occurred_at, language))}</small></header><p>${escapeHtml(previewMessageText(message.text, message.actor === "CUSTOMER" ? demoLanguage : "en"))}</p>${message.delivery_status ? `<span>${escapeHtml(valueLabel(message.delivery_status, t))}</span>` : ""}</article>`; }).join("")}</div></div>
  <aside class="sales-summary-stack"><section class="card sales-summary"><p class="eyebrow">${escapeHtml(t("sales.whyHandoff"))}</p><h2>${escapeHtml(t("sales.customerSummary"))}</h2><div class="sales-summary-section"><h3>${escapeHtml(t("sales.customerNeed"))}</h3>${summaryList(detail.customer_summary.customer_supplied_information.map((item) => previewMessageText(item.quote, demoLanguage)), t("sales.noneRecorded"))}</div><div class="sales-summary-section"><h3>${escapeHtml(t("sales.companyFacts"))}</h3>${summaryList(detail.customer_summary.grounded_company_facts.map((item) => `${valueLabel(item.fact_type, t)}: ${humanValue(item.value)}`), t("sales.noneRecorded"))}</div><div class="sales-summary-section"><h3>${escapeHtml(t("sales.intentAndStage"))}</h3>${summaryList(Object.entries(detail.customer_summary.system_decisions).map(([key, value]) => `${t(`sales.decision.${key}`)}: ${valueLabel(value, t)}`), t("sales.noneRecorded"))}</div><div class="sales-summary-section"><h3>${escapeHtml(t("sales.objections"))}</h3>${summaryList(detail.customer_summary.questions_and_objections.map((item) => previewMessageText(item, demoLanguage)), t("sales.noneRecorded"))}</div><div class="sales-summary-section"><h3>${escapeHtml(t("sales.unconfirmedFacts"))}</h3>${summaryList(detail.customer_summary.unconfirmed_business_facts.map((item) => `${valueLabel(item.fact_type, t)}: ${valueLabel(item.reason, t)}`), t("sales.noneRecorded"))}</div><div class="sales-summary-callout"><h3>${escapeHtml(t("sales.handoffReason"))}</h3><p>${escapeHtml(valueLabel(detail.customer_summary.handoff_reason, t))}</p><h3>${escapeHtml(t("sales.suggestedNextStep"))}</h3><p>${escapeHtml(detail.customer_summary.suggested_human_next_step || t("sales.noneRecorded"))}</p></div></section>
  ${detail.follow_up ? `<section class="card sales-follow-up ${String(detail.follow_up.status).toLowerCase()}"><div class="section-head"><h2>${escapeHtml(t("sales.followUp"))}</h2>${statusPill(detail.follow_up.status, t, detail.follow_up.status === "PENDING" ? "waiting" : "neutral")}</div><p><strong>${escapeHtml(dateLabel(detail.follow_up.scheduled_at, language))}</strong></p>${detail.follow_up.cancellation_reason ? `<p class="meta">${escapeHtml(valueLabel(detail.follow_up.cancellation_reason, t))}</p>` : ""}${detail.follow_up.ai_continues_safely ? `<p class="sales-safe-continue">✓ ${escapeHtml(t("sales.aiContinuesSafely"))}</p>` : ""}</section>` : ""}</aside></section>
  <details class="card sales-technical"><summary>${escapeHtml(t("sales.technicalDetails"))}</summary><dl>${lockedFields.map((field) => `<div><dt>${escapeHtml(t(`sales.field.${field}`))}</dt><dd>${escapeHtml(field === "lead_stage" || field === "intent" || field === "owner_mode" || field === "handoff_reason" ? valueLabel(lead[field], t) : field.endsWith("_at") ? dateLabel(lead[field], language) : lead[field] ?? "—")}</dd></div>`).join("")}</dl></details>`;
}

function pageHead(status, t) {
  const production = status.integration === "OWNER_UAT";
  return `<header class="page-head sales-page-head"><div><p class="eyebrow">${escapeHtml(t(production ? "sales.ownerWorkspace" : "sales.localPreview"))}</p><h1>${escapeHtml(t("sales.title"))}</h1><p>${escapeHtml(t(production ? "sales.productionSubtitle" : "sales.subtitle"))}</p></div><span class="status-pill ${production ? "live" : "waiting"}">${escapeHtml(t(production ? "sales.productionData" : "sales.demoOnly"))}</span></header>`;
}

export async function mountSalesCenter({ app, api, language, t, notify }, encodedConversationId = null) {
  const receiveStatus = await api("/api/sales/status");
  if (receiveStatus.receiveOnly) {
    app.innerHTML = '<section class="card"><h1>WhatsApp Inbox · Receive-only UAT</h1><p>AI / outbound disabled · 仅入库，AI与发送关闭</p></section>';
    await mountWhatsAppInbox({ app, api, language }); return;
  }
  const [status, leads, queue, workflowResult, playbookResult] = await Promise.all([api("/api/sales/status"), api("/api/sales/leads"), api("/api/sales/handoffs"), api("/api/sales/workflows").then((value) => ({ value, error: null })).catch((error) => ({ value: null, error: error?.message || "SALES_WORKFLOW_READ_FAILED" })), api("/api/sales/playbooks").then((value) => ({ value, error: null })).catch((error) => ({ value: null, error: error?.message || "SALES_PLAYBOOK_READ_FAILED" }))]);
  const workflows = workflowResult.value, playbooks = playbookResult.value;
  const conversationId = encodedConversationId ? decodeURIComponent(encodedConversationId) : null;
  const detail = conversationId ? await api(`/api/sales/conversations/${encodeURIComponent(conversationId)}`) : null;
  const preview = status.integration !== "OWNER_UAT";
  app.innerHTML = `${pageHead(status,t)}${statusCards(status, t)}${workflowSettings(workflows,status,t,workflowResult.error)}${playbookSettings(playbooks,t,playbookResult.error)}${preview ? demoControls(status, t) : ""}${detail ? detailView(detail, t, language, status.demo?.language) : listView(leads, queue, t, language, !preview)}`;
  // A real WhatsApp conversation changes ownership through the Inbox's channel route (same Owner and Origin checks);
  // the legacy /api/sales route only serves the local preview runtime.
  const channelOwnership = !preview && detail?.lead?.channel_conversation === true;
  const ownershipPath = (action) => channelOwnership
    ? `/api/sales-channel/conversations/${encodeURIComponent(conversationId)}/${action === "return-to-ai" ? "resume" : action}`
    : `/api/sales/conversations/${encodeURIComponent(conversationId)}/${action}`;
  app.querySelectorAll("[data-sales-demo]").forEach((button) => button.addEventListener("click", async () => { button.disabled = true; try { await api("/api/sales/demo", { method: "POST", body: JSON.stringify({ action: button.dataset.salesDemo }) }); notify(button.dataset.salesDemo === "RESET" ? t("sales.demoReset") : t("sales.demoAdvanced")); const keepDetail=button.dataset.salesDemo==="RESET"?null:encodedConversationId; await mountSalesCenter({ app, api, language, t, notify }, keepDetail); } catch (error) { notify(error.message); button.disabled = false; } }));
  app.querySelectorAll("[data-sales-language]").forEach((button) => button.addEventListener("click", async () => { if (button.dataset.salesLanguage === status.demo.language) return; button.disabled = true; try { await api("/api/sales/demo", { method: "POST", body: JSON.stringify({ action: "SET_LANGUAGE", language: button.dataset.salesLanguage }) }); notify(t("sales.demoLanguageChanged")); await mountSalesCenter({ app, api, language, t, notify }); } catch (error) { notify(error.message); button.disabled = false; } }));
  app.querySelector("[data-sales-takeover]")?.addEventListener("click", async (event) => { const button = event.currentTarget; button.disabled = true; try { await api(ownershipPath("takeover"), { method: "POST", body: JSON.stringify({ expectedRevision: Number(button.dataset.revision) }) }); notify(t("sales.takeoverComplete")); await mountSalesCenter({ app, api, language, t, notify }, encodeURIComponent(conversationId)); } catch (error) { notify(error.message); button.disabled = false; } });
  app.querySelector("[data-sales-return]")?.addEventListener("submit", async (event) => { event.preventDefault(); const form = event.currentTarget; const reason = new FormData(form).get("reason"); try { await api(ownershipPath("return-to-ai"), { method: "POST", body: JSON.stringify({ expectedRevision: detail.lead.revision, reason }) }); notify(t("sales.returnComplete")); await mountSalesCenter({ app, api, language, t, notify }, encodeURIComponent(conversationId)); } catch (error) { notify(error.message); } });
  app.querySelector("[data-workflow-form]")?.addEventListener("submit", async (event) => { event.preventDefault(); const form=event.currentTarget; const data=new FormData(form); const workflowId=String(data.get("workflowId")??""); const target=workflowId?`/api/sales/workflows/${encodeURIComponent(workflowId)}/revise`:"/api/sales/workflows"; try { await api(target,{method:"POST",body:JSON.stringify({name:data.get("name"),description:data.get("description")})}); notify(t("sales.workflowDraftSaved")); await mountSalesCenter({app,api,language,t,notify},encodedConversationId); } catch(error){notify(error.message);} });
  app.querySelectorAll("[data-workflow-action]").forEach((button)=>button.addEventListener("click",async()=>{button.disabled=true;try{const action=button.dataset.workflowAction;await api(`/api/sales/workflows/${encodeURIComponent(button.dataset.workflowId)}/${action}`,{method:"POST",body:JSON.stringify(action==="approve"?{note:t("sales.workflowApprovalNote")}:{})});notify(t(`sales.workflowAction.${action}`));await mountSalesCenter({app,api,language,t,notify},encodedConversationId);}catch(error){notify(error.message);button.disabled=false;}}));
  app.querySelectorAll("[data-workflow-edit]").forEach((button)=>button.addEventListener("click",()=>{const record=workflows.history.find((item)=>item.workflowId===button.dataset.workflowEdit);const form=app.querySelector("[data-workflow-form]");if(!record||!form)return;form.elements.name.value=record.name;form.elements.description.value=record.naturalLanguageIntent;form.elements.workflowId.value=record.workflowId;form.closest("details").open=true;form.elements.description.focus();}));
  bindPlaybookSettings({ app, api, t, notify, playbooks, reload: () => mountSalesCenter({ app, api, language, t, notify }, encodedConversationId) });
  app.querySelector("[data-workflow-reset]")?.addEventListener("click",async(event)=>{event.currentTarget.disabled=true;try{await api("/api/sales/workflows/reset",{method:"POST",body:"{}"});notify(t("sales.workflowResetComplete"));await mountSalesCenter({app,api,language,t,notify},encodedConversationId);}catch(error){notify(error.message);event.currentTarget.disabled=false;}});
  if(!preview && status.channel !== "NOT_CONNECTED") await mountWhatsAppInbox({app,api,language,selectedConversationId:conversationId});
}

export async function mountSalesEmployee({ app, api, language, t, notify, avatar, employeeName, employeeRole }, employeeData) {
  const status = await api("/api/sales/status"); const employee = employeeData.employee;
  app.innerHTML = `${pageHead(status,t)}${statusCards(status, t)}<section class="card sales-employee-overview"><img class="avatar-large" src="${escapeHtml(avatar(employee.agentId))}" alt="${escapeHtml(employeeName(employee.agentId))}"><div><div class="list-row-top"><h2>${escapeHtml(employeeName(employee.agentId))}</h2>${statusPill(employee.state, t, "offline")}</div><p>${escapeHtml(employeeRole(employee.agentId))}</p><p class="notice warn">${escapeHtml(t("sales.employeeBoundary"))}</p><div class="employee-actions"><a class="button accent" href="#/chat/sales-consultant">${escapeHtml(t("team.chat"))}</a><a class="button ghost" href="#/sales-center">${escapeHtml(t("sales.openCenter"))}</a></div></div></section>`;
}
