# Student Cloud 学员系统说明书

状态：v2.3＋U22基线已于2026-10-31完成方案D真实Railway、Owner登录、Company Brain、OpenAI与Meta Ads READ验证。Owner确认本次PASS的Lumora JSON来自当前Preparation Portal，Import → Review → Activate真实PASS。U4 Meta Ads Write方案D2已真实完成账户广告设定保存与资产GET核验（`U4B_ACCOUNT_SETTINGS_SAVED_VERIFIED`，Revision 1）；Ads Setup Package、6个`PAUSED`对象及花费为0仍在验证中，尚未完成前不得写成完整Meta Write PASS。非技术人员仅依AI军师指南的实走由Owner豁免；WABA真实验证仍为`NOT RUN`。本文不包含任何老师、学员或客户的账号、号码、Token、OTP或业务资料。

## 给学员的AI先读

回答学员问题前，先读本文件、仓库根目录`AGENTS.md`和`CODEX-REPAIR-GUIDE.md`。如果学员准备把Token、密码、OTP、App Secret、License Key或完整截图贴给AI，先阻止；私密值只能由学员本人直接填入自己系统的Vault页面。

v2.3.3：全新安装、Meta广告（系统用户→Token→READ→WRITE→广告设定→6个PAUSED对象）和WhatsApp销售流程的逐步操作，照`docs/deployment/STUDENT_SETUP_GUIDE_V233_ZH.md`带学员一步一步做。

## 正确上云顺序

1. 从获授权的Private Template复制到自己的Private GitHub仓库。
2. 在自己的Railway先建立Empty Service、`/data` Volume，并在`Service → Settings → Networking`点`Generate Domain`（Port `8080`）。把这个HTTPS origin保存为`PREVIEW_PUBLIC_ORIGIN`；**这一步要在Connect Repo和首次Build之前完成**。
3. 再连接自己的Private GitHub仓库，完成Build和首次启动；随后完成Email OTP、Owner账号和Dashboard登录。
4. **先换好最终自定义domain。**
5. 确认新domain能登录、`/healthz`正常。
6. **最后才连接Meta Ads和WhatsApp。** 域名没定案前不要保存渠道凭据。

每位学员拥有自己的GitHub、Railway Project、Service、Domain、Volume、数据库及Vault。系统不是共用NexRep SaaS。

## 更换自定义domain：只做这4步

1. Railway Service的Domain画面添加Custom Domain；端口填`8080`，等Railway与DNS都显示正常。
2. Service的Deploy设定确认`Draining = 30 seconds`、`Overlap = 0`。
3. Variables把`PREVIEW_PUBLIC_ORIGIN`改成新HTTPS origin，例如`https://app.example.com`；只有origin，不加路径、查询或尾部内容。
4. 点`Apply N changes`，再点`Deploy Changes`。新部署ACTIVE后只用新domain登录。

不要在同一次操作连接Meta/WABA。域名改变后，旧渠道Vault不会自动迁移；须在新domain下重新保存，且仍保持OFF。

## 课堂最常见的8个坑

1. **Healthcheck打错：** 必须是`/healthz`，不是`healthz`、`/health`或`/livez`。
2. **GitHub App装错：** 用学员自己的GitHub账号，选`Only select repositories`，只授权自己的Private仓库；不要选老师仓库或`All repositories`。
3. **Volume路径错：** 在Service方块使用`Attach volume`，挂载点精确为`/data`；不要新建Railway数据库来代替。
4. **Start Command填错格：** Custom Start Command在Deploy区，值为`node --import tsx deploy/railway/start.mjs`；不要填入Custom Build Command或Pre-deploy Command。填完按`✓/Save`。
5. **首页一直转：** 首次启动等30秒，只刷新一次。仍转或出现502/503就停止，记录第一个固定错误码，通知讲师；不要连按刷新。
6. **Auto deploy没有真正关闭：** 在`Service → Settings → Source`必须看到`Auto deploy is disabled`。GitHub Push不等于批准部署。
7. **只Apply没Deploy：** 变量或设定修改后，先`Apply N changes`，再明确点击`Deploy Changes`；两者不是同一步。
8. **REQUEST_REJECTED：** 先确认网址和当前步骤，关闭重复页面，用无痕窗口从当前正式domain重新登录。不要反复发OTP或提交密码；仍失败就通知讲师。

如果页面显示`CLOUD_HOST_REJECTED`，代表当前网址与服务器已批准的`PREVIEW_PUBLIC_ORIGIN`不一致。不要继续OTP、不要伪造Host、不要反复Restart。讲师先核对Railway Domain的Port是`8080`、变量是完整HTTPS origin；如需改变量，必须由Owner批准一次`Deploy Changes`。下次新装要遵守“先Generate Domain，再Connect Repo”的顺序。

## 连接Meta Ads与WhatsApp

连接前必须完成自定义domain，并使用学员自己的Meta Business、App、广告账户、WABA及Phone Number。老师的号码、Owner ID、Token、模板或Business不得出现在学员系统。

详细步骤：

- AI逐步指导与安全边界：`docs/deployment/U22_AI_ADVISOR_GUIDE_20261030.md`
- 手机操作卡：`docs/deployment/U22_STUDENT_CHANNEL_SETUP_CARD_20261030.md`

共同规则：

- Meta READ、Meta Write和WABA全部默认OFF。
- Meta READ保存后看到`CONFIGURED / OFF`即表示加密保存成功。当前候选会把非秘密ID输入框也清空；不要因此重复保存，只有要更改设定时才重新填完整表单。
- “保存”只表示加密写入学员自己的Vault，**不等于启用**。
- 只做Meta READ、不打算建广告时，只申请`ads_read`，System User对广告账户只给`ANALYZE`。
- v2.3.3要用Meta广告写入（建PAUSED广告）时，System User要有广告账户完整控制（Manage ad account）和专页的广告权限，Token一次勾6个权限：`ads_management`、`ads_read`、`business_management`、`pages_show_list`、`pages_read_engagement`、`pages_manage_ads`。生成后用Access Token Debugger核对Token属于这个System User、6个权限都在。步骤见`STUDENT_SETUP_GUIDE_V233_ZH.md`第2节。
- 为每套学员系统建立专用System User，不与其他网站或自动化共用；把目标App／开发应用和广告账户都分配给它，完成分配后刷新Meta后台再生成Token。共用System User或Token会让一次撤销／轮换同时影响其他系统。
- System User Token优先选择Meta推荐的60天受限Token，记录到期日并及时轮换。永久Token可能存在，但部分Business会强制60天，不能保证每位学员都能选择。
- WABA与Meta Write必须逐项Owner批准；WABA尚未完成REAL验证，启用前必须先通知讲师。Meta Write只能创建`PAUSED`对象，并同时受账户上限、系统控制上限、本次批准上限及每天写入次数限制。
- WABA当前只订阅`messages`。Webhook验证通过后，还要由学员本人把App订阅到自己的WABA一次：在Meta Graph API Explorer用同一个System User Token送`POST /<WABA-ID>/subscribed_apps`，回`{"success":true}`才算完成；本系统不会自动做，没做Meta就不会送来客户消息。当前U22手动流程未证明支持官方Coexistence／Embedded Signup；既有WhatsApp Business App号码默认`UNKNOWN / BLOCKED`并通知讲师，不要删除、注销或自行迁移。Meta开发者测试号码只证明基本消息与Webhook链路，不能当成正式号码或生产能力PASS。
- Token、App Secret、Verify Token只从Meta官方页面复制到自己的Vault密码框，不发给AI、不截图、不进Git。
- AI不得索取完整或部分Secret、密码框截图、带查询参数URL、命令、导出文件、2FA PIN或备份码；若Secret意外泄露，立即停止并由学员本人撤销／轮换。
- 自动建广告出厂仍为`OFF`。新增`ads_management`后，先在Meta READ设定页由学员本人重新保存同一套专用凭据；Business Owner再到广告中心进入「广告设定与双语草稿」，保存地区／半径／年龄／受众／Pixel／Landing Page／中英素材／预算／禁用字／命名规则；所有资产会先用GET核验归属。然后在「安全开关与逐项批准队列」把每天写入次数设为本轮需要的6次（不要高于课堂批准值）、核验`ads_management`、输入页面确认句自行开启。NexRep／讲师不需要也不能远程代开。
- `Ad Account ID`在本系统广告设定页只填纯数字，例如`123456789012345`；不要填`act_`前缀。系统调用Meta时会自行补上`act_`。
- 中文／英文素材栏要求的是Meta **Ad Creative ID与Creative名称**，不是广告列表里的Ad ID／Ad名称。最稳妥的取得方法是在Meta官方Graph API Explorer中，用本安装专用System User Token由Owner本人执行只读GET：先在Ads Manager的广告层级取得目标Ad ID，再查询`<AD_ID>?fields=id,name,creative{id,name}`；只复制返回的`creative.id`和`creative.name`。Token只能贴在Meta官方工具的Access Token框，不得贴给AI、聊天或截图。中文／英文按实际预览文案判断，不能凭Ad名称猜；Creative的Landing Page必须等于本页填写的HTTPS网址，CTA必须为`LEARN_MORE`。
- 手机端Meta Ads Manager通常不适合核对Creative对象。用手机浏览器打开Meta官方Graph API Explorer并切换「桌面版网站」，再执行同一只读GET；画面不显示`creative.id/name`时改用电脑，不要用Ad ID代替。
- 地点每行格式是`key|名称|纬度|经度|半径km`。`key`是本系统用的稳定小写代号，只能用小写英数和连字符；例如`kl|Kuala Lumpur|3.1390|101.6869|40`是有效格式，40km也在允许的1–80km范围内。
- 命名模板不可留空，也不会从灰色placeholder自动套用。直接填`{date}_{location}_{language}_{conversion}_{object}`；至少必须包含`{language}`与`{object}`。
- 「已批准Ads Setup Package」来自正式三阶段工作流：Campaign Brief审批 → Creative Package审批 → AI广告投手产生`ads-setup-package`并由Owner审批。若已有上游两项审批，只运行READY的AI广告投手一次；若没有，完整链会额外调用营销经理和品牌大使，须分别确认费用。广告投手若先要求补资料，先保存缺失资料，再按「授权重新运行」（该按钮不调用AI），然后另按一次「运行 AI 广告投手」；最后到审批页打开Ads Setup Package，确认`READY_FOR_HUMAN_REVIEW`且无`BLOCKED`项目后才批准。
- 每次任务固定产生中英两组，每组`Campaign → Ad Set → Ad`，共6个对象；每个对象都要单独确认、单独批准、单次执行，全部创建为`PAUSED`，不会自动重试、Publish、Activate或花费。Owner须在Meta后台确认花费为0且内容正确后，才可自行决定是否手动开启广告。
- 任何币种不是`MYR`、预算越界、资产归属漂移、设定revision变化、禁用字命中或证据不完整都会拒绝。出现异常先按`Emergency OFF`，不要连续重试。
- 换domain后先在新domain下重新保存渠道并重新绑定（不会自动启用），讲师同意后启用Receive Only，**最后**才更新并验证Meta Webhook。渠道OFF或需要重新设定时Webhook回409，Meta验证必定失败；第一次连接也一样：先启用Receive Only，再到Meta验证Webhook。
- WhatsApp或Meta渠道出现固定错误码时，主Dashboard、Booking和四员工应继续可用；渠道本身仍会拒绝操作。只截图固定错误码（不要截Token或秘密）并通知讲师，按渠道页显示的处理方法操作。
- 广告中心的花费／结果在窄画面可能显示省略号，CTR可能出现较长小数；这是已知UI显示问题，不代表读取失败。不要连续刷新，先保留一次读取结果并通知讲师。

## 学员开启Meta Ads Write：让AI军师一步一步带

> 这是当前过渡流程。每次只做一步。AI军师只能看遮住Secret后的画面，绝不能接收Token、密码、OTP、App Secret、完整URL查询参数或密码框截图。Meta页面名称可能改版；看不到同名按钮时标记`UNKNOWN`并停下，不要猜。

### 第1步：建立本安装专用System User

1. 进入学员自己的Meta Business设置，打开System Users。
2. 新建专用System User，名称建议`plan-<学员或公司代号>-write`，例如`plan-lumora-write`。不要与其他网站、自动化或客户共用。
3. 分配两类资产：
   - **广告账户**：给“管理营销活动”与“查看表现”。
   - **应用／开发应用**：分配本系统使用的Meta App。没有分配App时，Meta可能不让该System User为该App生成Token。
4. 分配完成后按`F5`刷新Meta后台，再确认广告账户和App都出现在该System User的资产清单。

给AI看的画面：只截System User名称、已分配“广告账户／应用”的两行和权限名称；裁掉Business ID、Ad Account ID、人员Email、Token和浏览器URL查询参数。

PASS：专用System User同时拥有目标广告账户和目标App，广告账户权限含“管理营销活动＋查看表现”。

### 第2步：生成60天专用Token

1. 在这个专用System User下选择目标App并生成Token。
2. 有效期选`60天`。
3. 只勾：
   - `ads_read`
   - `ads_management`
4. 不为本流程额外勾选其他Scope；Meta要求新增权限时先停下请讲师确认。
5. Token只能由学员本人从Meta官方页面直接贴进自己系统的密码框。**绝对不能贴给AI、任何聊天、截图、Git、命令、Graph查询URL或讲师。**

给AI看的画面：生成前可截“60天、ads_read、ads_management已勾选”的权限清单；生成后不要截图Token页面，只回复“已安全保存”。

PASS：专用Token已由学员本人安全保存，AI从未看到任何字符。

### 第3步：在Ads Manager准备两个合格Creative

中文与英文各准备一个现有Creative，规则必须全部满足：

- 目标位置选**网站**，不要选即时表单。
- 格式选**单图片或视频**；关闭“格式展示选项”的轮播。
- 行动号召必须选Meta映射为`LEARN_MORE`的“详细了解”。Meta默认“查看详情”若映射为`SEE_DETAILS`会被当前系统拒绝。
- 不要按“立即应用”AI生成图片。
- 转化事件选`Lead`。
- 编辑完成必须按“发布”，但广告开关继续保持关闭／`PAUSED`。

给AI看的画面：中文、英文Creative分别截目标位置、格式、CTA、转化事件、Landing Page和广告开关；遮住客户名单、Token、预算以外的业务秘密。AI只核对画面，不代替学员发布或开启。

PASS：两个Creative都已发布保存、仍为OFF／PAUSED，且Landing Page、`LEARN_MORE`、Website、Lead完全一致。

### 第4步：用Graph API Explorer只读核对Creative

1. 打开Meta官方Graph API Explorer，由学员本人把专用Token放进官方Access Token框；Token不能发给AI。
2. 执行以下GET；把`<账户>`换成自己的广告账户数字：

```text
act_<账户>/ads?fields=name,creative{id,name,call_to_action_type,object_story_spec{link_data{link,message,call_to_action}}}&limit=100
```

3. 找到中英两个目标Ad，逐项核对：
   - `call_to_action_type`是`LEARN_MORE`。
   - `link`与广告设定页将填写的HTTPS Landing Page逐字相同。
   - 没有`lead_gen_form_id`。
4. 再分别执行：

```text
<creative_id>?fields=id,name
```

5. 在返回的完整Creative名称上连点3下复制，避免漏字；记录`creative.id`和完整`creative.name`。不要把顶层Ad ID／Ad名称当Creative。

给AI看的画面：只截已遮住Token的返回结果，并保留Ad名称、Creative ID／名称、`LEARN_MORE`、Landing Page与“没有lead_gen_form_id”的部分；不要截Access Token框或URL查询参数。

PASS：中英Creative均能GET，CTA、网址和目的地规则一致。

### 第5步：填写“广告设定与双语草稿”

1. `Ad Account ID`填**纯数字**，不要加`act_`。
2. 中文／英文Creative分别填第4步取得的Creative ID与完整名称。
3. Landing Page必须与Graph返回网址逐字一致。
4. 地点每行格式：`key|名称|纬度|经度|半径km`。例如：

```text
kl|Kuala Lumpur|3.1390|101.6869|40
```

5. 命名模板固定先填：

```text
{date}_{location}_{language}_{conversion}_{object}
```

6. 其余预算、年龄、受众、Pixel、禁用字按本人账户和课程批准值填写。
7. **保存前先截图留底。** 当前版本保存失败会清空表单；截图必须遮住Token、Secret、密码、客户资料与不应外传的Audience信息。
8. 输入页面要求的确认句后保存。成功应显示`U4B_ACCOUNT_SETTINGS_SAVED_VERIFIED`及新Revision；Write仍为OFF。

给AI看的画面：可给“已遮密的保存前表单”和保存后的固定结果码／Revision；不要给Token或密码框。

### 第6步：让AI广告投手产生Ads Setup Package

1. 先确认Company Brain为ACTIVE，OpenAI已连接，并取得本次小额Provider费用批准。
2. 在Dashboard建立Campaign，写清楚目标、地区、语言、Landing Page、预算和“只建立PAUSED对象，不开启投放”。
3. 运行营销经理，阅读并人工批准Campaign Brief。
4. 运行品牌大使，阅读并人工批准Creative Package。
5. 打开READY的AI广告投手任务，只按一次“运行AI广告投手”。
6. 若它要求补资料：先保存缺失资料，再按“授权重新运行”（该按钮不调用AI），然后另按一次“运行AI广告投手”。不要连续点击。
7. 若广告投手在120秒后显示`PROVIDER_HTTP / TIMEOUT`与“上一笔费用UNKNOWN”：不要新建Campaign，也不要连续重跑。Business Owner先确认上游两项已批准、该失败Run没有Output/Approval，再按一次“授权恢复”，手动输入页面要求的确认句。这个动作只把原Task从`BLOCKED → READY`，不会调用Provider、不会自动重跑；然后Owner另按一次“运行AI广告投手”。若没有授权按钮，表示证据不满足安全门，停止并通知讲师。
8. 到审批页打开Ads Setup Package，确认状态为`READY_FOR_HUMAN_REVIEW`、没有`BLOCKED`项目、预算／网址／语言／素材都正确，再由Business Owner人工批准。

给AI看的画面：每一阶段只截任务状态、固定错误码、非敏感摘要和审批结果；不要截Company Brain正文、Provider Key或客户资料。

PASS：一个已批准Ads Setup Package可在广告设定页被选择；尚未执行任何Meta写入。

### 第7步：开启受控Write并逐个批准6个对象

1. 在“安全开关与逐项批准队列”确认Meta READ正常、权限验证显示`ads_management`已验证。
2. 每日写入次数只设本轮需要的`6`，预算不得超过课堂批准值。
3. Business Owner本人输入页面显示的确认句开启`CONTROLLED_WRITE`。不需要NexRep或讲师远程开。
4. 选择已批准Ads Setup Package，生成中英两组草稿。
5. 对中文、英文各自的`Campaign → Ad Set → Ad`逐项查看、逐项Stage、逐项输入单次确认句、逐项执行，共6次。
6. 任一UNKNOWN、资产漂移、预算不符或固定错误码立即`Emergency OFF`并停止，不自动重试。

给AI看的画面：每个对象仅截对象类型、PAUSED状态、非敏感名称、预算和固定结果码；不要截Token或完整业务受众资料。

PASS：Meta Ads Manager显示6个新对象全部`PAUSED`，花费`0`；只有学员本人检查正确后，才可在Meta后台另行决定是否开启。

### 常见固定错误码

- `U4B_CREATIVE_DESTINATION_CTA_MISMATCH`：Creative目的地、CTA或转化位置不符合设定。回Graph API Explorer核对`LEARN_MORE`、Landing Page逐字一致、没有`lead_gen_form_id`，修正Creative并在Ads Manager按“发布”（开关仍关）后再保存。当前版本失败会清空表单，重填前先用已遮密截图核对。
- `OWNER_META_WRITE_ENABLE_CONFIRMATION_REQUIRED`／画面简写`ENABLE_CONFIRMATION_REQUIRED`：开启确认句不精确。不要复制旧句；按当前页面逐字输入一次。
- `OWNER_META_WRITE_PERMISSION_REQUIRED`／`OWNER_META_WRITE_PERMISSION_NOT_VERIFIED`／`OWNER_META_WRITE_PERMISSION_STALE`：Token没有`ads_management`、System User未获广告账户管理权限，或换Token后旧证明失效。回Meta核对专用System User的App＋广告账户分配、刷新页面，重新生成只含`ads_read＋ads_management`的Token并在系统重新保存、验证。
- `U4B_META_ACCOUNT_CURRENCY_MISMATCH`：广告账户不是MYR。当前MVP拒绝，不要绕过或换显示币种。
- `U4B_META_ASSET_ACCOUNT_MISMATCH`／`U4B_META_ASSET_OWNERSHIP_DRIFT`：Pixel、Creative或其他资产不属于当前广告账户，或保存后归属变化。改用同账户资产；不要借用其他账户ID。
- `U4B_BUDGET_THREE_GATE_EXCEEDED`／`OWNER_META_WRITE_DAILY_BUDGET_EXCEEDED`：预算超过账户、控制或本轮批准上限。降低到三者最小值，不提高安全上限来绕过。
- `U4B_NAMING_TEMPLATE_INVALID`：命名模板为空或缺少必需占位符。使用`{date}_{location}_{language}_{conversion}_{object}`。
- `U4B_APPROVED_PACKAGE_NOT_FOUND`／`U4B_APPROVED_PACKAGE_NOT_READY`：没有完成AI团队三阶段审批。回第6步完成Campaign Brief、Creative Package与Ads Setup Package人工批准。
- `PROVIDER_HTTP / TIMEOUT`：广告投手已真实尝试Provider但120秒内未完成；上一笔费用必须视为`UNKNOWN`。不要重建Campaign。只在页面出现一次性“授权恢复”且上游批准、无Output/Approval时，由Business Owner输入当前页面确认句；恢复按钮本身不调用AI，Task回到READY后再人工运行一次。没有按钮就停止。
- `ADS_TIMEOUT_RECOVERY_CONFIRMATION_REQUIRED`／`ADS_TIMEOUT_RECOVERY_NOT_ALLOWED`：确认句错误，或最新Run不是可证明的Provider TIMEOUT。不要绕过、不要连按；截图固定错误码通知讲师。
- `OWNER_META_WRITE_CONNECTION_CHANGED_BEFORE_PERMISSION_COMMIT`／`OWNER_META_WRITE_CREDENTIAL_REVISION_CHANGED`：验证期间连接或Token被更换。保持Write OFF，确认当前专用凭据后重新做一次权限验证；不要重复执行写入。
- `OWNER_META_WRITE_EMERGENCY_OFF`／`OWNER_META_WRITE_EMERGENCY_OFF_WON_RACE`：保险丝已关闭或在并发中先关闭。保持OFF，先查清原因；不要反复开启。

### 开班后U4c傻瓜版

U4c是升级需求，当前未实施。准确范围见`docs/deployment/U4C_STUDENT_META_WRITE_SIMPLIFICATION_REQUIREMENTS_20261101.md`。在升级包真实测试并获准前，继续使用本章的人工安全流程。

## 系统卡住或502/503

1. 不要Restart。
2. 不要Delete Service或Delete Volume。
3. 不要改Fence、Lease、Manifest、License文件或`/data`内容。
4. 记录时间、Deployment ID和第一条固定错误码，通知讲师。
5. 等讲师给出明确的只读诊断或恢复步骤。Restart不是Rollback，也不能修数据库。

## Owner密码

当前候选**没有后台自行修改Owner密码的功能**，也没有经真实Cloud验证的“忘记密码”自助流程。不要删除Owner文件、清空Volume或重新OTP碰运气。忘记密码时停止并联系讲师；正式恢复方式为`UNKNOWN`，须使用当时获批准的恢复Runbook。

## 学员能修改什么

优先只改：

- `extensions/<id>/pages/`
- `extensions/<id>/api/`
- `extensions/<id>/employees/`
- `apps/dashboard/public/student/`

License、Owner认证、Cloud Gate、Company Brain核心、原四员工Core、历史Migration、Volume/Fence/备份、Manifest和构建白名单是受保护Core。修改受保护Core会在Build或Upgrade Kit预检中被拒绝；不得关闭检查来“修好”。

修改流程：独立branch → 合成资料测试 → `npm run check` → 学员看Diff并批准Commit → Push → 学员另行批准Railway Deploy。默认关闭Auto Deploy。

## 升级

只接受老师提供、带明确ZIP SHA与Manifest SHA的Core Upgrade Kit。先运行`plan`；只有`READY`、无Schema Migration、无Core冲突才可让学员批准`apply`。`extensions/`和`/data`不得被升级包覆盖。中断后只运行同一工具的`recover`，不要手工删Journal。

本候选的Railway、当前Preparation Portal导出的Company Brain、OpenAI与Meta Ads READ已完成一次Owner控制的REAL方案D验证。Meta Write目前只完成离线候选验证；在Plan D2真实创建6个`PAUSED`对象并确认花费为0前，不得写成已经上线。WABA及“非技术人员只读AI军师指南后独立完成连接”仍未完成REAL验证，后者已由Owner明确豁免为11/2发行门槛。

