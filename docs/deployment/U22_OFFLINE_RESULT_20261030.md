# U22 Student Channel Setup 离线结果

日期：2026-10-30  
基线：`student-cloud-template` commit `01b7164c490c523eff60677dab1504773dd4a513`  
状态：`SYNTHETIC PASS / REAL NOT RUN / DOCKER IMAGE BUILD NOT RUN`

本候选独立于F的v2.3；没有Push、Deploy、Railway、License、Meta、WhatsApp或Provider真实调用。

## B1 启动隔离

- `StudentChannelSetup.initialize()`分别隔离WABA和Meta初始化。Vault JSON损坏、Key/AAD错误、父目录链接、旧Brain绑定及数据库绑定失配只把对应渠道置为`RECONFIGURATION_REQUIRED`；Dashboard、Booking及四员工的主启动不抛出渠道错误。
- 渠道状态、Webhook及所有写操作继续Fail Closed；HTTP返回固定不可用码，不回显异常细节或Secret。
- 原密文、Key和数据库记录不在启动失败时删除、重建或覆盖。

## B2 自定义domain变化

- 自动迁移已停用；`migrateOrigin`及`migrateToCurrentOrigin`固定拒绝并且不写文件。
- 当前`PREVIEW_PUBLIC_ORIGIN`与Vault记录不一致时，主系统仍可启动，渠道显示“domain已变更，请重新设定”。
- 学员必须先在Meta更新Webhook，再在Dashboard完整重新填写保存。保存后仍为OFF；WABA必须重新执行精确归属绑定。既有同一连接的DB Webhook仅在验证事务内更新，回复策略强制OFF。
- OFF但已绑定和先前已启用两类状态均有离线定点测试；重新设定不会自动重新启用。

## B3 WABA归属

- 需要`business_management`、`whatsapp_business_management`、`whatsapp_business_messaging`。
- 只接受Business的`owned_whatsapp_business_accounts`或`client_whatsapp_business_accounts`精确包含WABA、WABA直接Owner信息精确匹配Business、Phone Number精确属于该WABA。
- 已删除“Business验证失败仍继续”的fallback。缺权限返回精确的`OWNER_CHANNEL_REQUIRED_PERMISSION_<PERMISSION>`并在写数据库前停止。

## B4 Dashboard 55/61复核

历史大组结果仍保留为55/61，不能写成全PASS。同一commit、同一Node环境、同一`tests/dashboard/*.test.ts`范围重新对照：

- v2.2基线：2/7 PASS；U22：4/9 PASS。U22新增两个HTTP测试均PASS；两边共有的5项失败完全相同。
- `DashboardBusinessIdentityV1...`：期望`#315D62`、实际`#D6AF45`；v2.2同样FAIL。
- `Portable V1 import...`：期望HTTP 400、实际403；v2.2同样FAIL（现有License门）。
- `visual identity endpoint...`：期望200、实际403；v2.2同样FAIL（现有License门）。
- `Company Brain UI preserves...`：`ReferenceError: document is not defined`；v2.2同样FAIL。
- `Dashboard route and navigation contracts...`：既有`updates`路由造成期望漂移；v2.2同样FAIL。
- 历史第6项为受限测试环境拒绝本机`127.0.0.1`连接（`connect EACCES`）；同一U22页面测试在仅允许本机loopback后1/1 PASS。它不是产品网络调用，也不能当作真实Cloud PASS。

## B5 Meta READ保存失败

- 写加密文件失败后，数据库连接被补偿到`NOT_CONNECTED`且`readCapability=false`；不会留下半启用READ。
- 同一表单随后重新保存可成功，最终仍为OFF。合成磁盘失败与重试定点测试PASS。

## B6 真实验证顺序

`自定义domain → 激活合成Company Brain → Meta READ → WABA`。第一轮优先评估Meta开发者测试号码，但它能否覆盖Business归属、Webhook和入站接收仍为`UNKNOWN`，不能当作真实号码PASS。

## 离线测试

- TypeScript `tsc --noEmit`：PASS。
- U22／WABA归属／Meta READ／私有页面定点：29项；普通受限环境28/29，唯一loopback项因本机端口权限失败；只开放`127.0.0.1`后该项1/1 PASS，合计功能结果29/29 PASS。
- Owner WABA Vault／Receive Only／受控Human安全回归：4/4 PASS。
- Student Clean Export：2/2 PASS；业务资料泄漏、默认空资料和确定性验证PASS。
- 精确Source Build／Docker Context策略：6/6 PASS。首轮因证据生成目录暂留源码树而正确报`SOURCE_OUTSIDE_INVENTORY`；删除该已验证临时目录后，干净工作区复验6/6 PASS，安全门未放宽。
- Secret不回显、默认OFF、未知绑定Fail Closed、v2.2私有目录保留、自动迁移禁用、WABA精确归属、磁盘失败补偿均在上述范围内覆盖。
- 无PGlite schema或migration变化；0001–0034未修改。
- Clean Export、Source Manifest、Docker Context与最终指纹在最后生成步骤重新验证；最终值在交付回报中列出，避免本文件自引用。

## 未完成

- 真实Docker image build：`NOT RUN`。当前主机没有Docker／Podman／WSL引擎；Source Build和Context验证不能替代镜像构建。
- 真实Meta／WABA／Webhook／Token：`NOT RUN`。
- v2.3合并与真实Cloud：`NOT RUN`。
- Meta开发者测试号码的归属及接收能力：`UNKNOWN`。
