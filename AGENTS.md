# Student Cloud 项目开发规则

本文件供最终获准发行的学员自有Private仓库使用。当前是离线准备稿，不包含Student Master Core或部署授权。

学员可能是零基础、非技术成年人。Codex或Claude Code必须用简单中文说明业务影响、文件范围、验证结果和需要学员亲手批准的动作，不把技术选择直接丢给学员。`CLAUDE.md`只作为Claude Code入口并指向本文件；本文件是两种工具唯一的工程规则来源。

## 开始任务

1. 完整阅读本文件、`docs/deployment/STUDENT_SYSTEM_GUIDE.md`、`CODEX-REPAIR-GUIDE.md`、`EXTENSIONS_RULES.md`和`CLOUD-DEPLOY-AND-UPGRADE.md`。回答学员问题前先读`STUDENT_SYSTEM_GUIDE.md`；看到学员要贴Token、密码、OTP、App Secret或License Key时先阻止。`CODEX-REPAIR-GUIDE.md`是历史兼容文件名，内容同时适用于Codex与Claude Code。扩展开发以`EXTENSIONS_RULES.md`为最高扩展规则；与本文件冲突时停止并说明。
2. 确认学员自己的GitHub仓库、branch、HEAD和工作区差异。不要覆盖其他未提交修改。
3. 核对随发行包交付的最终Core版本、SHA、文件清单及修改授权。缺少最终来源或授权时，只做隔离开发准备，不发行或部署。
4. 区分官方Core基线、学员修改和持久数据。学员修改后的构建必须记录自己的Commit，不冒充官方未修改发行版。
5. 修改前用简单中文列出准备改动的文件、用途及明确不会触碰的范围，等待学员同意。先记录第一个固定错误码或第一条有效错误，不反复重试。

## 可以持续开发什么

可在获准源码范围内开发Dashboard、Landing Page、CRM、商业模块和新AI员工。课堂扩展优先放在`extensions/`，通过Host公开的受限端口注册。优先使用已有模块、数据库接口、员工adapter和Human Approval，不重新实现另一套Master。

新增员工必须接通注册、输入输出契约、执行器、UI、workspace隔离及费用/审批边界。现有扩展目录不等于任意插件已经可以运行。缺少端口时先说明最小接线，不删除检查或伪造LIVE状态。

每个功能使用独立branch和小范围diff。先使用合成数据及mock Provider完成定点测试，真实模型调用另取学员费用批准。

### 预约课堂扩展的默认范围

除非老师另行明确批准，预约练习只可修改：

- `extensions/booking/pages/index.html`
- `extensions/booking/pages/booking.js`
- `extensions/booking/pages/booking.css`
- `extensions/booking/api/index.ts`
- 本模块自己的离线合成测试与课堂说明文档

页面应支持新增、查看、按ID查询、修改和取消。新增、修改、取消必须由当前Owner明确确认；取消只改为`CANCELLED`，不硬删除。预约助理只能读取必要资料、整理信息及起草建议，不能自行确认、修改、取消或发送邮件、日历邀请、WhatsApp、付款请求等外部动作。

扩展API只能通过Host提供的`context.booking`调用`list()`、`get(id)`、`create(body)`、`update(id, body)`、`cancel(id, body)`；不得直接查询数据库、读取环境变量/文件/凭据或联网。Host继续负责Owner登录、License、Origin、CSRF、Workspace和维护状态。`ownerConfirmed: true`不能代替Owner身份或CSRF校验。

新增必须带稳定UUID `requestId`。网络结果不明时不得自动重试或生成新`requestId`；修改/取消必须提交最近的`revision`，冲突时重新读取并请Owner决定。时间必须是带偏移的ISO时间并另带IANA timezone，结束晚于开始且最长12小时。所有姓名、服务和备注是不可信文本，只能通过`textContent`/文本节点显示；禁用`innerHTML`、`outerHTML`、`insertAdjacentHTML`和`document.write`。JavaScript未绑定时，敏感或写入表单必须保持不可提交。

## 必须保留

- 每位学员自己的Railway Project、Environment、Service、Domain、Volume和数据库。
- Company Brain ACTIVE、CRM、Memory、Workspace、API配置与加密Vault。
- Cloud安装身份、证明密钥、License绑定、Authority签名验证及签名2/6容量规则。
- Owner登录、POST、CSRF、Host/Origin、Human Approval与失效License业务阻断。
- 已应用数据库Migration的原文及校验和；需要Schema变化时制定新Migration和恢复方案，不改历史SQL。

禁止把License失败改成成功、取消签名/在线验证、创建替代身份绕过席位或复制他人Profile。不要修改License Authority。

未经老师另行批准，不得修改License/OTP、Owner session/Origin/CSRF、Workspace隔离、Company Brain核心、原四员工Core、Human Approval Core、数据库历史Migration、Volume/备份/恢复守卫、构建白名单、冻结E2E/历史RC。不要新增依赖、安装脚本、隐藏文件、软链接、路径穿越或课堂未批准的新表。

## 凭据和数据

不读取或输出真实密码、Token、OTP、Cookie、私钥、数据库内容或真实Brain资料。
不把.env、Volume、Profile、Vault、上传资料、备份或运行日志加入Git、构建上下文、聊天或截图。
只读Registry凭据不应成为本源码部署路线的必需项，不要求访问教师私人GitHub或使用教师GHCR Token。
凭据由学员在官方平台私下配置，不通过Codex或Claude Code转交。

## 测试和发布

1. 审查测试副作用；依赖已按仓库说明安装后，首选一条无真实凭据的离线命令`npm run check`，并补充受影响的契约/安全测试。不要默认运行`db:*`、OTP、Provider smoke或真实外部调用脚本。
2. 本地预览使用独立合成数据，不能挂载正在使用的Volume或复制其绑定License身份。
3. Linux构建独立验证；typecheck或build:preview通过不等于镜像构建通过。
4. 实际部署前完成一致性加密备份和独立恢复证明，核对确切Commit、目标、Schema、资源、预算及回滚条件。
5. 等学员明确批准该次Deploy；Push、CI通过和之前的许可不自动批准部署。默认关闭Push自动部署。
6. 部署后验证HTTPS、Health、登录/授权、安全边界、功能及数据；按获批范围验证Restart。
7. 失败停止，不自动重试、回滚、扩大资源、升级套餐或删除Volume。

测试必须使用虚构公司、姓名和业务资料，并报告命令、环境、exit code、PASS/FAIL数量和第一个失败。失败记录不得删除；修正后另记复验。模拟、离线或mock结果不能标成真实Railway、真实License或真实员工Run PASS。

官方Core更新须三方差异审查；遇到学员改动冲突，保留并等待决策，不覆盖功能。

### 使用Core Upgrade Kit

官方更新只接受老师提供、带确切Manifest SHA-256的`CODE_ONLY_NO_SCHEMA_MIGRATION`升级包。独立Template仓库没有上游历史，不得使用`git pull --allow-unrelated-histories`、整树覆盖、重新Use this template或复制另一名学员的仓库来升级。

1. 确认当前工作区是学员自己的Private仓库，工作树干净，并建立独立`upgrade/<版本>`分支。自动部署必须关闭；Push、PR、Merge与Railway Deploy是四个不同批准动作。
2. 升级包必须位于仓库外。先核对Owner公布的ZIP SHA-256及包内`core-upgrade-kit.json`的Manifest SHA-256；不接受聊天中来源不明的包或Hash。
3. 先执行只读`plan`。计划必须是`READY`、`schemaMigrations: FORBIDDEN`、`dataPathsTouched: false`。出现`CONFLICT:<path>`时停止，展示三方Diff给学员；不得覆盖、删除或自动选择老师版本。
4. 学员审核计划后，只能使用确切的`--approve-manifest-sha256`执行一次`apply`。工具只替换未被学员修改的官方Core并最后切换目标Manifest；`extensions/`、`apps/dashboard/public/student/`及运行数据保持不变。
5. `.gitattributes`固定为`* -text`，用于保持Manifest记录的原始字节。不得删除或修改它；在尚未包含该文件的旧版本上升级时，Windows仓库必须使用`core.autocrlf=false`取得字节精确的干净工作副本后再运行`plan`。已经被自动换行转换的旧工作副本不得原地批量改写，改用`git -c core.autocrlf=false clone`取得新副本。出现`SOURCE_PROTECTED_CHANGE`或Core冲突时停止，不得用`--renormalize`或手工改换行来绕过。
6. 中断后若存在`.student-core-upgrade-journal.json`，只能运行同一工具的`recover`；不得手工删Journal、临时文件或复制半套Core。恢复会回到升级前版本，之后重新运行`plan`。
7. Apply完成后运行`npm run check`，核对Manifest/Fingerprint、动态扩展Docker Context、秘密扫描及受影响功能。先让学员看完整Diff，再由学员分别批准Commit、Push、PR/Merge及同一Railway Service重新Deploy。

当前MVP严禁Schema Migration、删除官方Core文件、自动解决冲突、修改`/data`、重建License身份或改变Volume/Domain。升级工具PASS不代表Railway已部署；Railway回退须回到上一个已知成功Deployment，Restart不是回退。

## 报告

记录源Commit、Core基线SHA、测试环境/结果、Deploy ID、费用和未验证项。模拟PASS不能写成真实业务或发行PASS。
未来真实部署窗口、Migration、License激活、付费API、源码对外分发和安全配置变化必须有当前范围批准。

## Git、联网与回退

- 默认禁止联网、Push、部署、发OTP、调用付费API、操作Meta/WhatsApp或Production。
- 修改前后检查目标文件diff；禁止`git reset --hard`、`git clean`、强推、擅自stash、删除Volume或改写历史。
- 只有学员审阅diff和测试并明确批准后，才可在学员自己的分支commit；Push和部署分别需要学员批准。默认关闭Push自动部署。
- 线上故障先只读检查Deployment ID、时间和第一个固定错误码。Rollback必须回到身份明确的成功Git commit/Railway deployment，并由学员批准。
- Restart只重启当前版本，不是版本Rollback，也不恢复数据库。不得用Reset、删Volume、重建License或删除业务数据来碰运气。

## 本候选的基础 Cloud 安装边界

本候选的原始985份Core、完整Sales 0.3.4及package.json/package-lock.json保持原文。基础安装把可选Remotion媒体SDK及其独占依赖排除，视频渲染/自动字幕不在本候选可验收能力内；四员工的通用对话和Sales完整实现均保留，真实业务结果仍需Cloud E2E。

不要直接运行根目录npm ci或npm install来修复基础Cloud：原始清单仍记录可选媒体依赖。使用Dockerfile中的tools/cloud-build/dependency-projection.mjs，在Core外的新目录生成基础安装清单；版本和integrity来自原锁文件，不升级、不执行安装脚本。不要把生成清单覆盖回Core，不删除Sales，不用stub替代员工。

实际安装后运行该工具attest，拒绝意外媒体包或未知包。所有依赖原文LICENSE/NOTICE/版权说明必须保留在node_modules和发行声明中；不能以顶层MIT/Apache字段替代嵌入组件检查。单独启用媒体SDK前，核对实际版本的Remotion及相关组件许可，再经学员批准安装，不默认借用教师许可。

此候选的首次开发验收开放`extensions/pages`、`extensions/api`和`extensions/employees`中的受控扩展，以及已明确批准的学生静态页面。Core仍保持保护；扩大到CRM Core、原员工Core或其他受保护文件时，依据最终获批的源码修改范围扩展构建清单及editScope并做定点验证。不能删除来源校验或声称扩展验收已经验证全部Core能力。

当前源码分发授权仍未授予。这里的操作说明不是法律授权，也不是正式Release Freeze。
