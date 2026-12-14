import { escapeHtml as esc } from "./approval-renderers/shared.js";
import {themeStudioMarkup,bindThemeStudio} from './theme-studio.js';

const stageOrder = ["SETUP", "CONNECT_AI", "IMPORT", "VALIDATE", "HUMAN_REVIEW", "ACTIVATE", "VERIFY"];

function shortDigest(value) {
  return value ? `${value.slice(0, 12)}…${value.slice(-8)}` : "—";
}

function lifecycleMarkup(state, t) {
  const mapped = state.verify?.ready ? "VERIFY"
    : state.lifecycleStage === "ACTIVATED" ? "VERIFY"
      : state.lifecycleStage === "HUMAN_CONFIRMED" ? "ACTIVATE"
        : state.lifecycleStage === "REVIEW_REQUIRED" ? "HUMAN_REVIEW"
          : state.lifecycleStage === "VALIDATED" ? "HUMAN_REVIEW" : "IMPORT";
  const current = Math.max(0, stageOrder.indexOf(mapped));
  return `<ol class="brain-lifecycle" aria-label="${esc(t("brain.lifecycle.label"))}">
    ${stageOrder.map((key, index) => `<li class="${index < current ? "complete" : index === current ? "current" : ""}" ${index === current ? 'aria-current="step"' : ""}>
      <span>${index + 1}</span><strong>${esc(t(`brain.stage.${key}`))}</strong>
    </li>`).join("")}
  </ol>`;
}

function identitySummary(identity, t) {
  return `<section class="brain-identity-summary">
    <div class="brain-identity-mark" style="--identity-primary:${esc(identity.primaryColor)};--identity-secondary:${esc(identity.secondaryColor)}">
      ${identity.logo ? `<img src="${esc(identity.logo)}" alt="${esc(t("brain.visual.logoAlt", { company: identity.companyName }))}">` : `<span>${esc(identity.companyName.slice(0, 2).toUpperCase())}</span>`}
    </div>
    <div><h2>${esc(identity.companyName)}</h2><p>${esc(identity.systemName)}</p>
      <div class="brain-identity-meta"><span>${esc(t(identity.activeBrainVersion ? "brain.identity.active" : "brain.identity.fallback"))}</span><span>${esc(t(`brain.visual.source.${identity.visualIdentitySource}`))}</span></div>
    </div>
    ${identity.activeBrainVersion ? `<dl><div><dt>${esc(t("brain.version"))}</dt><dd>V${identity.activeBrainVersion}</dd></div><div><dt>${esc(t("brain.digest"))}</dt><dd><code title="${esc(identity.activeBrainDigest)}">${esc(shortDigest(identity.activeBrainDigest))}</code></dd></div></dl>` : ""}
  </section>`;
}

function brandThemePanel(identity, t) {
  const active = identity.brandThemeStatus === "ACTIVE", custom=identity.brandThemeStatus==='CUSTOM';
  const mapping = identity.brandFieldMapping ?? { sourceRefs: [] };
  return `<section class="card brain-theme-panel">
    <div class="brain-section-heading"><div><h2>${esc(t("brain.theme.title"))}</h2><p>${esc(t(custom?'brain.theme.customCopy':active ? "brain.theme.activeCopy" : "brain.theme.defaultCopy"))}</p></div><span class="status-pill ${active||custom ? "live" : "neutral"}">${esc(t(`brain.theme.status.${identity.brandThemeStatus}`))}</span></div>
    <div class="brain-theme-swatches" aria-label="${esc(t("brain.theme.colors"))}">
      ${[["primary", identity.primaryColor], ["secondary", identity.secondaryColor], ["accent", identity.accentColor]].map(([name, value]) => `<div><span style="--swatch:${esc(value)}"></span><small>${esc(t(`brain.theme.${name}`))}</small><code>${esc(value)}</code></div>`).join("")}
    </div>
    <p class="meta">${custom?esc(t('brain.visual.source.HUMAN_CONFIRMED_STUDENT_DEPLOYMENT')):active ? esc(t("brain.theme.sourceRefs", { refs: mapping.sourceRefs.join(", ") })) : esc(t("brain.theme.noSource"))}</p>
  </section>`;
}

function contentCards(content, h) {
  const entries = Object.entries(content || {});
  if (!entries.length) return h.empty("common.noData");
  return entries.map(([key, value]) => `<article class="card brain-card"><h3>${esc(h.pretty(key))}</h3><p>${esc(typeof value === "string" ? value : JSON.stringify(value, null, 2))}</p></article>`).join("");
}

export function activeCompanyBrainMarkup(data, h) {
  if (!data || data.versionStatus !== "ACTIVE") return "";
  return `<section class="card brain-runtime"><div class="list-row-top"><div><p class="eyebrow">${esc(h.t("brain.activeRuntime"))}</p><h2>${esc(data.displayName)}</h2></div>${h.pill(data.versionStatus || "PENDING", data.versionStatus === "ACTIVE" ? "live" : "waiting")}</div><div class="definition-grid"><div class="definition"><small>${esc(h.t("brain.version"))}</small><strong>${data.versionNumber ? `V${data.versionNumber}` : "—"}</strong></div><div class="definition"><small>${esc(h.t("brain.activated"))}</small><strong>${h.fmtDate(data.activatedAt)}</strong></div><div class="definition"><small>${esc(h.t("brain.locale"))}</small><strong>${esc(data.defaultLocale)}</strong></div><div class="definition"><small>${esc(h.t("brain.timezone"))}</small><strong>${esc(data.defaultTimezone)}</strong></div></div></section><div class="section-head"><h2>${esc(h.t("brain.activeKnowledge"))}</h2></div><section class="brain-grid">${contentCards(data.content, h)}${data.entries.map(entry => `<article class="card brain-card"><p class="eyebrow">${esc(entry.category)}</p><h3>${esc(entry.title)}</h3><p>${esc(entry.content)}</p></article>`).join("")}</section>`;
}

function importPanel(hasActive, t) {
  return `<section class="card brain-import-panel" id="brain-import-panel">
    <div class="brain-section-heading"><div><p class="eyebrow">${esc(t(hasActive ? "brain.import.replaceCta" : "brain.import.importCta"))}</p><h2>${esc(t(hasActive ? "brain.import.newVersion" : "brain.import.title"))}</h2><p>${esc(t("brain.import.copy"))}</p></div><span class="status-pill neutral">JSON · V1</span></div>
    <label class="brain-file-picker" for="brain-package-file">
      <strong>${esc(t("brain.import.choose"))}</strong><span id="brain-package-name">${esc(t("brain.import.noFile"))}</span>
      <input id="brain-package-file" type="file" accept="application/json,.json">
    </label>
    <p class="meta">${esc(t("brain.import.boundary"))}</p>
    <button class="button accent" id="brain-import" type="button" disabled>${esc(t("brain.import.action"))}</button>
    <div id="brain-import-validation" class="brain-validation-stages" role="status" hidden></div>
  </section>`;
}

function validationStagesMarkup(validation, t, titleKey) {
  if (!validation) return "";
  const rows = [
    ["structure", validation.structureValidation],
    ["integrity", validation.packageIntegrity],
    ["humanReview", validation.humanReview],
    ["activationReadiness", validation.activationReadiness],
  ];
  const tone = validation.overall === "PASS" ? "live" : "waiting";
  return `<div class="brain-section-heading"><div><h3>${esc(t(titleKey))}</h3></div><span class="status-pill ${tone}">${esc(t(`brain.validation.stage.${validation.overall}`))}</span></div>
    <div class="definition-grid">${rows.map(([key, value]) => `<div class="definition"><small>${esc(t(`brain.validation.${key}`))}</small><strong>${esc(t(`brain.validation.stage.${value}`))}</strong></div>`).join("")}</div>`;
}

function validationPanel(row, t) {
  const validation = row.validation;
  return `<section class="card brain-review-panel">
    <div class="brain-section-heading"><div><h2>${esc(t("brain.validation.latestAccepted"))}</h2><p>${esc(t("brain.validation.copy"))}</p></div></div>
    ${validationStagesMarkup(validation, t, "brain.validation.title")}
    <div class="definition-grid">
      <div class="definition"><small>${esc(t("brain.companyName"))}</small><strong>${esc(row.identity.companyName)}</strong></div>
      <div class="definition"><small>${esc(t("brain.industry"))}</small><strong>${esc(row.identity.industry)}</strong></div>
      <div class="definition"><small>${esc(t("brain.packageVersion"))}</small><strong>${esc(row.contractVersion)} / ${esc(row.producerSchemaVersion)}</strong></div>
      <div class="definition"><small>${esc(t("brain.questionsProcessed"))}</small><strong>${validation.processedQuestionCount}</strong></div>
      <div class="definition"><small>${esc(t("brain.packageDigest"))}</small><strong><code title="${esc(row.packageDigest)}">${esc(shortDigest(row.packageDigest))}</code></strong></div>
      <div class="definition"><small>${esc(t("brain.findingCount"))}</small><strong>${validation.findings.length}</strong></div>
    </div>
    <p class="brain-description">${esc(row.identity.description)}</p>
    ${validation.findings.length ? `<details class="brain-findings"><summary>${esc(t("brain.findings.show"))}</summary><ul>${validation.findings.map(finding => `<li><strong>${esc(t(`brain.finding.${finding.code}`))}</strong><span>${esc(finding.sourceRefs.join(", "))}</span></li>`).join("")}</ul></details>` : `<p class="notice">${esc(t("brain.findings.none"))}</p>`}
  </section>`;
}

function reviewAction(row, stage, t) {
  const review = row.review;
  if (stage === "VALIDATED" || review?.decision === "REJECTED") {
    return `<section class="card brain-action-panel"><h2>${esc(t("brain.review.title"))}</h2><p>${esc(t(review?.decision === "REJECTED" ? "brain.review.rejectedCopy" : "brain.review.copy"))}</p>
      <button class="button accent" id="brain-open-review" type="button">${esc(t(review?.decision === "REJECTED" ? "brain.review.openAgain" : "brain.review.open"))}</button></section>`;
  }
  if (stage === "REVIEW_REQUIRED" && review && !review.decision) {
    return `<section class="card brain-action-panel"><h2>${esc(t("brain.review.confirmTitle"))}</h2><p>${esc(t("brain.review.confirmCopy"))}</p>
      <div class="brain-binding"><code>${esc(shortDigest(review.draftDigest))}</code><span>${esc(t("brain.review.exactDigest"))}</span></div>
      <label class="brain-confirm"><input id="brain-review-confirm" type="checkbox"> <span>${esc(t("brain.review.checkbox"))}</span></label>
      <div class="brain-action-row"><button class="button accent" id="brain-approve" type="button" disabled>${esc(t("brain.review.approve"))}</button><button class="button ghost" id="brain-reject" type="button" disabled>${esc(t("brain.review.reject"))}</button></div>
    </section>`;
  }
  if (stage === "HUMAN_CONFIRMED" && review) {
    return `<section class="card brain-action-panel brain-activate-panel"><h2>${esc(t("brain.activate.title"))}</h2><p>${esc(t("brain.activate.copy"))}</p>
      <label class="brain-confirm"><input id="brain-activate-confirm" type="checkbox"> <span>${esc(t("brain.activate.checkbox"))}</span></label>
      ${row.replacingActiveVersion ? `<label class="brain-confirm is-critical"><input id="brain-replace-confirm" type="checkbox"> <span>${esc(t("brain.activate.replaceCheckbox"))}</span></label>` : ""}
      <button class="button accent" id="brain-activate" type="button" disabled>${esc(t("brain.activate.action"))}</button>
    </section>`;
  }
  if (stage === "ACTIVATED") {
    return `<section class="brain-complete" role="status"><strong>${esc(t("brain.activate.complete"))}</strong><span>${esc(t("brain.activate.completeCopy"))}</span></section>`;
  }
  return "";
}

export function visualIdentityPanel(identity, t) {
  return `<section class="card brain-visual-panel">
    <div class="brain-section-heading"><div><h2>${esc(t("brain.visual.title"))}</h2><p>${esc(t("brain.visual.copy"))}</p></div><span class="status-pill ${identity.visualIdentitySource === "ACTIVE_COMPANY_BRAIN" ? "live" : "neutral"}">${esc(t(`brain.visual.source.${identity.visualIdentitySource}`))}</span></div>
    <form id="brain-visual-form" novalidate>
      <div class="brain-visual-grid">
        <div class="brain-logo-field"><span>${esc(t("brain.visual.logo"))}</span><div id="brain-logo-preview">${identity.logo ? `<img src="${esc(identity.logo)}" alt="${esc(t("brain.visual.logoPreview"))}">` : `<span>${esc(t("brain.visual.noLogo"))}</span>`}</div><label class="button ghost" for="brain-logo-file">${esc(t("brain.visual.uploadLogo"))}</label><input id="brain-logo-file" type="file" accept="image/jpeg,image/png,image/webp" hidden>${identity.logo ? `<button class="button ghost" id="brain-logo-remove" type="button">${esc(t("brain.visual.removeLogo"))}</button>` : ""}</div>
        ${[["primaryColor", identity.primaryColor], ["secondaryColor", identity.secondaryColor], ["accentColor", identity.accentColor]].map(([name, value]) => `<label class="brain-color-field is-readonly"><span>${esc(t(`brain.visual.${name}`))}</span><span><input type="color" value="${esc(value)}" disabled><input name="${name}" type="hidden" value="${esc(value)}"><code>${esc(value)}</code></span></label>`).join("")}
        <label class="setting-field">${esc(t("brain.visual.fontFamily"))}<select name="fontFamily"><option value="system-ui" ${identity.fontFamily === "system-ui" ? "selected" : ""}>${esc(t("brain.visual.font.system"))}</option><option value="Arial, sans-serif" ${identity.fontFamily === "Arial, sans-serif" ? "selected" : ""}>Arial</option><option value="Georgia, serif" ${identity.fontFamily === "Georgia, serif" ? "selected" : ""}>Georgia</option></select></label>
      </div>
      ${themeStudioMarkup(identity,document.documentElement.lang.startsWith('en')?'en':'zh')}
      <label class="brain-confirm"><input id="brain-visual-confirm" type="checkbox"> <span>${esc(t("brain.visual.checkbox"))}</span></label>
      <button class="button accent" id="brain-visual-save" type="submit" disabled>${esc(t("brain.visual.save"))}</button>
    </form>
  </section>`;
}

function verifyPanel(verify, t) {
  verify ??= {
    ready: false, openAI: "NOT_CONNECTED", companyBrain: "NOT_CONFIGURED", brandTheme: "DEFAULT",
    employees: { "marketing-manager": "NOT_READY", "brand-ambassador": "NOT_READY", "ads-specialist": "NOT_READY", "sales-consultant": "NOT_READY" },
  };
  const rows = [
    ["openAI", verify.openAI], ["companyBrain", verify.companyBrain], ["brandTheme", verify.brandTheme],
    ["marketing-manager", verify.employees["marketing-manager"]],
    ["brand-ambassador", verify.employees["brand-ambassador"]],
    ["ads-specialist", verify.employees["ads-specialist"]],
    ["sales-consultant", verify.employees["sales-consultant"]],
  ];
  return `<section class="card brain-verify-panel">
    <div class="brain-section-heading"><div><h2>${esc(t("brain.verify.title"))}</h2><p>${esc(t("brain.verify.copy"))}</p></div><span class="status-pill ${verify.ready ? "live" : "waiting"}">${esc(t(verify.ready ? "brain.verify.ready" : "brain.verify.notReady"))}</span></div>
    <div class="brain-verify-grid">${rows.map(([key, value]) => `<div><span>${esc(t(`brain.verify.${key}`))}</span><strong class="${value === "READY" || value === "ACTIVE" || value === "CONNECTED" ? "is-ready" : ""}">${esc(t(`brain.verify.value.${value}`))}</strong></div>`).join("")}</div>
  </section>`;
}

function versionHistoryPanel(rows, h) {
  const { t } = h;
  if (!rows?.length) return "";
  return `<section class="brain-history"><div class="section-head"><div><h2>${esc(t("brain.history.title"))}</h2><p>${esc(t("brain.history.copy"))}</p></div></div><div class="brain-history-list">
    ${rows.map(row => `<article class="brain-history-row">
      <div class="brain-history-version"><strong>V${row.versionNumber}</strong><span>${esc(row.displayName)}</span></div>
      <div class="brain-history-meta"><span>${esc(t("brain.history.imported"))}: ${esc(row.importedAt ? h.fmtDate(row.importedAt) : "—")}</span><span>${esc(t("brain.history.activated"))}: ${esc(row.activatedAt ? h.fmtDate(row.activatedAt) : "—")}</span><code title="${esc(row.packageDigest)}">${esc(shortDigest(row.packageDigest))}</code></div>
      <div class="brain-history-action">${row.versionStatus === "ACTIVE" ? `<span class="status-pill live">ACTIVE</span>` : row.restore?.decision === "APPROVED" ? `<label class="brain-confirm is-critical"><input data-restore-activate-confirm="${esc(row.restore.id)}" type="checkbox"><span>${esc(t("brain.restore.activateCheckbox"))}</span></label><button class="button accent" data-restore-activate="${esc(row.restore.id)}" type="button" disabled>${esc(t("brain.restore.activate"))}</button>` : row.restore && !row.restore.decision ? `<p class="meta">${esc(t("brain.restore.reviewCopy"))}</p><label class="brain-confirm"><input data-restore-review-confirm="${esc(row.restore.id)}" type="checkbox"><span>${esc(t("brain.restore.reviewCheckbox"))}</span></label><div class="brain-action-row"><button class="button accent" data-restore-decision="APPROVED" data-restore-id="${esc(row.restore.id)}" data-restore-digest="${esc(row.restore.sourceBrainDigest)}" type="button" disabled>${esc(t("brain.restore.confirm"))}</button><button class="button ghost" data-restore-decision="REJECTED" data-restore-id="${esc(row.restore.id)}" data-restore-digest="${esc(row.restore.sourceBrainDigest)}" type="button" disabled>${esc(t("brain.restore.reject"))}</button></div>` : `<button class="button ghost" data-restore-open="${esc(row.versionId)}" type="button">${esc(t("brain.restore.open"))}</button>`}</div>
    </article>`).join("")}
  </div></section>`;
}

export function companyBrainMarkup(state, config, h, activeBrain = null) {
  const { t } = h;
  const row = state.latestImport;
  return `${identitySummary(state.businessIdentity, t)}${lifecycleMarkup(state, t)}${importPanel(Boolean(state.businessIdentity.activeBrainVersion), t)}${activeCompanyBrainMarkup(activeBrain, h)}
    <div id="brain-error" class="notice warn" role="alert" hidden></div>
    <div class="brain-consumer-layout">
      <div class="brain-consumer-main">${row ? validationPanel(row, t) + reviewAction(row, state.lifecycleStage, t) : ""}</div>
      <aside>${verifyPanel(state.verify, t)}${brandThemePanel(state.businessIdentity, t)}${visualIdentityPanel(state.businessIdentity, t)}<section class="brain-source-note"><h2>${esc(t("brain.source.title"))}</h2><p>${esc(t("brain.source.copy"))}</p></section></aside>
    </div>${versionHistoryPanel(state.versionHistory, h)}`;
}

/** Plain-text banner for a Company Brain request error (rendered with textContent).
 * Field names are source references such as "foundation.industry", never answer values. */
export function brainErrorText(error, t) {
  const code=error?.code ?? "COMPANY_BRAIN_REQUEST_FAILED";
  const field=typeof error?.field==="string"?error.field:null;
  const maximum=Number.isInteger(error?.maximumLength)?error.maximumLength:null;
  const missingFields=Array.isArray(error?.fields)?error.fields.filter(item=>typeof item==="string"&&/^[A-Za-z0-9_.-]{1,120}$/.test(item)).slice(0,20):[];
  const detail=(field?` · ${t("brain.error.field")}: ${field}${maximum?` · ${t("brain.error.maximumLength")}: ${maximum}`:""}`:"")
    +(missingFields.length?` · ${t("brain.error.missingFields")}: ${missingFields.join(", ")}`:"");
  return `${t(`brain.error.${code}`)} · ${code}${detail}`;
}

export function bindCompanyBrain(state, config, h) {
  let packageFile = null;
  let logo = state.businessIdentity.logo;
  const errorTarget = document.querySelector("#brain-error");
  const showError = error => {
    errorTarget.hidden = false;
    errorTarget.textContent = brainErrorText(error, h.t);
    const validationTarget = document.querySelector("#brain-import-validation");
    if (validationTarget && error?.validation) {
      validationTarget.hidden = false;
      validationTarget.innerHTML = `${validationStagesMarkup(error.validation, h.t, "brain.validation.currentAttempt")}<p class="meta">${esc(h.t("brain.validation.activeUnchanged"))}</p>`;
    }
    errorTarget.scrollIntoView({ behavior: "smooth", block: "center" });
  };
  const action = async (button, work) => {
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    try { await work(); } catch (error) { showError(error); button.disabled = false; button.removeAttribute("aria-busy"); }
  };

  const fileInput = document.querySelector("#brain-package-file");
  fileInput?.addEventListener("change", () => {
    packageFile = fileInput.files?.[0] ?? null;
    document.querySelector("#brain-package-name").textContent = packageFile?.name ?? h.t("brain.import.noFile");
    document.querySelector("#brain-import").disabled = !packageFile;
  });
  document.querySelector("#brain-import")?.addEventListener("click", event => action(event.currentTarget, async () => {
    const raw = await packageFile.text();
    try { await h.api("/api/company-brain/import", { method: "POST", body: raw }); }
    catch (error) {
      // The Dashboard is the source of truth after an edit there: replacing it needs the Owner's explicit yes.
      if (error?.code !== "COMPANY_BRAIN_DASHBOARD_EDITS_WOULD_BE_REPLACED" || !confirm(h.t("brain.import.replaceDashboardEditsConfirm"))) throw error;
      await h.api("/api/company-brain/import?replaceDashboardEdits=1", { method: "POST", body: raw });
    }
    h.notify(h.t("brain.import.success")); await h.refresh();
  }));

  document.querySelector("#brain-open-review")?.addEventListener("click", event => action(event.currentTarget, async () => {
    await h.api("/api/company-brain/review", { method: "POST", body: JSON.stringify({ companyBrainVersionId: state.latestImport.companyBrainVersionId }) });
    await h.refresh();
  }));
  const reviewConfirm = document.querySelector("#brain-review-confirm");
  const syncReview = () => document.querySelectorAll("#brain-approve,#brain-reject").forEach(button => { button.disabled = !reviewConfirm?.checked; });
  reviewConfirm?.addEventListener("change", syncReview);
  for (const [selector, decision] of [["#brain-approve", "APPROVED"], ["#brain-reject", "REJECTED"]]) {
    document.querySelector(selector)?.addEventListener("click", event => action(event.currentTarget, async () => {
      const review = state.latestImport.review;
      await h.api(`/api/company-brain/review/${review.id}/decision`, { method: "POST", body: JSON.stringify({ expectedDraftDigest: review.draftDigest, decision, humanConfirmed: true }) });
      h.notify(h.t(decision === "APPROVED" ? "brain.review.approved" : "brain.review.rejected")); await h.refresh();
    }));
  }

  const activationConfirm = document.querySelector("#brain-activate-confirm");
  const replaceConfirm = document.querySelector("#brain-replace-confirm");
  const syncActivation = () => {
    const button = document.querySelector("#brain-activate");
    if (button) button.disabled = !activationConfirm?.checked || Boolean(replaceConfirm && !replaceConfirm.checked);
  };
  activationConfirm?.addEventListener("change", syncActivation); replaceConfirm?.addEventListener("change", syncActivation);
  document.querySelector("#brain-activate")?.addEventListener("click", event => action(event.currentTarget, async () => {
    const row = state.latestImport, review = row.review;
    await h.api("/api/company-brain/activate", { method: "POST", body: JSON.stringify({
      reviewTargetId: review.id, companyId: row.companyId, packageId: row.packageId, packageDigest: row.packageDigest,
      companyBrainVersionId: row.companyBrainVersionId, draftDigest: review.draftDigest, findingsDigest: review.findingsDigest,
      humanConfirmed: true, replaceActiveConfirmed: Boolean(replaceConfirm?.checked),
    }) });
    h.notify(h.t("brain.activate.complete")); await h.reloadConfiguration(); await h.refresh();
  }));

  const visualConfirm = document.querySelector("#brain-visual-confirm");
  const studio=bindThemeStudio(document,state.businessIdentity,document.documentElement.lang.startsWith('en')?'en':'zh',()=>{
    visualConfirm.checked=false;document.querySelector('#brain-visual-save').disabled=true;
  });
  visualConfirm?.addEventListener("change", () => { document.querySelector("#brain-visual-save").disabled = !visualConfirm.checked; });
  document.querySelector("#brain-logo-file")?.addEventListener("change", async event => {
    try {
      const file = event.currentTarget.files?.[0]; if (!file) return;
      logo = await h.normalizeImage(file, false);
      document.querySelector("#brain-logo-preview").innerHTML = `<img src="${esc(logo)}" alt="${esc(h.t("brain.visual.logoPreview"))}">`;
    } catch (error) { showError(error); }
  });
  document.querySelector("#brain-logo-remove")?.addEventListener("click", () => {
    logo = ""; document.querySelector("#brain-logo-preview").innerHTML = `<span>${esc(h.t("brain.visual.noLogo"))}</span>`;
  });
  document.querySelectorAll('.brain-color-field input[type="color"]').forEach(input => input.addEventListener("input", () => { input.nextElementSibling.textContent = input.value.toUpperCase(); }));
  document.querySelector("#brain-visual-form")?.addEventListener("submit", event => {
    event.preventDefault();
    const form = event.currentTarget, button = form.querySelector("#brain-visual-save"), values = new FormData(form);
    void action(button, async () => {
      if(!visualConfirm.checked)throw new Error(h.t('brain.visual.checkbox'));
      await h.api("/api/business-identity/visual", { method: "PUT", body: JSON.stringify({ expectedRevision: config.revision, humanConfirmed: true, visualIdentity: {
        logo, primaryColor: values.get("primaryColor"), secondaryColor: values.get("secondaryColor"), accentColor: values.get("accentColor"), fontFamily: values.get("fontFamily"),
        themeStudio:studio.getSelection(),
      } }) });
      h.notify(h.t("brain.visual.saved")); await h.reloadConfiguration(); await h.refresh();
    });
  });

  document.querySelectorAll("[data-restore-open]").forEach(button => button.addEventListener("click", event => action(event.currentTarget, async () => {
    await h.api(`/api/company-brain/versions/${event.currentTarget.dataset.restoreOpen}/restore-review`, { method: "POST", body: "{}" });
    await h.refresh();
  })));
  document.querySelectorAll("[data-restore-review-confirm]").forEach(input => input.addEventListener("change", event => {
    document.querySelectorAll(`[data-restore-id="${event.currentTarget.dataset.restoreReviewConfirm}"]`).forEach(button => { button.disabled = !event.currentTarget.checked; });
  }));
  document.querySelectorAll("[data-restore-decision]").forEach(button => button.addEventListener("click", event => action(event.currentTarget, async () => {
    await h.api(`/api/company-brain/restore/${event.currentTarget.dataset.restoreId}/decision`, { method: "POST", body: JSON.stringify({
      expectedSourceBrainDigest: event.currentTarget.dataset.restoreDigest,
      decision: event.currentTarget.dataset.restoreDecision,
      humanConfirmed: true,
    }) });
    await h.refresh();
  })));
  document.querySelectorAll("[data-restore-activate-confirm]").forEach(input => input.addEventListener("change", event => {
    const button = document.querySelector(`[data-restore-activate="${event.currentTarget.dataset.restoreActivateConfirm}"]`);
    if (button) button.disabled = !event.currentTarget.checked;
  }));
  document.querySelectorAll("[data-restore-activate]").forEach(button => button.addEventListener("click", event => action(event.currentTarget, async () => {
    await h.api(`/api/company-brain/restore/${event.currentTarget.dataset.restoreActivate}/activate`, { method: "POST", body: JSON.stringify({ humanConfirmed: true }) });
    h.notify(h.t("brain.restore.complete")); await h.reloadConfiguration(); await h.refresh();
  })));
}
