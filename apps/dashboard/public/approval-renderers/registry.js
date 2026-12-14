import { MarketingRenderer } from "./marketing.js";
import {assetReviewMarkup} from '../assets.js';
import { BrandCreativeRenderer } from "./brand.js";
import { AdsSetupRenderer } from "./ads.js";
import { escapeHtml, label } from "./shared.js";
import {advertisingCreativeMarkup} from '../ads-assets.js';
export const ApprovalOutputRendererRegistry = new Map([
  ['creative-asset',assetReviewMarkup],
  ["campaign-brief", MarketingRenderer], ["creative-package", BrandCreativeRenderer], ["ads-setup-package", AdsSetupRenderer],
]);
export function registerApprovalRenderer(outputType, renderer) {
  if (typeof renderer !== "function") throw new TypeError("Renderer must be a function.");
  ApprovalOutputRendererRegistry.set(outputType, renderer);
}
export function renderApprovalOutput(output, language) {
  const renderer = ApprovalOutputRendererRegistry.get(output.outputType);
  const content = renderer ? renderer(output.payload, language) : "";
  const assets=output.outputType==='ads-setup-package'?(output.advertisingAssets??[]).map(a=>advertisingCreativeMarkup(a,language)).join(''):'';
  return `<div class="human-review" data-review-mode="human">${assets}${content || `<p class="notice">${escapeHtml(label(["此产出暂未提供专用审核视图，请联系管理员。", "A review view is not yet available for this output. Contact your administrator."], language))}</p>`}</div>`;
}
