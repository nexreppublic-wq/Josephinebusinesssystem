# 10/29 V7 学员现场云端上线操作卡

目标：每位学员使用自己的 GitHub Private 仓库和自己的 Railway Hobby Workspace，建立一套独立的 AI Business System。全程不连接 WABA，不共用老师的 Service、Volume、数据库、Domain 或凭据。

预计从取得母版到 Dashboard 打开约 **35–55 分钟**；Company Brain Review/Activate 另预留 **10–15 分钟**。只按一次 Deploy、一次 OTP；结果不明时先停下看第一条固定错误码。

## 课前由 NexRep 完成

1. 把学员 GitHub 用户名以 **Read** 角色加入获批准的 Private Template。
2. 确认该学员的 Student License entitlement 有一个可用 Cloud 席位。
3. 只提供 Private Template 页面链接；不收学员密码、OTP、API Key 或 Railway Token。

## A. 复制到学员自己的 Private GitHub（3–5 分钟）

1. 学员登录自己的 GitHub。
2. 打开老师提供的 Private Template 页面。
3. 点击 **Use this template → Create a new repository**。
4. **Owner** 选择学员自己的 GitHub 帐号；Repository name 可填 my-ai-business-system。
5. GitHub可能默认 **Public**；必须主动把 Visibility 改为 **Private**，再点击 **Create repository**。
6. 确认新页面左上角显示的是“学员帐号 / 新仓库名”，不是 NexRep Organization；不要点 **Fork**。
7. 记录默认分支最新 Commit 的短 SHA。老师确认复制成功后可移除学员对母版的 Read 权限；学员自己的仓库不受影响。

停止条件：没有 **Use this template**、只能 Fork、Owner 不是学员本人或新仓库不是 Private。不要继续 Railway。

## B. Railway 帐号与空项目（3–5 分钟）

1. 登录学员自己的 Railway，进入自己的 Workspace。
2. 确认计划为 **Hobby**，付款状态正常。Hobby 为 US$5/月并包含 US$5 月度用量；超出部分由学员自己的帐号承担。
3. 点击 **New Project → Empty Project**。不要选择老师或其他学员的既有 Project。
4. 在 Canvas 点击 **+ New → Empty Service**，名称填 student-business-system。

停止条件：页面显示老师 Workspace、要求升级到未批准方案、或 Project 中已有不明数据库/Service。

## C. 首次部署前设置 Service（8–12 分钟）

在空 Service 的 **Settings** 中逐项设置：

1. **Region**：Singapore（asia-southeast1-eqsg3a）。
2. **Replicas**：1。
3. **Memory ceiling**：至少 **2 GB**。Fresh PGlite 首次初始化在 0.5 GB 和 1 GB 已被 Railway 终止；Railway 按实际用量计费，不是按上限全部收费。
4. **Custom Build Command**：保持空白。不要把启动命令填在这里；构建使用仓库根目录`Dockerfile`。
5. **Custom Start Command**：node --import tsx deploy/railway/start.mjs。
   输入后点击字段右侧 **✓** 保存；看不到已保存值就停止。
6. **Healthcheck Path**：/healthz；Timeout：300 seconds。每个字段输入后点击右侧 **✓** 保存。
7. **Restart Policy**：NEVER；不得设 Cron。
8. **Serverless**：保持关闭。
9. **Networking → Generate Domain**，端口填 8080。复制完整 HTTPS Origin，不要末尾斜线。

在 Project Canvas 对`student-business-system`服务方块点击右键：

10. 点击 **Attach volume**，Mount Path 填 /data。
11. 选择 Hobby 当前支持的最小容量（至少 1 GB）；不要创建第二个 Volume。

停止条件：Region 不是 Singapore、Memory 不能到 2 GB、Volume 不能挂载到 /data、或 Railway 准备自动连接不明数据库。

## D. 填学员自己的变量（3–5 分钟）

进入 Service → **Variables**，只填：

- NODE_ENV=production
- STUDENT_RUNTIME_MODE=RAILWAY_CLOUD_V1
- CLOUD_OWNER_SETUP_EMAIL=<学员获授权的常用 Email>
- PREVIEW_PUBLIC_ORIGIN=https://<刚生成的学员域名>

PORT、Railway Project/Environment/Service ID 与 Volume mount path 由 Railway 注入。OpenAI、Meta、WhatsApp/WABA 先留空。不要把密码、OTP、License 私钥或老师凭据放进 Variables。

## E. 连接学员仓库并部署（10–20 分钟）

1. Service → **Settings → Source → Connect Repo**。
2. GitHub App可能默认 **All repositories**；必须主动选择 **Only select repositories**，只选学员刚建立的 Private 仓库。
3. 选择默认分支，Root Directory 保持仓库根目录；Dockerfile path 为 Dockerfile。
4. 打开Source/Deploy设置，把默认开启的 **Auto deploys when pushed to GitHub** 关闭；课堂中的Commit、Push与Deploy必须分别由学员批准。
5. 核对 Build 来源显示学员仓库与刚记录的 Commit。
6. 连接源码后 Railway 通常会建立第一个 Deployment；若页面只显示待应用变更，点击一次 **Deploy**。不要连按。
7. 打开 **Deployments → 当前 Deployment → View Logs**。Build 完成后等待 /healthz 通过，最长按 300 秒 Health timeout 观察。

停止条件与处理：

- EXACT_BUILD_COMMIT_REQUIRED：Source 必须是真实 Git Commit；重新核对仓库/分支，不要上传解压目录代替 Git。
- STUDENT_SOURCE_CONTEXT_MISSING：母版Docker上下文与Manifest不一致；不要填写任何`NEXREP_INTERNAL_*`或`STUDENT_SOURCE_COMMIT`，停止并使用获批准的新母版候选。
- 日志停在 STORAGE_DATABASE_OPEN 或出现 INSUFFICIENT_MEMORY_FOR_FIRST_INIT：先核对 Memory 为 2 GB；不要删 Volume。
- 502/Health 失败：进入 **Deployments → 当前 Deployment → View Logs**，只记录第一条固定 STAGE/CODE。不要自动重试。
- GitHub 仓库看不到：GitHub App 改为 **Only select repositories** 并只加入学员仓库；不要向老师仓库申请 Write。

## F. License、首次 Owner 与登录（5–10 分钟）

1. 打开 https://<学员域名>/setup。
2. 页面显示的 Email 必须是学员获授权 Email。点击一次 **Send code / 发送邮箱验证码**。
3. 学员本人到 Email 收件箱取 OTP，输入并点击一次 Verify。
4. 验证成功后，在 5 分钟内建立本安装专用 Owner username 与 **16–128 位**独立密码，点击一次 **Save and sign in**。
5. 进入 /license。只有页面同时显示 **Cloud license active**、ACTIVE 与 LICENSED_BUSINESS_READY 时，点击 **Open Dashboard**。
6. 以后登录网址为 https://<学员域名>/auth/login。

停止条件与处理：

- OTP 没收到：先等 1 分钟并查垃圾邮件；不要连续点击。记录页面固定错误码/冷却状态。
- Devices 2/2：停止，由 Owner 在 License 后台核实旧设备后决定是否 Release；不得重建身份绕过席位。
- 已显示 License ACTIVE：只点 **Open Dashboard**；不要重新 Request code、Verify 或 Activate。
- 保存 Owner 失败：不要第二次乱按、不要清空 Volume；记录固定错误码交给 Codex、Claude Code 或老师。

## G. Dashboard 与 Company Brain（10–15 分钟）

1. Dashboard 打开后确认四位员工存在：营销经理、品牌大使、广告投手、销售顾问。
2. 导入学员自己的 Company Brain。
3. 依次完成 **Validate → Human Review → Activate**。
4. 当天不接 WABA；Meta/WhatsApp 保持 OFF。
5. OpenAI Key 只由学员稍后在自己的安全设置中连接；课堂未批准前不做付费员工 Run。

## 上线完成标准

- GitHub 仓库属于学员且为 Private。
- Railway Project/Service/Domain/Volume 都在学员 Workspace。
- Service 为 Singapore、1 replica、2 GB memory ceiling、Restart NEVER。
- /healthz 正常，Owner 能登录 Dashboard，License 为 ACTIVE。
- /data Volume 保留；不得以 Restart、Rollback 或修故障为理由删除 Volume。

Rollback 不是 Restart。代码部署失败时，Railway 路径为 **Project → Service → Deployments → 上一个成功 Deployment → … → Rollback/Redeploy**，必须先由学员确认。涉及数据库变化时还必须使用对应的完整 Volume 备份。

