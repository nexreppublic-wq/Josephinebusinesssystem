# Tool Adapter Layer

所有外部服务必须经 Adapter Layer 接入，使核心模块不依赖具体供应商。Credentials 只能通过环境变量或未来批准的 Secret 管理机制注入。

Phase 01 不连接任何外部 API。

