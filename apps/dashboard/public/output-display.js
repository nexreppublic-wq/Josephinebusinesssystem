export const OutputTypeDisplayNameRegistry = {
  'creative-asset':'output.creativeAsset',
  "campaign-brief": "output.campaignBrief", "creative-package": "output.creativePackage", "ads-setup-package": "output.adsSetupPackage",
  "marketing-strategy-action-plan": "output.strategyPlan", "kpi-plan": "output.kpiPlan", "content-direction": "output.contentDirection",
  "ai-employee-task-brief": "output.employeeBrief", "marketing-content-pack": "output.contentPack", "weekly-marketing-manager-report": "output.weeklyReport",
};
export const outputDisplayName = (type, t) => t(OutputTypeDisplayNameRegistry[type] || "output.other");
export function taskDisplayName(item, t) {
  const type = item.outputType || Object.keys(OutputTypeDisplayNameRegistry).find(type => ({ "campaign-brief": "Create Campaign Brief", "creative-package": "Create Creative Package", "ads-setup-package": "Create Ads Setup Package" })[type] === item.title);
  return type ? outputDisplayName(type, t) : item.title;
}
