# 学员自有源码Cloud安装与更新

路线：获准Student源码 → 学员自己的Private GitHub仓库 → 学员自己的Railway Project。
本文件不授权创建资源、付款、真实License激活或部署。当前准备稿无正式Core或可发布Template URL。

## 第一次安装

1. 获取最终冻结、获准分发的Student开发项目及其SHA、修改范围和第三方声明。让自己的Codex或Claude Code导入自己的Private仓库；不导入教师开发历史或TEST签名候选。
2. 只给Railway GitHub App访问这个学员仓库；不需要访问发行方私人仓库，不填写教师Registry Token。
3. 在批准的学员Workspace准备单Project/单Service。确认实际套餐、额度、Singapore及CPU/RAM限制。**首次PGlite初始化的内存上限设为2 GB，绝对不得低于1 GB**；真实Railway验证中0.5 GB及1 GB均在数据库打开阶段被平台终止，2 GB成功。Railway按实际资源用量计费，2 GB是上限设置，不代表每时刻都会消耗完整2 GB。
4. 优先先建无源码的空Service完成区域和资源配置，再在同区域配置支持容量的/data Volume；确认前不连接会触发构建的源码。若最终Template入口自动启动，必须由现有无Volume守卫停止，不能绕过；该入口的真实首次启动仍需Pilot验证。
5. 使用8080、Singapore、单Replica、**首次初始化2 GB内存上限**、`/healthz`、健康检查300秒、Restart `NEVER`；无Cron、无启动前业务Migration。Railway Template Composer不能可靠预设CPU/RAM时，学员必须在连接源码或第一次Deploy前打开`Service → Settings → Replica Limits`核对Memory为2 GB。Owner用户名和密码按当前网页首次认领流程由本人在HTTPS页面设置，不通过Git或聊天传递。
6. 确认Volume、源码/Dockerfile与构建范围后，先在空Service执行`Generate Domain`生成Railway HTTPS Domain（Port `8080`），并把该完整origin保存到`PREVIEW_PUBLIC_ORIGIN`。**只有这两项保存后**才连接自己的仓库及部署分支。连接可能立即触发构建，须计入当次批准；不得等Build开始后才生成Domain，也不得猜测平台自动提供Origin。
   全新GitHub Template仓库不携带`.cloud-build`。构建器必须从`.student-export-manifest.json`校验受保护基线，并只使用Railway提供的真实`RAILWAY_GIT_COMMIT_SHA`记录学员源码身份；学员不填写任何内部来源值。Commit缺失、占位或格式错误时以`EXACT_BUILD_COMMIT_REQUIRED`停止；Docker上下文缺少Manifest声明文件时以`STUDENT_SOURCE_CONTEXT_MISSING`停止。禁止伪造SHA或关闭来源校验。
7. 没有合法License时，只验证受限登录/激活界面及Health，不应创建业务库。本人在获准窗口完成Student License OTP/激活；只在新鲜独立Volume按批准的最终Migration清单初始化。
8. 导入自己的Portable Brain，Human Review后Activate，再配置自己的API；Meta/WhatsApp默认OFF。
9. 核对Domain、原安装身份、数据库和数据保留，再按批准范围完成一次Restart验收。

GitHub连接/Template的最终网页入口及首次启动顺序仍需独立账号真实验收，不能把本流程当成已验证部署URL。

## 后续开发

自己的Codex或Claude Code在分支修改 → 定点测试/安全检查/Linux构建 → 你批准确切Commit → 同Service重新Deploy。
学习阶段默认关闭自动部署；CI成功不替代你的批准。不得让预览环境共享正在运行的PGlite Volume。

所有数据留在/data，代码留在Git。API/Vault/License/Brain/数据库不得提交；Company Brain业务内容不作为项目源码分发。
新增员工需接通既有注册、执行、权限和审批接口，不是复制一个文件夹即可完成。没有真实模型批准时只验收接口，不声称真实Run。

## 官方Core更新

最终Core只有总控台2一个来源。记录原Core、目标Core和本地改动三方差异，保留自定义模块。
官方签名/版本floor和License Authority签名持续校验，学员自定义构建使用自己的Commit身份，不冒充官方Core发行。
升级前一致性加密备份、独立恢复证明及停写；Schema改变单独审批。维护后确认Brain/CRM/Memory/API/Domain和原License保留。

### 10/29 Core Upgrade Kit最小流程

独立GitHub Template仓库不会自动收到母版更新。当前支持的最小升级入口是老师私下提供的Core Upgrade Kit；每个包绑定起始Fingerprint、目标Fingerprint、目标Manifest及逐文件SHA。升级包自身不授予发行或部署权限，Owner必须另行公布ZIP与`core-upgrade-kit.json`两个SHA-256。

#### Windows字节完整性前置

母版创建者在第一次`git add`之前必须在该仓库执行：

```powershell
git config core.autocrlf false
```

仓库根目录的`.gitattributes`必须保持为`* -text`。它令Git保留候选包的原始字节，避免Windows、GitHub Desktop、Codex或Claude Code把自动CRLF/LF转换误判成受保护Core修改。

从尚未包含`.gitattributes`的BUILD-FIX版本执行第一次Upgrade Kit时，使用新的字节精确工作副本：

```powershell
git -c core.autocrlf=false clone <学员Private仓库URL> <新的本机目录>
cd <新的本机目录>
git config core.autocrlf false
git status --short
```

最后一条必须无输出。不要在已被转换的旧工作副本原地批量改换行；不要运行`git add --renormalize`。若不能取得新副本，停止升级并保留原仓库。

在学员自己的电脑及仓库中：

1. GitHub Desktop执行`Fetch origin`，确认没有未提交文件；建立`upgrade/<目标版本>`分支。Railway保持关闭自动部署。
2. 把升级包解压到仓库外，核对Owner公布的ZIP SHA-256。
3. 在仓库根目录先运行：

   ```powershell
   node <升级包目录>\core-upgrade-kit.mjs plan --repo . --kit <升级包目录>
   ```

   只有`status: READY`、`schemaMigrations: FORBIDDEN`及`dataPathsTouched: false`才继续。
4. 学员审阅计划及Manifest SHA后运行一次：

   ```powershell
   node <升级包目录>\core-upgrade-kit.mjs apply --repo . --kit <升级包目录> --approve-manifest-sha256 <core-upgrade-kit.json的SHA-256>
   ```

5. 运行`npm run check`，检查`git diff`。学员依次批准Commit、Push、PR/Merge；没有单独Deploy批准时停在Merge前。
6. 获准部署时继续使用原Service、Domain与`/data` Volume。部署后核对`/healthz`、Owner登录、License安装身份、Brain、CRM、Memory及扩展。

如果电脑、Codex或Claude Code在Apply中断，看到`.student-core-upgrade-journal.json`时执行：

```powershell
node <同一个升级包目录>\core-upgrade-kit.mjs recover --repo .
```

Recovery只回到升级前源码，不改数据库。不得删除Journal或再次Apply。当前MVP不执行任何Migration；一旦升级包的Migration清单与当前候选不同，固定以`CORE_UPGRADE_SCHEMA_MIGRATION_FORBIDDEN`停止。

升级失败的源码回退顺序是：先保留错误与Diff，回到升级前Git Commit；若错误版本已经部署且Schema没有变化，再由学员在Railway选择上一个成功Deployment。Railway Rollback和Restart都不会恢复数据库；本流程不触碰数据库，因此不应删除、替换或恢复Volume。

## 费用与停止

自有源码构建不依赖教师私有Registry，也不能据此声称免费或套餐必然支持。每次核对构建、计算、Volume和备份费用。
测试窗口结束按批准停止计算；Volume保留仍可能计费，不能擅自删除。

旧隐藏凭据GHCR Pilot作为历史证据保留。它的锁定Service/Volume迁移是独立工作，不阻塞新学员交付，不在本流程强行转换。

## 当前参考候选的精确边界

Core来源为已接收的8.5.3 E2E01不可变交接；不是正式发行。原完整参考Linux构建39982652697已经PASS，基础Cloud排除可选媒体SDK的新安装配置尚未执行真实Linux构建。首次获批源码部署须记录真实Git Commit及构建结果，不把旧镜像Digest用作新候选身份。

仅产品方自有且获准的源码可以进入学员Private仓库；保留THIRD-PARTY-NOTICES.md及原文声明，不上传运行数据或教师历史。学员只授权Railway访问自己的仓库，不需要教师Registry凭据或教师Private仓库权限。

首轮真实开发验收选择无Schema变更的Dashboard小功能，更新前后使用同一学员Service、Volume、Domain及Cloud License身份。新鲜测试Volume才可获批初始化0001–0034，其中0034是student_whatsapp_cloud_binding_v1；不在既有或未知库上重复初始化。WhatsApp仍OFF。

上次Authority安全审计尚未给出签名信任轮换闭环及Cloud测试授权空闲席位的最新确认；这只阻止真实OTP/激活验收，不阻止源码构建或未授权路径检查。不要使用旧GHCR凭据或为赶交付关闭Authority验证。
