# Orca Cost HUD（host patch）

在 Orca 桌面版里加两处只读文字，每 1 秒请求本机 `http://127.0.0.1:47823/cost`：

1. **输入卡片底部工具条右下角**（模型选择器右边、发送键左边）：
   `53.4 tok/s · cache 99.3% · cost ¥0.34`，鼠标悬停显示 `tooltip`。
2. **每条 agent 回复的末尾**：`消费 ¥0.004`，悬停显示 `in / out / cache` 拆分。
   回复按 `data-native-chat-message-id` = 会话记录里的 entry id 匹配，所以刷新、
   换会话、重新生成都不会错位；用户消息不加。

## 改了什么

1. 备份原 `app.asar` 和 unpacked 的 `out/renderer/index.html`。
2. 解包 `app.asar`，把 `cost-hud.js` **整段内联**进 `out/renderer/index.html`
   的 `</head>` 前（`<script id="orca-cost-hud">…</script>`）。
   为什么不再用外链 `<script src>`：页面是从 `app.asar` 里加载的 `file://` 页，
   相对路径 `./cost-hud.js` 会被解析回 asar 内部，Chromium 不会执行它
   （实测外链脚本 0 次执行、内联脚本立刻生效）。
3. 重新打包、校验 `list`、原子替换两个文件。
4. 更新 `Info.plist` 的 `ElectronAsarIntegrity`（asar header 的 sha256），否则 Electron 会拒绝启动。
5. 用 ad-hoc 方式重签名并校验（保留 entitlements 与 hardened runtime 标志）。

## 前置条件

- macOS，已安装 Node.js（脚本用 `node asar.mjs`）。
- 成本服务已在 `127.0.0.1:47823` 监听，且 `/cost` 返回
  `{"text":"…","tooltip":"…"}`。页面是 `file://`，请求的 `Origin` 是 `null`，
  服务端必须返回 `Access-Control-Allow-Origin: *`（否则 HUD 会一直空白，脚本不报错）。
- 对 `/Applications/Orca.app` 有写权限。macOS 可能在“系统设置 → 隐私与安全性 → App 管理”
  里拦住终端；给终端授权，或修正 owner / 用 `sudo` 运行。
- **先按 ⌘Q 完全退出 Orca**，再从独立终端运行下方命令。等脚本完成后再打开 Orca。
  `apply.sh`、`restore.sh` 和 `sign.sh` 检测到目标应用正在运行时会停止。
  在运行期间替换文件，即使版本号相同，Orca 也会提示重启。

## 使用

```bash
# 应用（幂等：已打过会直接提示 already patched）
bash /Users/lebhoryi/orca-plugins/orca-cost-hud/host-patch/apply.sh

# 还原
bash /Users/lebhoryi/orca-plugins/orca-cost-hud/host-patch/restore.sh
```

其他安装位置：`ORCA_APP=/path/to/Orca.app bash apply.sh`（restore 同样）。
apply 结束会打印 restore 命令；两个脚本互斥（`$TMPDIR/orca-cost-hud.lock`），不会并发改包。

## 备份位置

- `host-patch/backup/app.asar.orig`
- `host-patch/backup/index.html.orig`
- `host-patch/backup/ORIGINAL.txt`（版本、两个 sha256、创建时间）

只保留“当前 app 版本”的一份；Orca 升级后再 apply 会自动把旧备份轮转成
`app.asar.orig.<version>-<timestamp>`，再备份新版本。

## 注意 / 失败模式

- **升级会覆盖补丁**：Orca 更新后 `apply.sh` 需要重新跑；restore 会拒绝用旧版本备份还原新版本 app
  （除非 `FORCE=1`，不推荐）。
- **Gatekeeper / 代码签名**：修改后原 Developer ID 签名失效，脚本做 ad-hoc 重签
  （`flags=0x10002(adhoc,runtime)`，保留 JIT 等 entitlements）。首次启动若提示
  “已损坏/无法验证开发者”，先 `bash restore.sh` 还原，再用官方安装包重装最稳妥。
  不要用 `spctl --master-disable` 之类降低系统安全设置。
- **ElectronAsarIntegrity**：如果启动时报 `Integrity check failed for asar archive`，
  说明 plist 里的 hash 没更新成功；`restore.sh` 会按备份重算并修复。
- **CSP**：v1.4.312 的 `index.html` 只有 `img-src`，不拦 `connect-src`。若未来版本加了 CSP，
  需在同一补丁里把 `connect-src` 加上 `http://127.0.0.1:47823`。
- **回退顺序**：底部工具条 → 卡片下方的 `🖥 机器名 📁 路径` meta 行（`nativeChatComposerDetails`
  关闭时才走这条）→ 卡片右下角绝对定位。
- 诊断：`grep -c orca-cost-hud /Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/renderer/index.html`
  应 ≥ 1；`node host-patch/test-cost-hud.mjs` 可离线自测脚本逻辑（含工具条 / meta 行 / 角落三种落点）。
- 运行时自检：渲染进程每秒把「找到了什么」POST 到 `/diag`，worker 追加写入
  `~/.orca-cost-hud-diag.jsonl`；`~/.orca-cost-hud-hits.log` 记录每次 `/cost` 请求。
  两个文件为空 = 注入的脚本没有跑起来（先看 index.html 里是否有脚本标签）。
- **换 asar 必须重启 Orca**：运行中的进程还挂着旧 asar，替换后再「重新加载」窗口只会白屏。
