# 决策台（Orca 插件）

Orca 右侧栏的「决策台」面板，三页：

- 「权限」：每类动作一行，「问我 / 限范围 / 自动」三档，「限范围」时填字段，字段带硬 / 软标签。
- 「运行参数」：全局 worker 并发上限、各部门的唤醒间隔与在研方向上限（`config/limits.yaml`）。部门唤醒的 precheck（`src/precheck.ts`）每次都重新读这个文件，保存后不需要重启任何东西。
- 「手册」：只读浏览知识库 `~/workspace/ai-knowledge/10-User/` 的决策手册与否决清单（bot 判断「如果是用户会怎么做」的依据）。两份手册各一个标签，按领域分节列成表；选一行看规则全文、每次出现的原话 / 行为、日期、来源与「⚠」标注（已推翻、回写自用户否决等）。没有编辑入口：手册由偏好蒸馏每周写入、秘书在用户否决自主决定时用 `src/veto.ts` 追加。每次切到这一页都重新读。

- `src/panel.tsx`：面板与「权限」页；`src/limits-page.tsx`：「运行参数」页；`src/handbook-page.tsx`：「手册」页。只管展示与编辑。
- `src/worker.ts`：trusted-worker（独立 Node 进程，带你的账号权限）。Orca 插件只能 import 自己目录里的文件，所以 worker 以子进程调用仓库的 `src/panel/policy-cli.ts`（设置了「dev 的 SSH 目标」时改为经 ssh 在 dev 上调用）：读 `config/policy.yaml` / `config/limits.yaml`、校验、写回（保留注释）、`git commit` 只提交改动的那一个文件；读手册（`handbook-get`，只读）。判定逻辑只有仓库里那一份。
- 两种运行方式，由插件设置「dev 的 SSH 目标」（`remoteSsh`）决定：
  - **留空（本机模式）**：插件必须留在 agent-office 仓库的 `orca-plugin/` 下、在仓库所在机器的 Orca 里以开发文件夹加载；装成副本会找不到仓库。
  - **填 `user@host`（远程模式）**：插件可以装在任何一台 Orca 桌面版里，worker 经 `ssh -T -o BatchMode=yes` 到那台机器执行 `<remoteNode> <remoteRepo>/src/panel/policy-cli.ts <子命令> <remoteRepo>`，读写、校验、git 提交都在那边。复用本机已有的 ssh 钥匙与 known_hosts，钥匙须能免交互登录。

## 加载（由用户在 Orca 里批准）

### GS-PC（当前用法：Orca 桌面版在 Windows，仓库在 dev）

dev 上的 `orca serve` 是 orcad 运行时，没有插件服务（`orca plugin list` 报 `Plugin service is not available on this runtime`），所以插件装在 GS-PC 本地、用远程模式。

1. PowerShell 里先确认钥匙能免交互登录（Windows 版 ssh 在控制台里会等回车才退出，用管道给空输入）：
   ```powershell
   '' | ssh -T -o BatchMode=yes -o ConnectTimeout=5 huanghq@100.64.0.4 echo ok
   ```
2. 从 GitHub 安装：插件发布在公开仓库 [huanghq996/orca-decision-desk](https://github.com/huanghq996/orca-decision-desk)（只含本目录，由 agent-office 的 `scripts/publish-plugin.sh` 发布，每个版本一个 `vX.Y.Z` 标签）。在 Orca 的插件页按仓库安装，填 `huanghq996/orca-decision-desk`；或在 GS-PC 的终端执行 `orca plugin install huanghq996/orca-decision-desk`。核对权限（运行自己的代码、读写本插件设置）后批准。以后的新版本在 Orca 里更新，不用再拷文件。
   - 以前用本地文件夹加载过的 `local.decision-desk` 先在插件页移除，免得两份同时出现在侧栏。
3. 更新时核对插件页显示的版本：本地文件夹加载时，Orca 把插件复制到 `%APPDATA%\orca\plugins\local.decision-desk\` 运行，同版本号重新加载不覆盖旧副本（2026-12-07 实测）；所以每次发布都要升 `orca-plugin.json` 的 version。
4. Orca → 设置 → 插件 → 决策台：「dev 的 SSH 目标」填 `huanghq@100.64.0.4`；node 与仓库路径默认就是 dev 上的值，dev 升级 node 后改「node 的绝对路径」。设置每次请求现读，改完点面板上的「重新载入」即可（读取失败时也有这个按钮）。

### 仓库所在机器本机

在 `~/workspace/agent-office` 执行过 `npm ci`，然后二选一（设置里的 SSH 目标保持留空）：

- Orca → 设置 → 插件 → 菜单「Development folders…」，添加 `~/workspace/agent-office/orca-plugin`，核对权限后批准。
- 终端执行 `orca plugin dev load ~/workspace/agent-office/orca-plugin`，看到 `approval_required` 后核对权限，自己带上它给出的 `--approve <指纹>` 重跑。

批准只能由用户来做，开发与 bot 都不代批。权限配置与运行参数只有用户在面板里能改：bot 与 worker 直接写 `config/` 会被拦截，在 bot 会话里用 `orca plugin dev request|emit|hook` 直接调本插件 worker、直接运行 `src/panel/policy-cli.ts save|limits-save` 也会被拦截（都是 `builtin.config-protect`）。面板 worker 自己以子进程（或经 ssh）调 `policy-cli.ts`，不是 agent 的工具调用，不经过拦截器。

## 测试

```sh
npm run plugin:test     # orca plugin test orca-plugin：面板三页 → worker → 临时仓库的配置文件与 git 提交、临时 HOME 里的手册
npm run plugin:check    # orca plugin check orca-plugin：按 src/panel.check.ts 的场景渲染面板默认页（读本仓库真实配置）
orca plugin types orca-plugin && npx tsc -p orca-plugin   # 类型检查
```

本机 PATH 上的 `orca` 是 headless 运行时，缺插件测试套件（报 `orca-test-register.mjs` ENOENT）；改用桌面版自带的 CLI：

```sh
ORCA_CLI_COMMAND= ORCA=~/.local/opt/orca-ide-1.4.265/opt/Orca/resources/bin/orca-ide npm run plugin:test
```
