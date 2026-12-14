# Migrations

- `0001_phase_02_core_data_foundation.up.sql`：创建 Core Data Foundation。
- `0001_phase_02_core_data_foundation.down.sql`：对应 rollback。
- `0002_phase_03_workflow_integrity.up.sql`：增加 Task、Output、Approval 与 Handoff 幂等唯一约束。
- `0002_phase_03_workflow_integrity.down.sql`：移除 Phase 03 幂等索引。
- `0005_phase_08_orchestrator.up.sql`：区分 Team / Employee 对话并新增 immutable Routing Decision 与幂等约束。
- `0005_phase_08_orchestrator.down.sql`：移除 Phase 08 Orchestrator 数据层。
- `0023_brand_editing_core_v1.up.sql` / `.down.sql`：新增或移除 Brand Media Core、EditingPlan、渲染作业与字幕审核数据层。
- `0024_whatsapp_production_channel_core_v1.up.sql`：新增 WhatsApp Webhook claim、渠道映射、持久 Owner、Transactional Outbox 与 delivery status 基础。
- `0024_whatsapp_production_channel_core_v1.down.sql`：移除 WhatsApp Production Channel Core Phase 1 数据层。
- `0025_sales_resolved_mandatory_signal_v1.up.sql`：新增可审计的 mandatory-signal instance、Human Takeover、Human resolution 与 Return-to-AI 持久边界。
- `0025_sales_resolved_mandatory_signal_v1.down.sql`：移除 resolved mandatory-signal lifecycle 数据层，不修改冻结的 Sales package 历史。
- `0026_sales_workflow_configuration_v1.up.sql`：新增独立、版本化的 Sales Workflow draft / preview / Human Approval / activation / reset audit 数据层。
- `0026_sales_workflow_configuration_v1.down.sql`：移除 Sales Workflow Configuration Layer，不修改 Company Brain 或冻结的 Sales package。
- `0027_sales_workflow_execution_adapter_v1.up.sql`：新增独立 Workflow Execution Adapter 的可恢复执行状态、immutable transition evidence，以及只保存 ACTIVE Company Brain availability digest/审批/有效期绑定的 current-authority evidence；不复制 Company Brain 事实，也不修改冻结的 Sales package。
- `0027_sales_workflow_execution_adapter_v1.down.sql`：移除独立 Workflow Execution Adapter 数据层，不修改 Workflow Configuration、Company Brain 或冻结的 Sales package。

Migration 由 `database/migrate.ts` 按文件名顺序执行，并在 `schema_migrations` 保存 SHA-256 checksum；已执行文件被修改时会拒绝继续。
