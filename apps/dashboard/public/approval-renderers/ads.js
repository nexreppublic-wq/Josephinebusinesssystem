import { sections } from "./shared.js";
import { businessCurrencyDisplayName, formatBusinessMoney } from "../business-currency.js";
const fields = [
  ["adsSetup.campaignObjective", ["广告目标", "Objective"]], ["adsSetup.proposedStructure", ["广告活动结构", "Campaign setup"]],
  ["adsSetup.destinationRecommendation", ["目的地建议", "Destination recommendation"]],
  ["adsSetup.trackingAndMeasurementPlan", ["追踪与衡量计划", "Tracking / measurement plan"]], ["adsSetup.namingConvention", ["命名方案", "Naming plan"]],
  ["audienceAndTargeting.approvedAudienceTranslation", ["受众与定向", "Audience / targeting"]],
  ["audienceAndTargeting.segments", ["受众分组", "Audience segments"]], ["audienceAndTargeting.exclusions", ["排除受众", "Exclusions"]],
  ["budget.currency", ["预算币种", "Budget currency"]],
  ["budget.recommendedDailyRange", ["建议每日预算", "Recommended daily budget"]],
  ["budget.recommendedDailyMinimum", ["建议每日预算下限", "Recommended daily minimum"]],
  ["budget.recommendedDailyMaximum", ["建议每日预算上限", "Recommended daily maximum"]], ["budget.durationDays", ["建议投放天数", "Duration (days)"]],
  ["budget.allocationRationale", ["预算分配理由", "Budget rationale"]], ["budget.spendAuthorized", ["支出是否已获授权", "Spend authorized"], "status"],
  ["placements.recommendations", ["版位建议", "Placement recommendations"]],
  ["placements.finalSelectionRequiresHumanApproval", ["版位是否需要人工审批", "Placement approval required"], "status"],
  ["biddingAndOptimization.deliveryObjective", ["投放优化目标", "Delivery objective"]],
  ["biddingAndOptimization.biddingRecommendation", ["出价建议", "Bidding recommendation"]],
  ["biddingAndOptimization.optimizationLogic", ["优化逻辑", "Optimization logic"]],
  ["biddingAndOptimization.automaticChangesAuthorized", ["自动调整是否已获授权", "Automatic changes authorized"], "status"],
  ["monitoringAndKpi.primaryKpi", ["主要衡量指标", "Primary KPI"]], ["monitoringAndKpi.diagnosticMetrics", ["诊断指标", "Diagnostic metrics"]],
  ["monitoringAndKpi.reportingCadence", ["报告频率", "Reporting cadence"]], ["monitoringAndKpi.measurementLimitations", ["风险与衡量限制", "Risks / measurement limitations"]],
  ["optimizationRecommendations", ["优化建议", "Optimization recommendations"]],
  ["launchPreparation.readiness", ["启动准备状态", "Launch readiness"], "status"], ["launchPreparation.checklist", ["启动检查清单", "Launch checklist"]],
  ["launchPreparation.metaWrite", ["Meta 写入", "Meta write execution"], "status"],
  ["launchPreparation.realAdsCreated", ["是否已创建真实广告", "Real ads created"], "status"],
  ["launchPreparation.realBudgetSpent", ["是否已花费真实预算", "Real budget spent"], "status"],
  ["capabilityBoundary.metaRead", ["Meta 连接状态", "Meta connection status"], "status"],
  ["capabilityBoundary.metaWrite", ["Meta 写入功能", "Meta write capability"], "status"],
  ["capabilityBoundary.metaLaunch", ["Meta 启动功能", "Meta launch capability"], "status"],
  ["approvalGate.status", ["广告启动审批", "Ads launch approval"], "status"],
];
export const AdsSetupRenderer = (payload, language) => {
  if (!payload.budget?.currency) return sections(payload, fields, language);
  const { currency, recommendedDailyMinimum: minimum, recommendedDailyMaximum: maximum } = payload.budget;
  const budget = { ...payload.budget, currency: businessCurrencyDisplayName(currency) };
  if (minimum != null) budget.recommendedDailyMinimum = formatBusinessMoney(minimum, currency);
  if (maximum != null) budget.recommendedDailyMaximum = formatBusinessMoney(maximum, currency);
  if (minimum != null && maximum != null) {
    budget.recommendedDailyRange = `${formatBusinessMoney(minimum, currency)} – ${formatBusinessMoney(maximum, currency)}`;
  }
  // A view model only; never mutate the original Agent Output, including old outputs.
  return sections({ ...payload, budget }, fields, language);
};
