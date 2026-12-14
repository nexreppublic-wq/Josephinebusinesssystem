function safe(value = "") { const node = document.createElement("span"); node.textContent = String(value); return node.innerHTML; }
function number(value) { return value == null ? "—" : new Intl.NumberFormat().format(Number(value)); }
function money(value, currency) { return value == null ? "—" : `${safe(currency || "")} ${Number(value).toFixed(2)}`.trim(); }
function state(value, t) { return `<span class="status-pill ${value === "CONNECTED" ? "live" : value === "NO_DATA" ? "neutral" : "waiting"}">${safe(t(`analytics.state.${value}`))}</span>`; }
function metricCard(label, metric, formatter = number) {
  const available = metric?.value != null;
  return `<article class="card analytics-metric"><small>${safe(label)}</small><strong>${available ? formatter(metric.value) : "—"}</strong><span>${safe(available ? metric.provenance : "UNAVAILABLE")}</span></article>`;
}

export async function mountAnalytics({ app, api, t, fmtDate }) {
  const data = await api("/api/analytics");
  const ads = data.ads;
  app.innerHTML = `<header class="page-head"><div><p class="eyebrow">${safe(t("nav.analytics"))}</p><h1>${safe(t("analytics.title"))}</h1><p>${safe(t("analytics.subtitle"))}</p></div><span class="meta">${safe(t("analytics.generated"))}: ${safe(fmtDate(data.generatedAt))}</span></header>
    <section class="analytics-sources">${Object.entries(data.sources).map(([key, value]) => `<article class="card"><small>${safe(t(`analytics.source.${key}`))}</small>${state(value, t)}</article>`).join("")}</section>
    <section class="card analytics-section"><div class="section-head"><div><h2>${safe(t("analytics.operations"))}</h2><p>${safe(t("analytics.operationsCopy"))}</p></div></div><div class="analytics-metrics">
      ${metricCard(t("analytics.campaigns"), { value: data.business.campaigns, provenance: "DATABASE" })}
      ${metricCard(t("analytics.tasks"), { value: data.business.tasks, provenance: "DATABASE" })}
      ${metricCard(t("analytics.approvals"), { value: data.business.approvals, provenance: "DATABASE" })}
      ${metricCard(t("analytics.assets"), { value: data.business.assets, provenance: "DATABASE" })}
      ${metricCard(t("analytics.outputs"), { value: data.business.outputs, provenance: "DATABASE" })}
    </div></section>
    <section class="card analytics-section"><div class="section-head"><div><h2>${safe(t("analytics.ads"))}</h2><p>${safe(ads.dateRange ? `${ads.dateRange.since} → ${ads.dateRange.until}` : t("analytics.noAdsData"))}</p></div>${state(ads.status, t)}</div><div class="analytics-metrics">
      ${metricCard(t("analytics.spend"), ads.spend, value => money(value, ads.currency))}
      ${metricCard(t("analytics.impressions"), ads.impressions)}${metricCard(t("analytics.reach"), ads.reach)}${metricCard(t("analytics.clicks"), ads.clicks)}
      ${metricCard(t("analytics.ctr"), ads.ctr, value => `${Number(value).toFixed(2)}%`)}${metricCard(t("analytics.cpc"), ads.cpc, value => money(value, ads.currency))}${metricCard(t("analytics.cpm"), ads.cpm, value => money(value, ads.currency))}
      ${metricCard(t("analytics.leads"), ads.leads)}${metricCard(t("analytics.cpl"), ads.cpl, value => money(value, ads.currency))}
    </div><p class="notice">${safe(t("analytics.noMetricInference"))}</p></section>
    <section class="two-column"><article class="card analytics-section"><h2>${safe(t("analytics.sales"))}</h2><div class="analytics-metrics">${metricCard(t("analytics.leads"), { value: data.sales.leads, provenance: "DATABASE" })}${metricCard(t("analytics.waitingHuman"), { value: data.sales.waitingHuman, provenance: "DATABASE" })}${metricCard(t("analytics.humanOwned"), { value: data.sales.humanOwned, provenance: "DATABASE" })}${metricCard(t("analytics.won"), { value: data.sales.won, provenance: "DATABASE" })}</div></article>
    <article class="card analytics-section"><h2>${safe(t("analytics.finance"))}</h2><div class="analytics-metrics">${metricCard(t("analytics.revenue"), data.revenue)}${metricCard("ROAS", data.roas)}${metricCard("ROI", data.roi)}</div><p class="notice warn">${safe(t("analytics.financeUnavailable"))}</p></article></section>
    <section class="card analytics-section"><h2>${safe(t("analytics.aiUsage"))}</h2><div class="analytics-metrics">${metricCard(t("analytics.totalTokens"), { value: data.usage.totalTokens, provenance: "USAGE_LEDGER" })}${metricCard(t("analytics.providerCalls"), { value: data.usage.callCount, provenance: "USAGE_LEDGER" })}${metricCard(t("analytics.aiCost"), { value: data.usage.costUsd, provenance: "USAGE_LEDGER" }, value => `US$${Number(value).toFixed(4)}`)}</div></section>`;
}
