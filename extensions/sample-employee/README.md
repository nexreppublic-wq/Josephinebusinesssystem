# 范本 AI 员工（sample-employee）

打开：Dashboard「扩展区」→ 范本 AI 员工，或网址 `/extensions/sample-employee/`。它也会自动出现在 3D 虚拟办公室的「扩展区」房间。

**它会做什么**
- 聊天：按 `api/settings.js` 里的「常见问答」回答（关键字吻合越多越优先）；没有答案就照设定的话请你补充或找真人。
- 出报告：按「出预约报告」，整理接下来 7 天已确认的预约（只读，不含客户名字和备注）。

**它不会做什么**：不调用 AI、不读公司大脑、不发 WhatsApp、不建广告、不改任何资料。
（目前扩展区只开放「读预约」给扩展；要让扩展员工真的调用 AI 或读大脑，需要以后另批的系统端口。）

## 叫你的 Codex 照这个范本做新员工

把下面这段直接贴给你的 Codex / Claude Code（把名字换成你要的）：

> 请照 extensions/sample-employee 这个范本，在 extensions/ 里做一个新员工「广告小编」：
> 1. 把整个 sample-employee 文件夹复制成 extensions/ad-writer（文件夹名只用小写英文、数字和 -）。
> 2. 新文件夹里：extension.json 的 id 改成 ad-writer、displayName 改成「广告小编 / Ad Writer」；
>    employees/sample-helper.json 改名成 employees/ad-writer-helper.json，里面 id 改成 ad-writer-helper、displayName／role 改成新员工的；
>    extension.json 的 employees 改成 ["employees/ad-writer-helper.json"]；
>    pages/index.html 里两个 /extensions/sample-employee/ 都改成 /extensions/ad-writer/；
>    pages/employee.js 第一行的 EXTENSION 改成 "ad-writer"。
> 3. 打开 api/settings.js：employeeId 改成 ad-writer-helper，再改名字、职责、说话方式、常见问答和报告标题。
> 4. 不要改别的文件，不要加套件，不要放网址、密码或 API Key。
> 5. 跑：node --test extensions/ad-writer/tests/sample-employee.test.mjs 和扩展离线检查，全部通过再给我看 diff。

第二、第三个员工照样复制、换名字就好。每个员工的 id 在整个系统里都不能重复。

## 设定文件 `api/settings.js`

| 想改 | 栏位 |
|---|---|
| 名字、角色 | `name`、`role`（中英文） |
| 负责事项（显示在页面和办公室） | `duties` |
| 说话方式：开场白、结尾、答不出来时 | `voice.greeting`、`voice.signOff`、`voice.fallback` |
| 快捷问题按钮 | `suggestions` |
| 常见问答 | `faq`：每条有 `keywords`（问题里出现任一关键字就回答）和 `answer` |
| 报告天数、标题 | `report.days`（1–31）、`report.title`、`report.empty` |

`employees/*.json` 里的 `brainModules`、`tools` 是系统要求的员工声明；这个范本只用 `booking.read`，不读大脑。

## 改完一定要跑

```powershell
node --test extensions/sample-employee/tests/sample-employee.test.mjs
```

它会检查：设定没有填错、文件夹名／extension.json id／员工文件／settings.employeeId 一致、文件大小、没有外部网址／API Key／inline script、只读。再跑扩展离线检查（见 `extensions/virtual-office/README.md`），看到 `EXTENSIONS_OK` 才部署。

## 接口（给想看程序的人）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/extensions/sample-employee/` | 名字、职责、开场白、快捷问题（中英） |
| GET | `/api/extensions/sample-employee/profile` | 给虚拟办公室读名字和角色 |
| POST | `/api/extensions/sample-employee/chat` | `{message, language?}` → 按常见问答回答 |
| POST | `/api/extensions/sample-employee/report` | `{language?}` → 接下来 N 天预约报告 |

登录、License、Host、Origin、CSRF 都由系统先检查，扩展不用自己做。
