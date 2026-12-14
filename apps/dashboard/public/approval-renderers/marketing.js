import { sections } from "./shared.js";
const fields = [
  ["campaign_name", ["活动名称", "Campaign name"]], ["campaign_type", ["活动类型", "Campaign type"]],
  ["marketing_goal", ["营销目标", "Campaign objective"]], ["target_audience", ["目标受众", "Target audience"]],
  ["customer_journey_stage", ["客户旅程阶段", "Customer journey stage"]],
  ["offer", ["产品与推广方案", "Offer / promotion"]], ["core_message", ["核心信息", "Key message"]],
  ["content_angle", ["内容方向", "Content direction"]], ["channels", ["推广渠道", "Channels"]],
  ["formats", ["内容形式", "Formats"]], ["schedule", ["活动安排", "Schedule"]],
  ["kpi", ["衡量指标", "KPI"]], ["cta_text", ["行动呼吁", "CTA"]], ["cta_destination", ["行动目的地", "CTA destination"]],
  ["brand_guidelines", ["品牌指引", "Brand guidelines"]], ["asset_authorization", ["素材授权", "Asset authorization"]],
  ["claims_confirmation", ["宣传声明确认", "Claims confirmation"]], ["confirmed_claims", ["已确认声明", "Confirmed claims"]],
  ["prohibited_claims", ["禁止声明", "Prohibited claims"]], ["dependencies", ["待完成事项", "Dependencies"]],
  ["approval_owner", ["审批负责人", "Approval owner"]], ["language", ["内容语言", "Content language"]],
  ["external_execution", ["外部执行授权", "External execution"], "status"],
];
export const MarketingRenderer = (payload, language) => sections(payload, fields, language);
