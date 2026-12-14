# Student Cloud 扩展目录规则

`extensions/`是学员用自己的Codex或Claude Code增加页面、后端接口和新AI员工的受控区域。它不是绕过Core、License或数据库守卫的插件后门。

## 目录结构

```text
extensions/
  <extension-id>/
    extension.json       # 名称、版本、页面/API/员工声明及所需Host端口
    pages/               # 浏览器页面、脚本和样式
    api/                 # 导出handle(request, context)的同源API
    employees/           # 新员工的角色、Brain读取范围、工具和审批边界声明
    tests/               # 零依赖或仓库既有测试栈的离线合成测试
    README.md             # 学员可读说明、限制和验证命令
```

目录名、扩展ID和路由名须稳定、唯一、小写。扩展只能声明Host已支持的能力；声明不存在的端口必须Fail Closed，不能自行直连数据库、文件系统、环境变量或网络。

## 注册方式

- 页面注册在`/extensions/<extension-id>/`。
- API注册在`/api/extensions/<extension-id>/`，入口导出`handle(request, context)`。
- 新员工通过扩展声明注册到现有Orchestrator；必须声明角色、允许读取的Brain范围、允许工具、Human Approval要求、费用上限和失败码。
- Host在调用扩展前统一完成Owner session、License、Host/Origin、CSRF、Workspace和维护状态检查。扩展不得重复实现或削弱这些检查。
- 注册失败、未知字段、未知工具、未知Brain范围或权限扩大一律拒绝启动该扩展，不影响受保护Core。

## 可以修改

- 本扩展自己的`pages/`、`api/`、`employees/`、`tests/`和说明文档。
- Host已经公开且明确允许的扩展配置。
- 合成夹具；不得包含真实客户、Owner、Company Brain或凭据。

## 不可修改

- License Authority、签名信任、席位、安装身份和OTP机制。
- Owner认证、session、CSRF、Host/Origin、Workspace隔离及Human Approval Core。
- Company Brain核心、原四员工Core、受保护Orchestrator和Provider安全边界。
- 历史Migration、数据库校验和、Volume、备份/恢复/维护停写守卫。
- Frozen Contracts、历史RC、发行证据、构建白名单及秘密排除规则。

新增资料表不属于开班前扩展范围。当前预约练习使用基线已提供的预约端口；通用扩展迁移引擎须在后续独立批准、自动备份/停写/失败恢复机制完成后才能使用。

## 安全与验收

扩展必须使用同源POST/PATCH等准确方法、CSRF header、稳定`requestId`和revision冲突保护。所有外部文字按不可信文本显示。敏感动作要求Owner本人确认；新员工不得获得未声明的工具或Brain范围。

最低验收：离线契约测试、类型检查、秘密扫描、受控Host注册测试和失败路径。真实Railway、License、Provider、数据库并发或外部API在实际执行前均标记`NOT RUN`。

Codex或Claude Code完成修改后必须先展示diff和测试；学员分别批准commit、Push和Railway部署。失败回到已知成功commit/deployment；Restart不是Rollback，数据库恢复也不是镜像回退。
