# AI Employee Package Standard

每个已安装 Agent Package 必须拥有以下可独立版本化的位置：

```text
<agent>/
  README.md
  manifest/
    manifest.json
  system-instructions/
  role-boundaries/
  sop/
  rules/
  input-schema/
  output-schema/
  handoff-contract/
  approval-rules/
  tools/
  skills/
  tests/
```

## Phase 01 Rule

本阶段只创建目录和 placeholder manifest；不编写完整 Agent Runtime、system instructions、SOP、tools、skills 或业务合同。

## Phase 04 Runtime Rule

Package Loader reads every standard slot and validates the manifest, portable paths, and credential boundary. A package is runtime-ready only when every slot contains reviewed source files and the manifest declares `implementationStatus: READY`. Company Brain remains a separate runtime context source and must never be embedded in an Agent Package.

## Portability and Security Rule

任何 Agent Package 都不得包含：

- 产品制造者或其他客户的业务数据。
- API Keys、Tokens、Credentials 或 Production Secrets。
- 个人机器路径或机器特定配置。
- 硬编码 Domain。
- 绕过 Human Approval Gate 的规则。

## Phase 06 Brand Runtime Rule

The Brand Ambassador package accepts only a Human-approved Marketing Campaign Brief. Each
Creative Package version stops at Human Creative Approval. Rights/Consent, Production,
resource, Final QA, and Release remain separate hard gates. No media tool, publication, or Ads
handoff is automatic.

## Sales Consultant v0.3.1 Integration Rule

`agents/sales-consultant/` is a standard installed package backed by `ai-sales-consultant-master@0.3.1`. The Master remains `RELEASE CANDIDATE / WAITING HUMAN FINAL REVIEW`. Registry installation is independent from runtime readiness: Student first run remains `NOT_CONFIGURED / WAITING_FOR_REQUIREMENTS`, and WABA, CRM, Provider, and production channel must not be inferred from `LIVE` package status.
