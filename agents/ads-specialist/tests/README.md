# Tests

Ads Specialist `1.0.0` 已纳入可执行测试框架：

- `tests/agent-contracts/ads-specialist-package-migration.test.ts`：Registry、Seed、Manifest、Runtime capability truth、文档与首启状态同步。
- `tests/phase-07/ads-specialist-runtime.contract.test.ts`：Ads Setup Package Runtime 合同与 Human Approval 停止边界。
- `tests/student-export/student-clean-export.contract.test.ts`：Student Clean Export 的确定性、泄漏检测与 disconnected first-run defaults。

这些测试只证明 Offline Package / Runtime contracts。Real Meta OAuth/READ final certification 仍未完成；Meta WRITE、CREATE、LAUNCH 未实现，也不在测试中模拟为可用能力。
