# 扩展区开发说明（给学员的 Codex／Claude Code）

学员用自己的 Codex 或 Claude Code，在 `extensions/<扩展ID>/` 增加页面和后端接口。这份说明讲**目前系统实际支援的部分**；`EXTENSIONS_RULES.md` 的规则仍然有效，两份说法不一样时，以程序实际行为（本文）为准，并告诉老师。

## 1. 能做什么、不能做什么

> **扩展不是沙盒。** 扩展的后端程序和整个系统在**同一个程序里执行，拥有完整权限**：它可以读环境变量（包括 OpenAI、Meta 等 API Key）、读写文件、连到任何网络。系统**不会阻止**这些动作。所以**只安装你自己写的、或你信任的扩展**；不要安装来路不明的扩展。

| 可以 | 不可以 |
|---|---|
| 页面：HTML、JS、CSS、SVG，网址是 `/extensions/<扩展ID>/` | 直接连数据库、读写文件、读环境变量或 Key、连外部网络（**这是规则，系统拦不住**，见上面的说明）；页面载入其他网站的脚本（这一项会被浏览器挡下） |
| 后端接口：`/api/extensions/<扩展ID>/…` | 新增资料表或 Migration |
| 读取、新增、修改、取消预约（需要在 `capabilities` 声明） | 改 `extensions/` 以外的任何文件（包括 `app.js`、Core、License、登录） |
| 在 Dashboard「扩展区」看到自己的扩展，并开启页面 | 用 inline script 或 `onclick=` 这类属性 |

- 只有登录的 Owner 能打开扩展页面和接口；登录、License、Host／Origin、CSRF 由系统先检查，扩展不用、也不能自己做。
- **AI 员工**：`employees/<员工ID>.json` 会被检查格式，但这一版**只有官方的预约助理（`booking-assistant`）真的能用**。你新增的员工定义只是声明，还不能聊天或执行任务。

## 2. 文件结构

```text
extensions/<扩展ID>/
  extension.json      必须
  api/index.ts        必须：后端入口
  pages/index.html    要有页面时才需要（扩展区的「开启」按钮就是开这一页）
  pages/app.js        页面用的脚本、样式、图片
  tests/              你自己的离线测试
  README.md           给人看的说明
```

`extension.json`（栏位不能多也不能少）：

```json
{
  "format": 1,
  "id": "my-notes",
  "displayName": "我的笔记",
  "api": "api/index.ts",
  "pages": ["pages/index.html", "pages/app.js", "pages/style.css"],
  "capabilities": [],
  "employees": []
}
```

- `id` 要和文件夹名称一样：小写英文字母开头，只能有小写字母、数字、`-`，最长 48 个字符。不能用 `auth`、`license`、`session`、`employees`、`system`、`owner` 或官方员工的名称。
- `capabilities` 只能是 `booking.read`、`booking.write`，或空的 `[]`。
- 每个文件最大 256 KB（`extension.json` 和员工文件最大 16 KB），最多 16 个扩展。
- 部署时只会带上这些类型的文件：`extension.json`、`README.md`、`pages/` 下的 `.js .css .html .svg`、`api/` 下的 `.ts .js`、`employees/` 下的 `.json .md`、`tests/` 下的 `.ts .js .mjs .json`。其他文件不会进入云端。

## 3. 页面怎么写

- 所有页面文件都要列在 `pages`。网址用**文件名**：`pages/app.js` 的网址是 `/extensions/my-notes/app.js`。所以不同子文件夹里不要放同名文件。
- 在 HTML 里用 `<script src="app.js"></script>` 载入脚本。不能写 inline script，也不能载入其他网站的脚本。
- 读资料（GET）直接 `fetch('/api/extensions/my-notes/')` 就可以。
- 写资料（POST／PUT／PATCH／DELETE）需要 CSRF token：

```js
const session = await (await fetch('/api/cloud-license/session', { cache: 'no-store' })).json();
const response = await fetch('/api/extensions/my-notes/', {
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-csrf-token': session.csrf },
  body: JSON.stringify({ text: '…' }),
});
```

- 把用户或资料里的文字放进页面时，要用 `textContent`，不要用 `innerHTML`。

## 4. 后端怎么写

```ts
import type { ExtensionApi } from '../../../deploy/railway/classroom/contracts.js';

export const handle: ExtensionApi['handle'] = async (request, context) => {
  // request.method：'GET'、'POST'…；request.path：'/'、'/abc'…；request.body：POST/PUT/PATCH 的 JSON（最大 32 KB）
  if (request.method === 'GET' && request.path === '/') return { status: 200, body: { bookings: await context.booking.list() } };
  return { status: 404, body: { code: 'NOT_FOUND' } };
};
```

- `context` 里只有 `booking`：`list()`、`get(id)`、`create(value)`、`update(id, value)`、`cancel(id, value)`。没有在 `capabilities` 声明的功能会被拒绝（`EXTENSION_CAPABILITY_REJECTED`）。新增、修改、取消预约都要 `ownerConfirmed: true`，代表 Owner 本人确认过。
- 回传 `{ status, body }`。程序丢出没处理的错误时，系统会回 `503 {"code":"EXTENSION_REQUEST_FAILED"}`，不会把错误内容送给浏览器。
- 档案最上层不要做费时的事。系统启动时会载入这个档案：
  - 载入时丢出错误，或**异步等待**（例如最上层的 `await`）超过 5 秒还没完成 → 只有这个扩展被停用。
  - 最上层有**同步的死循环**，或做大量计算（CPU 密集的初始化）→ 会**拖死整个系统**，5 秒的限制管不到它，系统无法自动停止。只能把这个扩展的文件夹删除或移出 `extensions/`，再重新部署。
- **执行中卡住会影响整个系统**：`handle` 处理请求时如果卡死（例如同步的死循环），或长时间执行，整个系统都会变慢或没有回应，系统**无法自动停止**它。不要在 `handle` 里做大量计算或等待很久的事。

## 5. 资料存在哪里

- 这一版扩展**没有自己的资料库或档案空间**。能存的只有预约（透过 `context.booking`，存在系统的数据库里）。
- 不要把客户个资放在浏览器的 `localStorage`：只存在那一台电脑，换电脑就没有了，也不安全。
- 需要别的资料时，先找老师；不要自己连外部服务，也不要改 Core。

## 6. 离线测试（部署前一定要跑）

扩展只在云端版本（Railway）载入；本机预览不会显示扩展页面，所以部署前用下面的方法检查。

1. 在仓库根目录（依赖已按升级说明连好）运行。它会照启动时的方式检查所有扩展，并实际载入每个 `api` 档：

   ```bash
   node --import tsx -e "import('./deploy/railway/classroom/host.ts').then(m=>m.ClassroomExtensionHost.open('.',{},{run:w=>w()})).then(h=>{const r=h.list();console.log(JSON.stringify(r,null,1));if(r.disabled.length)process.exitCode=1}).catch(e=>{console.error(e.code??e.message);process.exitCode=1})"
   ```

   `disabled` 是空的 `[]`、而且你的扩展出现在 `extensions` 里，才算通过。
2. 跑你自己的测试，例如 `node --import tsx --test extensions/my-notes/tests/*.test.ts`。测试只用合成资料，不连网路。
3. `npm run typecheck`。
4. 先给 Owner 看 Diff 和测试结果，再分别取得 Commit、Push、部署的同意。

## 7. 出错会怎样

- **载入时出错，只停用自己**：`extension.json` 写错、文件缺少、`api` 档载入时丢出错误、`api` 档的异步载入（例如最上层的 `await`）超过 5 秒还没完成，只有那个扩展会被停用，系统和其他扩展照常运作。Dashboard「扩展区」会显示「已停用」和错误码。修好后重新部署，系统会再检查一次。
- **例外**：`api` 档最上层的同步死循环或 CPU 密集的初始化，会在载入时就拖死整个系统，不会被停用，也无法自动停止。只能把这个扩展的文件夹删除或移出 `extensions/`，再重新部署（见第 4 节）。
- **执行中出错**：`handle` 丢出的错误只影响那一次请求（回 `503 EXTENSION_REQUEST_FAILED`）。但**卡死或长时间执行会影响整个系统**，无法自动停止（见第 4 节）。
- **扩展出问题时怎么恢复**：把那个扩展的文件夹删除，或移出 `extensions/`，然后重新部署，系统就会恢复。
- 删除或弄坏官方的 `extensions/booking/`，系统照样启动，但预约页面、预约接口和预约助理都不能用（预约助理回 `BOOKING_ASSISTANT_UNAVAILABLE`）。
- 常见错误码：

| 错误码 | 意思 |
|---|---|
| `EXTENSION_MANIFEST_INVALID` | `extension.json` 不是合法 JSON、栏位多了或少了，或 `id` 和文件夹名称不同 |
| `EXTENSION_CAPABILITY_REJECTED` | `capabilities` 有不支援的项目 |
| `EXTENSION_PATH_REJECTED`、`ENOENT` | 路径格式不对，或列出的文件不存在 |
| `EXTENSION_LINK_REJECTED` | 用了连结或快捷方式 |
| `EXTENSION_FILE_INVALID` | 文件太大 |
| `EXTENSION_MODULE_INVALID` | 文件夹名称不合规则，或用了保留名称（不显示 ID） |
| `EXTENSION_ROOT_FILE_REJECTED` | `extensions/` 最上层有 `README.md`、`sdk.d.ts` 以外的文件（只记下问题，其他扩展照常） |
| `EXTENSION_LIMIT_REACHED` | 超过 16 个扩展（照名称排序，第 17 个以后停用） |
| `EXTENSION_EMPLOYEE_INVALID`、`EXTENSION_EMPLOYEE_BUDGET_INVALID`、`EXTENSION_EMPLOYEE_ID_CONFLICT` | 员工文件格式不对、预算超过上限，或和其他扩展的员工 ID 重复 |
| `EXTENSION_API_INVALID` | `api` 档没有导出 `handle` |
| `EXTENSION_API_LOAD_FAILED`、`EXTENSION_API_LOAD_TIMEOUT` | `api` 档载入时丢出错误，或异步载入超过 5 秒还没完成（同步卡住不会出现这个码，而是整个系统停住） |
