# 使用自己的Codex或Claude Code安全修复Cloud系统

`CODEX-REPAIR-GUIDE.md`是为兼容既有教材保留的文件名；本指南同样适用于Claude Code。两种工具都必须先遵守`AGENTS.md`，不得把本指南当成第二套规则。

当前是发行准备稿；实际项目必须来自获准的最终冻结Core。无需教师GitHub权限或教师Registry Token。

## 交给Codex或Claude Code的起始请求

> 请先阅读AGENTS.md，确认这是我的Private仓库及我的Railway目标。只诊断当前问题，保留Brain、CRM、Memory、数据库、API配置、Domain和License身份。先在分支用合成数据修复并测试，给我看diff、测试和部署范围；未经我批准不要Push到部署分支或Deploy。

## 从故障到修复

1. 提供错误码、发生步骤及非秘密截图；不提供密码、OTP、Cookie、Token或完整业务记录。
2. Codex或Claude Code确认版本、Core基线、Git差异和受影响模块，先复用已有实现，不新建第二套Core。
3. 在功能分支做最小修复，使用独立合成数据测试。不要直接编辑线上容器；容器代码目录的修改可能随重新部署消失。
4. 核对修复没有修改License、安全检查、安装身份、持久路径或历史Migration。若涉及这些边界，先提出专项方案。
5. 审阅diff和定点测试。运行无真实凭据的Linux构建，检查新增模块确实进入构建，备份、私钥和数据没有进入。
6. 准备确切Commit、目标Service、预算和维护窗口。通过一致性备份/独立恢复门后，由你明确批准该次部署。
7. 同一Service重新部署；不创建替代Service或Volume，不修改Cloud绑定。验证新功能与原数据，记录脱敏证据。

## 哪些情况必须停

- 新身份、License不匹配、Schema/校验和不匹配或未知写入者。
- 需要删除/替换Volume、Restore、自动初始化旧库或扩大费用。
- 需要教师凭据、权限、私人发行附件或公开私人源码。
- 官方更新与自定义冲突，或无法证明备份可恢复。

停止后保留原件，只给出错误码和最小下一动作。不要通过关闭校验、重装、重新激活或扩大权限解决。

## 常见固定错误码

只把以下固定码和必要元数据交给Codex或Claude Code；不要粘贴密码、OTP、Token、Cookie、私钥、完整Brain或业务记录。诊断记录只允许固定字段，例如`requestId`、员工ID、`taskId`、`workflowState`、`failureCode`、`failureStage`、`httpAttempted`、有界HTTP状态及非秘密模型/Token估算。

### `TASK_COST_LIMIT_EXCEEDED` / 页面显示`TASK_LIMIT_EXCEEDED`

- 原因：本地费用估算或Token估算超过单任务US$0.25上限。Provider adapter会把内部码规范化为页面固定码；`httpAttempted`应为`false`，没有发送API请求。
- 第一建议修法：打开Dashboard的「设置」→「AI模型管理」，找到发生错误的员工，把模型选择为系统推荐的`GPT-6 Luna`，点击「确认费用并保存此模型」。如果已经是Luna，再进入下一项。
- 第二建议修法：缩小任务范围、减少要求的输出，或由Owner把工作拆成多项分别批准的任务。不得提高US$0.25上限、伪造较低估算或绕过守卫。
- 验证：确认该员工页面重新载入后仍显示`GPT-6 Luna`；运行`npm run check`及受影响员工/Provider契约测试；确认上限仍为US$0.25、提示为白话、原超限请求的`httpAttempted:false`。
- 回退：回到已知成功的源码commit；不触碰数据库、Volume或License。

### OTP失败

常见固定码包括：

- `OTP_REQUIRED`：缺少或不是六位验证码。
- `OTP_INVALID_EXPIRED_OR_USED`：输入错误、已过期或已使用；明确输错时当前challenge最多保留三次尝试。
- `OTP_RATE_LIMIT_WAIT`：请求过密，等待界面倒计时/小时额度恢复。
- `EMAIL_DELIVERY_UNAVAILABLE_NO_RETRY`：邮件投递结果不确定；先检查邮箱，不自动重发。
- `CLOUD_SESSION_CHALLENGE_REQUIRED`：当前浏览器会话缺少有效challenge；刷新后重新走授权邮箱OTP。

不确定结果必须Fail Closed，不自动重发、重放或创建新安装身份。不要编辑License profile、Authority、签名或席位记录。页面关闭/服务重启后允许重新OTP，但是否占用席位由Authority按同一持久Cloud安装身份判断，不能由客户端假设。真实OTP只由Owner在获批测试页面输入；离线仅运行Owner setup/License契约测试。

### Railway部署后`502`

`502`表示Railway代理没有得到健康的应用响应，不是可直接修复的业务错误码。先查看该Deployment ID的第一条应用启动错误；不要立即Restart或重新部署。

常见首错：`REQUIRED_VARIABLE_*`、`PRODUCTION_MODE_REQUIRED`、`PERSISTENT_VOLUME_NOT_MOUNTED`、`VOLUME_DIRECTORY_INVALID`、`OWNER_SETUP_EMAIL_REQUIRED`、`OWNER_AUTH_MODE_CONFLICT`、`PUBLIC_ORIGIN_INVALID`、`UNSUPPORTED_OR_AUTHORITY_SECRET_VARIABLE`、`PERSISTENT_PATH_OR_LISTEN_OVERRIDE_REJECTED`或`STUDENT_CLOUD_STARTUP_FAILED`。

新版启动诊断会把最后一种写成`STUDENT_CLOUD_STARTUP_FAILED STAGE=<固定阶段> CODE=<固定子码>`。固定阶段包括启动配置、Volume/License/Owner准入，以及首次存储的`STORAGE_MARKER`、`STORAGE_DIRECTORIES`、`STORAGE_DATABASE_OPEN`、`STORAGE_MIGRATIONS`、`STORAGE_SEED`、`STORAGE_CONFIGURATION`、`STORAGE_BOOKING_BASELINE`、`STORAGE_DATABASE_VERIFY`、`STORAGE_EXTENSION_LAYOUT`、`STORAGE_CONTROL_PLANE`、`STORAGE_READY`和`DASHBOARD_OPEN`。子码只能是大写字母、数字和下划线。它不会写出异常正文、Stack、路径、邮箱、Token或变量值。先按`STAGE`定位组件，再只处理`CODE`点名的首错；`UNKNOWN_ERROR`必须停止并由维护者增加安全分类，不能猜测或连续Deploy。

`STAGE=STORAGE_DATABASE_OPEN CODE=INSUFFICIENT_MEMORY_FOR_FIRST_INIT`表示首次PGlite数据库初始化检测到容器内存上限低于2 GB名义设置允许的最小值。Railway真实2 GB设置曾呈现为`1,999,998,976` bytes；系统只接受1 MiB以内的平台取整差异，实际最小接受值为`1,998,951,424` bytes。1 GB等明显低配仍Fail Closed。先打开学员自己的`Railway Project → Service → Settings → Replica Limits`，确认Memory显示2 GB，再由学员批准一次新的Deploy。Railway按实际资源用量计费；不要用连续Restart、删除数据库、重建Volume或再次OTP代替资源修正。

该固定码是PGlite打开前的cgroup策略拒绝，不等于已经发生OOM。先在同一Deployment日志找`STUDENT_CLOUD_MEMORY_GATE`，只比较其中的固定`SOURCE`、`LIMIT_BYTES`、`NOMINAL_BYTES`、`TOLERANCE_BYTES`与`MINIMUM_ACCEPTED_BYTES`；它们不含凭据。若Railway界面显示2 GB但`LIMIT_BYTES`仍低于最小接受值，先确认变更已应用到同一Project／Environment／Service及当前Deployment，不要凭Metrics低用量删除Volume或继续放宽安全门。学员母版只读取当前进程在`/proc/self/cgroup`中的绑定，不再把可能属于父级或主机的固定cgroup根文件误认成当前容器上限。

旧候选若在内存预检代码运行前已被容器强制终止，日志可能只停在`STORAGE_DATABASE_OPEN EVENT=BEGIN`，没有`COMPLETE`、固定错误响应、Signal或Exit记录。此时第一检查仍是Railway Deployment详情中的Memory上限：真实Railway已确认0.5 GB及1 GB均会在PGlite初始化时被平台终止，而2 GB成功。先保留原Service、Volume和License安装身份并把上限改为2 GB；不得因静默当机而清空Volume或创建新安装身份。

`STAGE=LICENSE_STARTUP_VERIFY CODE=CLOUD_CONTROL_EXISTING_VOLUME_REQUIRED`表示Volume marker尚未建立，但License控制面看见了不属于允许首次启动集合的目录。当前母版会在创建Owner私有目录前完成首次License验证，不会为解决此错误放宽准入白名单。如果该码仍出现，先确认使用的是包含此顺序修复的源码commit；随后把Volume视为可能中断或含未知资料并停止，不得删除目录、重建Volume、伪造marker或把`private-config`加入白名单。

首次部署失败后再次部署时，已知的部分初始化残留可以安全恢复：顶层仅允许`lost+found`、`license`、`private-config`；Owner目录仅允许`cloud-owner.json`、`cloud-owner.next`、`cloud-owner-claim.lock`、`owner-recovery-audit.jsonl`。License安装身份必须仍与同一Railway Project／Environment／Service绑定，Owner记录还会核对同一安装身份与授权邮箱摘要。存在`.next`或claim lock时只进入明确的`RECOVERY_REQUIRED`，不会自动完成认领。任何额外目录、文件、链接、权限异常、绑定不一致或损坏记录都必须Fail Closed并由Owner审查；Codex或Claude Code不得自行删除、移动、清空Volume或重新创建身份。

Owner与License均已成为`READY`、但业务存储仍为`INITIALIZING`时，系统只允许在完全相同的Project／Environment／Service、Cloud安装身份、Owner binding和授权邮箱摘要下继续。恢复会逐项验证：Migration历史必须是当前0001–0034的合法前缀且Checksum一致；数据库、扩展映射、writer registry和控制面文件只能是初始化器已知的精确文件；已完成步骤只验证或幂等重放。发现未知顶层项、非法Migration、链接、宽权限、冲突JSON、未知控制文件或不同身份即Fail Closed。不要手工删除`database`、`upgrade-control.next`、`student-volume.json.tmp`或任何Owner/License文件。

首次业务启动也可能在数据库已经`READY`、控制面已经安全关闭为epoch 1 `FENCED`，但Dashboard尚未被承认成功且没有`normal-cold-start-v1.json`时中断。新版只在`STAGE=INITIAL_BUSINESS_RECOVERY`执行一次受限恢复：必须没有业务已就绪标记、没有任何正常关机凭证、全部声明writer均在同一epoch/maintenance ID下`CLOSED`、Project／Environment／Service、Volume、License安装身份与Owner binding完全一致，并在恢复前后重复验证0001–0034、Booking基线及完整Volume清单。恢复只调用同一安装身份的License refresh，不发送OTP、不激活新设备、不增加席位。已有业务已就绪标记、epoch不是1、writer为OPEN/FAILED、存在未知锁/文件、Owner或License身份不符、清单变化时均Fail Closed；不得删除凭证、改写fence状态或手工把`FENCED`改成`RUNNING`。

`STAGE=EXISTING_VOLUME_RESUME CODE=CLOUD_COLD_NORMAL_RECEIPT_MISSING`表示普通冷启动没有正常关机凭证。没有业务已就绪标记的Volume，只有上述严格的首次启动状态才会转入`INITIAL_BUSINESS_RECOVERY`；已经成功开放过Dashboard的Volume绝不走这条首次启动恢复。

已经成功开放过Dashboard（有业务已就绪标记）的Volume，只有在「关机被打断」且身份全部相符时，才会在`STAGE=INTERRUPTED_SHUTDOWN_RESUME`自动恢复，成功时Deploy Logs印`CLOUD_INTERRUPTED_SHUTDOWN_RESUMED FROM=FENCED|RUNNING|CLAIMED`。「关机被打断」只指三种状态：已`FENCED`但没有正常关机凭证（关机在写凭证前被SIGKILL、超时或封存失败打断）；正常重启的认领锁`.normal-cold-owner-v1`在License refresh途中被杀而留下；或`RUNNING`状态下死掉的进程留下租约、writer slot、凭证或认领锁（硬崩溃）。进入条件全部必须成立：业务已就绪标记有效，`student-volume.json`为`READY`且Project／Environment／Service／volumeId一致，License安装身份等于Owner binding，没有活的协调锁或writer锁，控制目录没有未知文件，认领锁属于同一Volume binding与同一张凭证。恢复在上述本地检查全部通过后，先做一次同一安装身份的License启动refresh（不发OTP、不激活新设备、不增加席位），再重新验证0001–0034与Booking基线，然后把旧容器留下的writer slot与租约清除（Railway单副本，旧容器已结束），旧凭证改名为`.used-`保留，最后把`FENCED`改为`RUNNING`。不删除任何业务资料、不需要Restore、不需要重新安装。业务已就绪标记无效或绑定不符、License身份不符、锁一直存在、出现未知控制文件、恢复途中状态变化时仍Fail Closed，照旧保留Volume并记录首个固定错误码，不要连续Deploy；不得手工删除锁、凭证或改写fence状态。关机没有封存凭证时印`STUDENT_CLOUD_SHUTDOWN_FAILED CODE=…`，用于定位被打断的步骤。有业务已就绪标记的Volume开机时，旧容器在交易中途被杀留下的`.coordination-lock`、`.writer-lock`（无owner或owner进程已不在）与未提交的`pending-<uuid>.json`会先被清除并印`CLOUD_CONTROL_RESIDUE_CLEARED COUNT=n`；属于另一个仍在运行的进程的锁、锁目录内的未知文件或不同Volume binding仍Fail Closed。

`STAGE=INITIAL_BUSINESS_RECOVERY CODE=CLOUD_WRITER_MISSING_OR_FAILED`表示真实Volume缺少某个声明writer的关闭记录，或至少一个writer不是同一维护票据下的`CLOSED`。这不是可忽略的凭证缺失，也不能靠补写JSON、删Volume文件或放宽门禁修复。停止该Volume的自动重试，保留现场；若Owner决定改走全新安装，须先由Owner释放旧Cloud设备席位，再在同一隔离Project用新Service与空Volume从零部署。旧Volume继续保留，直到Owner另行决定。

相关固定子码包括`STORAGE_MARKER_WRITE_FAILED`、`STORAGE_DIRECTORY_PREPARATION_FAILED`、`STORAGE_DATABASE_OPEN_FAILED`、`STORAGE_MIGRATIONS_FAILED`、`STORAGE_SEED_FAILED`、`STORAGE_CONFIGURATION_FAILED`、`STORAGE_BOOKING_BASELINE_FAILED`、`STORAGE_DATABASE_VERIFY_FAILED`、`STORAGE_EXTENSION_LAYOUT_FAILED`、`STORAGE_CONTROL_PLANE_FAILED`与`STORAGE_READY_COMMIT_FAILED`。这些码只说明最早失败阶段；仍须保留原Volume并核对同一绑定，不能把重新Deploy当作资料清理。

如果首次`/setup`点击“发送邮箱验证码”只显示`REQUEST_REJECTED`，先停止，不要再次点击。核对该时间窗的客户端HTTP日志、网络出口以及License Authority的`POST /v1/otp`计数：三者共同证明未到达Authority时，不会消耗OTP或进入Authority冷却。已知修复要求Owner/License操作每次先重新检查Volume：空Volume或上述合法残留可继续；未知残留仍在网络调用前拒绝；已有`READY` marker必须继续经过维护Fence。不要通过删除残留、放宽allowlist或绕过Fence解决。只有部署了包含该修复的确切commit、`/healthz`和`/setup`均正常，并确认当前浏览器建立了新的CSRF session后，才由Owner只点击一次；结果不确定仍不得自动重发。

- 最小修法：只修正首错点名的变量、`/data`挂载、固定镜像/commit或启动配置；不删除/替换Volume，不创建新License身份，不连续重试。
- 验证：经Owner批准的一次部署后，确认同一Project/Service/Volume/Domain，`/healthz`返回200，未授权业务路由仍被阻断，并记录Deployment ID和脱敏首错。
- 回退：Schema未变化时，由学员批准回到已知成功的Railway deployment/commit；Schema变化必须使用匹配的备份恢复方案。Restart只是重启当前失败版本，不是Rollback。

#### 在Railway网页查看第一条启动错误

1. 登录学员自己的Railway，打开对应Project并点击发生故障的Service。
2. 打开`Deployments`页签，按时间和Deployment ID选择本次`FAILED`或`CRASHED`的Deployment。
3. 点击该Deployment打开详情，查看`Deploy Logs`。如果失败发生在构建阶段，再切换到`Build Logs`。
4. 从日志起点向下找第一条应用固定错误码；代理层最后出现的`502`不是首错。只记录Deployment ID、时间、固定错误码和必要的非秘密状态。
5. 如果Service层面需要跨Deployment排查，可打开顶部`Observability`，限定正确Service和时间范围；不要把完整日志或业务内容复制到聊天。

> 截图待真实跑通后补：`Service → Deployments → 失败Deployment → Deploy Logs / Build Logs`。

Railway官方参考：[Logs](https://docs.railway.com/observability/logs)与[Deployments reference](https://docs.railway.com/deployments/reference)。

### `CLOUD_HOST_REJECTED`

- 原因：浏览器当前HTTPS Host与`PREVIEW_PUBLIC_ORIGIN`中唯一获准的Host不一致。最常见的课堂原因是先连接Repo触发Build，之后才Generate Domain，导致首次容器启动时没有正确的公开origin。
- 最小修法：先停止任何OTP或登录操作。核对`Service → Settings → Networking`已有Railway Domain且Target Port为`8080`，再核对`PREVIEW_PUBLIC_ORIGIN`是该完整HTTPS origin（无路径、查询或尾斜线）。变量改动只有在Owner批准并执行`Deploy Changes`后才进入新容器；Restart不会应用尚未部署的变更。
- 新装顺序：Empty Service → `/data` Volume → Generate Domain（Port `8080`）→ 保存`PREVIEW_PUBLIC_ORIGIN` → 最后才Connect Repo及首次Deploy。
- 安全边界：不得接受任意Host、不得信任转发头绕过、不得把多个origin当成可互换的写入来源。浏览器GET只显示中文固定码与修正顺序；API请求继续以421和固定码Fail Closed。
- 验证：获批Deploy后，正式Railway URL能登录；错误Host仍返回421/`CLOUD_HOST_REJECTED`；License安装身份、Volume与席位不变。

### `EXACT_BUILD_COMMIT_REQUIRED`

- 原因：本次源码构建没有取得真实、非零、40位小写十六进制Git commit。最常见情况是从本机快照上传而不是连接学员自己的Private GitHub仓库，或平台没有提供`RAILWAY_GIT_COMMIT_SHA`。
- 最小修法：确认源码已经提交到学员自己的Private仓库，并让Railway Service连接该仓库与确切branch后重新构建。全新GitHub Template仓库本来就不应携带`.cloud-build`；构建器会用`.student-export-manifest.json`校验受保护基线，再为本次容器生成临时来源记录。
- 禁止：不要填写全零／虚构SHA，不要把教师或内部`.cloud-build`复制进学员仓库，不要删除来源检查，也不要使用别人的commit冒充本次构建。
- 验证：在Build Logs确认记录的是这次学员仓库的确切commit；确认受保护文件改动会以`SOURCE_PROTECTED_CHANGE`停止，允许的`extensions/`改动仍能通过。随后按正常流程检查同一Service、Volume、Domain和License身份。
- 回退：此错误发生在镜像构建阶段，不应改动`/data`。回到已知成功commit并由学员批准新的Deploy；Restart不能修复缺失的源码commit。

### `STUDENT_SOURCE_CONTEXT_MISSING`

- 原因：`.student-export-manifest.json`声明的受保护文件没有进入Docker Build Context。常见原因是母版更新后没有同步刷新`.dockerignore`精确放行清单，或仓库文件缺失；这不是要求学员填写内部SHA。
- 最小修法：先核对仓库Fingerprint与获批准候选一致，再确认Manifest中每个路径在`.dockerignore`都有同名`!路径`规则。母版维护者重新生成Manifest与Docker上下文后发布新候选；学员不要自行删除Manifest条目或放宽为全仓库复制。
- 禁止：不要创建`STUDENT_SOURCE_COMMIT`、`NEXREP_INTERNAL_REFERENCE_CORE_SHA256`或`NEXREP_INTERNAL_HANDOFF_MANIFEST_SHA256`变量；不要使用全零／母版Commit冒充学员独立Commit；不要删除来源保护。
- 验证：离线运行`node --test tests/cloud-build/fresh-template-source-build.test.mjs`，确认Manifest文件全部有Docker放行规则、缺文件返回本固定码、学员Dockerfile只接受Railway Commit。真实Railway重建仍需单独批准。
- 回退：Build失败尚未启动业务进程，不应改动`/data`。保留Service与Volume，等待获批准的新母版Commit后再构建；不要用Restart代替Build修复。

### Windows换行导致的`SOURCE_PROTECTED_CHANGE`

- 原因：仓库建立时`core.autocrlf=true`把候选包字节从CRLF转换为LF，或checkout时把LF转换为CRLF。Manifest是字节级校验，因此会正确拒绝。
- 最小修法：保留旧工作副本，另用`git -c core.autocrlf=false clone <学员Private仓库URL> <新的本机目录>`取得字节精确的新副本；进入新目录后执行`git config core.autocrlf false`及`git status --short`，最后一条必须无输出。不要原地批量重写旧工作树。
- 验证：`.gitattributes`内容必须是`* -text`；重新运行Upgrade Kit `plan`或Cloud source-build。仍有冲突时按真实Core修改处理。
- 禁止：不得改Manifest、使用`git add --renormalize`、手工批量改换行或关闭Fail Closed。
- 回退：上述恢复只允许在干净工作树执行；误操作时不要继续Apply，改从上一成功Commit重新检出。

### Core Upgrade Kit固定错误码

- `CORE_UPGRADE_FROM_RELEASE_MISMATCH`：当前`.student-export-manifest.json`不是升级包声明的起始Fingerprint。停止并核对仓库/分支/版本；不要改Manifest冒充旧版本。
- `CORE_UPGRADE_OWNER_APPROVAL_MISMATCH`：输入的升级Manifest SHA与实际包不同。停止并重新从Owner批准的私有来源取得包；不要继续Apply。
- `CORE_UPGRADE_BLOCKED`及`CONFLICT:<path>`：学员修改了升级也要替换的受保护Core，或计划含删除/契约阻塞。保留学员代码，展示三方Diff并等待决定；不得自动覆盖。
- `CORE_UPGRADE_SCHEMA_MIGRATION_FORBIDDEN`：本次包改变了数据库Migration。本MVP不允许执行；不要修改历史SQL、清空数据库或只退镜像。
- `CORE_UPGRADE_RECOVERY_REQUIRED`：上次Apply留下安全Journal或事务目录。使用原升级包运行`recover`；不要手工删Journal、`.nexrep-upgrade-next`或事务目录。
- `CORE_UPGRADE_APPLY_ROLLED_BACK`：Apply遇错且已经自动恢复到起始源码。重新运行只读`plan`并保留首错；不要立即再Apply。
- `CORE_UPGRADE_ROLLBACK_FAILED`：自动恢复无法证明原文件完整。停止所有Commit/Build/Deploy，保留工作区和事务文件，由维护者只读调查。

升级计划和Apply都不得读取或修改`/data`、License、Brain、CRM、Memory、Vault、API配置、Domain或Railway资源。`extensions/`及`apps/dashboard/public/student/`保持学员版本；学员改过的`apps/dashboard/public/app.js`、而这次升级也要更换它时，计划以`STUDENT_FRONTEND_MODIFIED`停在`BLOCKED`并附中文说明（先把功能搬到`extensions/<扩展ID>/`，再把`app.js`还原成官方原版，然后重新plan），不会静默覆盖。完成后必须运行`npm run check`，确认动态新增员工/页面进入Docker Context且不允许路径仍以`SOURCE_OUTSIDE_INVENTORY`或`SOURCE_PRIVATE_PATH_REJECTED`停止。

## 回滚

第一次开发验收选择不改变Schema的Dashboard小功能。保留同一Schema的已知可用学员Commit及构建证据。
回滚须另有明确执行额度；不能自动执行。Railway原生回滚会恢复镜像及自定义变量，不能因此恢复已泄露凭据或旧信任配置；它也不等于恢复数据库。
涉及Schema变化时必须有匹配的数据恢复流程及批准，不只退镜像。

### 在Railway网页回到上一个成功Deployment

1. 先确认本次改动没有执行不可逆Schema变化；如有Schema变化，先停止并使用获批的备份恢复方案。
2. 打开学员自己的`Project → Service → Deployments`。
3. 找到最后一个已知正常且状态为`SUCCESS`的Deployment，核对时间、Deployment ID和对应Git commit/镜像身份。
4. 点击该成功Deployment行末的`⋯`，选择`Rollback`。
5. 阅读Railway确认内容后，由学员本人确认。Rollback会把当时的镜像和自定义变量恢复成一个新的活动Deployment，但不会回滚`/data` Volume中的数据库。
6. 等待新Deployment健康后，检查`/healthz`为200、Domain不变、同一Volume与License身份仍存在，再检查关键资料。异常立即停止，不继续Restart或重复Rollback。

如果菜单没有`Rollback`，通常表示旧镜像已超过当前方案的保留期；不要改用Restart冒充回退。改为从已知成功commit按新的部署批准流程重新部署。

> 截图待真实跑通后补：`Service → Deployments → 上一个SUCCESS → ⋯ → Rollback → Confirm`。

Railway官方参考：[Deployment Actions](https://docs.railway.com/deployments/deployment-actions)与[Roll Back a Bad Deploy Fast](https://docs.railway.com/guides/roll-back-bad-deploy)。

## 完成标准

新功能真正上线；原Brain ACTIVE、CRM、Memory、完整业务逻辑数据、Volume、Domain和License身份/席位保留。
记录允许发生的正常技术日志/会话或签名刷新变化，未知业务差异立即失败。不要把仅网页打开、CI通过或mock执行当完整验收。

## 一条命令的离线自检

依赖已按仓库说明准备后，在仓库根目录运行：

```powershell
npm run check
```

该命令执行TypeScript检查和离线测试，不应需要真实密码、OTP、Provider Key或Railway。不要把`db:*`、`smoke:*`、`start:*`或真实外部调用拼入这条命令。失败时保留第一条错误和exit code，做最小修复后再单独记录复验。

## 基础Cloud依赖修复

不要通过根目录npm install补齐可选媒体，也不要修改985份Core或原始锁文件来凑构建。正常Railway构建直接使用本候选Dockerfile：生成Core外安装清单 → 锁定npm ci --ignore-scripts → attest → Cloud typecheck → 既有守卫启动。

本机隔离测试需要依赖时，由Codex或Claude Code指定一个新建的临时安装目录，调用dependency-projection.mjs prepare；只在该目录使用生成的清单安装并attest，再让合成测试引用其依赖。不要向正在运行的数据库挂载测试进程。安装失败保留首错；媒体能力缺失应明确标为未安装，不能偷偷放宽许可或把完整Sales换成mock。

新的基础安装方案仅完成8项定点离线检查；此前真实Linux构建是完整参考安装方案，不能冒充本安装方案已真实构建。下一次经批准的首个Railway源构建可同时验证此项，不必先重复整套回归。
