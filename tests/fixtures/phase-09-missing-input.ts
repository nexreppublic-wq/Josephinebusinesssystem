// Sanitized actual checklist from the 2026-09-17 one-call Ads certification.
// Business facts are deliberately not supplied here. No credentials or company-specific answers.
export const capturedMissingInputEvidence={readiness:"BLOCKED_MISSING_INPUT",currency:"MYR",minimum:50,maximum:150,
  checklist:[
    {item:"确认 CTA 落地页 / 报名页",status:"BLOCKED",note:"需要营销或页面负责人确认最终 destination；这是上线前必须锁定的关键配置，当前 brief 仍显示待审批页面。",fieldKey:"cta_destination",reasonCode:"MISSING_REQUIRED_INPUT",evidenceReference:null},
    {item:"确认具体日期与时间",status:"BLOCKED",note:"Campaign Brief 明确日期与时间未确认；排期属于必须由营销/活动负责人提供的输入。",fieldKey:"campaign_schedule",reasonCode:"MISSING_REQUIRED_INPUT",evidenceReference:null},
    {item:"确认可用素材授权与发布范围",status:"BLOCKED",note:"Brand creative package 显示 media/production/release 仍未完成外部发布授权；品牌/素材负责人必须确认。",fieldKey:"creative_paid_ads_authorization",reasonCode:"MISSING_REQUIRED_INPUT",evidenceReference:null},
    {item:"确认追踪事件与落地页事件配置",status:"BLOCKED",note:"需要账户或授权配置负责人确认转化追踪可用性；未确认前不能假定测量与优化成立。",fieldKey:"tracking_configuration",reasonCode:"MISSING_REQUIRED_INPUT",evidenceReference:null},
    {item:"Human Ads Launch Approval",status:"READY",note:"Human launch approval remains a separate gate and is not a missing business input.",fieldKey:null,reasonCode:null,evidenceReference:null},
  ]};
