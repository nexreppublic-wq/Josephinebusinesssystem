# Workspace Shared Meta Foundation — Phase 11M

Marketing / Ads 共用 `MetaPerformanceService` + `MetaRepository`，连接属于 Workspace，不属于 Employee。

当前状态：OFFLINE-TESTED FOUNDATION；真实 READ 未认证、未连接；WRITE / CREATE / LAUNCH 未启用。当前 Dashboard 不绑定真实 Graph transport，不读取旧 .env / Token，不导入历史或测试数据。

Contract: `schemas/meta/v1/meta.schema.ts`。Migration: `0010_phase_11m_shared_meta`。
来源与选择性复用记录：`reuse-manifest.json`。
完整边界、缺口及后续认证计划：`docs/PHASE-11M-SHARED-META-FOUNDATION.md`。

Manual Refresh 先验证权限 / Workspace / Date Range，然后阻断于 Human READ Certification；Scheduled / Agent-requested Sync 只有未来触发类型，无 Scheduler。真实连接必须先获得新的 Human 授权，并由 Student 使用自己的凭证。
