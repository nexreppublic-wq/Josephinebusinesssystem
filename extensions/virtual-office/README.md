# 3D 虚拟办公室（官方示范扩展）

打开：Dashboard「扩展区」→ 3D 虚拟办公室，或网址 `/extensions/virtual-office/`。

- **只读**：只读取 Dashboard 本来就有的员工状态（`GET /api/home`、`GET /api/extensions`），不会改任何资料、不会调用 AI、不会发消息。
- **员工自动出现**：系统原有的 4 位 AI 员工，以及「扩展区」每个扩展 `employees/*.json` 里的员工，都会自己坐进办公室。新员工没设定外观时，用预设角色和系统里的名字，先坐在「扩展区」房间。
- 扩展如果提供 `GET /api/extensions/<扩展ID>/profile`（回传 `{employees:[{id, displayName, role}]}`），办公室就会用它的名字和角色。`sample-employee` 范本已经有这个接口，照着复制就好。
- 画面用 CSS 3D 做（没有 three.js、没有 CDN、没有外部字体或图片），手机也能看；可以拖动转视角、点员工看详情。

## 想换样子：只改 `pages/office-config.js`

可以请自己的 Codex / Claude Code 帮你改，例如：

> 请打开 extensions/virtual-office/pages/office-config.js，把公司名称改成「XX 学院 AI 总部」，主色改成蓝色，把销售顾问的名字改成 Ivy、坐到销售部第二个位子。改完跑检查指令。

能改的东西（文件里每一段都有中文说明）：

| 想改 | 在哪里 |
|---|---|
| 公司名称、标语 | `brand` |
| 颜色 | `theme`（只能填 `#RRGGBB`） |
| 房间：名称、招牌、颜色、位置、大小、摆设 | `rooms`（地板 14 × 10 格；`welcome: true` 是新员工默认房间） |
| 员工名字、角色、负责事项、外观、房间、座位 | `people`（用 `agentId` 对应系统里的员工；没有 `agentId` 的是额外加的人，例如「你」） |

为什么是 `.js` 不是 `.json`：扩展页面只允许 `.html/.css/.js/.svg`，学员仓库的构建检查也只接受这些类型；所以设定写成 `export default { ... }`，里面的写法和 JSON 一样。

填错不会让系统停摆：错的项目改用默认值，页面上方会列出是哪几项。

## 改完一定要跑

在仓库根目录：

```powershell
node --test extensions/virtual-office/tests/office-config.test.mjs
```

全部 ✔ 才部署。再跑一次扩展离线检查（会检查所有扩展；看到 `EXTENSIONS_OK booking,…,virtual-office` 才算通过）：

```powershell
node --import tsx -e "import('./deploy/railway/classroom/registry.ts').then(m=>m.loadExtensionRegistry('.')).then(r=>{if(!r.some(e=>e.employees.some(x=>x.id==='booking-assistant')))throw {code:'BOOKING_EXTENSION_REQUIRED'};console.log('EXTENSIONS_OK',r.map(e=>e.definition.id).join(','))}).catch(e=>{console.error(e.code??e.message);process.exitCode=1})"
```

## 限制

- 每个文件最多 256 KB，`extension.json` 最多 16 KB；不能用 CDN、外部网址或 inline script；不能加新套件。
- 不要改 `extension.json` 的栏位；不要动 `extensions/booking/`。
- 状态只显示系统真的回报的东西；读不到时显示「状态不明」，不会假装在工作。
