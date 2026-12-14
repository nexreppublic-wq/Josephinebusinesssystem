# 学员系统 v2.3.3：安装、Meta 广告与 WhatsApp 销售流程指南

这份指南是给**学员的 Claude Code 或 Codex** 读的，用来带学员一步一步操作。

## 0. 给 AI 助手的规则（先读）

- **一次只带一步。** 每一步先用简单中文说明要做什么、在哪里按，等学员回报结果（或截图）再走下一步。
- **不要叫学员把秘密贴给你。** 包括密码、OTP、Token、App Secret、License Key、API Key。这些只填进网页或 Railway 变量。
- 截图前提醒学员：遮住 Email、Token、密码、Key。
- **看到固定错误码**（例如 `STUDENT_CLOUD_STARTUP_FAILED STAGE=… CODE=…`）：
  - 先照第 4 节对照表处理；
  - 表里没有的，照 `CODEX-REPAIR-GUIDE.md` 处理；
  - 不要叫学员连按 Restart、Deploy 或重试。
- **不要**删 Volume、删 Service、重新申请 OTP 来「修」问题。
- **不要**改仓库里的官方文件。新功能放 `extensions/`，规则见 `EXTENSIONS_RULES.md`。
- **按钮和栏位名称**：照网页上的原文告诉学员（下面引号里的文字就是网页上的字）。Meta 后台的名称会随语言和版本变，下面写的是英文介面的名称；找不到时请学员截图给你看。

---

## 1. 全新安装（Railway）

### 1.1 准备

- 自己的 GitHub 帐号、自己的 Railway 帐号（Hobby 方案或以上，绑好付款方式）。
- 能收信的 License 授权 Email。
- 老师给的 Private 范本仓库（Template）的使用权限。

### 1.2 建自己的 Private 仓库

1. 打开老师给的范本仓库 → **Use this template → Create a new repository**。
2. Owner 选自己的帐号；可见度改成 **Private**（不要用 Public，也不要用 Fork）。
3. 建好后，在仓库首页确认显示 **Private**。

### 1.3 建 Railway Service（顺序很重要：先设定好，**最后**才连仓库）

1. Railway → **New Project → Empty Project**，再加一个**空的 Service**。这一步先**不要**选 GitHub 仓库。
2. Service → **Settings**，下面每一栏改完都要按该栏的 **✓** 保存：
   - Region：**Singapore**
   - Replicas：**1**
   - Memory 上限：**2 GB**（不能更低，否则第一次开机可能停在 `STORAGE_DATABASE_OPEN`）
   - Serverless：**OFF**
   - Restart policy：**NEVER**
   - Healthcheck path：`/healthz`，timeout：**300** 秒
3. **Volume**：在 Service 方块上按右键 → **Attach volume**，挂载点填 `/data`（要一字不差）。不要用 Railway 数据库代替。
4. **网域**：Settings → Networking → **Generate Domain**，Port 填 **8080**。把完整网址复制下来，例如 `https://xxxx.up.railway.app`。
5. **Variables**：只加这两个。
   - `CLOUD_OWNER_SETUP_EMAIL`：你的 License 授权 Email。
   - `PREVIEW_PUBLIC_ORIGIN`：第 4 步的网址，只到网域，后面不加 `/`，也不加路径或参数。
   - 不要加 OpenAI、Meta、WhatsApp 相关变量，也不要加 `DATABASE_URL`、`STUDENT_SOURCE_COMMIT` 或任何 `NEXREP_INTERNAL_*`。
6. **连仓库（等于第一次部署）**：Settings → Source → Connect Repo → 选 1.2 的仓库，分支 `main`。
   - GitHub 问授权范围时，选 **Only select repositories**，只勾这个仓库。
   - 连上后可能马上开始 Build。打开 **Deploy Logs** 看。
   - 失败时：记下第一条固定错误码，**不要重试**。

### 1.4 第一次开机：验证 Email、建立帐号

1. 打开你的网址，系统会带你到 `/setup`。
2. 「1. 验证您的授权邮箱」：按「**发送邮箱验证码 / Send code**」，**只按一次**。
3. 收信后，把 6 位验证码填进「邮箱中的6位验证码」，按「**验证邮箱和License / Verify**」。
   - 验证码 10 分钟内有效，不要给任何人看。
   - 验证成功后会显示「邮箱和License已验证，请在5分钟内设置账号。」
4. 「2. 设置负责人账号」（要在 5 分钟内完成）：
   - 登录名：3–64 位英文字母、数字、点、横线或下划线。
   - 新密码：至少 16 个字符，另外再输入一次。不要用 Gmail、GitHub、Railway 等其他网站的密码。
   - 按「**保存账号并登录 / Save and sign in**」。
5. **浏览器问要不要储存帐号密码时，选「不储存」（Never / 不要）。** 否则之后浏览器会把这组帐号密码自动填进别的栏位（例如 Meta 设定页的 Token 栏），造成储存失败或存错。
6. 如果设置中途被打断：重新整理页面，照页面上「恢复被中断的设置」的说明做。**不要**删 Volume。

### 1.5 License 与 Dashboard

- `/license` 显示 `ACTIVE` 和 `LICENSED_BUSINESS_READY` 就是完成了。按页面上的 **Open Dashboard** 进 Dashboard。
- 之后**不要**再申请验证码，也不要再激活。

### 1.6 公司大脑（Company Brain）

1. 左侧「公司大脑」→「导入 Company Brain」→ 选你的 Portable Company Brain V1 JSON 档 →「导入并验证」。
2. 「开始人工复核」→ 勾选确认 →「确认此 DRAFT」。
3. 勾选授权 →「启用确切版本」。看到「Company Brain 已启用」。
4. Meta 和 WhatsApp 都要等公司大脑启用后才能设定。

### 1.7 OpenAI

- 「设置」→「连接 / 集成」→「连接 OpenAI」，贴上你自己的 API Key →「安全保存 API Key」→「测试连接」。
- 测试连接可能会产生一点费用，先确认你的 OpenAI 预算。

### 1.8 确认资料会保存

1. 随便建一笔无害的测试资料。
2. Railway → **Restart**，只按一次。
3. 重新登录，确认测试资料、公司大脑、License 都还在。

---

## 2. Meta 广告设定全流程

**先知道：**

- 系统**只会建立 PAUSED（暂停）的广告**，不会花钱。
- 要开始投放，必须由你在 Meta Ads Manager 检查后，自己把三层开关打开（见 2.13）。
- 每一个要建到 Meta 的对象，都要你逐个批准。

### 2.1 在 Meta 准备 App

1. 到 Meta for Developers（developers.facebook.com）→ My Apps → **Create App**，类型选 **Business**，连到你的企业（Business portfolio）。
2. 在 App 的设定页记下 **App ID** 和 **App Secret**。App Secret 只填到网站上，不要贴到聊天里。

### 2.2 建系统用户（System User）

1. 打开 Meta Business Settings（business.facebook.com/settings）→ Users → **System users** → **Add**。
2. 名称自己取，角色选 **Admin**。
3. 记下这个系统用户的名字，2.4 核对 Token 时会用到。

### 2.3 分配资产给系统用户（一定要有「广告」权限）

在这个系统用户上按 **Assign assets**：

- **Ad accounts**：选你的广告账户，打开 **Manage ad account**（完整控制）。
- **Pages**：选要投广告的专页，打开含 **Ads / 建立广告** 的权限。
- **Apps**：选 2.1 的 App。

专页没有分配「广告」权限，之后建 Ad 会被挡或被 Meta 拒绝（见第 4 节 `1885499`）。

### 2.4 生成 Token，并用 Access Token Debugger 核对

1. 在同一个系统用户上按 **Generate new token**，App 选 2.1 的 App。
   - 有效期：Meta 会让你选 60 天或永不过期（Never）；有些企业只能选 60 天。
   - 选 60 天时，记下到期日，到期前在 2.5 的页面换新 Token，换完只重新做 2.7 Verify；完成草稿批准后，在下一个 Stage 前依 2.12 Enable。
2. 权限（scope）**6 个都要勾**：
   - `ads_management`
   - `ads_read`
   - `business_management`
   - `pages_show_list`
   - `pages_read_engagement`
   - `pages_manage_ads`
3. 复制 Token。Token 只贴到网站上，不要贴到聊天里，也不要截图。
4. 打开 Access Token Debugger（developers.facebook.com/tools/debug/accesstoken），贴上 Token 按 **Debug**，核对两件事：
   - 「User」那一栏是 2.2 建的**系统用户**，不是你的个人帐号，也不是别的系统用户；
   - **Scopes** 里有上面 6 个权限。
5. 少任何一个就重新生成 Token，不要先拿去用。

### 2.5 在网站贴凭证

1. Dashboard「设置」→「连接 / 集成」→「打开私有 Meta / WABA 设定」（网址 `/owner/channel-setup`）→「Meta Ads READ setup」，会到 `/owner/meta-ads-setup`。
2. 照下面填：

   | 栏位 | 填什么 |
   |---|---|
   | Meta Ads App ID | 2.1 的 App ID |
   | Business ID | Business Settings → Business info 里的企业 ID |
   | Ad Account ID | 广告账户 ID（Ads Manager 左上角账户名称下的数字） |
   | Graph API version | 保留预设值 |
   | Expected currency | 你广告账户的币别（Ads Manager → 账户设定可看到） |
   | Expected timezone | 你广告账户的时区 |
   | Meta Ads App Secret | 2.1 的 App Secret |
   | System User access token with ads_read | 2.4 的 Token |

3. 按「**Save encrypted credentials (remain OFF)**」。存好后所有能力仍是关闭。
4. 这一页的 Token 栏如果被浏览器自动填入你的 Dashboard 密码，先清掉再贴 Token（见第 4 节）。

### 2.6 开 READ（只读）

- 同一页，在「Type ENABLE META ADS READ」那一格**照打** `ENABLE META ADS READ`，按「**Enable READ-only access**」。

### 2.7 开 WRITE（受控写入，只建 PAUSED）

到 `/owner/meta-ads-write`（「广告中心」→「安全开关与逐项批准队列」）。**现在只做前两步，写入保持 OFF**：

1. **Save limits**
   - 「Daily budget ceiling (MYR)」：每日预算上限，要大于或等于 2.9 的「正式每日预算」。
   - 「Daily write count limit」：每天最多建几个对象。本轮中英文共 6 个对象，**填 6**；不得高于课堂批准的值。
   - FAILED 后重建的对象会**重新计次**。当天次数用完就等隔天，不要自己调高超过课堂批准的值。
   - 照打 `CONFIGURE META ADS CONTROLLED WRITE` →「**Save limits and keep OFF**」。
2. **Verify**：按「**Verify ads_management with one GET**」。

**先不要 Enable。** 等 2.8 批准 Ads Setup Package、2.9 存好 Revision、2.10～2.11 生成并批准草稿后，在 2.12 的第一个 Stage 之前才 Enable。

要马上停：按「**Emergency OFF now**」。

**换了 Token 之后，写入开关会自动关掉。** 要重新做一次 Verify，并在下一个 Stage 前再 Enable。

### 2.8 先让 AI 广告投手做「Ads Setup Package」，并批准

- 草稿要以一份**已批准**的广告设定方案为基础。
- 在 Dashboard 请 AI 广告投手做这次广告的设定方案，然后到「审批」批准它。
- 批准后，它会出现在广告设定页的「已批准Ads Setup Package」选单里。

### 2.9 广告设定：每一格去哪找

到「广告中心」→「广告设定与双语草稿」（网址 `/owner/meta-ads-settings`），在「1. 账户广告设定」填写：

| 栏位 | 去哪找／怎么填 |
|---|---|
| Ad Account ID | 和 2.5 同一个 |
| Landing Page URL | 广告要带去的网页，`https://` 开头 |
| Pixel ID／Pixel名称 | Events Manager → 你的 Pixel（Dataset）→ 设定，名称照抄 |
| 中文Creative ID／中文Creative名称、英文Creative ID／英文Creative名称 | 见下方「怎么取得 Creative ID 和名称」。**名称必须和 Meta 上完全一致**，空格、大小写、标点都算 |
| 年龄下限／年龄上限 | 18–65；上限不能小于下限 |
| 性别 | 全部／男性／女性 |
| 正式每日预算／Campaign (MYR) | 这个 Campaign 每天的预算，不能超过账户硬上限 |
| 账户硬上限／Campaign (MYR) | 你允许的最高每日预算 |
| 命名模板 | 见 2.14 |
| 地点 | 每行一个，格式 `key\|名称\|纬度\|经度\|半径km`。key 用小写英文、数字或 `-`；半径 1–80 公里；可写多行。例：`kl-centre\|吉隆坡市中心\|3.1478\|101.6953\|15` |
| 包含／排除 Custom Audience | 每行 `ID\|名称`，可以留空。ID 和名称在 Ads Manager → Audiences |
| 账户额外禁用词 | 每行一个；系统本身的禁用词会一直生效 |
| 广告主身份 ID／付款方身份 ID | 先按「**从现有广告组读取建议值（只读 GET，不保存）**」，系统会从你账户里现有的广告组读出来，填进空白的格子。核对后再存。读不到时见下方「新账户没有广告组时」 |

**怎么取得 Creative ID 和名称**（中文、英文各做一次）：

1. 在 Ads Manager 找到用这个素材的广告，复制它的 **Ad ID**。
2. 打开 Graph API Explorer（developers.facebook.com/tools/explorer），右边选 2.1 的 App。
3. 用 GET 查：`<AD_ID>?fields=id,name,creative{id,name}`（把 `<AD_ID>` 换成第 1 步的数字）。
4. 只填结果里 `creative` 底下的 **`id`** 和 **`name`**。
   - **不是** Ad ID，**不是** 广告名称，也**不是**图片／影片素材的 ID。
5. 核对这个广告带去的网址，要和上面「Landing Page URL」是同一个网页。

**新账户没有广告组时**（读取建议值读不到广告主／付款方）：

1. 在 Ads Manager 建一个广告系列和广告组，在广告组填好「广告信息公示」里的「广告主和付款方」。
2. 先把 Campaign 和 Ad Set 的投放开关**关掉**，再按「发布」。
   - 这样它会以 PAUSED（暂停）状态真正建立，有数字的 Ad Set ID，不会花钱。
   - 没发布的草稿在 Meta 上不算存在，读不到。
3. 回到这一页按「从现有广告组读取建议值」。

（已建立的广告组，也可以用 Graph API Explorer GET `act_<广告账户ID>/adsets?fields=regional_regulation_identities` 读，结果一样。）

另外两个只读检查（都不会存档）：

- 「**检查 Token 属于哪个系统用户、有没有专页权限（只读 GET，不保存）**」：确认 Token 属于 2.2 的系统用户、专页有广告权限。
- 页面上方「Token 属于：…」会显示 Token 的拥有者。

全部填好后，照打 `SAVE ACCOUNT AD SETTINGS` →「**GET核验并保存新revision（Write仍OFF）**」。

- 系统会先用只读 GET 核对每个资产都属于你的账户，才存成一个新的 Revision。
- 有错时页面会显示是哪一格、什么原因，你刚填的值会保留。

### 2.10 生成草稿

在「2. 已批准package → 双语草稿」：

1. 选「已批准Ads Setup Package」。
2. 填「本轮Owner批准预算上限／Campaign (MYR)」。
3. 填「开始时间（ISO 8601）」「结束时间（ISO 8601）」，格式像 `2026-11-20T09:00:00+08:00`。
   - **开始时间要设在你预计全部建完（6 个对象都批准完）之后。** 草稿生成后开始时间就固定了，Stage 时开始时间必须还没到。
4. 照打 `GENERATE BILINGUAL PAUSED DRAFTS` →「**生成中文＋英文草稿（不会调用Meta）**」。

### 2.11 批准草稿

- 在草稿那一列照打页面显示的整串确认字（`APPROVE BILINGUAL PAUSED DRAFTS` 加草稿编号）→「**Approve this bilingual draft set**」。

### 2.12 6 个对象逐个 Stage 与批准

- **第一个 Stage 之前**：回到 `/owner/meta-ads-write`，照打 `ENABLE PAUSED META ADS WRITE` →「**Enable controlled PAUSED writes**」。
- 中文、英文各有 Campaign → Ad Set → Ad 三个对象，共 6 个。
- **每个对象**都要做两步，而且要**照顺序**：同一种语言要等 Campaign 显示 VERIFIED，才做 Ad Set；Ad Set 显示 VERIFIED，才做 Ad。
  1. **Stage**：在广告设定页，草稿那一列照打页面显示的确认字（例如 `STAGE U4B PAUSED CAMPAIGN_CREATE <草稿编号> ZH`），按「**Stage CAMPAIGN_CREATE**」（Ad Set 是 `ADSET_CREATE`，Ad 是 `AD_CREATE`）。
  2. **批准**：到 `/owner/meta-ads-write` 的「Owner approval queue」，照打该列的确认字（`APPROVE PAUSED META WRITE <编号>`），按「**Approve and execute once**」。
- Stage 后的授权 14 分钟内有效，过期要重新 Stage。
- 每一步看到结果（VERIFIED，或错误码）再走下一步。失败时先看第 4 节，不要连按。

### 2.13 开始投放：你自己在 Ads Manager 打开

1. 6 个对象都 VERIFIED 后，到 Meta Ads Manager 检查：名称、预算、地点、受众、素材、链接、广告主和付款方、竞价方式。
2. 确认无误后，**你自己**把三层开关打开：**Campaign → Ad Set → Ad**。系统不会替你打开。
3. 从打开那一刻起开始花钱，费用由你的广告账户支付。

### 2.14 命名模板

可用的代号：

| 代号 | 会变成 |
|---|---|
| `{date}` | 生成草稿那天，例如 `20261120` |
| `{location}` | 第一个地点的名称 |
| `{language}` | `ZH` 或 `EN` |
| `{conversion}` | `WEBSITE` |
| `{object}` | `Campaign`、`AdSet` 或 `Ad` |

- 一定要含 `{language}` 和 `{object}`，否则存不了。
- 不能留下不认识的 `{…}`；名称最长 255 字。
- 范例：`{date}_{location}_{language}_{object}` → `20261120_吉隆坡市中心_ZH_Campaign`。

---

## 3. WhatsApp 销售流程设定

位置：「销售中心」→「WhatsApp AI 销售流程」。

**先知道：**

- 流程只决定 WhatsApp AI **怎么带对话**。
- 价格、日期、地点等**事实**只来自公司大脑；流程里不接受价格或金额。
- 跟进只在客户再次传讯息时生效，系统不会主动发讯息。

**最重要的一点**：流程里要 AI 推进到的每一步，公司大脑都要有对应资料，AI 才推得下去。

- 例如：可预约的日期／时段、价格、报名或下单方式、地点、付款方式（依你的行业）。
- 公司大脑缺资料，AI 会停在那一步，或转给真人。

### 3.1 各栏位写法

| 栏位 | 写法 | 限制 |
|---|---|---|
| 模式 | 直接成交型／问答引导型／预约型／自己设定 | — |
| 名称 | 唯一必填的一格 | — |
| 说明（选填） | 用一般文字写你希望 AI 怎么带对话 | 不能有金额 |
| 阶段（选填） | 每行一个阶段：`目标 \| 问题；问题` | 最多 20 行；每行最多 10 个问题，问题之间用「；」分开 |
| 不免费教的内容（选填） | 每行一项 | 最多 30 行 |
| 最多跟进次数 | 0–5 的整数 | — |
| 一律转真人（选填） | 每行一项：`说明: 关键词, 关键词` | 最多 30 行；关键词 2–40 个字，用逗号分开；没有冒号时，整行会自动拆成关键词 |

- 任何一格都**不能有金额**（例如 RM100、$50、100元），也不能有程式格式（例如 `{"`、`[{`、```` ``` ````）。
- 有问题时页面会说是哪一格、第几行、什么原因，照着改就好。
- 格子里的**灰色字**只是范例，不会存入。
- 按「**填入这个模式的示例**」会把范例**真的填进**空白的格子。这时按储存，范例就会被存进去。一定要先检查，改写成你自己的业务再存。

### 3.2 储存与启用

1. 「储存草稿」：只会建立草稿。
2. 「预览」→「人工批准」→「启用」：三步分开做。
3. 公司大脑换新版本后，要「按新的公司大脑重新确认流程」。

### 3.3 范例（通用，请换成你自己的业务）

**美容院预约（预约型）**

```
阶段：
了解需求 | 想做哪一种护理？；以前做过类似的护理吗？
推荐方案 | 想要比较放松的，还是重点改善的？
预约时段 | 哪一天、哪个时段方便？
确认资料 | 方便留下名字和联络电话吗？
一律转真人：
客诉: 投诉, 不满意, 过敏
退款: 退款, 退钱
```

公司大脑要有：护理项目与价格、可预约的日期与时段、店址、付款方式、取消规则。

**课程报名（问答引导型）**

```
阶段：
了解目标 | 你想学这个是为了什么？；目前大概是什么程度？
介绍课程 | 想先听课程内容，还是上课方式？
报名方式 | 想报哪一个梯次？
不免费教的内容：
完整的操作步骤
一律转真人：
团体报名: 公司报名, 团体, 发票
```

公司大脑要有：课程内容、开课日期或梯次、上课地点或网址、价格、报名与付款方式。

**产品下单（直接成交型）**

```
阶段：
确认需求 | 是自己用还是送人？；需要几份？
推荐产品 | 比较在意哪一点？
下单 | 送货地址在哪一区？
一律转真人：
大量订购: 批发, 大量, 代理
售后: 坏了, 退货, 换货
```

公司大脑要有：产品与规格、价格、库存或出货时间、运费与送货地区、付款方式、退换货规则。

---

## 4. 常见错误对照表

| 看到 | 原因 | 怎么做 |
|---|---|---|
| Ad Set 被 Meta 拒绝，subcode `1815857`（使用竞价策略时必须提供竞价金额） | CBO 竞价策略和 `bid_amount` 不相容。这是旧版系统的问题，v2.3.3 已修正，本版不应出现 | 不要自己在 Ads Manager 改竞价。确认网站是 v2.3.3 封印版、草稿是用这一版重新生成的；仍出现就把错误码交给老师 |
| Ad 被挡（`U4B_TOKEN_PAGE_SCOPE_REQUIRED`、`U4B_PAGE_ADVERTISE_PERMISSION_REQUIRED`），或被 Meta 拒绝，subcode `1885499`（缺少公共主页广告主管权限） | Token 所属的系统用户在专页上没有「广告」权限，或 Token 缺 `pages_manage_ads` | 照 2.3 把专页分给 Token 所属的系统用户并开「广告」权限；或照 2.4 重新生成 Token（6 个权限）并用 Debugger 核对 → 2.5 重新贴 → 2.7 Verify → 存新 Revision → Stage 前再 Enable。被系统挡下的：修好后重新 Stage 同一个 Ad。已被 Meta 拒绝（FAILED）的：照下面「某个对象 FAILED」那一行重建 |
| Ad Set 被 Meta 拒绝，subcode `3858634`（缺少广告主） | 没填广告主／付款方 | 2.9 按「从现有广告组读取建议值」或自己填 → 存新 Revision → 重新生成草稿 |
| 写入开关突然是关的 | 换过 Token，写入开关会自动关 | 2.7 重新 Verify；下一个 Stage 前再 Enable（2.12） |
| 某个对象 FAILED | 这份草稿不能重试 | 照错误原因修好 → 存新 Revision → 重新生成草稿、重新批准 → 从 Campaign 重建 |
| `…ALREADY_CLAIMED` | 同一个批准按了两次，第一次已经在处理 | 不用理。等结果出来，看队列里的状态 |
| 储存设定失败，或 Token 栏出现奇怪的字 | 浏览器自动填入了 Dashboard 的帐号密码 | 清掉那一格，重新贴正确的值；浏览器问储存密码时选「不储存」 |
| `CLOUD_HOST_REJECTED` | `PREVIEW_PUBLIC_ORIGIN` 和真实网址不同，或网域在连仓库之后才产生 | 核对 1.3 第 4、5 步；改变量后部署一次。不要连按 Restart |
| 第一次开机停在 `STORAGE_DATABASE_OPEN` | Memory 低于 2 GB | 把 Memory 改成 2 GB 后部署一次 |
| 收不到验证码 | 冷却时间或寄信上限 | 等 60 秒后再申请；每小时最多 3 次 |

---

## 5. 绝对不要

- 不要把仓库改成 Public，不要用 Fork。
- 不要把密码、OTP、Token、App Secret、License Key、API Key 放进 Git、聊天或截图。
- 不要删 Volume、删 Service、重新 OTP 来修问题。
- 不要在 Ads Manager 以外的地方打开广告投放；系统只建 PAUSED。
- 不要在仓库根目录跑 `npm install`。
