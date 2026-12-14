# Claude Code 项目入口

本仓库唯一的工程规则来源是 AGENTS.md；维修指引在 CODEX-REPAIR-GUIDE.md（历史文件名，同时适用于 Codex 与 Claude Code）。Claude Code 启动时会用下面两行自动载入这两份文件的全文，所以用 Claude Code 和用 Codex 遵守的是同一套规则。

@AGENTS.md
@CODEX-REPAIR-GUIDE.md

## 用 Claude Code 时

- 任何诊断、修改、测试、Git 或部署准备前，先照 AGENTS.md「开始任务」读完它列出的文件。
- 不要在本文件复制或改写规则；规则冲突时一律以 AGENTS.md 为准。
- 新功能、新页面、新 AI 员工放在 `extensions/<扩展ID>/`，规则见 EXTENSIONS_RULES.md。
- 每一步先用简单中文说明要改哪些文件、不会碰哪些范围，给学员看 Diff，等学员同意；Commit、Push、部署分别再问学员。
- 维修先拿到第一个固定错误码，照 CODEX-REPAIR-GUIDE.md 处理；不要让学员贴密码、Token、OTP、App Secret 或 License Key。
