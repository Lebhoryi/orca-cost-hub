# AGENTS.md — Orca Cost Hub

本目录是本机 Orca 的消费统计插件与界面补丁（Orca Usage Suite，用户口中的 **cost-hub**）。目标：在 Orca 原生聊天中稳定显示今日 / 本会话 / 本轮 cost，并在 Orca 升级后快速恢复。

## 事实图

| 项 | 位置 |
| --- | --- |
| 项目根 | `D:\Project\Awesome_tools\orca-cost-hub` |
| 插件源码（`local-path` 源） | `plugin/`（manifest `plugin/orca-plugin.json`，Key `local.usage-suite`） |
| 界面脚本 | `renderer.js`（由 `setup.mjs install` 注入 `__INSTALL_KEY__` 后写到 Orca 安装目录） |
| 安装/修复/还原 | `setup.mjs`、`repair.cmd`、`restore.cmd` |
| 运行时数据 | `%LOCALAPPDATA%\OrcaUsageSuite`（`local.key`、`config.json`、`service.pid`、`service.log`、`backups\`） |
| 已安装插件副本 | `%APPDATA%\orca\plugins\local.usage-suite`（Orca 管理，勿手改） |
| Orca 界面补丁 | `%LOCALAPPDATA%\Programs\orca\resources\app.asar.unpacked\out\renderer\index.html` 与 `usage-suite.js` |
| 本地服务 | `127.0.0.1:61236/v1/cost`（独立 `service.mjs`，需 `X-Cost-Meter: <local.key>`，Host 必须为 `127.0.0.1:61236`）；`127.0.0.1:61235/v1/usage`（worker 内置） |
| 旧版实现（只读） | `legacy\orca-cost-meter`、`legacy\orca-inline-usage` |

代码地图：价格/倍率 `plugin/src/pricing.mjs`（测试 `plugin/test/cost.test.mjs`）；采集/聚合/绑定 `collector.mjs`、`aggregate.mjs`、`live-usage/scanner.mjs`、`protocol.mjs`；服务/worker `service.mjs`、`inline-server.mjs`、`worker.mjs`；远端 `remote.mjs`、`remote-scan.mjs`；界面注入 `renderer.js`。

## 不可回归的界面约定

- 回复末尾：`cost ≈ ¥... | 模型`，标签必须是小写 `cost`，位置在 `[data-native-chat-reply-actions]` 内 `time[datetime]` 之后、与时间同一行（`renderer.js` 的 `makeTurnRow` / `mountReply`）。
- 字体颜色与时间标签一致：`12px` / 行高 `16px` / `color: var(--chat-foreground-faint, ...)` / 普通字重，金额不加粗不加深，无 hover 变色。
- 输入框下方：`本会话 ≈ ¥...` 与 `tok/s`、缓存命中率同排。
- 左下角状态栏：`今日 ¥...`（来自 `local.usage-suite` 的 statusBarItems）。

## 常见操作

**Orca 升级后界面补丁被覆盖：**

1. 完整权限 shell 运行 `node D:\Project\Awesome_tools\orca-cost-hub\setup.mjs install`（或 `repair.cmd`）。
2. `node D:\Project\Awesome_tools\orca-cost-hub\setup.mjs check`，必须输出 `"installed": true` 且退出码 0。
3. 让用户按 `Ctrl+Shift+R` 重载（快捷键需要 Orca 窗口前台；不要自行抢占焦点）。
4. 重载后确认三处显示与插件状态。

**改 `renderer.js`：** 必须重跑 `setup.mjs install` + `check`，再让用户重载；否则只是改了磁盘源码。

**改插件源码：** 已安装副本是 Orca 从本目录复制过去的，必须重装才会生效：先试 `orca plugin update local.usage-suite --json`；若要求审批或未更新，`orca plugin uninstall local.usage-suite --json` 后 `orca plugin install "D:\Project\Awesome_tools\orca-cost-hub\plugin" --json`，遇 `approval_required` 用返回的 `approvalFingerprint` 加 `--approve` 重试。确认 `orca plugin list --json` 里 `local.usage-suite` 为 `running` 且 `source.reference` 指向本目录 `plugin`。

## 验收（Pass/Fail，必须实跑证据）

全部满足才算 PASS：

- `node setup.mjs check` → `"installed": true`（退出码 0）
- `node --test test\binding.test.mjs test\worker.test.mjs plugin\test\cost.test.mjs` → 全部通过（当前 14/14）
- `orca plugin list --json` → `local.usage-suite` 状态 `running`，`source.reference` 为 `D:\Project\Awesome_tools\orca-cost-hub\plugin`
- `GET http://127.0.0.1:61236/v1/health` → `ok:true`，`service.log` 末尾有新的 `listening on 127.0.0.1:61236` 记录
- 用户重载 Orca 后，只读调用 `orca computer get-app-state --app Orca --query "今日"`（及 `"本会话"`、`"cost"`）能看到对应文本

任一项缺失即 FAIL。没有实跑证据（尤其是 UI 需要用户重载时）不得声称完成；`node --test` 与对 Orca/`%LOCALAPPDATA%`/`%APPDATA%` 的写入在沙箱内会被拒绝（`spawn EPERM` 等），需完整权限，不要在沙箱里反复重试。

## 边界与安全

- 绝不把 `local.key`、provider token 等密钥写入文件、日志或回复。
- 不要手改 `%APPDATA%\orca\plugins\...` 或 Orca 资源文件（界面补丁只通过 `setup.mjs` 操作，它会备份 `index.html`）。
- 不要擅自改 `%LOCALAPPDATA%\OrcaUsageSuite`（密钥/配置/备份）或远端主机配置；改动前问用户。
- `legacy/*`（已用 `.gitignore` 排除，仅本地保留）、`D:\tmp\dsh-cost-meter-ref`、`D:\tmp\orca-asar` 等参考区保持只读；删除/移动前核对解析后的绝对路径。
- 本项目已固定在 `D:\Project\Awesome_tools\orca-cost-hub`；若再移动目录，必须同步更新插件 `local-path` 来源并重装。
- 独立读/查并行做；改文件、安装、重载、测试按依赖串行校验。

## 版本管理

- 本项目使用独立的 Git 仓库管理（仅本目录有 `.git`，分支 `main`，GitHub 远端 `https://github.com/Lebhoryi/orca-cost-hub`；父目录 `Awesome_tools` 不是仓库）。
- 提交前检查 `git status`，确认不包含密钥/临时文件；密钥与运行时数据都在 `%LOCALAPPDATA%\OrcaUsageSuite`，不在本仓库内。
- 不要把父目录 `D:\Project\Awesome_tools` 初始化成仓库。
