# Orca Usage Suite (`orca-cost-hub`)

> **Local AI Agent Cost Tracker for Orca** — Tracks today's spend, cache hit rate, and per-model breakdown in a native sidebar panel and status bar. All data stays strictly on your machine (`127.0.0.1` loopback only, zero telemetry). Optional client patch for inline `tok/s · cache · cost` under the composer and per-reply cost is strictly opt-in via a consent dialog.

面向 Orca 桌面版原生聊天的本地消费统计套件：一个 Orca 插件 + 一个轻量渲染界面补丁，实时显示 **本会话消费、输出速度、缓存命中率、逐轮回复费用和今日消费**。所有数据都在本机采集，只监听本机回环地址，不上传任何内容。

<p align="center">
  <img src="./assets/overview.png" alt="Orca Cost Hub 功能总览" width="100%" />
</p>

> 与 Orca / Stably 官方无关的个人项目。界面补丁仅在用户弹窗明确允许后才会修改本机 Orca 客户端文件（自动备份，可一键还原）。

## 功能

- **输入框下方**：`本会话 ≈ ¥...`、输出速度 `tok/s`、缓存命中率
- **每条回复末尾**：时间后面紧跟 `cost ≈ ¥... · 模型`（与时间同字号同颜色）
- **左下角状态栏**：`今日 ¥...`，悬停可看今日汇总与前 3 个渠道
- **多 Agent 支持**：Claude Code、Codex、Pi、Grok、DSH、Droid、Hermes 等本地会话日志
- **本机服务**：内置两个只监听 `127.0.0.1` 的接口
  - `POST http://127.0.0.1:61235/v1/usage`（worker 内置，本会话速度/命中）
  - `POST http://127.0.0.1:61236/v1/cost`（独立服务，今日/会话/逐轮费用）
  - 都需要本机 `local.key` 与严格 Host / Origin 校验
- **远程主机（可选）**：在配置里填写 `remoteHosts` 可拉取其他机器上的会话统计

## 计费口径

- **DeepSeek**：严格按 [DeepSeek 官方价目](https://api-docs.deepseek.com/zh-cn/quick_start/pricing/)（CNY / 百万 tokens）计算：`deepseek-flash` 缓存命中 0.02、缓存未命中 1、输出 4；`deepseek-v4-pro` 缓存命中 0.15、缓存未命中 4.5、输出 13.5。高峰时段（北京时间周一至周五 09:00–12:00、14:00–18:00）为 2 倍，其余时段（含周末）为空闲价；带日期/渠道后缀及旧模型别名会自动归入 Flash / Pro 官方价。
- **其他模型**：默认全部按官方 USD 价目 × `exchangeRate`（默认 `7.2`）计算；`config.json` 中的 `providerMultipliers` / `modelMultipliers` 可再叠加自定义倍率。

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `plugin/` | Orca 插件 `local.usage-suite` 源码（manifest `plugin/orca-plugin.json`） |
| `plugin/src/service.mjs` | 独立本机消费服务（61236） |
| `plugin/src/inline-server.mjs` | worker 内置会话速度/命中服务（61235） |
| `plugin/src/collector.mjs`、`aggregate.mjs`、`pricing.mjs` | 会话采集、费用聚合、价格与倍率 |
| `plugin/src/live-usage/` | 本地会话扫描器（来自 apple-ouyang 的 MIT live-usage，许可证见目录内 LICENSE） |
| `renderer.js` | 注入到 Orca renderer 的界面脚本（输入框下方 + 回复末尾费用；`plugin/renderer.js` 为随插件分发的同步副本） |
| `setup.mjs`、`repair.cmd`、`restore.cmd` | 界面补丁安装 / 修复 / 还原（`plugin/setup.mjs` 为随插件分发的同步副本） |
| `test/`、`plugin/test/` | 单元测试与冒烟测试 |

`legacy/` 是早期两个独立插件（Inline Usage / Orca Cost Meter）的本地只读参考，不纳入 Git 仓库。

## 安装

要求：Orca 桌面版（`>= 1.4.300`，插件清单要求）、Node.js 24+（含 `node:sqlite`）。支持 macOS 与 Windows。

```bash
# 1) 把插件装入 Orca（先克隆/下载本仓库）
orca plugin install "<仓库路径>/plugin"
```

### 聊天界面内联补丁（可选、弹窗确认）

输入框下方的 `tok/s · cache · cost` 和每条回复末尾的 `cost ¥...` 需要修改 Orca 客户端文件：

- 插件首次启动（且检测到未打补丁、本地存在 `host-patch/` 或 `setup.mjs`）时，会**弹窗询问是否允许修改**；也可以在右侧「消费 HUD」面板的提示卡片或命令面板「管理聊天界面内联补丁（允许/状态）」中随时决定。
- 选择 **允许修改**：自动备份原文件后应用补丁（macOS 会打开「终端」运行 `host-patch/relaunch.sh` 并重启 Orca；Windows 执行插件内置的 `setup.mjs install`）。之后 Orca 更新覆盖 `index.html` 或插件升级了 `renderer.js` 时，worker 每 15 秒检查并自动重新打补丁；若当前窗口加载的是未打补丁的旧页面，会自动发送 `Ctrl+Shift+R` 重载。
- 选择 **暂不修改**：不改动任何客户端文件，且不会再次弹窗；右侧「消费 HUD」面板与左下角 `今日 ¥...` 状态栏仍可正常使用。
- 用户选择记录在 `OrcaUsageSuite/patch-consent.json` 中。

> **目录安装说明**：通过 Orca 社区目录（`source.path: "plugin"`）安装时，只会拉取 `plugin/` 子目录；其中已内置 `setup.mjs` 与 `renderer.js`，因此右侧「消费 HUD」面板、左下角 `今日 ¥...` 状态栏和聊天界面内联补丁的自动更新都可独立工作。

如需手动安装 / 修复 / 还原界面补丁：

```bash
# Windows
node setup.mjs install
node setup.mjs check
node setup.mjs restore

# macOS（请在系统 Terminal.app 执行）
bash host-patch/relaunch.sh
bash host-patch/restore.sh
```

卸载插件：

```bash
orca plugin uninstall local.usage-suite
```

## 安全与隐私

- **纯本地运行**：仅读取本机 Agent 会话日志与 Orca 会话库，不上传任何数据到外部服务器。
- **回环鉴权**：内置服务仅监听 `127.0.0.1`（`61235` / `61236` / `47823`），并校验 `Host`、`Origin` 与本机随机生成的 `local.key`。
- **补丁默认关闭、显式授权**：未经用户确认不会改动任何 Orca 客户端文件；已拒绝的用户不会再次弹窗。
- **可随时还原**：应用补丁前自动备份原文件，运行 `restore.sh`（macOS）或 `node setup.mjs restore`（Windows）即可恢复。

运行时数据位于 macOS `~/Library/Application Support/OrcaUsageSuite` / Windows `%LOCALAPPDATA%\OrcaUsageSuite`：

- `local.key`：本机接口密钥（自动生成，勿外传/勿提交）
- `config.json`（可选）：`exchangeRate`、`providerMultipliers`、`modelMultipliers`、`remoteHosts`
- `service.pid`、`service.log`、`backups/`

## 性能

针对轮询热路径做了缓存与增量优化，空闲轮询基本不重复做重计算：

- 价格表预排序 + 模型价格缓存（`pricing.mjs`）
- DeepSeek 法定节假日与北京时间峰谷日桶缓存（`pricing.mjs`）
- 聚合按 key 建索引、复用去重/排序结果，`buildReport` 基座与会话条目按 `rawTurns` 引用缓存（`aggregate.mjs`）
- 配置、SQLite 绑定查询、绑定索引、会话别名缓存（`collector.mjs`）
- 日志目录发现缓存 + `fs.watch` 监听 + 15 秒兜底全量扫描，目录无变化时跳过重复遍历/stat（`live-usage/scanner.mjs`）
- 扫描结果指纹缓存：日志文件与 sidecar 状态都未变化时直接返回上次结果，跳过全部解析/去重/排序
- 速度/命中服务缓存 SQLite 绑定行并复用未变化的索引（`inline-server.mjs`、`inline-binding.mjs`）
- 界面侧缓存会话 turn 列表与聊天根节点 key，减少重复 DOM/React 查找（`renderer.js`）
- 跨平台支持：`local-key.mjs` / `collector.mjs` / `inline-server.mjs` 自动适配 macOS（`~/Library/Application Support`）、Windows（`%LOCALAPPDATA%` / `%APPDATA%`）与 Linux
- macOS 内联注入脚本已合并至 `host-patch/`（源自已合并移除的 `orca-cost-hud`）

本机实测（macOS, Node v25.9.0, 5,458 turns）：

| 指标 | 优化前 / `orca-cost-hud` | 合并优化后 (`orca-cost-hub`) | 提升 |
| --- | ---: | ---: | ---: |
| `buildReport` 重复调用 | 7.57 ms | 0.00093 ms (0.93 µs) | **~8,100×** |
| 会话扫描（热缓存 vs 冷扫描） | 722.19 ms | 0.1045 ms (104 µs) | **~6,900×** |
| 快照（对比 `orca-cost-hud` 测试基线） | 4,339 ms | 0.1045 ms | **>40,000×** |

## 验证

```bash
node --test test/binding.test.mjs test/worker.test.mjs plugin/test/cost.test.mjs
orca plugin validate plugin --json
orca plugin check plugin --json
node setup.mjs check
```

## 致谢与许可

- 本项目以 [MIT License](./LICENSE) 发布，Copyright (c) 2026 Lebhoryi
- `plugin/src/live-usage/` 的扫描器与指标代码来自 **apple-ouyang** 的 live-usage 项目（MIT，原许可证保留在 `plugin/src/live-usage/LICENSE`）
