# Shared Schemas and Types

跨模块共享的 Versioned Data Contract 统一放置在此目录。当前正式版本为 `1.0.0`，使用 Zod 提供运行时校验，并通过 `z.infer` / `z.output` 导出 TypeScript types。

## Rules

- 所有顶层 Contract 必须携带 `schemaVersion: "1.0.0"`。
- ID 使用 UUID；时间使用带时区的 ISO 8601 字符串。
- Payload 仅允许 JSON-safe values。
- Package path 与 Asset object key 必须是可移植相对路径。
- Contract 默认拒绝未声明字段。
- 新的不兼容变更必须进入新的版本目录，不能静默修改 V1。

`registry.ts` 是全部 13 个核心 Contract 的可执行 Registry，`validate.ts` 提供统一校验入口，`index.ts` 提供公共导出。

Agent 私有 input/output schema 仍保留在各 Agent Package；跨 Agent 或跨模块的稳定合同在这里共享。
