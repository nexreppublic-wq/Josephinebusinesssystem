# Orchestrator

负责 AI Team 协调、Workflow Stage 解析、Agent 选择、Approval Gate 检查与可追踪 Routing Decision。

`AiTeamOrchestratorService` 先以 deterministic rules 路由。清晰请求不会调用额外模型；Agent 执行仍经既有 Model Provider Adapter → Agent Runtime → Context Builder → 已批准 Agent Package。跨 Agent 推进只能通过 Task → Human Approval → Handoff。

Orchestrator 不是第五位员工，不进入 Agent Registry，不拥有 Agent Package，不修改 Company Brain，也不得绕过 Human Approval。Team Chat 与 Employee Workspace Chat 是不同的 Conversation Type。Sales Consultant v0.3.1 RC 已安装；在 Company Brain、Provider 与生产渠道未配置时，Orchestrator 必须返回 `SALES_WAITING_FOR_REQUIREMENTS`，不得伪造执行。
