# U4c 学员Meta Ads Write傻瓜版需求（未实施）

状态：`REQUIREMENTS_ONLY / NOT IMPLEMENTED / NOT TESTED`  
目标：作为11/2开班后的第一个Meta Write升级，不改变U4b现有Fail-Closed、六对象逐项批准、`PAUSED_ONLY`、MYR、预算、每日次数与Emergency OFF安全门。

## 必须实现

1. **自动列出素材**
   - 使用学员已保存的专用Meta连接，只读列出当前广告账户可用Ad／Creative。
   - 学员在系统内点选中英素材，不再手工查询或复制Creative ID／完整名称。
   - 列表必须显示非敏感名称、预览、Landing Page、CTA、目的地类型与归属验证结果。
   - Token、Secret不得回显、进日志或发送给AI。

2. **CTA白名单可审查**
   - 继续接受当前`LEARN_MORE`。
   - 评估加入Meta常见`SEE_DETAILS`等CTA；最终白名单必须由Owner明确批准并有契约测试。
   - 未在白名单的CTA继续Fail Closed，不能以UI便利为由自动映射。

3. **中文具体错误**
   - 素材不合格时逐个指出：哪一个Creative、实际CTA／网址／目的地是什么、系统期望什么。
   - 只显示可安全回显的公开资产字段；Token、Secret、完整客户受众与内部控制记录不得显示。
   - 保留固定错误码供讲师和AI诊断。

4. **保存失败保留表单**
   - 服务器验证失败后保留全部非Secret输入和逐栏错误。
   - Password／Token／App Secret／Verify Token等Secret字段必须清空且永不回显。
   - 防止重复提交；不因保留表单而绕过revision、CSRF、Owner认证或绑定检查。

5. **中文化**
   - “广告设定与双语草稿”、Meta READ／Write、权限核验、六对象批准、Emergency OFF及错误说明全部提供中文主界面。
   - 固定错误码保留英文机器标识；旁边显示短中文解释与下一动作。
   - 不把“保存”写成“启用”，不把`PAUSED`写成已投放。

## 不变的安全边界

- Write出厂OFF，只有当前系统Business Owner可输入页面确认句开启。
- 只允许`MYR`、只创建`PAUSED`对象、每次六对象逐项批准。
- 账户／控制／本轮批准三层预算取最小值；每日写入次数受限。
- 设置、Token、Brain、Workspace、广告账户、Creative或权限revision漂移即停止。
- Emergency OFF跨请求共享且必须赢得并发竞态。
- 旧P27 Stage旁路继续禁止；不得恢复或隐藏暴露。

## 最小验收

1. 自动素材列表的资产归属、分页、空列表、权限不足与Token轮换。
2. `LEARN_MORE`及Owner批准的CTA白名单正例；未批准CTA负例。
3. 中英文错误包含具体非敏感差异，不含Secret。
4. 所有非Secret字段在验证失败后保留；所有Secret字段清空。
5. 中文界面手机与电脑可用，固定错误码可复制。
6. 六对象全部`PAUSED`、Meta花费0、Emergency OFF、竞态、预算与旧Stage旁路回归。
7. 先在Owner系统真实PASS，再制作学员Upgrade Kit；未通过不得进入学员母版。
