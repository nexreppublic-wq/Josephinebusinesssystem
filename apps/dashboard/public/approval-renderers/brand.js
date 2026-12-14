import { sections } from "./shared.js";
const fields = [
  ["creativePlan.visualDirection.concept", ["创意概念", "Creative concept"]],
  ["creativePlan.hooks", ["开场吸引点", "Hooks"]], ["creativePlan.copyVariants", ["文案方案", "Copy variants"]],
  ["creativePlan.scripts", ["视频脚本", "Video scripts"]], ["creativePlan.storyboard", ["分镜", "Storyboard"]],
  ["creativePlan.socialContent", ["社交内容", "Social content"]], ["creativePlan.visualDirection", ["视觉方向", "Visual direction"]],
  ["rightsAndConsent.mediaReferences", ["所需素材与授权", "Required assets / rights"]],
  ["rightsAndConsent.gateStatus", ["授权与同意状态", "Rights / consent status"], "status"],
  ["rightsAndConsent.productionBlocked", ["制作是否受限", "Production blocked"], "status"],
  ["rightsAndConsent.notes", ["制作与授权说明", "Production / rights notes"]],
  ["productionRelease.currentStage", ["制作阶段", "Production stage"], "status"],
  ["productionRelease.actualMediaGeneration", ["实际媒体制作", "Actual media generation"], "status"],
  ["productionRelease.editing", ["剪辑", "Editing"], "status"],
  ["productionRelease.productionApproval", ["制作审批", "Production approval"], "status"],
  ["productionRelease.releaseApproval", ["发布审批", "Release approval"], "status"],
  ["productionRelease.finalQa", ["最终质量检查", "Final quality check"], "status"],
  ["downstream.adsHandoff", ["广告交接", "Ads handoff"], "status"],
  ["downstream.externalPublishing", ["外部发布", "External publishing"], "status"],
];
export const BrandCreativeRenderer = (payload, language) => sections(payload, fields, language);
