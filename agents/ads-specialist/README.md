# AI Ads Specialist

- Package version: `1.0.0`
- Registry installation status: `LIVE`
- Package implementation status: `READY`
- Architecture: `V1.0 APPROVED / FROZEN`

`LIVE` 只表示正式 Package 已安装并可由 Runtime 加载，不表示 Student Workspace 已就绪、Provider 已连接或 Meta 已连接。Student Clean First Run 缺少 Company Brain 或 Provider 时，Dashboard 必须显示 `NOT_CONFIGURED`。

当前已验证边界：

- Runtime Adapter 可加载本 Package，并执行基于已批准输入的分析、建议、准备、监测与优化建议流程。
- Meta READ foundation 与只读 Connector 边界存在；当前 Student deployment 状态仍为 `PENDING_RUNTIME_CONFIGURATION`，Real Meta OAuth/READ final certification 尚未完成。
- Meta WRITE、CREATE、LAUNCH 均未实现，未加入 public tool allowlist，也不会执行真实广告动作或花费预算。
- Budget、publish、launch 与任何平台变更均继续停在 Human Approval 边界之前。

权威能力真值见 `tools/capability-manifest.v1.json` 与 `tools/public-tool-allowlist.v1.json`。本阶段验证均为 Offline Contract / Runtime tests，不构成 Real Meta E2E certification。
