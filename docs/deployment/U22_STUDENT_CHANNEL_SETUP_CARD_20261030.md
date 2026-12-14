# 学员 Meta / WABA 私有连接操作卡（U22 候选）

> 手机可看。此候选仍是 **SYNTHETIC / NOT RELEASED**，真实 Meta/WABA 验证通过前不要用于正式广告或客户消息。

## 先准备好自己的资料

- 已完成并能正常登录的 Student Cloud 自定义域名。域名未完成时，不要开始连接 Meta/WABA。
- 自己的 Meta Business ID、Meta App ID 与 App Secret。
- 自己的 WABA ID、WhatsApp Phone Number ID、Webhook Verify Token 与 Access Token。
- 自己的广告账户 ID、System User Access Token（只给所需的 `ads_read` 等最小权限）。
- 自己的 Student Cloud 域名。不要填写 Owner、其他学员或课堂共用的 ID、号码、Token、模板或域名。

## 手机／电脑上的最短步骤

1. 用已经完成的自定义域名登录自己的 Student Cloud，打开「设置 → 连接／集成」。
2. 点「打开 WhatsApp 设定」（或「打开私有 Meta / WABA 设定」）。页面按步骤 1–9 排好顺序；连接身份由系统自动建立，不需要自己生成编号。
3. 填入自己的 WABA／Phone／App 资料和三个私密字段，按「保存加密凭证」。看到 `CONFIGURED / OFF` 才算保存成功；**保存不会启用接收、发送或 AI 自动回复**。
4. 点「验证 Meta 归属并建立绑定」。只有 Meta 能证明这组 App／Business／WABA／Phone 属于当前资料时才会建立；失败就停止，不要改填别人的资料。
5. 回到 Meta READ 设定，填自己的广告账户资料。保存后仍是 `OFF`；只有明确输入确认字句才会转成 READ ONLY。
6. Meta Write 安全中心一开始保持 OFF。真实验证前不要开启。以后即使开启，也必须逐次 Owner 批准、受预算上限约束，而且新建 Campaign／Ad Set／Ad 只能是 `PAUSED`。
7. WABA 接收与发送也分开开启。先只开 Receive Only（讲师同意后），**然后**才到 Meta 后台填 Callback URL 并验证 Webhook——渠道 OFF 时 Webhook 回 409，Meta 验证一定失败。Webhook 验证通过后，再用 Meta Graph API Explorer 和同一个 System User Token 送一次 `POST /<WABA-ID>/subscribed_apps`（设定页步骤 4 有完整路径），回 `{"success":true}` 才算完成；没做这一步收不到客户消息。Human／AI 发送必须再确认精确测试号码。任何异常立即按 Emergency OFF。

## 换自定义域名时

- 系统**不会自动迁移**旧域名下的加密设定。Dashboard仍可启动，但渠道会显示「domain已变更／需要重新设定」。
- 先回到Dashboard重新填写并保存Meta READ与WABA设定，重新执行WABA归属验证／绑定（仍保持OFF）。
- 启用 Receive Only 之后，才在自己的 Meta App 后台把 Callback URL 改成新域名的 `/webhooks/whatsapp` 并重新验证。旧密文不会在启动时被静默删除或重写。
- 若Vault损坏、失配或路径是链接，主系统继续启动，但渠道保持不可用；不要反复覆盖，请联系讲师。

## 安全提醒

- Token、App Secret、OTP、License Key 不要发到聊天、截图或诊断报告。
- 页面不会回显完整 Token；日志也只允许固定错误码／状态。
- 保存≠启用，READ≠WRITE，批准一次≠以后自动批准。

## Quick English

Finish the custom domain first. Sign in through that domain → Settings → Connections → Open private Meta / WABA setup. Use only your own Meta App, Business, WABA, phone and ad account. Saving encrypts credentials but keeps every capability OFF. If the domain changes later, save both setups again and re-bind first (no automatic Vault migration occurs), enable Receive Only, and only then update and verify Meta's webhook: while the channel is OFF the webhook answers 409. Verify ownership before WABA binding, enable READ before any WRITE, and keep Meta Write OFF until real UAT. Every Meta write needs Human approval, budget checks and PAUSED-only creation. Never share secrets or reuse another student's assets.
