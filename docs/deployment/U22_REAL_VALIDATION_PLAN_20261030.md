# U22 真实验证方案（未执行）

状态：`REAL NOT RUN`。本文件不是部署批准，也不是 Meta／WhatsApp 调用批准。

## 测试环境

- 一项全新的非生产 Student Cloud 测试服务，独立 Project／Service／Volume／自定义测试域名；不得复用 Owner 站、feisty Volume、brave-solace 或任何学员服务。
- 将U22合并到完成复审的v2.3候选后再建立该服务；建议最多2次Deploy（首次候选＋最多一次定点修复），具体费用、资源、时窗须Owner另批。
- 只使用一个合法测试学员席位；不释放、刷新或修改真实学员席位。需要激活时另行批准OTP／License次数。

## 必需的测试资产

- 测试学员自己控制的 Meta App、Business、Ad Account、Page、WABA、测试 Phone Number 和自定义域名。
- 最小权限的测试 Token。Token只在浏览器到该学生服务的加密Vault链路中使用，不写测试报告或日志。
- Meta Write验收使用零投放的测试广告账户；所有新对象保持 `PAUSED`，预算为Owner批准的最小值。
- 第一轮WABA优先评估Meta开发者测试号码；它能否覆盖归属验证、Webhook和接收测试目前为`UNKNOWN`，必须在真实验收前确认，不能当作已支持真实号码的证据。

## 一次真实验收顺序

1. 先建立并验证自定义测试域名；确认可用该域名登录Dashboard，旧域名请求被拒绝。
2. 新Volume从v2.3正常启动；未登录和License失效请求均返回Fail Closed。
3. 激活合成Company Brain；确认Workspace／Company绑定稳定后才进入渠道设定。
4. 保存Meta Ads READ凭证，确认页面仍显示OFF、响应不回显Token、服务日志无Token；启用后做一次明确的手动只读读取并核对账户、币种和时区。
5. 保存WABA凭证；使用Meta官方接口验证App／Business／WABA／Phone真实归属。权限不足须显示缺少的权限名，错误资产必须在任何数据库绑定前停止。
6. 在学员自己的号码或已确认具备相同能力的Meta开发者测试号码上做一次Receive Only入站测试；如需发送，只允许一个Owner批准的测试收件人和一次Controlled Human测试。
7. 模拟后续域名改变：服务必须照常启动，Meta/WABA固定显示「需要重新设定」；在Meta后台更新Webhook后，在Dashboard重新填写保存并重新绑定，确认两种原状态（已启用、OFF但已绑定）都可恢复，且保存后仍为OFF。
8. Meta Write先保持OFF；经单独Owner批准后，完成一次预算内、逐次Human批准、`PAUSED`对象创建及独立GET回读。不做Publish／Activate／真实花费。
9. 重启服务并验证状态、数据库、Booking、Dashboard、四员工及v2.2已有Volume资料仍在；Emergency OFF后所有写能力停止。
10. 完成一次「AI军师实测」：由不懂技术的测试者开启一段全新AI对话，仅让AI阅读`U22_AI_ADVISOR_GUIDE_20261030.md`，从零接通Meta READ与WABA；记录每个卡住或需讲师介入的步骤，绝不把Token／密码／OTP／App Secret发给AI。

## 停止条件

- Token／Secret回显或进日志；跨学生／跨Workspace绑定；未知Volume文件；域名变化时主系统崩溃或Vault被静默迁移；非PAUSED写入；预算、逐次审批或License门被绕过；任何Owner专属资产出现。

## 时间估计

- 测试资产、域名和Owner批准都已就绪后：约4–6小时完成首轮真实验证与证据整理。
- 若需要一次定点修复与第二次Deploy：另加2–4小时。当前不能给出真实PASS日期，因为服务、席位、资产和Deploy均未获本任务批准。
