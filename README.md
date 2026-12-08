# 决策台（Orca 插件）

Orca 右侧栏的「决策台」面板，四页：

- 「权限」：每类动作一行，「问我 / 限范围 / 自动」三档，「限范围」时填字段，字段带硬 / 软标签。
- 「运行参数」：全局 worker 并发上限、各部门的唤醒间隔与在研方向上限（`config/limits.yaml`）。部门唤醒的 precheck（`src/precheck.ts`）每次都重新读这个文件，保存后不需要重启任何东西。
- 「手册」：只读浏览知识库 `~/workspace/ai-knowledge/10-User/` 的决策手册与否决清单（bot 判断「如果是用户会怎么做」的依据）。两份手册各一个标签，按领域分节列成表；选一行看规则全文、每次出现的原话 / 行为、日期、来源与「⚠」标注（已推翻、回写自用户否决等）。没有编辑入口：手册由偏好蒸馏每周写入、秘书在用户否决自主决定时用 `src/veto.ts` 追加。每次切到这一页都重新读。

- 「支线」：把对话里的话题归并成支线（一条可跨多个 bot、多个对话），由 Hermes 用 `src/threads.ts` 维护（数据在 `logs/threads/`，事件日志 `logs/threads.jsonl`）。右栏这一页只放概览（各状态条数、要你管的几条）和「在主区域打开支线页（宽）」按钮；完整视图是主区域的标签页：自定义编辑器 `src/threads-editor.ts` 接管 `docs/threads.threads`（仓库里提交的占位文件），按钮经 worker 的 `threads.openTab` 找 agent-office 的工作区、`workspace.open` + `editor.open` 打开它。找法（0.4.1 放宽，远程主机上的检出字段不一定齐）：工作区的名称、项目名、路径、id、所属项目（`project.list` 里名字或路径带 agent-office 的项目 id）任一对上；排序 main 分支优先、其次当前聚焦的；列表里一个都没有时试当前聚焦的工作区；都不行，报错里列出插件看到的工作区（名称、路径、主机、项目）与项目。按钮按下后有「正在打开…」、结果带时间；「重新载入」后显示「已读取 时间」。页面有状态 chip 计数过滤、搜索、按部门 / bot / 最近活动过滤、排序、分组（按部门 / 按 bot / 不分组），每行可展开看对话与 item；每分钟和切回标签页时重新读。只读。
  - 为什么是标签页不是独立窗口：Orca 插件接口没有开独立窗口的方法（面板只能在右侧栏，自定义编辑器只能在编辑器标签页里）；标签页在主区域，宽度够。标签页属于某个工作区，切到别的工作区就看不到，再点一次按钮即可。
  - 「跳到对话」做不到：插件接口没有打开 bot 对话的方法（`host` 只有 workspace / terminal / editor 等），所以每个对话旁是「复制对话 id」，到 Orca 的 bot 页按标题或 id 找。
  - 状态自动推算在 dev 上做（读 `orca bot chats --all`、`orca bot item list`）：item 有 needs-you -> 等你；「部门在做」超过 24 小时没动静 -> 卡住；item 被用户直接标完成而问题没答 -> 警示。
- `src/panel.tsx`：面板与「权限」页；`src/threads-page.tsx`：右栏「支线」页；`src/threads-core.ts`：支线页的过滤 / 排序 / 分组 / HTML 生成（纯函数，可在 Node 测）；`src/limits-page.tsx`：「运行参数」页；`src/handbook-page.tsx`：「手册」页。只管展示与编辑。
- `src/worker.ts`：trusted-worker（独立 Node 进程，带你的账号权限）。Orca 插件只能 import 自己目录里的文件，读写配置的逻辑都在 agent-office 仓库（`src/panel/commands.ts`）：读 `config/policy.yaml` / `config/limits.yaml`、校验、写回（保留注释）、`git commit` 只提交改动的那一个文件；读手册（只读）；读支线（只读，经 `src/threads/activity.ts` 的 refresh 按 Orca 现状推算并落盘）。判定逻辑只有仓库里那一份。`src/connection.tsx`：远程模式下读取失败时的「连接令牌」输入。
- 两种运行方式，由插件设置「dev 的地址」（`remoteUrl`）决定：
  - **留空（本机模式）**：worker 起子进程跑仓库的 `src/panel/policy-cli.ts`。插件必须留在 agent-office 仓库的 `orca-plugin/` 下、在仓库所在机器的 Orca 里以开发文件夹加载。
  - **填 `http://主机:端口`（远程模式）**：worker 经 HTTP 调 dev 上的面板后端 `src/panel/panel-server.ts`（`POST /api/<操作>`，`Authorization: Bearer <令牌>`），读写、校验、git 提交都在 dev 上。连接令牌存在插件的加密存储（`secrets:own`）；dev 上只存它的 sha256（`~/.config/agent-office/panel-token.sha256`），因为 bot 与你同账号跑在 dev 上，存明文就能被 bot 读去绕过面板。
  - 为什么不用 ssh：Orca 的插件 worker 在 Windows 上起不了系统自带的 ssh.exe（连 `ssh -V` 都静默以 255 退出，issue 13）。

## 加载（由用户在 Orca 里批准）

### GS-PC（当前用法：Orca 桌面版在 Windows，仓库在 dev）

dev 上的 `orca serve` 是 orcad 运行时，没有插件服务（`orca plugin list` 报 `Plugin service is not available on this runtime`），所以插件装在 GS-PC 本地、用远程模式。

1. dev 上的面板后端是 systemd 用户服务 `agent-office-panel`（`deploy/agent-office-panel.service`，只监听 `100.64.0.4:8792`）：
   ```sh
   systemctl --user enable --now ~/workspace/agent-office/deploy/agent-office-panel.service
   systemctl --user status agent-office-panel     # 看状态；日志 journalctl --user -u agent-office-panel
   ```
2. 从 GitHub 安装插件：公开仓库 [huanghq996/orca-decision-desk](https://github.com/huanghq996/orca-decision-desk)（只含本目录，由 agent-office 的 `scripts/publish-plugin.sh` 发布，每个版本一个 `vX.Y.Z` 标签）。在 Orca 的插件页按仓库安装，填 `huanghq996/orca-decision-desk`，核对权限（运行自己的代码、读写本插件设置、读写本插件的加密存储）后批准。以后的新版本在 Orca 里更新。
   - 以前用本地文件夹加载过的 `local.decision-desk` 先在插件页移除，免得两份同时出现在侧栏。
3. 插件设置「dev 的地址」填 `http://100.64.0.4:8792`。
4. 在 dev 的终端（可用 Orca 里连着 dev 的终端）生成连接令牌，明文只打印这一次：
   ```sh
   node ~/workspace/agent-office/src/panel/panel-token.ts new
   ```
   打开面板，读取失败处会出现「连接令牌」输入框，粘贴后点「保存令牌」，面板自动重新读取。换令牌就再运行一次（旧令牌立即失效），把新的粘贴进去覆盖。bot 与 worker 运行这条命令会被拦截。
5. 发布新版本前一定要升 `orca-plugin.json` 的 version：本地文件夹加载时同版本号重新加载不覆盖旧副本（2026-12-07 实测），发布脚本也会拒绝重复的标签。

### 仓库所在机器本机

在 `~/workspace/agent-office` 执行过 `npm ci`，然后二选一（设置里的「dev 的地址」保持留空）：

- Orca → 设置 → 插件 → 菜单「Development folders…」，添加 `~/workspace/agent-office/orca-plugin`，核对权限后批准。
- 终端执行 `orca plugin dev load ~/workspace/agent-office/orca-plugin`，看到 `approval_required` 后核对权限，自己带上它给出的 `--approve <指纹>` 重跑。

批准只能由用户来做，开发与 bot 都不代批。用户要求时，只有 Hermes 主会话可直接改 `config/policy.yaml` 或 `config/limits.yaml`，改完只提交本次改动的配置文件并运行 `npm run sync:bots`；其他工作台 bot 和所有 worker 直接写 `config/` 仍会被拦截。

面板权限不变：bot 与工作台 worker 不能写 `~/.config/agent-office/`，不能用 `orca plugin dev request|emit|hook` 直接调本插件 worker，也不能运行 `src/panel/policy-cli.ts save|limits-save` 或 `src/panel/panel-token.ts new`（都是 `builtin.config-protect`）。bot 调 HTTP 后端没有令牌，只会得到 401。面板 worker 自己的子进程或 HTTP 调用不是 agent 的工具调用，不经过拦截器。

## 测试

```sh
npm run plugin:test     # orca plugin test orca-plugin：面板各页 → worker →（本机子进程 / 真实的 panel-server.ts）→ 临时仓库的配置文件与 git 提交
npm run plugin:check    # orca plugin check orca-plugin：按 src/panel.check.ts 的场景渲染面板默认页（读本仓库真实配置）
orca plugin types orca-plugin && npx tsc -p orca-plugin   # 类型检查
```

本机 PATH 上的 `orca` 是 headless 运行时，缺插件测试套件（报 `orca-test-register.mjs` ENOENT）；改用桌面版自带的 CLI：

```sh
ORCA_CLI_COMMAND= ORCA=~/.local/opt/orca-ide-1.4.265/opt/Orca/resources/bin/orca-ide npm run plugin:test
```
