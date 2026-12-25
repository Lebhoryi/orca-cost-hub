# AGENTS.md — Orca Cost Hub

本目录是本机 Orca 的消费统计插件与界面补丁（`local.usage-suite`，合并了原 `orca-cost-hud` 与 `orca-cost-hub`）。支持 macOS、Windows 与 Linux。

## 事实图

| 项 | 位置 |
| --- | --- |
| 插件源码（`local-path` 源） | `plugin/`（manifest `plugin/orca-plugin.json`，Key `local.usage-suite`） |
| 右侧边栏面板 | `plugin/src/panel.tsx`（「消费 HUD」，`ui: "components"`） |
| 运行时数据 | macOS: `~/Library/Application Support/OrcaUsageSuite` · Windows: `%LOCALAPPDATA%\OrcaUsageSuite` |
| Orca 会话库 | macOS: `~/Library/Application Support/orca/agent-session-domain.db` · Windows: `%APPDATA%\orca\agent-session-domain.db` |
| 本地服务端口 | `127.0.0.1:61236/v1/cost`（独立 `service.mjs`，需 `X-Cost-Meter`）· `127.0.0.1:61235/v1/usage`（worker 内置，需 `X-Inline-Usage`，请求/响应均为 JSON 数组）· `127.0.0.1:47823/cost?session=<uuid>`（`hud-compat.mjs`，兼容 macOS `app.asar` 内联 `cost-hud.js`） |
| 渲染补丁 | macOS: `host-patch/`（`cost-hud.js` `v3.5.1`，内联注入 `app.asar`）· Windows: `setup.mjs` + `renderer.js`（`plugin/` 内保留同步副本用于更新后自动重打） |

代码地图：
- 定价与节假日：`plugin/src/pricing.mjs`（默认全部按官网价：DeepSeek 官方 CNY + `PEAK_HOLIDAYS` + 其他模型官方 USD × `exchangeRate`）
- 采集与绑定：`plugin/src/collector.mjs`、`plugin/src/agy.mjs`、`plugin/src/live-usage/scanner.mjs`
- 聚合与缓存：`plugin/src/aggregate.mjs`（`WeakMap` 基座缓存 + `dayInfo` 整数日桶缓存）
- 服务与兼容层：`plugin/src/service.mjs`、`plugin/src/inline-server.mjs`、`plugin/src/hud-compat.mjs`、`plugin/src/worker.mjs`
- 面板：`plugin/src/panel.tsx`

## 不可回归的界面约定

### 1. 底部状态栏
- **仅保留左侧 `今日 ¥…`**（`id: "today-cost"`，`icon: "gauge"`，`command: "cost.openPanel"`）。
- **禁止**在底部状态栏出现 `tok/s · cache · cost` 或多余的 `health` 图标。
- 点击左侧 `今日 ¥…` 打开/切换右侧边栏「消费 HUD」面板。

### 2. 右侧边栏「消费 HUD」面板
- 保持 `panels` 贡献 `id: "cost-hud"`、`title: "消费 HUD"`、`icon: "gauge"`、`ui: "components"`。
- 显示今日消费总额、调用次数、缓存命中率、按模型明细及占比条，支持手动刷新与自动刷新。

### 3. 输入框下方右侧（`#orca-cost-hud`）
- 位置：优先放输入卡片下方 host/path meta 行最右端（`margin-left: auto`），无数据时保持空白。
- 文案：`<tok/s> tok/s · cache <NN>% · cost ¥x.xx`（无某项时省略，不得因空闲丢掉 `tok/s`）。
- 样式：与 meta 行全 `inherit` + `opacity: 1` + `tabular-nums`。

### 4. 每条回复末尾（`[data-orca-cost-msg]`）
- **历史回复默认隐藏（`opacity: 0`），仅鼠标悬停该条回复行时显示**（`data-orca-cost-always="0"`）。
- **最新一条回复常显（`opacity: 1`）**（`data-orca-cost-always="1"`）。
- 挂载在消息行 `row` 上（`[data-native-chat-reply-actions]` 外部），紧跟 `<time>` 右侧 `+8px`，与 `<time>` 同字体、字号、颜色。
- 工具调用/流式进度行（无 `<time>`）不挂页脚，不占用轮次对齐；中间工具调用费用累计进最终正文回复。
- 文案：`cost ¥x.xxx`（小写 `cost`），tooltip 含 token 分项与步数/模型。

### 5. 支持的 Agent
- `pi`、`antigravity`（AGY `agy-sessions/*/brain/<nativeId>/.system_generated/logs/transcript.jsonl`，含 `journal_items` 纯文字测速兜底）、`codex`、`claude`、`dsh`、`grok`、`droid`、`hermes`。
- 多窗口/分屏按 `sessionId` 严格隔离，空白新会话禁止回退显示其他窗口数据。

## 常见操作与验收

- **单测**：`node --test test/binding.test.mjs test/worker.test.mjs plugin/test/cost.test.mjs`
- **渲染层自测**：`node host-patch/test-cost-hud.mjs`
- **校验插件**：`orca plugin validate plugin --json`
- **更新插件**：改 `plugin/` 后执行 `orca plugin update local.usage-suite --json`；改 `service.mjs` / `collector.mjs` / `agy.mjs` / `pricing.mjs` / `aggregate.mjs` 时必须同步递增 `SERVICE_VERSION` 以便 worker 自动重启后台服务。
- **实时接口验证**：
  - `curl -s http://127.0.0.1:61236/v1/health` → `ok: true`
  - `curl -s "http://127.0.0.1:47823/cost?session=<uuid>"` → 返回 `text` / `sessionTotal` / `messages`
  - `curl -s -X POST http://127.0.0.1:61235/v1/usage -H "Content-Type: application/json" -H "X-Inline-Usage: <key>" -d '["agent-session:<uuid>"]'` → 返回 JSON 数组（禁止用 `{ keys: [...] }`）

## 边界与安全

- 绝不把 `local.key`、provider token 等密钥写入文件、日志或回复。
- macOS 勿在 Orca 内直接运行 `host-patch/relaunch.sh`（退出 Orca 会中止脚本）；需在系统 Terminal.app 执行。
- 提交前检查 `git status`，确保不包含密钥、`backup/` 或临时文件。
