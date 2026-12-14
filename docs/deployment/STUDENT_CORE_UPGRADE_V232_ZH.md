# 学员系统升级说明：v2.3.2 代码升级包

这份说明给已经在 Railway 上用自己系统的学员，以及帮学员操作的 Codex 或 Claude Code。先遵守 `AGENTS.md`；两者冲突时以 `AGENTS.md` 为准，并停下说明。

一句话：这次升级**只换官方程序文件，不碰你的资料**（`/data`、公司大脑、CRM、对话、Meta 设定、License 都不动）。每一个会改东西的动作，都要你本人点头。

本文的「Owner」指发布和审批升级包的一方（老师方）；「Owner 帐号」指你登录自己 Dashboard 的帐号。

## 0. 这次升级适用于谁

- 只适用于起点版本 Fingerprint 为 `d5ea80e9100a73cfd225e4381c5dbe7926574f768640fbbbeffa9da4e2b5a247` 的系统。不是这个版本，工具会以 `CORE_UPGRADE_FROM_RELEASE_MISMATCH` 停下，不会改任何文件。
- 升级包只做 `CODE_ONLY_NO_SCHEMA_MIGRATION`：不改数据库结构，也不改数据库迁移、启动检查和数据库格式相关的文件。包里如果有这类改动，工具会以 `CORE_UPGRADE_SCHEMA_MIGRATION_FORBIDDEN` 或 `CORE_UPGRADE_SCHEMA_LAYER_FORBIDDEN` 停下，不改任何文件；看到这两个错误码就停下找老师。需要改数据库的更新另有流程，不用这个包。

## 1. 开始前确认（全部只读）

1. 电脑上的 Node 版本是 24.11 或更新：运行 `node --version`。
2. 在你自己的 Private 仓库里，`git status --short` 没有任何输出（工作区干净）。有未提交的修改先停下，问你的 Codex 怎么处理，不要丢掉。
3. Railway 的自动部署保持关闭。
4. 打开 Railway：`Project → Service → Deployments`，记下现在正在运行、状态为 `SUCCESS` 的 Deployment ID、时间和对应的 Git commit。这是之后「回到上一个版本」用的。
5. 记下 Dashboard 里几项**非秘密**资料，升级后用来对照：公司大脑是否 ACTIVE、CRM 大约有几笔、最近几段对话的标题、Meta 设定是否仍为关闭。不要记录或截图密码、Token、OTP、License Key。

## 2. 备份

Railway Hobby 方案不能建立 Volume 备份，所以这次升级**不依赖 Railway 备份**。因为这次只换程序、不碰 `/data`，资料本来就留在原 Volume 里；要备份的是「回得去的程序版本」和「你自己手上的原始资料」。

1. **Git 分支**：在升级前的那个 commit 上建立新分支 `upgrade/v2.3.2`，并记下升级前的 commit SHA（`git rev-parse HEAD`）。原本的分支不动，回滚时直接回到它。
2. **Portable Brain 原始文件**：系统目前没有「导出公司大脑」的按钮，只能导入。请确认你当初导入的 Portable Brain 文件还在自己电脑里，另外复制一份到安全的地方。不要把它放进 Git 仓库。
3. **Railway 上一个成功 Deployment**：第 1 节第 4 步记下的 ID 就是程序的备份。

## 3. 取得并核对升级包

1. 升级包只接受 Owner 私下提供的版本。不接受聊天里来源不明的包或 SHA。
2. 把 ZIP 解压到**仓库外**的新文件夹，例如 `C:\NexRep-Upgrade\v2.3.2\`。不要解压到仓库里面。
3. 核对两个 SHA-256，都必须和 Owner 公布的值完全一样：
   - ZIP 文件本身：Windows 用 `Get-FileHash <ZIP路径> -Algorithm SHA256`；Mac 用 `shasum -a 256 <ZIP路径>`。
   - 包里的 `core-upgrade-kit.json`：用同样的命令算这个文件。**之后 apply 要填的就是这个值。**它不是你仓库里 `.student-export-manifest.json` 的 SHA。
4. 任何一个不一样，就停下，不要继续。

## 4. 升级工具本身不需要安装依赖

`plan`、`apply`、`recover` 只用 Node 24 自带的功能，在没有 `node_modules` 的仓库里也能运行。不要在仓库根目录运行 `npm ci` 或 `npm install`。

升级后的检查（第 8 节）需要依赖，到时按第 8 节装在**仓库外**。

## 5. 先跑只读计划（plan）

在仓库根目录运行（把 `<升级包目录>` 换成第 3 步的文件夹）：

```powershell
node <升级包目录>\core-upgrade-kit.mjs plan --repo . --kit <升级包目录>
```

这一步不会改任何文件。看结果里的这几项：

- `status` 是 `READY`，`schemaMigrations` 是 `FORBIDDEN`，`dataPathsTouched` 是 `false`：可以进入第 7 步。
- `summaryZh` 是一句中文总结。
- `kitManifestSHA256` 必须等于你在第 3 步算出的 `core-upgrade-kit.json` SHA。

`status` 是 `BLOCKED` 时，按第 6 节处理。

## 6. 计划显示 BLOCKED 时怎么办

BLOCKED 表示工具为了保护你的改动先停下，**没有改任何文件**。`blockerDetails` 里每一项都有 `code`、`path` 和中文说明。

| code | 意思 | 下一步 |
|---|---|---|
| `STUDENT_FRONTEND_MODIFIED`（`blockers` 里显示为 `STUDENT_FRONTEND_MODIFIED:apps/dashboard/public/app.js`） | 你改过官方前端文件 `apps/dashboard/public/app.js`，而这次更新也要换掉它。 | 请你的 Codex 或 Claude Code 把你加的功能搬到 `extensions/<扩展ID>/`（只能搬到这里，规则见 6.1），先离线测试，再把 `app.js` 还原成官方原版。每一步先给你看 Diff，由你同意后再做。然后重新运行第 5 步。做不到时请找老师。 |
| `CONFLICT` | 你改过某个官方受保护文件，而这次更新也要换掉它。 | 让你的 Codex 给你看三方差异：官方旧版、官方新版、你的版本。由你决定；不能自动覆盖。做不到时请找老师。 |
| `LOCAL_ALREADY_TARGET` | 某个文件已经和新版完全一样，可能之前手工复制过新版文件。 | 回到升级前干净的 Git commit 再试。不要手工改文件来「凑」版本。 |
| `REMOVAL_REVIEW`、`MIGRATION_REVIEW_REQUIRED`、`CONTRACT_REVIEW_REQUIRED` | 这次更新不是代码升级包能安全处理的。 | 停下，找老师。 |

不要为了让计划变 READY 而改 `.student-export-manifest.json`、删除检查、改换行或手工复制官方文件。

### 6.1 把功能搬到 `extensions/` 的规则

- **位置**：只能放在 `extensions/<扩展ID>/`。页面网址是 `/extensions/<扩展ID>/`，接口网址是 `/api/extensions/<扩展ID>/`。扩展ID 用小写英文字母开头，只能有小写字母、数字和 `-`，最长 48 个字符；不能用 `auth`、`license`、`session`、`employees`、`system`、`owner` 或四个官方员工的名称。
- **不要放到 `apps/dashboard/public/student/`**：在那里新增文件，要重新生成官方 Core 文件 `static-assets.manifest.json`，Railway 构建会以 `SOURCE_PROTECTED_CHANGE` 停下，部署不了。
- **文件大小**：每个文件最大 256 KB，`extension.json` 最大 16 KB。超过会以 `EXTENSION_FILE_INVALID` 停下。
- **不能用 CDN，也不能用 inline script**：系统只执行本站的脚本文件。不要从外部网址载入脚本，不要在 HTML 里写 `<script>…</script>` 代码或 `onclick=` 这类属性；脚本要写成独立的 `.js` 文件放在 `pages/` 里。
- **有错的扩展会被停用，其他扩展和主系统照常运作；缺 booking 扩展时，系统改用内建的预约助理，也不会挡住主系统。**
- 系统启动时会逐一检查 `extensions/` 里的**每一个**扩展，哪一个有下面的错，就只停用那一个，并记下固定错误码：
  - `extension.json` 写错：多了或少了栏位、`id` 和文件夹名称不同、能力不在允许范围内（`EXTENSION_MANIFEST_INVALID`、`EXTENSION_CAPABILITY_REJECTED`）。
  - 路径错：页面、接口或员工文件的路径格式不对、文件不存在、用了连结或快捷方式（`EXTENSION_PATH_REJECTED`、`EXTENSION_LINK_REJECTED`、`ENOENT`）。
  - 文件太大（`EXTENSION_FILE_INVALID`）。
  - 多余文件：`extensions/` 最上层只能有 `README.md`、`sdk.d.ts` 和各扩展的文件夹，其他文件会记为 `EXTENSION_ROOT_FILE_REJECTED`；文件夹名称不合规则记为 `EXTENSION_MODULE_INVALID`；扩展超过 16 个，多出的记为 `EXTENSION_LIMIT_REACHED`。
- **仍然要小心**：扩展的接口程序如果写出死循环或很吃 CPU 的运算，会拖慢甚至卡死整个系统，停用机制挡不住这种情况。
- **不要删除、改名或搬走官方的 `extensions/booking/`**：缺少它时系统会改用内建的预约助理，但你在 booking 扩展里的页面和设定就不见了。

所以部署前一定要先跑离线检查：

1. 按第 8 节装好依赖后，在仓库根目录运行启动时同样的扩展检查：

   ```powershell
   node --import tsx -e "import('./deploy/railway/classroom/registry.ts').then(m=>m.loadExtensionReport('.')).then(r=>{if(r.disabled.length){console.error('EXTENSIONS_DISABLED',r.disabled.map(d=>(d.id??'-')+':'+d.code).join(','));process.exitCode=1;return;}console.log('EXTENSIONS_OK',r.extensions.map(e=>e.definition.id).join(','))}).catch(e=>{console.error(e.code??e.message);process.exitCode=1})"
   ```

   要看到 `EXTENSIONS_OK`，后面列出 `booking` 和你的扩展ID，才算通过。看到 `EXTENSIONS_DISABLED`（后面列出被停用的扩展和错误码，例如上面列的那些）就不要部署，先修好或找老师；不修的话，那个扩展上线后不能用。
2. 这个检查只看启动时会检查的部分：扩展文件夹里面多出的其他文件、接口程序本身写得对不对，它都不检查。扩展自己的 `tests/` 也要跑（要求见 `EXTENSIONS_RULES.md` 的「最低验收」）。

## 7. 执行一次升级（apply）

只有第 5 步是 READY，并且你已经看过计划，才运行一次：

```powershell
node <升级包目录>\core-upgrade-kit.mjs apply --repo . --kit <升级包目录> --approve-manifest-sha256 <core-upgrade-kit.json 的 SHA-256>
```

- 成功会显示 `status: APPLIED`。
- 工具会在仓库的**上一层文件夹**暂时建立 `.nexrep-core-upgrade-…` 文件夹，完成后自动删除。你的电脑要允许在那里写入；GitHub Desktop 看不到它，这是正常的。
- 出错时，工具会先自动恢复到升级前，再显示错误码。错误输出第一行是固定错误码，第二行是中文说明。

## 8. 本机检查

1. `git status --short` 和 `git diff --stat`：只应看到官方文件和 `.student-export-manifest.json` 有变化；`extensions/`、`apps/dashboard/public/student/` 和你自己的文件不应改变。
2. 让你的 Codex 给你看完整 Diff。
3. 实际运行检查，不能跳过，再和升级包里的**已知失败清单**对照。依赖由你的 Codex 或 Claude Code 装在**仓库外**的新文件夹，不要在仓库根目录运行 `npm ci` 或 `npm install`。Windows（PowerShell，在仓库根目录）：

   ```powershell
   node tools/cloud-build/dependency-projection.mjs prepare . ..\nexrep-deps-v232
   npm ci --prefix ..\nexrep-deps-v232 --include=dev --ignore-scripts --no-audit --no-fund
   node tools/cloud-build/dependency-projection.mjs attest ..\nexrep-deps-v232
   New-Item -ItemType Junction -Path node_modules -Target ..\nexrep-deps-v232\node_modules
   node <升级包目录>\core-upgrade-kit.mjs check --repo . --kit <升级包目录> --logs ..\nexrep-check-v232-1
   cmd /c rmdir node_modules
   ```

   Mac 把第 4 行换成 `ln -s ../nexrep-deps-v232/node_modules node_modules`，最后一行换成 `rm node_modules`（不要加 `-r`）。

   - `..\nexrep-deps-v232` 必须是还不存在的新文件夹。放在仓库里面会被工具拒绝（`PROJECTION_DESTINATION_MUST_BE_OUTSIDE_CORE`）。
   - `attest` 要显示 `BASE_CLOUD_INSTALLED_DEPENDENCIES_VERIFIED`。装不了依赖或 `attest` 失败，就停下联系老师。
   - 最后一行只删除连结，不删除依赖本身。删除后 `git status --short` 不应出现 `node_modules` 或其他新文件。

   **为什么用 `check`，不直接看 `npm run check`**：`npm run check` 一遇到失败就停，后面几项根本不会跑。`check` 命令按同样的顺序，把 `npm run check` 的四项（`typecheck`、`npm test`、`test:cloud-build`、`test:student-core-upgrade`）**每一项都跑完**，然后逐项对照升级包里的 `known-check-failures.json`。这份清单由 Owner 封印 v2.3.2 时，用干净的母版跑同样的四项产生，它的 SHA-256 写在 `core-upgrade-kit.json` 里。被改过或不属于这个版本，工具会以 `CORE_UPGRADE_KNOWN_FAILURES_MISMATCH` 停下，所以不能自己改清单。

   **对照方法（4 步分开跑、每一步分开对照）**：

   1. `check` 依序单独运行 4 步：`npm run typecheck` → `npm test` → `npm run test:cloud-build` → `npm run test:student-core-upgrade`。前一步失败，后面几步**照样会跑**。结果的 `steps` 列出每一步的 exit code 和失败数，`--logs` 文件夹里每一步各有一个完整输出（`typecheck.log`、`test.log`、`test-cloud-build.log`、`test-student-core-upgrade.log`）。
   2. 每个失败用「步骤｜测试文件｜测试名称｜失败原因」认定（类型检查是「步骤｜文件｜TS 错误码与说明」）。「失败原因」是一串 16 位的代码（`cause:` 开头），由错误种类、错误码、断言内容、第一个出错的程序位置，以及内层原因（`[cause]`，例如连线被拒还是凭证过期）算出来，不看行号、耗时、编号和你电脑上的路径，也不含测试里的资料。因为认定里带着步骤名称，每一步只和清单里**同一步**的项目对照：例如 `test:cloud-build` 的失败，不能用清单里 `npm test` 的项目抵消。
   3. 一个失败只有在清单里有**完全相同**的一项，才算已知失败。**测试名称相同、但失败原因不同，也算新失败**（例如清单里是「回 403」，你这里变成「回 500」）。任何一步出现清单外的失败，第一次检查的结果是 `RERUN_REQUIRED`（要原样重跑一次）；重跑后仍有，才是 `NEW_FAILURES`。
   4. 读不出失败原因的失败，一律算新失败：
      - 测试失败但读不出原因，会记成「…｜cause:NONE」。
      - 某一步异常结束、又读不出失败名称，会记成「该步骤｜EXIT_NONZERO_NO_PARSED_FAILURE」。
   5. **你电脑的 Node 主版本和操作系统，必须和老师产生清单时一样**。清单里记着老师的环境（`knownListEnvironment`），结果里也会显示你的环境（`thisEnvironment`）。Node 主版本（例如 24）或操作系统（Windows、Mac）不同时，同一个失败的错误文字可能不一样，没办法对照，所以 `check` 会以 `CORE_UPGRADE_CHECK_ENVIRONMENT_MISMATCH` 停下，**什么都不跑**。这时不准记成 PASS：请把错误信息后面的 `listEnvironment=` 和 `thisEnvironment=` 两行交给老师，换成相同环境再跑，或请老师提供你这个环境的升级包。小版本不同（例如 24.11 和 24.19）可以照常对照。
   6. 不要自己手工对照或删减清单；以 `check` 的结果为准。

   **看结果里的 `status`**：

   | `status` | 意思 | 下一步 |
   |---|---|---|
   | `PASS` | 四项全部通过。 | 继续第 9 节。 |
   | `PASS_WITH_KNOWN_FAILURES` | 有失败，但**每一个**都在已知失败清单内。按规定算通过。 | 继续第 9 节。`knownFailuresNotSeen` 是清单里这次没出现的项目，不用处理。 |
   | `RERUN_REQUIRED`（第一次检查，命令 exit code 是 1） | 至少一个失败不在清单内。有些失败是偶发的（例如 Node 程序本身当掉），所以要原样再跑一次。 | **不要改任何文件**，也**先不要删除 `node_modules` 连结**。复制结果里 `rerunCommand` 那一整行执行（它会用新的 `--logs` 文件夹，并用 `--previous-logs` 指向这一次）。在重跑结果出来前，不准记成 PASS，也不要 Commit、Push 或部署。 |
   | 重跑后是 `PASS` 或 `PASS_WITH_KNOWN_FAILURES`（`passedOnRerun: true`） | 第一次的新失败这次没有再出现。按规定视为通过。 | 继续第 9 节。两次的 logs 文件夹都留着，不要删。 |
   | 重跑后是 `NEW_FAILURES`（命令 exit code 是 1） | 重跑后仍然有清单外的失败（`repeatedNewFailures` 是和第一次相同的那几个）。 | **停下**：不要 Commit、Push 或部署，**不准记成 PASS**，也不要改测试或清单。把 `newFailures` 的第一条，以及**两次的** `--logs` 文件夹都交给老师。 |

   - **只能重跑一次**。`--previous-logs` 只接受第一次检查、而且结果是 `RERUN_REQUIRED` 的那个文件夹（同一个升级包、同一个仓库）；拿重跑的文件夹、通过的文件夹或别人的文件夹，会以 `CORE_UPGRADE_CHECK_PREVIOUS_INVALID` 停下。
   - **重跑必须「原样」**，下面任何一项不符合，工具都会拒绝，而且**不会**用掉这次重跑的机会：
     - 重跑的 `--logs` 只能是 `rerunCommand` 写的 `<第一次的文件夹>-rerun`，换其他名字会以 `CORE_UPGRADE_CHECK_RERUN_LOGS_INVALID` 停下。
     - 第一次检查时，工具记下了仓库里每个程序和测试文件的指纹（git 仓库：已追踪和没被忽略的文件；被 `.gitignore` 忽略的测试输出不算）。之后改过、新增或删除任何一个文件，都会以 `CORE_UPGRADE_CHECK_RERUN_INPUT_CHANGED` 停下。**不要**为了让测试通过去改文件；遇到这个错误，不准记成 PASS，把两个 logs 文件夹交给老师。
     - Node 主版本和操作系统要和第一次相同，否则以 `CORE_UPGRADE_CHECK_RERUN_ENVIRONMENT_MISMATCH` 停下。
   - 重跑一开始，工具会在第一次的文件夹写一个 `rerun-claimed.json`。之后再用同一个第一次记录重跑（就算删掉 `-rerun` 文件夹也一样），会以 `CORE_UPGRADE_CHECK_PREVIOUS_ALREADY_USED` 停下。重跑中途当掉也不能再重跑，请找老师。
   - 每一次检查都会在自己的 `--logs` 文件夹写一份 `check-result.json`（第几次、结果、新失败）。重跑写在新的文件夹，所以第一次的记录不会被覆盖。重跑的记录会注明第一次的文件夹和它的 SHA-256。

   - 结果里 `knownListPresent` 是 `false`，表示这个升级包没有已知失败清单，任何失败都算新失败。
   - 结果里 `unreadableFailures` 大于 0，表示有失败读不出原因（已经算在 `newFailures` 里）。
   - 出现其他固定错误码（例如 `CORE_UPGRADE_CHECK_DEPENDENCIES_MISSING`、`CORE_UPGRADE_CHECK_NOT_UPGRADED`），照第二行的中文说明处理；做不到就找老师。
   - `--logs` 必须是仓库外、还不存在的新文件夹，里面会保存四项检查的完整输出。`RERUN_REQUIRED` 时，`rerunCommand` 已经帮你换好新名字（原本的名字后面加 `-rerun`）。
   - 上面指令区的最后一行（删除 `node_modules` 连结）要等**全部检查结束**才做：结果是 `RERUN_REQUIRED` 时，先跑完 `rerunCommand`，再删连结。

## 9. 每一步都要你分别同意

Commit、Push、PR／Merge、Railway Deploy 是四个不同的动作，每一个都要你本人分别同意。前一个同意不代表后一个也同意。部署时继续使用原来的 Service、Domain 和 `/data` Volume，不建立新的。

## 10. 部署后检查

1. `/healthz` 正常；可以用原来的 Owner 帐号登录；License 状态正常，没有要求重新激活。
2. 对照第 1 节第 5 步：公司大脑仍是 ACTIVE、CRM 笔数相同、对话还在、Meta 设定仍为关闭。
3. 你在 `extensions/` 和 `student/` 做的页面仍然可以打开。
4. 部署失败时，先在该 Deployment 的 `Deploy Logs` 找第一条固定错误码（例如 `STUDENT_CLOUD_STARTUP_FAILED STAGE=… CODE=…`），不要连续 Restart 或重新部署。

## 11. 回滚：三种情况

| 情况 | 怎么做 | 资料会怎样 |
|---|---|---|
| **A：apply 中途断掉**（电脑关机、窗口被关），仓库里出现 `.student-core-upgrade-journal.json` | 用**同一个升级包**运行 `node <升级包目录>\core-upgrade-kit.mjs recover --repo .`，看到 `ROLLED_BACK` 后重新从第 5 步开始。这时如果误跑了 `plan` 或 `apply`，会看到 `CORE_UPGRADE_RECOVERY_REQUIRED`，不会改任何文件；照样运行 `recover`。不要手工删除 Journal 或临时文件。 | 程序回到升级前；`/data` 本来就没碰。 |
| **B：已经升级但还没部署** | 回到原本的分支（升级前的 commit），`upgrade/v2.3.2` 分支先保留不删。 | Railway 上仍是旧版，资料不变。 |
| **C：已经部署，但新版有问题** | 在 Railway `Deployments` 找第 1 节记下的那个 `SUCCESS` Deployment，点 `⋯ → Rollback`，由你本人确认。Rollback 后检查 `/healthz`、登录和资料。 | 程序回到旧版，继续使用同一个 Volume。这次升级不改数据库结构，所以旧版可以直接读同一份资料。 |
| **C2：旧 Deployment 不能用**（找不到、没有 Rollback 选项，或已被 Railway 清掉） | 从第 1 节、第 2 节记下的**旧 commit** 重新部署。这一步**要 Owner 批准**，由老师协助，不要自己试。仍使用原来的 Service、Domain 和 Volume，不建立新的。 | 程序回到旧 commit 的版本；资料不变，理由同 C。 |

Restart 只是重启当前版本，不是回滚。不要删除 Volume、重新激活 License 或重建 Service 来「碰运气」。回滚后如果仍然启动失败，记下第一条固定错误码，停下找老师。

## 12. 绝对不要做

- 不要运行 `git pull --allow-unrelated-histories`、整个文件夹覆盖、重新 Use this template，或复制别人的仓库来升级。
- 不要改 `.student-export-manifest.json`、`.gitattributes`，不要用 `git add --renormalize`。
- 不要把密码、Token、OTP、License Key 或 `/data` 里的资料贴到聊天、截图或 Git。
- 不要在 `plan` 不是 READY 时运行 `apply`，也不要重复运行 `apply`。
