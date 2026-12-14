import {safeUsageExport} from "./usage-export.js";
import {createReadOnlyPageCache,createPendingReads} from "./dashboard-navigation.js";
import { bindChatKeyboard } from "./chat-keyboard.js";
import {healthMarkup,costSourceNotice,requestDiagnosticText} from './provider-diagnostics.js';
import {employeeChatContext,createRouteEpoch} from './chat-workspace.js';
import {conversationLockMarkup,isOpenConversation,newConversationButtonMarkup,startNewConversation} from './chat-session.js';
import {mountStudentUpdates} from './student-updates.js';
import {mountAssets} from './assets.js';
import {mountAdsAssetEntry} from './ads-assets.js';
import {metaExecutionBoundary,readMetaConnection} from './ads-meta-boundary.js';
import {campaignAssetText,mountCampaignAssetDetail} from './campaign-assets.js';
import {mountTaskDetail,campaignTaskCard} from './task-detail.js';
import { outputDisplayName, taskDisplayName } from "./output-display.js";
let homeCommand = null;
import { chatInputError, chatVisibleContent } from "./chat-presentation.js";
import { approvalReviewCard, bindApprovalDecisions } from "./approval-review.js";
import { approvalInboxContent } from "./approval-inbox.js";
import { configurationContent, settingsMarkup, bindSettings } from "./settings.js";
import {mountMetaConnections,mountMetaPerformance,metaText} from './meta.js';
import { mountCompanyLogo } from "./company-logo.js";
import { greetingTime } from "./greeting-time.js";
import {missingInputMarkup,bindMissingInput,missingInputText} from "./missing-input.js";
import {mountSalesCenter,mountSalesEmployee} from "./sales-center.js?v=workflow-p0-1";
import {ownerStrategySessionMarkup,bindOwnerStrategyRetry} from "./owner-strategy-chat.js";
import { companyBrainMarkup, bindCompanyBrain } from "./company-brain.js";
import { mountCompanyBrainEditor } from "./company-brain-editor.js";
import {costProtectionMarkup} from './cost-protection.js';
import {mountStudentPersonalization,employeeMemorySummary} from './student-personalization.js';
import { createChatFollowController } from "./chat-follow.js";
import { mountCrm } from "./crm.js";
import { mountWorkingPreferences } from "./working-preferences.js";
import { mountOwnerPassword } from "./owner-password.js";
import { mountAnalytics } from "./analytics.js";
import { mountExtensionArea } from "./extensions-area.js";
import { applyBrandPresentation } from "./brand-theme.js";
import {fetchDashboardJson} from './cloud-request-retry.js';

const app = document.querySelector("#app");
const toast = document.querySelector("#toast");
let config = null;
let dictionary = {};
let language = localStorage.getItem("nexrep-dashboard-language") || "zh";
if (!new Set(["zh", "en"]).has(language)) language = "zh";

const employeeKeys = {
  "marketing-manager": "marketing", "brand-ambassador": "brand",
  "ads-specialist": "ads", "sales-consultant": "sales",
};
const activityKeys = {
  CAMPAIGN_CREATED: "activity.campaignCreated", TASK_CREATED: "activity.taskCreated",
  AGENT_STARTED: "activity.agentStarted", AGENT_OUTPUT_CREATED: "activity.outputCreated",
  APPROVAL_REQUESTED: "activity.approvalRequested", WORKFLOW_BLOCKED: "activity.waitingApproval",
  APPROVAL_APPROVED: "activity.approvalApproved", APPROVAL_REJECTED: "activity.approvalRejected",
  WORKFLOW_RESUMED: "activity.workflowResumed",
};

function t(key, variables = {}) {
  let value = dictionary[key] ?? key;
  if (Array.isArray(value)) return value;
  for (const [name, replacement] of Object.entries(variables)) value = String(value).replaceAll(`{${name}}`, String(replacement));
  return String(value);
}
function esc(value = "") { const node = document.createElement("span"); node.textContent = String(value); return node.innerHTML; }
function fmtDate(value) { if (!value) return "—"; return new Intl.DateTimeFormat(language === "zh" ? "zh-SG" : "en-SG", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(value)); }
function compact(value) { return new Intl.NumberFormat(language === "zh" ? "zh-SG" : "en-SG", { notation: "compact", maximumFractionDigits: 1 }).format(Number(value || 0)); }
function pretty(value) { return String(value ?? "").replaceAll("_", " ").replaceAll("-", " ").toLowerCase().replace(/\b\w/g, character => character.toUpperCase()); }
function statusText(value) {
  if(value==='REQUEST_REVISION'||value==='REVISION_REQUESTED')return t('status.revisionRequested');
  const map = { APPROVED: "status.approved", REJECTED: "status.rejected", CANCELLED: "status.cancelled", DRAFT: "status.draft", REVISION: "status.revision", DISCUSSION: "status.discussion", CLARIFICATION: "status.clarification", RECOMMENDATION: "status.recommendation", PENDING_APPROVAL: "status.pendingApproval", EXECUTION: "status.execution", REVIEW: "status.review", PAUSED: "status.paused", SUCCEEDED: "status.succeeded", FAILED: "status.failed", QUEUED: "status.queued", RUNNING: "status.running", NOT_REQUESTED: "status.not_requested", NOT_APPLICABLE: "status.not_applicable", COMING_SOON: "status.coming_soon", HIGH: "status.high", MEDIUM: "status.medium", LOW: "status.low",  READY: "status.ready", LIVE: "status.live", ONLINE: "status.online", ONLINE_CHANNEL_PENDING: "status.onlineChannelPending", NOT_CONFIGURED: "status.notConfigured", NOT_CONNECTED: "status.notConnected", OPENAI_NOT_CONNECTED: "status.openaiNotConnected", WAITING_FOR_COMPANY_BRAIN: "status.waitingForCompanyBrain", PENDING_MIGRATION: "status.pendingMigration", NOT_INSTALLED: "status.notInstalled", ACTIVE: "status.active", PENDING: "status.pending", COMPLETED: "status.completed", AWAITING_APPROVAL: "status.awaitingApproval", IN_PROGRESS: "tasks.inProgress", BLOCKED: "tasks.blocked" };
  return t(map[value] || "common.statusValue", { value: pretty(value) });
}
function pill(value, tone = "neutral") { return `<span class="status-pill ${tone}">${esc(statusText(value))}</span>`; }
function errorText(error) { return error instanceof Error ? error.message : t("error.title"); }
function notify(message) { toast.textContent = message; toast.classList.add("show"); setTimeout(() => toast.classList.remove("show"), 2800); }
const pageCache=createReadOnlyPageCache(),pendingReads=createPendingReads();let displayedPage=null,assetSession=null,currentPage=()=>true;
function clearPresentationCache(){pageCache.clear();pendingReads.clear();displayedPage=null;}
async function requestApi(path, options = {}) { const {response,data}=await fetchDashboardJson(fetch,path,{ ...options, headers: { "content-type": "application/json", "x-nexrep-config-version":"2", ...(options.headers || {}) } }); if (!response.ok) { if(response.status===401||response.status===403){clearPresentationCache();assetSession=null;}const error = new Error(data.code==='CLOUD_LICENSE_OR_UPGRADE_NOT_READY'?t('error.systemStarting'):data.error || t("error.title")); error.code = data.code; error.status = response.status; error.validation = data.validation; error.field = data.field; error.maximumLength = data.maximumLength; error.fields = data.fields; throw error; } if(!["GET","HEAD"].includes(options.method??"GET"))clearPresentationCache();return data; }
function api(path,options={}){const reading=(options.method??"GET")==="GET",guard=currentPage,p=reading&&!options.signal?pendingReads.run(path,()=>requestApi(path,options)):requestApi(path,options);return reading?p.then(data=>{if(!guard())throw new Error("STALE_DASHBOARD_ROUTE");return data;}):p;}
function ensureAssetSession(){return assetSession??=(requestApi("/api/assets/session").catch(e=>{assetSession=null;throw e;}));}
async function optionalProductionApi(path, fallback) {
  try { return await api(path); }
  catch (error) { if (error?.status === 404) return fallback; throw error; }
}
function loading() { app.innerHTML = `<div class="loading"><span></span><p>${esc(t("loading"))}</p></div>`; }
function empty(key) { return `<div class="empty">${esc(t(key))}</div>`; }
function head(kicker, title, copy, action = "") { return `<header class="page-head"><div><p class="eyebrow">${esc(kicker)}</p><h1>${esc(title)}</h1><p>${esc(copy)}</p></div>${action}</header>`; }
function routeParts() { const raw = location.hash.replace(/^#\//, "").split("#")[0] || "home"; const [route, id] = raw.split("/"); return { route, id }; }
function employeeName(id) { return config?.employees?.[id]?.displayName || t(`employee.${employeeKeys[id] || "marketing"}.name`); }
function employeeRole(id) { return t(`employee.${employeeKeys[id] || "marketing"}.role`); }
function avatar(id) { return config.employeeAvatars[id] || ""; }
const profilePhotoKey = "nexrep-dashboard-profile-photo";
function profilePhoto() { return config?.profile?.photo || ""; }
function profileInitials() { return String(config?.profile?.displayName || "User").trim().split(/\s+/).slice(0, 2).map(part => part.charAt(0)).join("").toUpperCase() || "U"; }
function profileAvatarMarkup(className = "") { const photo = profilePhoto(); return `<span class="profile-avatar ${photo ? "has-photo" : ""} ${esc(className)}">${photo ? `<img src="${esc(photo)}" alt="${esc(config.profile.displayName)}">` : esc(profileInitials())}</span>`; }
function renderHeaderProfile() { const target = document.querySelector("#profile-initial"); if (!target) return; const photo = profilePhoto(); target.classList.toggle("has-photo", Boolean(photo)); target.replaceChildren(); if (photo) { const image = document.createElement("img"); image.src = photo; image.alt = config.profile.displayName; target.append(image); } else target.textContent = profileInitials(); }
function normalizeProfilePhoto(file) {
  return new Promise((resolve, reject) => {
    if (!file || !new Set(["image/jpeg", "image/png", "image/webp"]).has(file.type) || file.size > 10 * 1024 * 1024) { reject(new Error(t("profile.invalid"))); return; }
    const url = URL.createObjectURL(file); const image = new Image();
    image.onload = () => { const size = 256; const canvas = document.createElement("canvas"); canvas.width = size; canvas.height = size; const context = canvas.getContext("2d"); const sourceSize = Math.min(image.naturalWidth, image.naturalHeight); const sourceX = (image.naturalWidth - sourceSize) / 2; const sourceY = (image.naturalHeight - sourceSize) / 2; context.drawImage(image, sourceX, sourceY, sourceSize, sourceSize, 0, 0, size, size); URL.revokeObjectURL(url); resolve(canvas.toDataURL("image/jpeg", .86)); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error(t("profile.invalid"))); }; image.src = url;
  });
}

function applyTranslations() {
  document.documentElement.lang = language === "zh" ? "zh-Hans" : "en";
  document.querySelectorAll("[data-i18n]").forEach(element => { element.textContent = t(element.dataset.i18n); });
  document.querySelectorAll("[data-lang]").forEach(button => button.classList.toggle("active", button.dataset.lang === language));
}
function setTopContext(route) {
  const map = { home: "home.commandCenter", team: "nav.team", chat: "nav.chat", campaigns: "nav.campaigns", "campaign-new": "campaign.newTitle", campaign: "nav.campaigns", tasks: "nav.tasks", approvals: "nav.approvals", brain: "nav.brain", marketing: "nav.marketing", "content-library": "nav.content", "ads-center": "nav.ads", "sales-center": "nav.sales", crm: "nav.crm", extensions: "nav.extensions", analytics: "nav.analytics", usage: "nav.usage", preferences: "nav.preferences", settings: "nav.settings", employee: "nav.team" };
  document.querySelector("#top-title").textContent = t(map[route] || "home.commandCenter");
  document.querySelector("#top-subtitle").textContent = t("header.preview");
}
function activateNav(route) { const active = route === "campaign" ? "campaigns" : route === "employee" ? "team" : route; document.querySelectorAll("[data-nav]").forEach(link => link.classList.toggle("active", link.dataset.nav === active)); setTopContext(route.startsWith("chat-")?"chat":route); }

function employeeCard(employee, useHomePresentation = false) {
  const role = employeeKeys[employee.agentId] || "marketing";
  const presentation = useHomePresentation ? employee.homePresentation : null;
  const badgeState = presentation?.badgeState || employee.state;
  const footerState = presentation?.footerState || employee.state;
  const tone = presentation?.tone || employee.tone;
  const workspaceHref = employee.agentId === "sales-consultant" ? "#/sales-center" : `#/employee/${esc(employee.agentId)}`;
  return `<article class="card employee-card employee-${role}">
    <div class="employee-portrait"><img src="${esc(avatar(employee.agentId))}" alt="${esc(employeeName(employee.agentId))}" loading="lazy">${pill(badgeState, tone)}</div>
    <div class="employee-body"><h3>${esc(employeeName(employee.agentId))}</h3><p>${esc(employeeRole(employee.agentId))}</p>
      <div class="employee-metrics"><div><small>${esc(t("team.currentTasks"))}</small><strong>${employee.tasks}</strong></div><div><small>${esc(t("team.workCount"))}</small><strong>${employee.outputs}</strong></div></div>
      <div class="employee-actions"><a class="button accent" href="#/chat/${esc(employee.agentId)}">${esc(t("team.chat"))}</a><a class="button ghost" href="${workspaceHref}">${esc(t("team.openWorkspace"))}</a></div>
      <div class="card-footer"><span>${esc(statusText(footerState))}</span><b>${esc(t("chat.discussionFirst"))}</b></div>
    </div></article>`;
}
function homeApprovalPanel(items) {
  if (!items.length) return `<section class="approval-priority is-empty"><span class="approval-priority-icon">✓</span><div><h2>${esc(t("home.approvalPriorityTitle"))}</h2><p>${esc(t("home.noApprovalsWaiting"))}</p></div></section>`;
  return `<section class="approval-priority"><div class="approval-priority-head"><div><p class="eyebrow">${esc(t("nav.approvals"))}</p><h2>${esc(t("home.approvalPriorityTitle"))}</h2></div><span class="status-pill waiting">${esc(t("approvals.pendingCount", { count: items.length }))}</span></div><div class="approval-priority-list">${items.map(item => `<article class="approval-priority-item"><div class="approval-priority-main"><div class="approval-type-icon">◇</div><div><h3>${esc(outputDisplayName(item.outputType, t))}</h3><p>${esc(t("common.campaign"))}: ${esc(item.campaignName || "—")}</p><div class="approval-meta"><span>${esc(t("approvals.requestedBy"))}: ${esc(item.agentId ? employeeName(item.agentId) : item.agentName || t("common.system"))}</span><span>${esc(t("approvals.createdTime"))}: ${fmtDate(item.requestedAt || item.createdAt)}</span>${pill(item.status, "waiting")}</div></div></div><div class="approval-priority-actions"><a class="approval-review-link" href="#/approvals">${esc(t("common.review"))} →</a><button class="button accent" data-home-approval="APPROVE" data-id="${esc(item.id)}">${esc(t("approvals.approve"))}</button><button class="button ghost" data-home-approval="REQUEST_REVISION" data-id="${esc(item.id)}">${esc(t("approvals.revision"))}</button></div></article>`).join("")}</div></section>`;
}
function bindHomeApprovalActions() { document.querySelectorAll("[data-home-approval]").forEach(button => button.addEventListener("click", async () => { const action = button.dataset.homeApproval; let note = ""; if (action === "APPROVE" && !confirm(t("approvals.confirm"))) return; if (action === "REQUEST_REVISION") { note = prompt(t("approvals.note")) || ""; if (!note.trim()) { notify(t("approvals.noteRequired")); return; } } button.disabled = true; try { await api(`/api/approvals/${button.dataset.id}/decision`, { method: "POST", body: JSON.stringify({ action, note }) }); notify(t("approvals.recorded")); await home(); } catch (error) { notify(errorText(error)); button.disabled = false; } })); }
function usageCard(usage) {
  const budget = config.usage.monthlyBudgetTarget;
  const cost = Number(usage.costUsd || 0);
  const percentage = Math.min(100, budget ? cost / budget * 100 : 0);
  return `<section class="usage-card"><div class="usage-card-head"><div><p class="eyebrow">${esc(t("usage.title"))}</p><h2>${esc(t("usage.estimatedCost"))}</h2></div><a href="#/usage" class="status-pill neutral">${esc(t("usage.viewDetails"))} →</a></div>
    <div class="usage-total"><strong>US$${cost.toFixed(4)}</strong><span>/ US$${budget.toFixed(2)}</span></div><div class="progress-track" aria-label="${esc(t("usage.budgetUsed"))}"><span style="width:${percentage}%"></span></div>
    <div class="usage-meta"><div><small>${esc(t("usage.inputTokens"))}</small><strong>${compact(usage.inputTokens)}</strong></div><div><small>${esc(t("usage.cachedTokens"))}</small><strong>${compact(usage.cachedInputTokens)}</strong></div><div><small>${esc(t("usage.outputTokens"))}</small><strong>${compact(usage.outputTokens)}</strong></div></div></section>`;
}
function compactUsageCard(usage, accounting) { const cost = Number(usage.costUsd || 0); const budget = Number(config.usage.monthlyBudgetTarget); const percent = budget ? cost / budget * 100 : 0; return `<section class="usage-card compact-usage"><h2>${esc(t("usage.title"))}</h2><p class="meta">${esc(t("usage.estimatedCost"))}</p><div class="usage-total"><strong>US$${cost.toFixed(4)}</strong><span>/ US$${budget.toFixed(2)}</span></div><p>${percent.toFixed(1)}% · ${esc(t("usage.budgetUsed"))}</p><a href="#/usage">${esc(t("usage.viewDetails"))} →</a>${budgetWarning(cost)}${usageAccountingNotice(accounting)}</section>`; }
function bindHomeCommand() { const form = document.querySelector("#home-command-form"); const input = form.querySelector("textarea"); const validation = document.querySelector("#home-command-validation"); let transferring = false; form.addEventListener("submit", event => { event.preventDefault(); if (transferring) return; const error = chatInputError(input.value, language); validation.hidden = !error; validation.textContent = error; if (error) { input.focus(); return; } transferring = true; homeCommand = input.value; form.querySelector("button").disabled = true; location.hash = "#/chat"; }); bindChatKeyboard(input, { submit: () => form.requestSubmit(), busy: () => transferring, mobile: () => matchMedia("(pointer: coarse)").matches }); }
function quickActions() {
  const actions = [["#/chat", "✦", "home.askButton"], ["#/campaign-new", "＋", "quick.newCampaign"], ["#/brain", "◫", "nav.brain"], ["#/approvals", "◇", "quick.reviewApprovals"], ["#/tasks", "✓", "quick.viewTasks"], ["#/team", "◉", "quick.viewTeam"]];
  return `<div class="quick-grid">${actions.map(([href, icon, key]) => `<a class="quick-action" href="${href}"><i>${icon}</i><span>${esc(t(key))}</span></a>`).join("")}</div>`;
}

async function home() {
  const data = await api("/api/home");
  const greetingKey = greetingTime(new Date(), config.profile.timezone).key;
  const online = data.employees.filter(employee => employee.state === "LIVE").length;
  const activeCampaigns = Number(data.counts.campaigns || 0);
  ["#nav-approval-count", "#bottom-approval-count"].forEach(selector => { const badge = document.querySelector(selector); badge.textContent = data.counts.pendingApprovals; badge.hidden = !data.counts.pendingApprovals; });
  app.innerHTML = `<section class="home-top final-command-row" data-home-row="1"><div class="greeting"><span class="preview-chip">${esc(t("header.preview"))}</span><h1>${esc(t(greetingKey, { name: config.profile.displayName }))}</h1><p>${esc(t("header.ready"))}</p></div><div class="ask-spotlight"><h2>${esc(t("home.commandTitle"))}</h2><form id="home-command-form" novalidate><textarea name="message" maxlength="10000" placeholder="${esc(t("home.commandPlaceholder"))}"></textarea><button class="button accent" type="submit">${esc(t("chat.send"))}</button><p class="notice warn" id="home-command-validation" role="alert" hidden></p><small class="keyboard-hint">${esc(t("chat.keyboardHint"))}</small></form></div>${compactUsageCard(data.usage,data.usageAccounting)}</section>
    <div class="section-head home-team-head"><div><h2>${esc(t("home.teamTitle"))}</h2><p>${esc(t("home.teamCopy"))}</p></div><a href="#/team">${esc(t("home.viewAll"))} →</a></div><section class="employee-grid home-team-grid" data-home-row="2">${data.employees.map(employee => employeeCard(employee, true)).join("")}</section>
    <section class="business-results" data-home-row="3"><article class="card revenue-empty"><h2>${esc(t("home.revenue"))}</h2><strong>—</strong><p>${esc(t("home.noRevenue"))}</p><p class="meta">${esc(t("home.revenueHelp"))}</p><p class="meta">${esc(t("settings9.businessContext",{currency:config.business.currency==="MYR"?"MYR / RM":config.business.currency}))}</p></article>${["leads", "sales"].map(key => `<article class="card business-kpi"><h2>${esc(t(`home.${key}`))}</h2><strong>—</strong><p class="meta">${esc(t("home.waitingCRM"))}</p></article>`).join("")}</section>
    <section class="kpi-grid home-operations" data-home-row="4"><article class="kpi-card"><i class="kpi-icon">◎</i><strong>${activeCampaigns}</strong><span>${esc(t("kpi.activeCampaigns"))}</span></article><article class="kpi-card"><i class="kpi-icon">✓</i><strong>${data.counts.openTasks}</strong><span>${esc(t("kpi.openTasks"))}</span></article><article class="kpi-card"><i class="kpi-icon">◇</i><strong>${data.counts.pendingApprovals}</strong><span>${esc(t("kpi.waitingApproval"))}</span></article><article class="kpi-card"><i class="kpi-icon">◉</i><strong>${online} / ${data.employees.length}</strong><span>${esc(t("kpi.teamOnline"))}</span></article></section>
    <div data-home-row="5">${homeApprovalPanel(data.approvals)}</div>
    <section class="dashboard-grid home-columns"><div><div class="section-head"><h2>${esc(t("home.currentTasks"))}</h2><a href="#/tasks">${esc(t("home.viewAll"))} →</a></div><div class="compact-list">${data.tasks.length ? data.tasks.map(task => `<a class="compact-row" href="#/campaign/${task.campaignId}"><span class="compact-icon">✓</span><div class="compact-row-content"><h3>${esc(taskDisplayName(task, t))}</h3><p>${esc(employeeName(task.agentId))} · ${esc(task.campaignName)}</p></div>${pill(task.status, task.status === "AWAITING_APPROVAL" ? "waiting" : "neutral")}</a>`).join("") : empty("home.noTasks")}</div>
      <div class="section-head"><h2>${esc(t("home.recentActivity"))}</h2></div><div class="compact-list">${data.recent.length ? data.recent.map(item => `<div class="compact-row"><span class="compact-icon">↗</span><div class="compact-row-content"><h3>${esc(t(activityKeys[item.eventType] || "activity.system"))}</h3><p>${esc(item.agentId ? employeeName(item.agentId) : t("common.system"))} · ${esc(item.campaignName || t("common.system"))}</p></div><time>${fmtDate(item.occurredAt)}</time></div>`).join("") : empty("home.noActivity")}</div></div>
      <div><div class="section-head"><h2>${esc(t("home.quickActions"))}</h2></div>${quickActions()}</div></section>`;
  for(const item of data.approvals.filter(row=>row.outputType==='creative-asset'))document.querySelectorAll(`[data-home-approval][data-id="${item.id}"]`).forEach(button=>button.remove());
  bindHomeApprovalActions(); bindHomeCommand();
}

async function team() { const data = await api("/api/home"); app.innerHTML = `${head(t("home.commandCenter"), t("team.title"), t("team.subtitle"))}<section class="employee-grid">${data.employees.map(employeeCard).join("")}</section>`; }

const beginRoute=createRouteEpoch();
// Missing input links are presentation only; entering the form never executes a Task.
function missingInputLink(item){return item.metadata?.missingInputTaskId?`<a class="approval-review-link" href="#/missing-input/${esc(item.metadata.missingInputTaskId)}">${esc(missingInputText(language,"continue"))} →</a>`:"";}
function chatMessage(item) { const human = item.senderType === "HUMAN"; const name = human ? config.profile.displayName : item.senderType === "AGENT" && item.senderId ? employeeName(item.senderId) : t("chat.orchestrator"); const mode=item.metadata?.interactionMode?`<span class="chat-mode">${esc(statusText(item.metadata.interactionMode))}</span>`:""; const proposal=item.metadata?.workingPreferenceProposalId&&!['CONFIRMED','REJECTED'].includes(item.metadata?.workingPreferenceProposalStatus)?`<div class="chat-preference-actions"><button class="button accent" data-chat-preference-confirm="${esc(item.metadata.workingPreferenceProposalId)}">${esc(t("preferences.confirm"))}</button><button class="button ghost" data-chat-preference-reject="${esc(item.metadata.workingPreferenceProposalId)}">${esc(t("preferences.reject"))}</button></div>`:""; return `<article class="chat-message ${human ? "human" : "team"}"><div class="chat-message-head"><strong>${esc(name)}</strong><div>${mode}<time>${fmtDate(item.createdAt)}</time></div></div><p>${esc(chatVisibleContent(item, language, t))}</p>${proposal}${missingInputLink(item)}${item.metadata?.approvalId ? `<a class="approval-review-link" href="#/approvals/${esc(item.metadata.approvalId)}">${esc(t("chat.reviewApproval"))} →</a>` : item.metadata?.campaignId ? `<a class="approval-review-link" href="#/campaign/${esc(item.metadata.campaignId)}">${esc(t("chat.openCampaign"))} →</a>` : ""}${conversationLockMarkup(item,{t,esc})}</article>`; }
function chatHistoryMarkup(conversation, workspace = null){
  if(!conversation?.messages?.length)return `<div class="chat-empty"><strong>${esc(workspace?t("chat.employeeReadyTitle",{employee:employeeName(workspace)}):t("chat.readyTitle"))}</strong><p>${esc(t(workspace?"chat.employeeReadyCopy":"chat.readyCopy"))}</p></div>`;
  const sessions=new Map((conversation.advisorySessions||[]).map(item=>[item.sessionId,item]));const rendered=new Set();let html='';
  for(const item of conversation.messages){
    if(item.metadata?.messageKind!=="OWNER_STRATEGY_FINAL")html+=chatMessage(item);
    const sessionId=item.metadata?.advisorySessionId;
    if(sessionId&&sessions.has(sessionId)&&!rendered.has(sessionId)){html+=ownerStrategySessionMarkup(sessions.get(sessionId),{t,esc,employeeName});rendered.add(sessionId);}
  }
  for(const [sessionId,session] of sessions)if(!rendered.has(sessionId))html+=ownerStrategySessionMarkup(session,{t,esc,employeeName});
  return html;
}
async function chat(agentId = null,current=()=>true) {
  const context = employeeChatContext(agentId); let conversation = null; const saved = localStorage.getItem(context.storageKey);
  let savedConversation=null;if(saved){try{savedConversation=await api(`/api/conversations/${saved}`);if(savedConversation.conversationType!==context.type||(savedConversation.workspaceAgentId||null)!==context.workspace||!isOpenConversation(savedConversation)){savedConversation=null;localStorage.removeItem(context.storageKey);}}catch{localStorage.removeItem(context.storageKey);}}
  const latest=await api(`/api/conversations/latest?type=${context.type}${context.workspace?`&workspaceAgentId=${encodeURIComponent(context.workspace)}`:""}`);
  if(!current())return;
  conversation=!savedConversation||(latest&&new Date(latest.updatedAt)>new Date(savedConversation.updatedAt))?latest:savedConversation;
  if(conversation?.id)localStorage.setItem(context.storageKey,conversation.id);
  const workspaceTitle = context.workspace ? t("chat.talkingWith", { employee: employeeName(context.workspace) }) : t("chat.title");
  const workspaceAction=(context.workspace?`<a class="button ghost" href="${context.workspace==="sales-consultant"?"#/sales-center":`#/employee/${esc(context.workspace)}`}">${esc(t("team.openWorkspace"))}</a>`:"")+newConversationButtonMarkup({t,esc});
  app.innerHTML = `<section class="ask-panel"><div class="ask-visual"><span class="ask-spark">✦</span><div>${head(t("home.commandCenter"), workspaceTitle, context.workspace ? t("chat.employeeSubtitle") : t("chat.subtitle"),workspaceAction)}</div></div><div class="notice">${esc(context.workspace?t("chat.employeeNotice"):t("chat.notice"))}</div>${context.workspace?`<section class="chat-participant-panel" id="chat-participants"></section>`:""}<div class="chat-history-wrap"><div class="chat-history" id="chat-history">${chatHistoryMarkup(conversation,context.workspace)}</div><button class="chat-new-messages" id="chat-new-messages" hidden>↓ ${esc(t("chat.newMessages"))}</button></div><form class="ask-box" id="ask-form" novalidate><textarea name="message" maxlength="10000" aria-describedby="chat-validation" placeholder="${esc(context.workspace?t("chat.employeePlaceholder",{employee:employeeName(context.workspace)}):t("chat.placeholder"))}"></textarea><p id="chat-validation" class="notice warn" role="alert" hidden></p><small class="keyboard-hint">${esc(t("chat.keyboardHint"))}</small><div class="ask-actions"><small class="meta">${esc(context.workspace ? t("chat.employeeContext") : t("chat.teamContext"))}</small><button class="button accent" type="submit">${esc(context.workspace?t("chat.sendToEmployee",{employee:employeeName(context.workspace)}):t("chat.send"))}</button></div></form><div id="ask-result"></div></section>`;
  if(context.workspace){
    let details;
    try {
      const [work,preferences,personal]=await Promise.all([api(`/api/employees/${context.workspace}`),api(`/api/working-preferences?agentId=${encodeURIComponent(context.workspace)}`),api('/api/student-personalization')]);
      if(!current())return;
      const savedHabits=employeeMemorySummary(personal.personalization.habits,context.workspace,language);
      app.insertAdjacentHTML('beforeend',`<section class="card employee-memory-summary"><h2>${esc(language==='en'?'Employee Memory':'员工记忆')}</h2>${savedHabits||`<p class="meta">${esc(language==='en'?'No saved habits yet.':'暂无已保存习惯。')}</p>`}<p class="meta">${esc(language==='en'?'Low-risk habits are saved automatically. Business facts and permissions remain subject to Human Approval.':'低风险习惯自动保存；业务事实和权限仍须人工审批。')}</p><a class="button ghost" href="#/settings">${esc(language==='en'?'View and correct employee memory':'查看和纠正员工记忆')}</a></section>`);
      details=`<div class="employee-workspace-summary"><section><h2>${esc(t('preferences.saved'))}</h2><p class="meta">${esc(t('chat.preferenceSafety'))}</p>${preferences.preferences.filter(item=>item.status==='ACTIVE').map(item=>`<p>${esc(item.instruction)}</p>`).join('')||`<p class="meta">${esc(t('preferences.empty'))}</p>`}<a class="button ghost" href="#/preferences/${esc(context.workspace)}">${esc(t('chat.managePreferences'))}</a></section><section><h2>${esc(t('employee.outputs'))}</h2><div class="detail-list">${work.outputs.slice(0,5).map(item=>`<div><strong>${esc(outputDisplayName(item.outputType,t))}</strong><p class="meta">${esc(item.summary||item.campaignName)}</p></div>`).join('')||`<p class="meta">${esc(t('common.noData'))}</p>`}</div></section></div>`;
    }catch{if(!current())return;details=`<p class="notice warn">${esc(t('chat.workspaceUnavailable'))}</p>`;}
    app.insertAdjacentHTML('beforeend',details);
  }
  let pollTimer=null;
  const history=document.querySelector('#chat-history'),indicator=document.querySelector('#chat-new-messages'),follow=createChatFollowController(history,indicator);let renderSignature='';
  const participantIds=()=>context.workspace?[...new Set([context.workspace,...(conversation?.metadata?.participantAgentIds||[])])]:[];
  const participantMarkup=()=>{const ids=participantIds(),others=["marketing-manager","brand-ambassador","ads-specialist","sales-consultant"].filter(id=>!ids.includes(id));return `<div><strong>${esc(t("chat.participants"))}</strong><div class="chat-participant-list">${ids.map(id=>`<span class="mini-pill">${esc(employeeName(id))}${id!==context.workspace?` <button type="button" data-chat-remove-agent="${esc(id)}" aria-label="${esc(t("chat.removeAgent"))}">×</button>`:""}</span>`).join("")}</div></div><div class="chat-invite-actions"><label>${esc(t("chat.inviteAgent"))}<select class="form-control" id="chat-invite-agent" ${!conversation?.id||!others.length?"disabled":""}>${others.map(id=>`<option value="${esc(id)}">${esc(employeeName(id))}</option>`).join("")}</select></label><button class="button ghost" id="chat-invite-button" type="button" ${!conversation?.id||!others.length?"disabled":""}>${esc(t("chat.inviteAgent"))}</button>${ids.length>1?`<button class="button ghost" id="chat-return-individual" type="button">${esc(t("chat.returnIndividual"))}</button>`:""}</div>${!conversation?.id?`<small class="meta">${esc(t("chat.inviteAfterFirstMessage"))}</small>`:""}`;};
  const bindParticipantActions=()=>{if(!context.workspace)return;const panel=document.querySelector('#chat-participants');if(!panel)return;panel.innerHTML=participantMarkup();panel.querySelector('#chat-invite-button')?.addEventListener('click',async(event)=>{const agentId=panel.querySelector('#chat-invite-agent')?.value;if(!agentId||!conversation?.id)return;event.currentTarget.disabled=true;try{conversation=await api(`/api/conversations/${conversation.id}/participants`,{method:'POST',body:JSON.stringify({action:'INVITE',agentId})});renderConversation();notify(t('chat.agentInvited',{employee:employeeName(agentId)}));}catch(error){notify(errorText(error));event.currentTarget.disabled=false;}});panel.querySelectorAll('[data-chat-remove-agent]').forEach(button=>button.addEventListener('click',async()=>{button.disabled=true;try{conversation=await api(`/api/conversations/${conversation.id}/participants`,{method:'POST',body:JSON.stringify({action:'REMOVE',agentId:button.dataset.chatRemoveAgent})});renderConversation();}catch(error){notify(errorText(error));button.disabled=false;}}));panel.querySelector('#chat-return-individual')?.addEventListener('click',async(event)=>{event.currentTarget.disabled=true;try{for(const id of participantIds().filter(id=>id!==context.workspace))conversation=await api(`/api/conversations/${conversation.id}/participants`,{method:'POST',body:JSON.stringify({action:'REMOVE',agentId:id})});renderConversation();}catch(error){notify(errorText(error));event.currentTarget.disabled=false;}});};
  const bindPreferenceActions=()=>{document.querySelectorAll('[data-chat-preference-confirm]').forEach(button=>button.addEventListener('click',async()=>{button.disabled=true;await api(`/api/working-preference-proposals/${button.dataset.chatPreferenceConfirm}/confirm`,{method:'POST',body:JSON.stringify({confirmed:true,confirmationReason:t('preferences.dashboardConfirmation')})});conversation=await api(`/api/conversations/${conversation.id}`);renderConversation();notify(t('preferences.savedNotice'));}));document.querySelectorAll('[data-chat-preference-reject]').forEach(button=>button.addEventListener('click',async()=>{button.disabled=true;await api(`/api/working-preference-proposals/${button.dataset.chatPreferenceReject}/reject`,{method:'POST',body:'{}'});conversation=await api(`/api/conversations/${conversation.id}`);renderConversation();}));};
  const bindNewConversationActions=()=>{document.querySelectorAll('[data-chat-new-conversation]').forEach(button=>{if(button.dataset.bound)return;button.dataset.bound='1';button.addEventListener('click',async()=>{if(!current())return;if(document.querySelector('#ask-form')?.querySelector('button')?.disabled)return;if(!confirm(t('chat.newConversationConfirm')))return;button.disabled=true;try{conversation=await startNewConversation({api,conversation,storage:localStorage,storageKey:context.storageKey});pendingRequest=null;if(!current())return;renderConversation(true);document.querySelector('#ask-result').innerHTML='';notify(t('chat.newConversationStarted'));}catch(error){if(current())notify(errorText(error));}finally{button.disabled=false;}});});};
  const renderConversation=(force=false)=>{if(!current())return;const next=JSON.stringify([(conversation?.messages||[]).map(item=>item.id),(conversation?.advisorySessions||[]).map(item=>[item.sessionId,item.status]),participantIds()]);const hasNewContent=Boolean(renderSignature&&renderSignature!==next);history.innerHTML=chatHistoryMarkup(conversation,context.workspace);renderSignature=next;bindPreferenceActions();bindParticipantActions();bindNewConversationActions();bindOwnerStrategyRetry(history,{api,t,notify,onUpdated:async updated=>{if(!current())return;const index=conversation.advisorySessions.findIndex(item=>item.sessionId===updated.sessionId);if(index>=0)conversation.advisorySessions[index]=updated;else conversation.advisorySessions.push(updated);renderConversation();schedulePoll();}});follow.afterRender({force,hasNewContent});};
  const schedulePoll=()=>{if(pollTimer)clearTimeout(pollTimer);if(!current()||!document.querySelector('#chat-history'))return;const active=(conversation?.advisorySessions||[]).some(item=>['QUEUED','RUNNING'].includes(item.status));if(active)pollTimer=setTimeout(async()=>{if(!current())return;try{conversation.advisorySessions=await Promise.all(conversation.advisorySessions.map(item=>['QUEUED','RUNNING'].includes(item.status)?api(`/api/advisory-sessions/${item.sessionId}`):item));renderConversation();}catch{/* A later poll or manual reload resumes persisted state. */}schedulePoll();},1000);};
  if(conversation){conversation.advisorySessions||=[];renderConversation(true);schedulePoll();}else{bindParticipantActions();bindNewConversationActions();follow.afterRender({force:true});}
  let pendingRequest = null;
  const chatForm = document.querySelector("#ask-form");
  const chatValidation = document.querySelector("#chat-validation");
  bindChatKeyboard(chatForm.querySelector("textarea"), { submit: () => chatForm.requestSubmit(), busy: () => chatForm.querySelector("button").disabled, mobile: () => matchMedia("(pointer: coarse)").matches });
  chatForm.querySelector("textarea").addEventListener("input", () => { chatValidation.hidden = true; chatForm.querySelector("textarea").removeAttribute("aria-invalid"); });
  chatForm.addEventListener("submit", async event => {
    event.preventDefault();
    if(!current())return;
    const form = event.currentTarget;
    const button = form.querySelector("button");
    const message = new FormData(form).get("message");
    const validation = chatInputError(message, language);
    chatValidation.textContent = validation;
    chatValidation.hidden = !validation;
    if (validation) { form.querySelector("textarea").setAttribute("aria-invalid", "true"); form.querySelector("textarea").focus(); return; }
    if (button.disabled) return;
    if (!pendingRequest || pendingRequest.message !== message) pendingRequest = { message, requestId: crypto.randomUUID(), conversationId: conversation?.id || crypto.randomUUID(), conversationType: context.type, workspaceAgentId: context.workspace || undefined, uiLanguage: language, outputLanguage: null };
    form.querySelector("textarea").readOnly = true;
    button.disabled = true; button.textContent = t("chat.working");
    document.querySelector("#ask-result").innerHTML = `<p class="notice">${esc(t("chat.workingNotice"))}</p>`;
    const optimisticId=`pending-${pendingRequest.requestId}`;conversation=conversation||{id:pendingRequest.conversationId,messages:[],advisorySessions:[]};conversation.messages.push({id:optimisticId,senderType:'HUMAN',content:String(message),createdAt:new Date().toISOString(),metadata:{interactionMode:'DISCUSSION'}});renderConversation();follow.scrollLatest();
    try {
      const result = await api("/api/ask", { method: "POST", body: JSON.stringify(pendingRequest) });
      localStorage.setItem(context.storageKey, result.conversationId);
      conversation = await api(`/api/conversations/${result.conversationId}`);
      if(!current())return;
      conversation.advisorySessions||=[];renderConversation();schedulePoll();
      const memorySaved=conversation.messages.some(item=>item.id===result.responseMessageId&&item.metadata?.employeeMemorySaved);
      if(memorySaved&&context.workspace){const personal=await api('/api/student-personalization');if(!current())return;const summary=document.querySelector('.employee-memory-summary');if(summary)summary.innerHTML=`<h2>${esc(language==='en'?'Employee Memory':'员工记忆')}</h2>${employeeMemorySummary(personal.personalization.habits,context.workspace,language)}<a class="button ghost" href="#/settings">${esc(language==='en'?'View and correct employee memory':'查看和纠正员工记忆')}</a>`;notify(language==='en'?'Work habit saved automatically.':'工作习惯已自动保存。');}
      document.querySelector("#ask-result").innerHTML = result.advisorySessionId ? `<p class="notice">${esc(t("strategy.queued"))}</p>` : result.decision.nextAction === "REVIEW_APPROVAL" ? `<p class="notice warn">${esc(t("chat.waitingApproval"))} <a href="#/approvals">${esc(t("chat.reviewApproval"))} →</a></p>` : `<p class="notice">${esc(t("chat.routed"))}</p>`;
      pendingRequest = null; form.reset();
    } catch (error) { if(!current())return;if(error?.code==='CONVERSATION_CLOSED'){try{localStorage.removeItem(context.storageKey);}catch{/* convenience only */}conversation=null;pendingRequest=null;renderConversation(true);notify(t('chat.conversationClosedRetry'));document.querySelector("#ask-result").innerHTML="";return;}conversation.messages=conversation.messages.filter(item=>item.id!==optimisticId);renderConversation();notify(errorText(error)); document.querySelector("#ask-result").innerHTML = ""; }
    finally { if(current()){form.querySelector("textarea").readOnly = false; button.disabled = false; button.textContent = context.workspace?t("chat.sendToEmployee",{employee:employeeName(context.workspace)}):t("chat.send");} }
  });
  if (homeCommand !== null) { chatForm.querySelector("textarea").value = homeCommand; homeCommand = null; chatForm.requestSubmit(); }
}

function campaignCard(item) { const preview = String(JSON.stringify(item.metadata || {})).toLowerCase().includes("smoke-test") || String(item.name).toLowerCase().includes("test"); return `<a class="card campaign-card" href="#/campaign/${item.id}"><div class="list-row-top">${preview ? `<span class="status-pill waiting">${esc(t("common.testPreview"))}</span>` : pill(item.status, item.status === "ACTIVE" ? "live" : "neutral")}<span class="meta">${esc(t("common.updated"))} ${fmtDate(item.updatedAt)}</span></div><h3>${esc(item.name)}</h3><p>${esc(item.objective)}</p><div class="campaign-meta"><span class="mini-pill">${item.selectedAssetCount??0} ${esc(campaignAssetText('count',language))}</span><span class="mini-pill">${item.taskCount} ${esc(t("campaign.tasks"))}</span><span class="mini-pill">${item.pendingApprovals} ${esc(t("nav.approvals"))}</span><span class="mini-pill">${esc(pretty(item.currentStage || "Not started"))}</span></div></a>`; }
async function campaigns() { const rows = await api("/api/campaigns"); app.innerHTML = `${head(t("nav.marketing"), t("campaigns.title"), t("campaigns.subtitle"),`<a class="button accent" href="#/campaign-new">${esc(campaignAssetText('createButton',language))}</a>`)}<section class="campaign-grid">${rows.length ? rows.map(campaignCard).join("") : empty("campaigns.empty")}</section>`; }
async function campaignNew() { app.innerHTML = `${head(t("nav.marketing"), t("campaign.newTitle"), t("campaign.newSubtitle"), `<a class="button ghost" href="#/campaigns">← ${esc(t("campaign.all"))}</a>`)}<section class="ask-panel"><form class="ask-box" id="campaign-form"><label class="form-label">${esc(t("campaign.name"))}<input class="form-control" name="name" required maxlength="250" placeholder="${esc(t("campaign.namePlaceholder"))}"></label><label class="form-label">${esc(t("campaign.objective"))}<textarea name="objective" required maxlength="5000" placeholder="${esc(t("campaign.objectivePlaceholder"))}"></textarea></label><div class="ask-actions"><small class="meta">${esc(t("campaign.realCreateNotice"))}</small><button class="button accent" type="submit">${esc(t("campaign.create"))}</button></div></form></section>`; document.querySelector("#campaign-form").addEventListener("submit", async event => { event.preventDefault(); const button = event.currentTarget.querySelector("button"); button.disabled = true; const form = new FormData(event.currentTarget); try { const result = await api("/api/campaigns", { method: "POST", body: JSON.stringify({ name: form.get("name"), objective: form.get("objective") }) }); notify(t("campaign.created")); location.hash = `#/campaign/${result.campaignId}`; } catch (error) { notify(errorText(error)); button.disabled = false; } }); }
function stageRail(stages) { const mapped = new Map(stages.map(stage => [stage.stageKey, stage])); const steps = [["campaign-brief", "stage.strategy"], ["creative-package", "stage.creative"], ["ads-setup", "stage.ads"]]; const workflowStages=steps.map(([key, label]) => { const stage = mapped.get(key); if (!stage) return `<div class="stage unavailable"><strong>${esc(t(label))}</strong>${esc(t("status.notStarted"))}</div>`; const done = ["COMPLETED", "APPROVED"].includes(stage.status); const current = ["READY", "IN_PROGRESS", "AWAITING_APPROVAL"].includes(stage.status); return `<div class="stage ${done ? "done" : current ? "current" : ""}"><strong>${esc(t(label))}</strong>${esc(statusText(stage.status))}</div>`; }).join(""); return `<div class="stage-rail">${workflowStages}<div class="stage unavailable"><strong>${esc(t("stage.sales"))}</strong>${esc(t("status.notInWorkflow"))}</div></div>`; }
async function campaign(id) { const data = await api(`/api/campaigns/${id}`); app.innerHTML = `${head(t("campaign.workspace"), data.name, data.objective, `<a class="button ghost" href="#/campaigns">← ${esc(t("campaign.all"))}</a>`)}<div class="card">${pill(data.status, data.status === "ACTIVE" ? "live" : "neutral")}${stageRail(data.stages)}</div><section class="two-column"><div><div class="section-head"><h2>${esc(t("campaign.tasks"))}</h2></div><div class="detail-list">${data.tasks.length ? data.tasks.map(task => campaignTaskCard(task,{language,t,taskDisplayName,employeeName,pill})).join("") : empty("home.noTasks")}</div></div><div><div class="section-head"><h2>${esc(t("campaign.outputs"))}</h2></div><div class="detail-list">${data.outputs.length ? data.outputs.map(output => `<div class="list-row"><div><h3>${esc(outputDisplayName(output.outputType, t))}</h3><div class="meta">${esc(output.summary || t("campaign.outputs"))}</div></div><details class="json-details"><summary>${esc(t("campaign.inspect"))}</summary><pre>${esc(JSON.stringify(output.payload, null, 2))}</pre></details></div>`).join("") : empty("common.noData")}</div></div></section>`; }

const taskFilters = [["tasks.all", ""], ["tasks.inProgress", "IN_PROGRESS"], ["tasks.waiting", "AWAITING_APPROVAL"], ["tasks.completed", "COMPLETED"], ["tasks.blocked", "BLOCKED"]];
async function tasks(filter = "") {
  const rows=await api(`/api/tasks${filter?`?status=${filter}`:""}`);
  const cards=rows.map(task=>{
    const input=task.missingInputRequest;
    const href=`#/task/${task.id}`;
    const status=input?`<span class="status-pill waiting">${esc(missingInputText(language,input.resolved?"ready":"status"))}</span>`:pill(task.status,task.status==="AWAITING_APPROVAL"?"waiting":"neutral");
    return `<a class="list-row" href="${esc(href)}"><div><h3>${esc(taskDisplayName(task,t))}</h3><div class="meta">${input?"":`ID ${esc(task.id)}<br>`}${esc(task.campaignName)} · ${esc(employeeName(task.assignedAgentId))}<br>${esc(t("common.updated"))} ${fmtDate(task.updatedAt)}</div>${input?`<p>${esc(missingInputText(language,"continue"))} →</p>`:""}</div><div>${status}<div class="meta">${esc(t("tasks.approval"))}: ${esc(statusText(task.approvalStatus||"NOT_REQUESTED"))}<br>${esc(t("tasks.priority"))}: ${esc(pretty(task.priority))}</div></div></a>`;
  }).join("");
  app.innerHTML=`${head(t("home.commandCenter"),t("tasks.title"),t("tasks.subtitle"))}<div class="filter-bar">${taskFilters.map(([label,value])=>`<button class="filter ${value===filter?"active":""}" data-filter="${value}">${esc(t(label))}</button>`).join("")}</div><section class="detail-list">${rows.length?cards:empty("tasks.empty")}</section>`;
  document.querySelectorAll("[data-filter]").forEach(button=>button.addEventListener("click",()=>tasks(button.dataset.filter)));
}

function approvalCard(item) { return approvalReviewCard(item, { language, t, employeeName, fmtDate, pill }); }
async function approvals(selectedId = null, filter = "all") {
  await api('/api/assets/session');
  const rows = await api("/api/approvals");
  const pending = rows.filter(item => item.status === "PENDING").length;
  ["#nav-approval-count", "#bottom-approval-count"].forEach(selector => { const badge = document.querySelector(selector); badge.textContent = pending; badge.hidden = !pending; });
  const selected = selectedId ? rows.find(item => item.id === selectedId) : null;
  app.innerHTML = `${head(t("home.commandCenter"), t(selectedId ? "inbox.detail" : "approvals.inbox"), t(selectedId ? "approvals.subtitle" : "inbox.subtitle"), selectedId ? `<a class="button ghost" href="#/approvals">← ${esc(t("approvals.inbox"))}</a>` : "")}<div class="section-head"><h2>${esc(t(selectedId ? "inbox.detail" : "approvals.inbox"))}</h2><span class="meta" id="inbox-pending-count">${esc(t("approvals.pendingCount", { count: pending }))}</span></div>${selectedId ? selected ? approvalCard(selected) : empty("inbox.notFound") : approvalInboxContent(rows, { t, employeeName, fmtDate, pill }, filter)}`;
  if (selected) bindApprovalDecisions({ root: document, t, api, confirmApproval: confirm, notify, errorText, refresh: () => approvals(selectedId) });
  if (!selectedId) document.querySelectorAll("[data-approval-filter]").forEach(button => button.addEventListener("click", () => approvals(null, button.dataset.approvalFilter)));
}

async function brain() {
  const [,state, activeBrain] = await Promise.all([reloadConfiguration(),api("/api/company-brain/lifecycle"), api("/api/company-brain")]);
  app.innerHTML = `${head(t("home.commandCenter"), t("brain.title"), t("brain.subtitle"))}${companyBrainMarkup(state, config, { t, pill, fmtDate, pretty, empty }, activeBrain)}`;
  bindCompanyBrain(state, config, { t, api, notify, normalizeImage: normalizeSettingsImage, reloadConfiguration, refresh: brain });
  await mountCompanyBrainEditor({ root: app, api, notify, refresh: brain, language });
}

function runUsage(run) { const provider = run.metadata?.providerResponse || {}; const usage = provider.usage || {}; const cost = provider.actualCostUsd ?? provider.estimatedCostUsd; return `<p class="meta">${esc(provider.model??run.modelKey??"—")} · reasoning ${esc(provider.reasoningEffort??"—")}</p><div class="usage-grid"><div><small>${esc(t("usage.inputTokens"))}</small><strong>${usage.inputTokens ?? "—"}</strong></div><div><small>${esc(t("usage.cachedTokens"))}</small><strong>${usage.cachedInputTokens ?? "—"}</strong></div><div><small>${esc(t("usage.outputTokens"))}</small><strong>${usage.outputTokens ?? "—"}</strong></div><div><small>${esc(t("usage.estimatedCost"))}</small><strong>${cost == null ? "—" : `US$${Number(cost).toFixed(5)}`}</strong></div></div>`; }
async function employee(id) { const data = await api(`/api/employees/${id}`); if(id==="sales-consultant"){await mountSalesEmployee({app,api,language,t,notify,avatar,employeeName,employeeRole},data);return;} const employee = data.employee; app.innerHTML = employeeUsageCard(data)+`${head(t("employee.workspace"), employeeName(employee.agentId), employee.state === "LIVE" ? t("employee.liveCopy") : t("employee.unavailableCopy"), `<a class="button ghost" href="#/team">← ${esc(t("nav.team"))}</a>`)}<section class="card"><div class="list-row-top"><img class="avatar-large" src="${esc(avatar(employee.agentId))}" alt="${esc(employeeName(employee.agentId))}">${pill(employee.state, employee.tone)}</div><h2>${esc(employeeName(employee.agentId))}</h2><p class="meta">${esc(employeeRole(employee.agentId))}</p><div class="definition-grid"><div class="definition"><small>${esc(t("employee.package"))}</small><strong>${esc(employee.packageVersion)}</strong></div><div class="definition"><small>${esc(t("employee.implementation"))}</small><strong>${esc(pretty(employee.implementationStatus))}</strong></div></div>${employee.state !== "LIVE" ? `<p class="notice warn">${esc(t("employee.unavailableNotice"))}</p>` : `<p class="notice">${esc(t("employee.commandNotice"))}</p><a class="button accent" href="#/chat/${esc(employee.agentId)}">${esc(t("employee.openChat"))}</a>`}</section>${employee.state === "LIVE" ? `<section class="two-column"><div><div class="section-head"><h2>${esc(t("campaign.tasks"))}</h2></div><div class="detail-list">${data.tasks.map(task => `<div class="list-row"><div><h3>${esc(taskDisplayName(task, t))}</h3><div class="meta">${esc(task.campaignName)}</div></div>${pill(task.status, task.status === "AWAITING_APPROVAL" ? "waiting" : "neutral")}</div>`).join("") || empty("home.noTasks")}</div><div class="section-head"><h2>${esc(t("employee.outputs"))}</h2></div><div class="detail-list">${data.outputs.map(output => `<div class="list-row"><div><h3>${esc(outputDisplayName(output.outputType, t))}</h3><div class="meta">${esc(output.summary || output.campaignName)}</div></div><span class="meta">${fmtDate(output.createdAt)}</span></div>`).join("") || empty("common.noData")}</div></div><div><div class="section-head"><h2>${esc(t("employee.history"))}</h2></div><div class="detail-list">${data.runs.map(run => `<div class="list-row"><div class="list-row-top"><div><h3>${esc(run.modelKey || t("employee.history"))}</h3><div class="meta">${esc(run.providerKey || "—")} · Package ${esc(run.packageVersion || "—")} · Brain V${esc(run.brainVersion || "—")}</div></div>${pill(run.status, run.status === "SUCCEEDED" ? "live" : "offline")}</div>${runUsage(run)}<div class="meta">${esc(run.id)} · ${fmtDate(run.createdAt)}</div></div>`).join("") || empty("common.noData")}</div></div></section>` : ""}`; }

const moduleSpecs = {
  "content-library": { icon: "▣", title: "module.content.title", copy: "module.content.copy", status: "COMING_SOON", items: "module.content.items" },
  "ads-center": { icon: "◌", title: "module.ads.title", copy: "module.ads.copy", status: "LIVE", items: "module.ads.items" },
};
function moduleShell(route) { const spec = moduleSpecs[route]; const tone = spec.status === "PENDING_MIGRATION" ? "pending" : spec.status === "NOT_INSTALLED" ? "offline" : "neutral"; const items = t(spec.items); app.innerHTML = `${head(t("home.commandCenter"), t(spec.title), t(spec.copy))}<section class="module-hero"><div class="module-hero-icon">${spec.icon}</div>${pill(spec.status, tone)}<h2>${esc(t("module.futureContract"))}</h2><div class="future-list">${(Array.isArray(items) ? items : []).map(item => `<span>${esc(item)}</span>`).join("")}</div><div class="notice warn">${esc(t("module.noFakeData"))}</div></section>`; }
async function marketing() { const [overview, campaignRows] = await Promise.all([api("/api/home"), api("/api/campaigns")]); const manager = overview.employees.find(employee => employee.agentId === "marketing-manager"); app.innerHTML = `${head(t("home.commandCenter"), t("module.marketing.title"), t("module.marketing.copy"))}<div id="meta-performance-slot"></div><section class="module-grid"><article class="module-hero"><div class="list-row-top"><img class="avatar-large" src="${esc(avatar("marketing-manager"))}" alt="${esc(employeeName("marketing-manager"))}">${pill(manager.state, manager.tone)}</div><h2>${esc(employeeName("marketing-manager"))}</h2><p>${esc(employeeRole("marketing-manager"))}</p></article><article class="module-hero"><div class="kpi-grid"><div class="kpi-card"><strong>${campaignRows.length}</strong><span>${esc(t("kpi.activeCampaigns"))}</span></div><div class="kpi-card"><strong>${overview.counts.openTasks}</strong><span>${esc(t("kpi.openTasks"))}</span></div></div><div class="approval-actions"><a class="button accent" href="#/campaigns">${esc(t("marketing.openCampaigns"))}</a><a class="button ghost" href="#/tasks">${esc(t("marketing.openTasks"))}</a><a class="button ghost" href="#/approvals">${esc(t("marketing.openApprovals"))}</a></div></article></section>`; }
async function adsCenter() { const guard = currentPage; const [data, connection] = await Promise.all([api("/api/ads-center"), readMetaConnection()]); if (!guard()) throw new Error("STALE_DASHBOARD_ROUTE"); const boundary = metaExecutionBoundary(connection, data.metaExecution); const employee = data.employee; const safeCaps = data.capabilities.filter(item => item.executable); app.innerHTML = `${head(t("home.commandCenter"), t("module.ads.title"), t("module.ads.copy"))}<section class="module-grid"><article class="module-hero"><div class="list-row-top"><img class="avatar-large" src="${esc(avatar("ads-specialist"))}" alt="${esc(employeeName("ads-specialist"))}">${pill(employee.state, employee.tone)}</div><h2>${esc(employeeName("ads-specialist"))}</h2><p>${esc(employeeRole("ads-specialist"))}</p><div class="future-list">${safeCaps.map(item => `<span>${esc(pretty(item.name))} · ${esc(item.permissionLevel)}</span>`).join("")}</div></article><article class="module-hero" data-meta-execution-boundary><p class="eyebrow">${esc(t("ads.metaBoundary.title"))}</p><div class="definition-grid"><div class="definition" data-meta-boundary="read" data-state="${esc(boundary.read)}"><small>READ</small><strong>${esc(t(`ads.metaBoundary.read.${boundary.read}`))}</strong></div><div class="definition" data-meta-boundary="write" data-state="${esc(boundary.write)}"><small>WRITE</small><strong>${esc(t(`ads.metaBoundary.write.${boundary.write}`))}</strong></div><div class="definition" data-meta-boundary="launch" data-state="${esc(boundary.launch)}"><small>LAUNCH</small><strong>${esc(t(`ads.metaBoundary.launch.${boundary.launch}`))}</strong></div></div><p class="notice warn">${esc(t("ads.metaBoundary.notice"))}</p><a class="button ghost" href="/owner/meta-ads-write">${esc(t("ads.metaBoundary.prepare"))}</a></article></section><section class="two-column"><div><div class="section-head"><h2>${esc(t("campaign.tasks"))}</h2></div><div class="detail-list">${data.tasks.map(task => `<div class="list-row"><div><h3>${esc(taskDisplayName(task, t))}</h3><div class="meta">${esc(task.campaignName)}</div></div>${pill(task.status, task.status === "AWAITING_APPROVAL" ? "waiting" : "neutral")}</div>`).join("") || empty("home.noTasks")}</div><div class="section-head"><h2>${esc(t("employee.outputs"))}</h2></div><div class="detail-list">${data.outputs.map(output => `<div class="list-row"><div><h3>${esc(outputDisplayName(output.outputType, t))}</h3><div class="meta">${esc(output.summary || output.campaignName)}</div></div><span class="meta">${fmtDate(output.createdAt)}</span></div>`).join("") || empty("common.noData")}</div></div><div><div class="section-head"><h2>${esc(t("employee.history"))}</h2></div><div class="detail-list">${data.runs.map(run => `<div class="list-row"><div class="list-row-top"><div><h3>${esc(run.modelKey || t("employee.history"))}</h3><div class="meta">${esc(run.providerKey || "—")} · Package ${esc(run.packageVersion || "—")} · Brain V${esc(run.brainVersion || "—")}</div></div>${pill(run.status, run.status === "SUCCEEDED" ? "live" : "offline")}</div>${runUsage(run)}</div>`).join("") || empty("common.noData")}</div></div></section>`; }
function usageAgentName(id) { return id==="orchestrator"?"Orchestrator":employeeKeys[id]?employeeName(id):id; }
function usageAccountingNotice(data) { return data&&(data.unreconciledRecords||data.reconciliationIssues?.length) ? `<p class="notice warn">${esc(t("usageAccounting.incomplete", {records:data.unreconciledRecords,issues:data.reconciliationIssues.length}))}</p>` : ""; }
function employeeUsageCard(data) { return `<section class="card"><h2>${esc(t("usageAccounting.employeeTotal"))}</h2><strong>US$${Number(data.agentUsage?.costUsd||0).toFixed(5)}</strong><p class="meta">${compact(data.agentUsage?.totalTokens||0)} ${esc(t("usage.totalTokens"))} · ${esc(t("usageAccounting.included"))}</p></section>`; }
async function usage() {
 const data=await api("/api/usage");
 app.innerHTML=head(t("home.commandCenter"),t("module.usage.title"),t("module.usage.copy"))+`<p class="notice">${esc(costSourceNotice(language))}</p>`+usageCard(data.usage)+budgetWarning(data.usage.costUsd)+usageAccountingNotice(data)+
 `<section class="card settings-section"><h2>${esc(t("usageAccounting.breakdown"))}</h2>
 ${["business","developmentValidation","preview","demo","unclassified","total","failed"].map(key=>{const cost=key==="developmentValidation"?data.developmentValidationCostUsd:key==="total"?data.usage.costUsd:key==="failed"?data.failedCostUsd:data.categories[key];return `<div class="list-row"><strong>${esc(t(`usageAccounting.${key}`))}</strong><span>US$${Number(cost).toFixed(5)}</span></div>`;}).join("")}
 <p class="meta">${esc(t("usageAccounting.included"))}</p></section>
 <section class="card settings-section"><h2>${esc(t("settings9.perAgent"))}</h2>${data.perAgentUsage.map(row=>`<div class="list-row"><strong>${esc(usageAgentName(row.agentId))}</strong><span>US$${Number(row.costUsd).toFixed(5)} · ${compact(row.totalTokens)} ${esc(t("usage.totalTokens"))}</span></div>`).join("")}<p class="meta">${data.perAgentUsage.some(row=>row.agentId==="orchestrator")?"":esc(t("settings9.orchestrator"))}</p></section>
 ${costProtectionMarkup(data,language)}
 <details class="card"><summary>${esc(t("usageAccounting.audit"))}</summary><p>${esc(t("usageAccounting.auditDescription"))}</p><button class="button ghost" id="export-safe-usage" type="button">${language==="en"?"Export sanitized usage":"导出脱敏用量"}</button>
 ${data.records.map(row=>`<div class="list-row"><span>${esc(usageAgentName(row.agentKey))} · ${esc(row.timestamp||"—")}<br>${esc(row.model)} · reasoning ${esc(row.reasoningEffort??"—")} · ${esc(row.usageCategory?t(`usageAccounting.${row.usageCategory}`):t("usageAccounting.unclassified"))} · ${esc(row.outcome)}<br>${esc(row.purpose)}<br>${esc(requestDiagnosticText(row,language))}</span><span>Input ${row.inputTokens??"—"} / Cached ${row.cachedInputTokens??"—"} / Write ${row.cacheWriteTokens??"—"} / Output ${row.outputTokens??"—"}<br>${row.totalTokens??"—"} tokens · ${row.estimatedCostUsd==null?"—":`US$${Number(row.estimatedCostUsd).toFixed(8)}`}</span></div>`).join("")}
 ${data.reconciliationIssues.map(row=>`<p class="notice warn">${esc(t("usageAccounting.unknownEvidence"))}</p>`).join("")}</details>`;
 document.querySelector("#export-safe-usage").onclick=()=>{const blob=new Blob([JSON.stringify(safeUsageExport(data.records),null,2)],{type:"application/json"}),url=URL.createObjectURL(blob),a=document.createElement("a");a.href=url;a.download="AI-BS-sanitized-usage.json";a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);};
}
async function settings() {
  await reloadConfiguration();
  const [system, cleanup, pendingRows] = await Promise.all([
    api("/api/system"),
    optionalProductionApi("/api/cleanup/preview", { rows: [], previewDigest: "PRODUCTION_CLEANUP_DISABLED" }),
    api("/api/approvals"),
  ]);
  const pendingCount=pendingRows.filter(row=>row.status==="PENDING").length;
  ["#nav-approval-count","#bottom-approval-count"].forEach(selector=>{const badge=document.querySelector(selector);badge.textContent=pendingCount;badge.hidden=!pendingCount;});
  app.innerHTML = head(t("nav.system"), t("module.settings.title"), t("settings9.subtitle")) + settingsMarkup(config,system,cleanup,{t,employeeName,pill,profileAvatarMarkup});
  try{const health=await api('/api/system-health');app.insertAdjacentHTML('beforeend',healthMarkup(health,{language,esc,employeeName}));}catch{app.insertAdjacentHTML('beforeend',`<p class="notice warn" role="status">${language==='en'?'System diagnostics unavailable — UNKNOWN.':'系统诊断暂不可用：未知。'}</p>`);}
  app.querySelector('.settings-jump').insertAdjacentHTML('beforeend',`<a href="#settings-connections" data-settings-jump="connections">${esc(metaText('connections',language))}</a>`);
  app.insertAdjacentHTML('beforeend','<div id="meta-connections"></div>');
  bindSettings(config,cleanup,{t,notify,normalizeImage:normalizeSettingsImage,save:async(content,revision)=>{
    config=await api("/api/settings",{method:"PUT",body:JSON.stringify({content,revision,...(config.extensionDigest?{extensionDigest:config.extensionDigest}: {})})});
    const loadedLanguage=language;language=config.language.interface;if(loadedLanguage!==language)dictionary=await api(`/locales/${language}.json`);
    applyConfiguration();applyTranslations();setupDrawer();await settings();notify(t("settings9.saved"));
  },cleanup:async(action,payload)=>{await api(`/api/cleanup/${action}`,{method:"POST",body:JSON.stringify(payload)});await settings();notify(t("settings9.cleanupSaved"));}});
  await mountMetaConnections({app,api,language,notify,providerConfigured:system.providerConfigured,whatsapp:system.whatsapp});
  await mountStudentPersonalization(app,{api,language,notify,onSaved:async()=>{await reloadConfiguration();await settings();}});
  await mountOwnerPassword({app,language,notify});
}
function normalizeSettingsImage(file,crop=true) {
  if(crop) return normalizeProfilePhoto(file);
  return new Promise((resolve,reject)=>{
    if(!file||!["image/jpeg","image/png","image/webp"].includes(file.type)||file.size>10*1024*1024){reject(new Error(t("profile.invalid")));return;}
    const url=URL.createObjectURL(file),image=new Image();
    image.onload=()=>{const scale=Math.min(1,512/Math.max(image.naturalWidth,image.naturalHeight));const canvas=document.createElement("canvas");
      canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
      canvas.getContext("2d").drawImage(image,0,0,canvas.width,canvas.height);URL.revokeObjectURL(url);
      const data=canvas.toDataURL("image/png");data.length<=600000?resolve(data):reject(new Error(t("profile.invalid")));};
    image.onerror=()=>{URL.revokeObjectURL(url);reject(new Error(t("profile.invalid")));};image.src=url;
  });
}
function applyConfiguration() {
  const identity=config.businessIdentity,root=document.documentElement;
  root.style.setProperty("--brand-primary",identity.primaryColor);root.style.setProperty("--brand-secondary",identity.secondaryColor);
  root.style.setProperty("--brand-accent",identity.accentColor);root.style.setProperty("--brand-text",identity.brandText);
  root.style.setProperty("--brand-primary-soft",identity.primarySoft);root.style.setProperty("--brand-secondary-soft",identity.secondarySoft);
  root.style.setProperty("--brand-on-primary",identity.onPrimary);root.style.setProperty("--brand-on-secondary",identity.onSecondary);
  root.style.setProperty("--brand-surface",identity.brandSurface);root.style.setProperty("--brand-font",identity.fontFamily);
  applyBrandPresentation(root,identity);
  root.style.setProperty("--brand-logo",identity.logo?`url(${identity.logo})`:"none");document.title=config.productName;
  document.querySelector('meta[name="theme-color"]').setAttribute("content",identity.brandSurface);
  ["#brand-mark","#mobile-brand-mark","#drawer-brand-mark"].forEach(selector=>mountCompanyLogo(document.querySelector(selector),{
    logo:config.branding.logo,companyName:config.branding.companyName,initial:config.shortName,compact:selector==="#mobile-brand-mark"}));
  document.querySelector("#drawer-brand-name").textContent=config.branding.companyName;
  document.querySelector("#drawer-brand-system-name").textContent=config.branding.systemName;
  document.querySelector("#brand-name").textContent=config.branding.companyName;document.querySelector("#brand-system-name").textContent=config.branding.systemName;
  document.querySelector("#mobile-brand-name").textContent=config.branding.companyName;document.querySelector("#profile-name").textContent=config.profile.displayName;renderHeaderProfile();
}
async function reloadConfiguration(){config=await api("/api/config");applyConfiguration();}
function budgetWarning(cost) {
  const percentage=Number(cost||0)/config.usage.monthlyBudgetTarget*100;
  return percentage>=80?`<p class="notice warn" role="status">${esc(t(percentage>=100?"settings9.budgetExceeded":"settings9.budgetWarning"))}</p>`:"";
}
async function render() {
  const current=beginRoute();currentPage=current;
  const { route, id } = routeParts();
  const cacheable=new Set(['home','team','brain','marketing','ads-center','usage']);
  if(displayedPage?.ready&&cacheable.has(displayedPage.route))pageCache.put(displayedPage.key,app.innerHTML);
  const pageKey=language+':'+route+':'+(id??'');const cached=pageCache.get(pageKey);
  app.removeAttribute('aria-busy');
  if(cached){app.innerHTML=cached;app.setAttribute('aria-busy','true');app.querySelectorAll('button,input,select,textarea').forEach(node=>{node.disabled=true;});app.insertAdjacentHTML('afterbegin','<p class="notice" role="status">'+(language==='en'?'Showing the last loaded view. Refreshing current data…':'先显示上次载入的内容，正在同步最新资料…')+'</p>');}
  else loading();
  displayedPage={route,key:pageKey,ready:false};
  // Asset authentication and badge reads do not block unrelated page content.
  void ensureAssetSession().catch(()=>{});
  document.body.classList.toggle("home-command-mode", route === "home");
  activateNav(route==="chat"&&id?"chat-"+id:route);
  // Keep badges fresh on every route, using the same visible Approval query as the Inbox.
  void api("/api/approvals").then(visibleApprovals=>{if(!current())return;const count=visibleApprovals.filter(row=>row.status==="PENDING").length;["#nav-approval-count","#bottom-approval-count"].forEach(selector=>{const badge=document.querySelector(selector);badge.textContent=count;badge.hidden=!count;});}).catch(()=>{if(!current())return;["#nav-approval-count","#bottom-approval-count"].forEach(selector=>{document.querySelector(selector).hidden=true;});});
  if(route==="missing-input"||route==="missing-input-validation"){
    try{const endpoint=route==="missing-input-validation"?"/api/missing-input-validation":`/api/tasks/${id}/missing-input`;
      const view=await api(endpoint);app.innerHTML=missingInputMarkup(view,language);
      bindMissingInput({root:document,view,language,api,endpoint,refresh:render});
    }catch{app.innerHTML=empty("common.noData");}return;
  }
  try {
    if(["content-library","asset","ads-center","campaign","approvals"].includes(route)){await ensureAssetSession();if(!current())return;}
    if(route==='task'&&id){activateNav('tasks');await mountTaskDetail({app,api,language,t,taskDisplayName,employeeName,fmtDate,pill},id);app.focus({preventScroll:true});scrollTo({top:0});return;}
    if(route==='content-library'||route==='asset'){activateNav('content-library');await mountAssets({app,api,language,notify},route==='asset'?id:null);return;}
    if (route === "home") await home(); else if (route === "team") await team(); else if (route === "chat" || route === "ask") await chat(id,current); else if (route === "campaigns") await campaigns(); else if (route === "campaign-new") await campaignNew(); else if (route === "campaign" && id) await campaign(id); else if (route === "tasks") await tasks(); else if (route === "approvals") await approvals(id); else if (route === "brain") await brain(); else if (route === "employee" && id) await employee(id); else if (route === "marketing") {await marketing();await mountMetaPerformance({app,api,language},'marketing-manager');} else if (route === "ads-center") {await adsCenter();await mountMetaPerformance({app,api,language},'ads-specialist');} else if (route === "sales-center") await mountSalesCenter({app,api,language,t,notify},id); else if (route === "crm") await mountCrm({app,api,t,esc,fmtDate,pill}); else if (route === "analytics") await mountAnalytics({app,api,t,fmtDate}); else if (route === "extensions") await mountExtensionArea({app,api,language}); else if(route==="preferences") await mountWorkingPreferences({app,api,t,esc,fmtDate,notify}); else if (route === "usage") await usage(); else if (moduleSpecs[route]) moduleShell(route); else if (route === "updates") {await mountStudentUpdates({app,api,language,current});} else if (route === "settings") {await settings();if(current())app.insertAdjacentHTML('beforeend',`<a class="button ghost" href="#/updates">${language==='en'?'System updates':'系统更新'}</a>`);} else { location.hash = "#/home"; return; }
    if(route==='ads-center'){
      mountAdsAssetEntry(app,language);
      app.insertAdjacentHTML('beforeend',`<section class="card"><h2>${language==='en'?'Controlled Meta Ads Write':'Meta 广告受控写入'}</h2><p class="notice warn">${language==='en'?'Default OFF. Every external object requires an exact Owner approval and remains PAUSED.':'出厂默认关闭。每个外部对象都须由 Business Owner 逐项批准，并保持 PAUSED。'}</p><div class="approval-actions"><a class="button ghost" href="/owner/meta-ads-settings">${language==='en'?'Ad settings and bilingual drafts':'广告设定与双语草稿'}</a><a class="button ghost" href="/owner/meta-ads-write">${language==='en'?'Safety switch and approval queue':'安全开关与逐项批准队列'}</a></div></section>`);
    }
    if(route==='campaign'){
      await mountCampaignAssetDetail({app,api,language},id);
    }
    if(!current())return;
    if(displayedPage)displayedPage.ready=true;applyTranslations(); app.focus({ preventScroll: true }); scrollTo({ top: 0 });
  } catch (error) { if(!current())return;app.innerHTML = `${head(t("home.commandCenter"), t("error.title"), errorText(error))}<button class="button primary" id="retry">${esc(t("error.retry"))}</button>`; document.querySelector("#retry")?.addEventListener("click", render); }
  finally{if(current())app.removeAttribute("aria-busy");}
}
async function changeLanguage(next) { if (!new Set(["zh", "en"]).has(next)) return; const latest=await api("/api/config"); const content=configurationContent(latest); content.language.interface=next; config=await api("/api/settings",{method:"PUT",body:JSON.stringify({content,revision:latest.revision,...(latest.extensionDigest?{extensionDigest:latest.extensionDigest}: {})})}); language=next; localStorage.setItem("nexrep-dashboard-language",next); dictionary=await api(`/locales/${next}.json`); applyConfiguration(); applyTranslations(); setupDrawer(); await render(); }
function setupDrawer() { const links = [["#/chat", "nav.orchestrator"],...[ ["marketing-manager","nav.employeeMarketing"],["brand-ambassador","nav.employeeBrand"],["ads-specialist","nav.employeeAds"],["sales-consultant","nav.employeeSales"] ].map(([id,key])=>["#/chat/"+id,key]), ["#/brain", "nav.brain"], ["#/marketing", "nav.marketing"], ["#/content-library", "nav.content"], ["#/ads-center", "nav.ads"], ["#/sales-center", "nav.sales"], ["#/crm", "nav.crm"], ["#/analytics", "nav.analytics"], ["#/usage", "nav.usage"], ["#/preferences", "nav.preferences"], ["#/extensions", "nav.extensions"], ["#/settings", "nav.settings"]]; document.querySelector("#drawer-links").innerHTML = links.map(([href, key]) => `<a href="${href}"><span>${esc(t(key))}</span><small>→</small></a>`).join(""); }
async function init() {
  [config, dictionary] = await Promise.all([api("/api/config"), api(`/locales/${language}.json`)]);
  const loadedLanguage=language;language=config.language.interface;if(loadedLanguage!==language)dictionary=await api(`/locales/${language}.json`); applyConfiguration();
  // Legacy browser-only profile photo is migrated to the single deployment configuration once.
  const legacyPhoto=localStorage.getItem(profilePhotoKey); if(legacyPhoto&&!config.profile.photo){try{const content=configurationContent(config);content.profile.photo=legacyPhoto;config=await api("/api/settings",{method:"PUT",body:JSON.stringify({content,revision:config.revision,...(config.extensionDigest?{extensionDigest:config.extensionDigest}: {})})});applyConfiguration();}catch{/* Invalid legacy image is not imported. */}} localStorage.removeItem(profilePhotoKey);
  applyTranslations(); setupDrawer();
  document.querySelectorAll("[data-lang]").forEach(button => button.addEventListener("click", () => changeLanguage(button.dataset.lang)));
  const drawer = document.querySelector("#mobile-drawer"); document.querySelector("#more-button").addEventListener("click", () => { drawer.hidden = false; document.querySelector("#more-button").setAttribute("aria-expanded", "true"); }); document.querySelector("#drawer-close").addEventListener("click", () => { drawer.hidden = true; document.querySelector("#more-button").setAttribute("aria-expanded", "false"); }); document.querySelector("#drawer-links").addEventListener("click", () => { drawer.hidden = true; document.querySelector("#more-button").setAttribute("aria-expanded", "false"); });
  window.addEventListener("hashchange", render); await render();
  // Update only the greeting when an open page crosses a period boundary.
  setInterval(() => {
    const greeting = document.querySelector('.final-command-row .greeting h1');
    if (greeting) greeting.textContent = t(greetingTime(new Date(), config.profile.timezone).key, {name:config.profile.displayName});
  }, 60_000);
}
init().catch(error => { app.innerHTML = head(t("home.commandCenter"), t("error.title"), errorText(error)); });
