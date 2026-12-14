# v2.3.3 已知测试失败清单

给学员的 Codex 或 Claude Code 对照用。

- 下面列的失败，在同一版本、同一环境（Windows＋Node 24.19，离线、合成资料）下**一定会出现**，原因和学员改动无关。
- 只有清单内的失败可以算「已知」。清单以外多出来的任何失败，都是新问题：停下，记下第一个失败的名称和错误。
- 不能把 NOT RUN 写成 PASS。

## A. 本版本已确认（v2.3.3 最终版，逐项跑过）

| 测试档 | 失败的测试 | 原因 |
|---|---|---|
| `tests/cloud-build/initial-business-recovery-real-e2e.test.mjs` | 整档 | 要在登记过的真实云端环境跑（`REGISTERED_INITIAL_RECOVERY_REAL_TEST_REQUIRED`） |
| `tests/cloud-build/owner-setup-persistent-real-e2e.test.mjs` | 整档 | 要在登记过的真实云端环境跑（`REGISTERED_CLOUD_REAL_E2E_TEST_REQUIRED`） |
| `tests/cloud-build/owner-setup-volume-e2e.test.mjs` | 整档 | 要在登记过的云端环境跑（`REGISTERED_CLOUD_E2E_TEST_REQUIRED`） |
| `tests/cloud-build/v23-homepage-browser.test.mjs` | 整档 | 测试引用的 `core/collaboration/discussion-failure-code.js` 在离线环境不存在（`ERR_MODULE_NOT_FOUND`）；上一版同样失败 |
| `tests/cloud-build/v23-read-only-admission.test.mjs` | 整档 | 测试引用的 `apps/dashboard/static-assets.js` 在离线环境不存在（`ERR_MODULE_NOT_FOUND`）；上一版同样失败 |
| `tests/student-export/student-clean-export.contract.test.ts` | Student Clean Export is deterministic and proves zero business-data leakage | 要在真正的干净导出环境跑（没有 `.git` 的外部根目录） |
| 同上 | Student production seed and defaults remain empty and disconnected | 同上 |
| `tests/student-export/student-process.contract.test.ts` | Dashboard startup uses an explicit entrypoint and never depends on argv/file URL path identity | 要真实 `npm ci` 与 START 环境 |
| 同上 | Node 24 performs real npm ci, setup migration, and START from a path with spaces | 同上（会真的执行 `npm ci`） |
| 同上 | START failure preserves the technical error and beginner guidance | 同上 |
| `tests/phase-04/runtime-foundation.contract.test.ts` | Phase 04 down migration removes additive runtime tables cleanly | 本机资料库环境；上一版基线同样失败 |
| `tests/sales-consultant/sales-real-provider-boundary.test.ts` | Sales Student real-provider integration boundary，以及其中 7 项：HTTP 400 keeps only sanitized diagnostics in persisted Sales evidence；both Sales OpenAI requests carry their exact output-token budgets over zero-network transport；duplicate escalation message IDs；duplicate top-level evidence IDs；malformed semantic output；output-token incomplete status persists a safe Sales failure with no reply or retry | 真实 Provider 边界测试；上一版基线同样失败，名单相同 |

跑过的范围与结果：

| 范围 | 结果 |
|---|---|
| `npm run test:cloud-build` | 24 项：19 过／5 败（上表 5 档） |
| `npm run test:student-export` | 15 项：10 过／5 败 |
| Meta 广告相关 38 个测试档 | 361 项：360 过／1 败（Phase 04） |
| WhatsApp 与销售相关测试 | 306 项：296 过／10 败（Sales 8 项＋Clean Export 2 项，后者与上表重复） |
| fresh-template、startup-diagnostic | 全过 |
| TypeScript（`tsc`、`tsc -p tsconfig.cloud.json`） | 0 错误 |

## B. 完整 `npm test`：本版本 NOT RUN

- 上一个封印候选（staging，Windows＋Node 24.19）跑完整 `npm run check` 时，记录了 48 项已知失败。
- 其中：
  - `npm test`：43 项，分布在 advisory、company-brain、dashboard、phase-04／05／08／09／11a／11b、production、sales-consultant、student-export 等测试档；
  - `test:cloud-build`：5 项，与 A 表相同。
- 本版本**没有**重跑完整 `npm test`，所以这 43 项不能当成本版本已确认。
- 学员跑完整 `npm test` 时，若失败出在这些测试档，先把失败名称交给老师对照，不要自己改测试或官方文件。
