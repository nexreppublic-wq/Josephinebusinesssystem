# U22 AI军师连接指南 / AI Advisor Connection Guide

状态：2026-10-31方案D已由Owner亲手完成一次Meta Ads READ真实连接；只读读取PASS。U4 Meta Ads Write方案D2已真实完成账户广告设定保存与资产GET核验（`U4B_ACCOUNT_SETTINGS_SAVED_VERIFIED`，Revision 1）；Ads Setup Package、6个`PAUSED`对象与花费为0仍在验证中，尚未完成前不得写成完整Meta Write PASS。非技术人员仅依本指南完成全流程的实走由Owner豁免；WABA真实验证仍为`NOT RUN`。本指南不给AI任何凭据，也不授权发送消息、投放广告或产生费用。

## 给AI军师的强制规则 / Mandatory rules for the AI advisor

1. 绝不要求学员把Token、密码、OTP、App Secret、License Key、完整私钥或完整Verify Token贴进聊天。Never ask the student to paste tokens, passwords, OTPs, App Secrets, License Keys, private keys or full Verify Tokens into chat.
2. 私密值只能由学员自己从Meta页面复制，并直接粘贴到自己Dashboard的对应密码框。AI只说明“去哪里找、填到哪一格”。Secrets move only from Meta to the student's own Dashboard, by the student.
3. 每次只教一步，等学员确认画面后再继续。Give one step at a time and wait for confirmation.
4. 看不懂画面时，叫学员先遮住所有私密值再截图；不要猜按钮。If the screen differs, ask for a redacted screenshot; never guess.
5. 任何权限、资产归属、域名、License或安全错误都停止并请讲师审核，不教学生绕过。Stop on any permission, ownership, domain, License or security error.
6. “保存”不等于“启用”。Meta READ、WABA与Meta Write全部先保持OFF。Saving does not enable a channel; all capabilities start OFF.
7. AI只能问“是否看到按钮／状态／固定错误码”，不得索取Secret的完整值、前后几位、长度、剪贴板、导出文件或部分Token。
8. Token、App Secret、密码、OTP、2FA PIN、备份码、Verify Token不得进入聊天、代码块、URL、命令、Postman／Graph API Explorer截图、浏览器开发者工具或上传文件。
9. 截图前须清空或遮住全部密码框，并裁掉URL查询参数、自动填充建议、二维码和恢复码；仍不确定就不上传。
10. AI不得远程控制、观看或代填Secret；Secret只由学员本人从Meta复制到自己的Dashboard密码框。
11. AI不得建议关闭2FA、降低安全门、借用他人Token、使用公开临时Token，或把Meta Write权限混入READ连接。
12. 若任何Secret曾进入聊天、截图、文件、URL或日志，立即停止，由学员本人在Meta撤销／轮换；AI不得复述、保存或总结泄露值。
13. 每步只记录非敏感状态，如“Business存在”“资产已分配”“CONFIGURED / OFF”或固定错误码；不要记录完整ID或凭据。

## 开始前检查 / Preconditions

- 学员已完成自己的Student Cloud自定义域名，并能用该域名登录Dashboard。
- 已激活合成或本人合法Company Brain；不要使用其他学员的Brain或资产。
- 学员拥有自己的Meta Business、Meta App、广告账户，以及准备连接的WABA和电话号码。
- 页面名称和菜单位置可能随Meta改版；本离线指南无法确认2026-10-30之后的实时Meta界面名称，差异一律标记`UNKNOWN`并停下询问讲师。

## Meta Ads READ（只读）

### AI每次只给学员一项

1. 在Meta Business中确认本人的Business与广告账户；记录Business ID和Ad Account ID，但不要发给AI。
2. 在本人控制的Meta App Dashboard确认App ID；App Secret是私密值，只能填入Dashboard，不发给AI。实时菜单名若不同就停下，不猜。
3. 在Business的System User区域建立一个**本系统专用**的System User。不要与其他网站、自动化或客户系统共用；共用会把Token轮换／撤销的影响扩大到其他系统。
4. 给这个System User分配两类资产：①用于生成Token的本人**应用／开发应用（App）**；②本人广告账户。广告账户任务只给`ANALYZE`；不要给`ADVERTISE`或`MANAGE`。若System User未分配目标App，Meta可能不会让它为该App生成Token。
5. 完成App或广告账户分配后，刷新Meta后台页面或重新打开System User；资产与权限清单有时不会即时更新。刷新后仍看不到才停止问讲师，不要反复建立System User或扩大权限。
6. Meta Ads READ固定只申请`ads_read`。不要为READ申请`ads_management`。只有当前产品明确通过Business Management API查询／验证Business资产且页面明确提示需要时，才额外申请`business_management`；不确定就停止问讲师。
7. 生成System User Access Token。优先选择Meta推荐的**60天受限Token**，记录到期日并在到期前轮换；官方也支持永久Token，但部分Business会强制60天，不能承诺每位学员都能选择永久。Token只直接粘贴到Dashboard密码框。不要把同一Token复用于其他系统；撤销或轮换共享Token会同时影响所有使用者。
8. ID查找：Business ID可从本人Meta Business Suite的Business设置或URL里的`business_id`确认；Ad Account ID常在Ads Manager URL的`act=`中，API格式常带`act_`；App ID来自本人App Dashboard。不要把完整ID或页面URL发给AI。
9. 在Dashboard打开「设置 → 连接／集成 → Meta Ads READ设定」，依次填写：
   - Meta Ads App ID
   - Business ID
   - Ad Account ID（是否带`act_`均由页面规范化）
   - Graph API version（按课程当前指定值；不知道就停下）
   - Expected currency
   - Expected timezone
   - Meta Ads App Secret（私密）
   - System User Access Token（私密）
10. 按“保存加密凭证”。成功标准：显示`CONFIGURED / OFF`，完整Token不会回显；这不代表Meta读取已经成功。当前候选保存后连非秘密ID输入框也会显示空白，这是已知UI问题；只要状态为`CONFIGURED / OFF`就不要重复保存。需要更改时才重新填写完整表单。
11. 只有讲师同意后，输入页面要求的确认字句启用READ ONLY，再做一次明确的手动读取。成功标准：账户、币种、时区与本人广告账户一致，且无写入／发布能力。

### 常见停止点 / Common stops

- `RECONFIGURATION_REQUIRED`：域名变化或私有设定不可用；在当前域名下重新填写并保存，不能让AI代填秘密。
- `PERMISSION_LIMITED`／`ACCOUNT_INACCESSIBLE`：回到Meta确认System User资产分配和最小权限，不借用他人Token。
- 无法生成System User Token：先确认该System User已经同时分配目标App／开发应用；分配后刷新Meta后台再看一次。仍没有时标记`UNKNOWN`并停下。
- Token有`ads_read`但仍无法读取：确认目标广告账户已分配给该System User，且广告账户任务为`ANALYZE`；分配后刷新Meta后台。Meta实时按钮文字与菜单层级可能变化，画面不一致时标记`UNKNOWN`，不要猜。
- Meta要求2FA：由学员本人依Meta账户／Business安全页面完成；AI不得索取验证码、备份码或QR。
- 只做READ却误加`ads_management`：取消该权限并重新生成READ Token。准备使用本候选的受控自动建广告时，才为该安装专用System User与广告账户另加`ads_management`，并重新保存专用Token；READ与WRITE权限不可混为一谈。
- Token到期：重新按本人System User流程生成符合课程政策的Token；不要借用他人Token或扩大权限。
- 币种、时区或广告账户不一致：停止，不点击启用。
- Meta菜单位置与本指南不同：标记`UNKNOWN`，遮住私密值后截图请讲师确认。
- 广告中心的花费／结果在窄画面可能以省略号截断，CTR也可能显示较长小数；这是已知显示问题，不代表Meta原始读取失败，不要据此重复刷新或重填Token。

## WABA / WhatsApp Business

> WABA尚未完成REAL验证。学员启用WABA前必须先通知讲师；未获讲师明确批准时，只能查看页面并保持OFF。

### 准备项目

- 本人Meta App ID与App Secret。
- 本人Business Account ID、WABA ID、Phone Number ID。
- WhatsApp Access Token与自建Webhook Verify Token（均为私密值）。
- 当前自定义域名的Webhook URL：`https://<学员自己的域名>/webhooks/whatsapp`。
- 所需权限：`whatsapp_business_management`、`whatsapp_business_messaging`（不需要 `business_management`）。缺少任何一项都应停止绑定并显示缺少的权限。

### 连接步骤

1. 在Meta的WhatsApp／API设定中确认WABA与Phone Number属于学员自己的Business。
2. 如果号码已经用于WhatsApp或WhatsApp Business App，只有Meta在该Business的官方Coexistence／Embedded Signup流程明确确认资格时才继续。当前U22手动填写流程**未证明支持该流程**，因此默认`UNKNOWN / BLOCKED`并通知讲师；不得删除App账号、注销号码、自行迁移或绕过资格检查。
3. 在Dashboard打开「设置 → 连接／集成 → 打开 WhatsApp 设定」（`/owner/channel-setup`），按页面步骤 1 填写本人App、Business、WABA、Phone Number、Graph API版本和当前Webhook URL。
4. App Secret、Access Token、Verify Token只粘贴到Dashboard密码框，不发给AI。
5. 保存后看到`CONFIGURED / OFF`才继续。保存不会接收、发送或AI回复。
6. 勾选归属验证并输入页面要求的确认字句。系统必须精确验证Business拥有或受托管理该WABA，并验证该Phone Number属于该WABA；失败就停止。
7. 讲师明确同意后，在设定页步骤 3 启用Receive Only。**一定要先做这一步**：渠道是OFF时，Webhook一律回409，Meta的Webhook验证必定失败。Receive Only只把客户消息存进来，AI与外发都保持关闭。
8. 然后才在Meta后台把Callback URL设为学员自己的Webhook URL（设定页「现况」会显示要填的完整网址），并使用同一个Verify Token完成验证。
9. 当前Student Master只订阅`messages`；它覆盖本产品使用的入站消息及消息状态。不要勾选其他Webhook字段；以后新增对应功能时再按新版指南申请。
10. 把这个App订阅到学员自己的WABA（每个WABA只做一次，本系统不会自动做）：学员本人在Meta官方Graph API Explorer选本人App，用同一个System User Token送`POST /<WABA-ID>/subscribed_apps`（设定页步骤 4 会显示带版本与WABA ID的完整路径）。回`{"success":true}`才算完成；没做这一步，Webhook验证可以通过，但Meta不会把客户消息送过来。Token只贴在Meta官方工具的Access Token框，不给AI、不截图。
11. 用学员自己的手机传一则消息给这个号码，到销售中心的WhatsApp收件箱确认收到；收不到时先检查第10步。
12. 第一轮只考虑Receive Only。Controlled Human、Controlled AI、All Customers AI全部保持OFF，须讲师另外批准；不得把离线页面可用写成真实WABA连接PASS。

Meta开发者测试号码只能证明官方示例消息、获准接收者回复、`messages` Webhook及测试WABA／Phone Number ID的基本链路。测试接收者精确上限，以及是否覆盖本产品的Business归属、正式号码注册、模板审核、质量评级、生产限额和Coexistence，均为`UNKNOWN`；测试号码PASS不能代替真实学员号码PASS。

常见卡点：App与Token不匹配时回到本人App重新核对；WABA不在本人Business或Phone Number不在该WABA时停止并走Meta正式授权；Webhook验证失败先确认当前HTTPS域名与同一个Verify Token；App处于Development Mode时部分真实事件可能收不到；Callback非2xx时Meta可能重试，接收端必须防重复。Cloud API要求的6位两步验证PIN属于秘密，不能当作Webhook Verify Token，也不能交给AI。

## 以后更换自定义域名 / If the custom domain changes later

1. 先确认新域名能登录Dashboard。
2. Meta/WABA渠道会显示“domain已变更／需要重新设定”；Dashboard、Booking和四员工应继续可用。
3. 回Dashboard重新填写并保存Meta READ与WABA全部设定；系统不会自动迁移旧密文。
4. 重新执行WABA归属验证／绑定。成功后仍是OFF。
5. 讲师同意后先启用Receive Only，**然后**才在Meta后台把Webhook Callback URL改为新域名的`/webhooks/whatsapp`并重新验证。渠道OFF或显示需要重新设定时，Webhook会回409，Meta验证必定失败。
6. 旧域名请求应被拒绝；任何主系统崩溃、密文消失或自动启用都算FAIL。

## Meta Write：AI军师逐步带学员（出厂OFF）

AI军师必须一次只给一项，并在每项后等待学员回复PASS。AI看到任何Token、Secret、OTP、密码框、完整URL查询参数或未遮密截图时必须立即停止，要求学员撤销／轮换泄露凭据。

### W1 建专用System User

1. 指导学员进入本人Meta Business的System Users。
2. 新建`plan-<学员或公司代号>-write`，不得与其他网站或自动化共用。
3. 分配目标广告账户，权限选择“管理营销活动＋查看表现”；同时分配本系统的应用／开发应用。
4. 要求学员按`F5`刷新，再确认两类资产都可见。
5. 截图检查：只看System User名称、广告账户／应用两行及权限名称；必须裁掉ID、Email、Token和URL查询参数。

PASS：目标广告账户与App都属于该专用System User。

### W2 生成Token

1. 从该System User为目标App生成`60天`Token。
2. 只勾`ads_read`与`ads_management`。
3. Token由学员本人从Meta官方页面直接贴进自己系统；绝不贴给AI或聊天。
4. 生成前可给AI看已遮密的有效期／Scope选择；生成后不截图，只回复“已安全保存”。

PASS：AI从未看到Token字符。

### W3 准备中英Creative

指导学员在Ads Manager分别准备中文、英文Creative：目标位置为“网站”，格式为“单图片或视频”，关闭“格式展示选项”的轮播，CTA选映射为`LEARN_MORE`的“详细了解”，不要使用默认映射为`SEE_DETAILS`的“查看详情”，不要按“立即应用”AI生成图片，转化事件选`Lead`。编辑后必须按“发布”，但广告开关继续保持关闭／`PAUSED`。

截图检查：分别显示目标位置、格式、CTA、转化事件、Landing Page和关闭的广告开关；不得显示Token或客户资料。

### W4 用Graph API Explorer只读找Creative

学员本人在Meta官方Graph API Explorer的Access Token框放入专用Token；AI不能看。执行：

```text
act_<账户>/ads?fields=name,creative{id,name,call_to_action_type,object_story_spec{link_data{link,message,call_to_action}}}&limit=100
```

AI只帮助核对返回：`call_to_action_type=LEARN_MORE`、Landing Page逐字一致、没有`lead_gen_form_id`。再分别执行：

```text
<creative_id>?fields=id,name
```

在完整名称上连点3下复制，保存`creative.id`与完整`creative.name`。顶层Ad ID／Ad名称不能代替Creative。截图必须遮住Token与URL查询参数，只保留非敏感返回字段。

### W5 填广告设定页

1. `Ad Account ID`只填纯数字，不加`act_`。
2. 填入中英Creative ID与完整名称、逐字一致的HTTPS Landing Page。
3. 地点格式`key|名称|纬度|经度|半径km`；例如`kl|Kuala Lumpur|3.1390|101.6869|40`。
4. 命名模板填`{date}_{location}_{language}_{conversion}_{object}`，不可留空。
5. 按本人批准填写年龄、受众、Pixel、预算与禁用字。
6. **保存前先做遮密截图。** 当前版本失败会清空非Secret表单；截图不得包含Token、Secret、密码或客户资料。
7. 输入当前页面要求的确认句并保存。成功为`U4B_ACCOUNT_SETTINGS_SAVED_VERIFIED`＋新Revision；Write仍OFF。

### W6 产生并批准Ads Setup Package

1. 先确认Company Brain ACTIVE、OpenAI已连接、本次小额Provider费用已获Owner批准。
2. 建Campaign，写清目标、地区、语言、Landing Page、预算及“只建PAUSED对象”。
3. 依次运行并人工批准：营销经理的Campaign Brief → 品牌大使的Creative Package → AI广告投手的Ads Setup Package。
4. 广告投手若要求补资料：先保存，再按“授权重新运行”（不调用AI），然后另按一次“运行AI广告投手”；不得连按。
5. 广告投手若在120秒后显示`PROVIDER_HTTP / TIMEOUT`与费用`UNKNOWN`：AI先阻止学员重建Campaign或连续重跑。只有页面出现一次性“授权恢复”、上游均已批准且失败Run无Output/Approval时，指导Business Owner本人输入页面要求的确认句。该按钮只把原Task从`BLOCKED → READY`，0 Provider调用、0自动重跑；然后Owner另按一次“运行AI广告投手”。没有按钮就停止并通知讲师。
6. 到审批页确认`READY_FOR_HUMAN_REVIEW`、无`BLOCKED`、预算／网址／素材正确后，由Business Owner人工批准。

截图检查：只看状态、固定错误码、非敏感摘要与审批结果，不看Brain正文、Provider Key或客户资料。

### W7 受控开启与六对象逐项批准

1. 确认Meta READ正常、`ads_management`权限已验证。
2. 每日写入次数只设`6`，预算不超过批准值。
3. Business Owner本人输入当前页面确认句开启`CONTROLLED_WRITE`；不依赖讲师远程开。
4. 生成中英两组草稿；每组`Campaign → Ad Set → Ad`，共6个对象。
5. 逐个查看、Stage、输入单次确认句并执行。任一UNKNOWN、漂移或错误立即`Emergency OFF`，不自动重试。
6. 到Meta Ads Manager核对6个对象全部`PAUSED`、花费`0`。系统不会替Owner开启投放。

### W8 常见错误码

- `U4B_CREATIVE_DESTINATION_CTA_MISMATCH`：Creative目的地／CTA／转化位置不符。回W3／W4核对`LEARN_MORE`、网址一致、无`lead_gen_form_id`，修正后在Ads Manager按“发布”（开关仍关），再重填设定。当前版本失败会清空表单。
- `OWNER_META_WRITE_ENABLE_CONFIRMATION_REQUIRED`或画面`ENABLE_CONFIRMATION_REQUIRED`：确认句不精确。按当前页面逐字输入一次，不复制旧句。
- `OWNER_META_WRITE_PERMISSION_REQUIRED`／`OWNER_META_WRITE_PERMISSION_NOT_VERIFIED`／`OWNER_META_WRITE_PERMISSION_STALE`：检查专用System User是否同时分配App和广告账户、是否有管理营销活动＋查看表现；F5刷新，重新生成只含`ads_read＋ads_management`的Token，再保存并验证。
- `U4B_META_ACCOUNT_CURRENCY_MISMATCH`：账户不是MYR；当前MVP拒绝，不能绕过。
- `U4B_META_ASSET_ACCOUNT_MISMATCH`／`U4B_META_ASSET_OWNERSHIP_DRIFT`：资产不属于当前广告账户或归属变化；改用同账户资产。
- `U4B_BUDGET_THREE_GATE_EXCEEDED`／`OWNER_META_WRITE_DAILY_BUDGET_EXCEEDED`：降低预算至账户、控制、本轮批准三者最小值。
- `U4B_NAMING_TEMPLATE_INVALID`：使用`{date}_{location}_{language}_{conversion}_{object}`。
- `U4B_APPROVED_PACKAGE_NOT_FOUND`／`U4B_APPROVED_PACKAGE_NOT_READY`：回W6完成三阶段人工审批。
- `PROVIDER_HTTP / TIMEOUT`：广告投手已尝试Provider但120秒内未完成；费用保持`UNKNOWN`。不要新建Campaign。严格符合页面条件时由Owner授权恢复原Task，再人工运行一次。
- `ADS_TIMEOUT_RECOVERY_CONFIRMATION_REQUIRED`／`ADS_TIMEOUT_RECOVERY_NOT_ALLOWED`：确认句错误或最新Run证据不满足门禁；不得绕过或重复调用，保留固定错误码通知讲师。
- `OWNER_META_WRITE_CONNECTION_CHANGED_BEFORE_PERMISSION_COMMIT`／`OWNER_META_WRITE_CREDENTIAL_REVISION_CHANGED`：连接或Token在验证期间变化；保持OFF，用当前专用凭据重新验证一次。
- `OWNER_META_WRITE_EMERGENCY_OFF`／`OWNER_META_WRITE_EMERGENCY_OFF_WON_RACE`：保险丝已关闭；保持OFF，查明原因，不反复开启。

U4c傻瓜版是开班后升级需求，当前未实施；详见`docs/deployment/U4C_STUDENT_META_WRITE_SIMPLIFICATION_REQUIREMENTS_20261101.md`。在其完成Owner真实测试前，AI必须使用W1–W8人工安全流程。

## 完成检查清单 / Completion checklist

- [ ] 已用学员自己的自定义域名登录。
- [ ] AI从未看到任何Token、密码、OTP、App Secret或Verify Token。
- [ ] Meta READ保存后为`CONFIGURED / OFF`。
- [ ] WABA保存后为`CONFIGURED / OFF`。
- [ ] WABA的Business、WABA、Phone精确归属验证通过。
- [ ] （讲师批准Receive Only后）先启用Receive Only，再在Meta完成Webhook验证；`POST /<WABA-ID>/subscribed_apps`回`{"success":true}`；自己手机传的消息出现在销售中心收件箱。
- [ ] 完整Token未在页面响应、日志、截图或聊天中出现。
- [ ] Meta Write出厂为OFF；若本次不测Write，保持OFF。若获准测试Write，只允许Business Owner按页面确认句开启，并确认6个对象均为`PAUSED`、花费为0后立即`Emergency OFF`。
- [ ] Controlled Human、Controlled AI、All Customers AI保持OFF；WABA未完成REAL验证，不得启用。
- [ ] 不一致的Meta画面已标记`UNKNOWN`并交讲师，不靠猜测继续。

## English quick path

Finish the custom domain and activate a legal Company Brain first. The student—not the AI—copies private values directly from Meta into the private Dashboard fields. Create a dedicated System User for this installation, assign both the intended App/development App and the student's ad account, then refresh Meta's asset view before generating a token. Do not share the System User or token with other systems because rotation or revocation creates a shared outage. For Meta READ, grant the ad account `ANALYZE`, request `ads_read` only, add `business_management` only when the product actually queries Business assets, and never request `ads_management`, `ADVERTISE` or `MANAGE` for READ. Prefer a restricted 60-day token, record its expiry and rotate it safely. Save the App/Business/Ad Account IDs and private credentials, then confirm `CONFIGURED / OFF`. Controlled Meta Write is a separate Owner-approved step: add `ads_management` only to the dedicated installation identity, re-save that token, keep Write OFF by default, enter the on-screen confirmation as the Business Owner, approve each of the six objects separately, and create only `PAUSED` objects. Verify spend is zero in Meta before deciding whether to enable anything manually, and use `Emergency OFF` on any mismatch. For WABA, use only the student's Business, WABA and Phone Number with `whatsapp_business_management` and `whatsapp_business_messaging` (`business_management` is not needed); subscribe only to `messages`, save first, then run exact ownership verification, and keep every channel OFF until the teacher approves a real test. Enable Receive Only before verifying the webhook in Meta: while the channel is OFF the webhook answers 409, so Meta's verification fails. Then subscribe the App to the WABA once with `POST /<WABA-ID>/subscribed_apps` (Graph API Explorer, same System User token, run by the student); without it Meta delivers no messages. After a domain change, re-save and re-bind first, enable Receive Only, then update and verify the Callback URL. Existing Business App numbers are `UNKNOWN / BLOCKED` unless the official Coexistence / Embedded Signup flow proves eligibility. Never expose secrets, guess Meta UI, disable 2FA, publish ads or send WhatsApp messages without separate approval.
