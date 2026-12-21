# Orca 1.4.312 composer 结构与注入点调查

目标：`/Applications/Orca.app`（v1.4.312，Electron，`com.stablyai.orca`）
`app.asar` sha256 = `67836a4997441d5d8f9ddcf1a85766f4891384e518765bfb3614426b135768b1`（29,152,735 B）
解包工作副本：`/tmp/asar-work/extract`（`node asar.mjs unpack ...`，未写入 app 包）

## TL;DR

1. **注入点**：`Contents/Resources/app.asar.unpacked/out/renderer/index.html`，在 `</head>`（第 83 行）前加一行
   `<script defer src="./cost-hud.js"></script>`；`cost-hud.js` 放在同目录（`app.asar.unpacked/out/renderer/`）。
   这是普通 `file://` 页面，可以加载同目录的普通 `<script src>`（无需 module / nonce）。
2. **运行期目标行**：不是 textarea 所在卡片内部，而是卡片**后面**的 details 行：
   `div.@container.mt-1.flex.h-5.5.shrink-0.min-w-0.items-center.gap-1.5.px-3.text-2xs.text-chat-foreground-faint`
   （宿主图标 + 机器名、文件夹图标 + 路径、分支；行尾已有 `span.ml-auto` 槽位）。把 HUD 追加到该行末尾即可。
3. **重要偏差**：1.4.312 的聊天输入框**不是 `<textarea>`**，而是 Tiptap/ProseMirror 的 `contenteditable`
   （`data-native-chat-prompt-editor="true"`、`role="textbox"`、`data-placeholder-text="随心输入，@ 引用文件，/ 使用命令"`）。
   任务里给的 `document.querySelector('textarea[placeholder*="引用文件"]')` 在本版本**匹配不到**。
   `cost-hud.js` 保留了 textarea 作为旧版回退，并优先使用 `[data-native-chat-prompt-editor="true"]` /
   `[data-placeholder-text*="引用文件"]`。
4. **CSP 不拦 fetch**：`index.html` 只有一条 `img-src` 的 CSP（第 5–8 行），没有 `default-src`/`connect-src`，
   所以 `fetch('http://127.0.0.1:47823/cost')` 不会被 CSP 阻止。真正的风险是 **CORS**：
   页面是 `file://`，请求带 `Origin: null`，服务端必须回 `Access-Control-Allow-Origin: *`（或 `null`）。
5. details 行受设置项 `nativeChatComposerDetails === true` 控制；关掉时该行不存在，
   `cost-hud.js` 走卡片右下角绝对定位回退。

## asar 解包结果

`asar.mjs` 还原出的布局（与真实格式逐字节一致，见文末验证）：

| 项 | 值 |
| --- | --- |
| header JSON | 2,048,067 B，sha256 `bc6f2b41…dfab`（= Info.plist `ElectronAsarIntegrity` 里的 hash） |
| header 前缀 | 16 B：`4 / pickleSize / stringSize / jsonSize`，padding 到 4 字节 |
| 文件条目 | 7,594（目录 699；`unpacked:true` 7,497；真正打进 asar 的 97） |
| `.unpacked` 实际文件 | 3,739；**3,758 个 header 里标了 unpacked 但磁盘上不存在**（打包时被裁掉，header 仍保留 size/integrity） |
| 关键点 | `out/renderer/index.html` 是 `unpacked:true`，内容**不在 asar 里**，必须改 `app.asar.unpacked/out/renderer/index.html`，并同步 header 里的 size/integrity |

`node asar.mjs list <asar> --unpacked-dir <app.asar.unpacked>` 会标注 `present` / `missing-on-disk`：
3,739 个 unpacked 条目与 `find app.asar.unpacked -type f` 完全一致，另外 3,758 个是 header 悬挂条目；`cost-hud.js` 新增为 unpacked 条目，这样 `list` 能看到它，
Electron 也会从真实磁盘路径加载它。

## 关键文件

| 文件 | 行数/大小 | 作用 |
| --- | --- | --- |
| `out/renderer/index.html` | 88 行 / 7,415 B | renderer 入口，CSP、module script、`#root` |
| `out/renderer/assets/NativeChatComposer-HV7rBAAM.js` | 8 行 / 190,492 B | 输入卡片、placeholder、details 行 |
| `out/renderer/assets/use-native-chat-picker-state-C5sRyl-x.js` | 21 行 / 205,852 B | Tiptap 编辑器（contenteditable + data-* 属性） |
| `out/renderer/assets/zh-DnC08Ls1.json` | 1 行 | 中文文案，含 `components.native-chat.composer.placeholder` |
| `out/renderer/assets/App-BM7J26Zq.js` | — | 只给 visual/iframe 用 CSP，不影响主窗口 |
| `out/main/chunks/main-startup-DsXkJB8V.js` | 打包在 asar 内 | 主窗口 `webPreferences`；自定义协议 CSP 常量 |

## 证据 1：index.html 的 CSP 与可插入位置（真实行号）

```html
 4      <meta charset="UTF-8" />
 5      <meta
 6        http-equiv="Content-Security-Policy"
 7        content="img-src 'self' data: blob: http: https: file: orca-media: orca-preview: orca-jira-image: orca-plugin-image: orca-connector-avatar:"
 8      />
 9      <title>Orca</title>
10      <!-- CSP is relaxed during development; electron-vite injects a stricter policy for production builds -->
11      <script type="module" crossorigin src="./assets/index-Uu31TyX7.js"></script>
...
80      <link rel="modulepreload" crossorigin href="./assets/skill-warning-preview-gate-CrKKOUdt.js">
81      <link rel="stylesheet" crossorigin href="./assets/client-qyx73D4P.css">
82      <link rel="stylesheet" crossorigin href="./assets/App-SFoNyCXO.css">
83    </head>
84
85    <body>
86      <div id="root"></div>
87    </body>
88  </html>
```

结论：只有 `img-src`，没有 `script-src` / `connect-src` / `default-src`，所以
(a) 同目录普通外部脚本可执行；(b) 到 127.0.0.1 的 fetch 不受 CSP 限制。
注入后实测（apply.sh 验证输出）：

```html
80-    <link rel="modulepreload" crossorigin href="./assets/skill-warning-preview-gate-CrKKOUdt.js">
81-    <link rel="stylesheet" crossorigin href="./assets/client-qyx73D4P.css">
82-    <link rel="stylesheet" crossorigin href="./assets/App-SFoNyCXO.css">
83:      <script defer src="./cost-hud.js"></script>
84-</head>
```

## 证据 2：输入框是 Tiptap contenteditable，不是 textarea

`use-native-chat-picker-state-C5sRyl-x.js:15:5589`（`editorProps`，在 `fl` 组件内）：

```js
// 以 160 字符折行，20 行；原始文件第 15 行、第 5589 列起
function fl({scopeKey:e,positionTarget:t,imageRow:n=ll,inputRef:r,isComposing:i=ul,initialValue:a,disabled:o,placeholder:s,sideChat:c=!1,onChange:l,onSelect:u,className:d,...f}){let{textPositions
:p,snapshot:m,initialContent:h}=As(e,a),g=(0,Z.useRef)(m);(0,Z.useLayoutEffect)(()=>{g.current=m},[m]);let _=U(`settings`,e=>e?.nativeChatComposerSpellcheck!==!
1),v=()=>{S.claim();let e=g.current&&le.get(g.current);e&&e.at!==`start`&&e.target===t&&(e.pending=!1)},y=(0,Z.useMemo)(()=>Cs(e),[e]),{editor:b,historyPaths:x,
selection:S}=bn(e??``,{extensions:[...nl(),sa.configure({placeholder:({editor:e})=>{let t=e.options.editorProps?.attributes;return typeof t==`object`?t[`data-pl
aceholder-text`]??``:``},showOnlyWhenEditable:!1})],content:h,editable:!o,editorProps:{attributes:{"data-native-chat-prompt-editor":`true`,role:`textbox`,"aria-
multiline":`true`,"aria-label":s,"data-placeholder-text":s,spellcheck:_?`true`:`false`,..._?{}:{autocorrect:`off`,autocapitalize:`off`},class:`${d??``} whitespa
ce-pre-wrap break-words [&_p]:m-0 [&_p.is-editor-empty:only-child]:before:content-[attr(data-placeholder)] [&_p.is-editor-empty:only-child]:before:text-chat-for
eground-faint [&_p.is-editor-empty:only-child]:before:float-start [&_p.is-editor-empty:only-child]:before:h-0 [&_p.is-editor-empty:only-child]:before:pointer-ev
ents-none`,...Object.fromEntries(Object.entries(f).filter(([e,t])=>e.startsWith(`aria-`)&&t!==void 0))},handlePaste:(t,n)=>{if(n.defaultPrevented)return!0;let r
=n.clipboardData?.getData(`text/plain`);if(r==null)return y.settlePaste(!0);return y.settlePaste(!1),Nn(b)?!1:...
```

运行期稳定钩子（同一文件内 app 自己也用它做 `closest`，见 `1:13652`）：

- `[data-native-chat-prompt-editor="true"]` ← **推荐首选**
- `[data-placeholder-text*="引用文件"]`（中文）/ `Ask anything`（英文）
- `role="textbox"`、`aria-multiline="true"`、`contenteditable="true"`

## 证据 3：placeholder 文案来自 i18n

`NativeChatComposer-HV7rBAAM.js:1:115190`：

```js
function Rl(e,t,n,r=X){return e?t?n===`queue`?r(`components.native-chat.status.queueAfterStop`,Da.queueAfterStop):n===`send`?r(`components.native-chat.status.sendAfterStop`,Da.sendAfterStop):r(`components.native-chat.composer.placeholder`,Oa):r(`components.native-chat.composer.locked`,`Input is held by another device.`):r(`components.native-chat.composer.noPty`,`No live terminal \u2014 toggle back to reconnect.`)}
```

`zh-DnC08Ls1.json:1`（整份 JSON 一行）：
`"components.native-chat.composer.placeholder":"随心输入，@ 引用文件，/ 使用命令"`
（英文兜底为 `Ask anything, @ to mention files, / for commands`，见 `NativeChatComposer-HV7rBAAM.js:1:115201`）

## 证据 4：卡片类名（稳定 app class，不依赖 hash）

`NativeChatComposer-HV7rBAAM.js:1:122293`：

```js
let xt=ot?void 0:``,St=n?`rounded-lg`:`rounded-xl`,Ct=ut!==null&&`rounded-t-none`,wt=!ot&&`native-chat-composer-card`,
Tt=ot?`border-foreground/10 bg-background dark:bg-foreground/[0.04]`:`border-chat-composer-border bg-chat-composer-surface`,
Et=Ce&&`native-chat-composer-glow`,Dt;...?(Dt=Bt(`group/composer border p-1.5 shadow-xs`,St,Ct,wt,Tt,`[contain:paint]`,Et),...
```

所以 `card = editor.closest('.native-chat-composer-card')`；它的外层还有
`div[data-composer-field]`（`1:128372` 尾部的 `{"data-composer-field":dt,...}`）和
`div[data-native-chat-composer-scope]`（`1:189779` 附近），都可作为 scope。

## 证据 5：meta 行（宿主 + 路径 + 分支）的结构与类名

`NativeChatComposer-HV7rBAAM.js:1:56894`（`ac` 组件的返回 JSX）：

```js
// 20 行折行；原始位置 1:56894
&&x&&Ye(v)?.kind!==`ssh`?(0,$.jsx)(ts,{worktreeId:g,worktreePath:x,hostId:v,repoId:_,branch:k.branchName,turnActive:s,textClassName:ic,onCopyBranch:()
=>void O(k.branchName),fallback:j}):j}),t[29]=j,t[30]=O,t[31]=v,t[32]=k,t[33]=s,t[34]=x,t[35]=_,t[36]=g,t[37]=F):F=t[37];let I;t[38]===Symbol.for(`rea
ct.memo_cache_sentinel`)?(I=(0,$.jsx)(`span`,{className:`ml-auto flex min-w-0 shrink items-center empty:hidden`,children:(0,$.jsx)(rc,{textClassName:i
c})}),t[38]=I):I=t[38];let L;return t[39]!==M||t[40]!==N||t[41]!==F?(L=(0,$.jsxs)(`div`,{className:`@container mt-1 flex h-5.5 shrink-0 min-w-0 items-
center gap-1.5 px-3 text-2xs text-chat-foreground-faint`,children:[M,N,P,F,I]}),t[39]=M,t[40]=N,t[41]=F,t[42]=L):L=t[42],L}function oc(e){return e?.st
atus?.machineName?.trim()||null}function sc(e){let t=(0,Q.c)(3),{name:n}=e,r=jr(n),i=r??void 0,a;return t[0]!==r?...
```

同一函数里各段（`ac`，`1:54900` 起）：

- 宿主：`M = v && <span className={k?`hidden ... @lg:flex`:`hidden ... @sm:flex`}><it className="size-3"/>{v===`local`?<sc name={D}/>:<span title={D}>{D}</span>}</span>`
  —— `it` 是显示器图标，`D` 来自 `executionHost.status.machineName`（`oc()`，运行时就是 `Lebhoryi's MacBook Pro`）。
- 路径：`N = b && <button ... aria-label="Copy {b}" title={x}><rr className="size-3"/><span className={ic}>{b}</span></button>`
  —— `rr` 是文件夹图标，`b` 是 checkout 显示路径（`~`），`x` 是完整路径（tooltip）。
- 行尾：`I = <span className="ml-auto flex min-w-0 shrink items-center empty:hidden"><rc/></span>`。
- 行容器类：`@container mt-1 flex h-5.5 shrink-0 min-w-0 items-center gap-1.5 px-3 text-2xs text-chat-foreground-faint`
  —— **没有 data-***，只能靠 `text-2xs` + 几何位置（在卡片下方、高 22px、含 svg）识别。

`ac` 的渲染位置（`NativeChatComposer-HV7rBAAM.js:1:128372`）：

```js
// Jt = 卡片；pe = workspaceFooter (= ac)；两者是兄弟，pe 在卡片之后
let Jt; ... (Jt=(0,$.jsxs)(`div`,{ref:ct,"data-native-chat-dock-pinned":xt,className:Dt,children:[Ot,kt,zt,qt]})
let Yt; ... (Yt=(0,$.jsxs)(`div`,{className:_t,children:[vt,bt,ut,Jt,pe]}),...
...
(Zt=(0,$.jsx)(`div`,{"data-composer-field":dt,className:mt,children:Xt}),...
```

即 DOM 近似为：

```html
<div data-composer-field>
  <div class="native-chat-composer-gutter pt-2 pb-4">
    <div class="relative w-full mx-auto max-w-(--chat-content-max-width)">
      ...autocomplete / notices...
      <div class="group/composer border p-1.5 ... native-chat-composer-card"> ... </div>
      <div class="@container mt-1 flex h-5.5 ... text-2xs text-chat-foreground-faint">
        <span>🖥 Lebhoryi's MacBook Pro</span><button>📁 ~</button><span>...</span>
        <span class="ml-auto ..."></span>
      </div>
    </div>
  </div>
</div>
```

注意：视觉上它在卡片下沿、看起来像卡片的一部分；结构上是卡片的**后一个兄弟**。
“meta 行右侧”= 在该行末尾追加；行本身是 `flex`，新节点加 `margin-left:auto` 即可靠右。

## 证据 6：受设置开关控制

`NativeChatComposer-HV7rBAAM.js:1:57488`：

```js
var cc=(0,Z.memo)(function(e){let t=(0,Q.c)(3),n=pe(`settings`,lc),r;
  return ... (r=n?(0,$.jsx)(ac,{...e}):null, ...)});
function lc(e){return e?.nativeChatComposerDetails===!0}
```

`nativeChatComposerDetails` 为 false 时整行不渲染 → 必须保留绝对定位回退。

## 证据 7：主窗口不是 CSP 受限页面

`main-startup-DsXkJB8V.js:165900` 附近创建主窗口：

```js
new BrowserWindow({ ..., webPreferences:{session:e,sandbox:!0,contextIsolation:!0,nodeIntegration:!1,
  nodeIntegrationInSubFrames:!0,webSecurity:!0}})
```

主 renderer 通过 `file://.../out/renderer/index.html` 加载（`mw()` 用 `pathToFileURL(JC('index.html'))` 对比）。
`main-startup` 里的 `EE = "default-src 'self'; ... connect-src 'self'; ..."`（`1:493985`）
只用于自定义协议（doc-preview 等）响应；`App-BM7J26Zq.js` 里的 `connect-src 'none'` 是 visual/iframe 的 CSP，
都不作用于主窗口。

**风险结论（重要）**：
- CSP：不阻止 `http://127.0.0.1:47823`。若未来版本给 index.html 加 `connect-src`，最小修改是把它改成：
  `connect-src 'self' http://127.0.0.1:47823`（同一补丁里改 index.html 的 meta 即可）。
- CORS：`file://` 的 fetch 带 `Origin: null`。服务端 `/cost` 必须回
  `Access-Control-Allow-Origin: *`（或 `null`）+ 允许 GET；否则 fetch 会失败（脚本静默保留旧值）。
  这是本方案最可能“HUD 一直空白”的原因，不是 CSP。
- 若以后启用 `script-src`，同目录外部脚本需 `'self'`；不要用 inline script。

## 推荐注入点（最不脆弱）

1. **入口**：`out/renderer/index.html` 的 `</head>` 前，`<script defer src="./cost-hud.js"></script>`。
   - 不碰 React bundle、不碰 hash 文件名，升级后仍可重复 apply。
   - `defer` 保证 DOM 解析完再执行，早于/不阻塞首屏。
2. **定位输入框**：`[data-native-chat-prompt-editor="true"]` 优先，其次
   `[data-placeholder-text*="引用文件"]`、`textarea[placeholder*="引用文件"]`（旧版）、
   `[data-composer-field] [contenteditable="true"]`。
3. **定位卡片**：`editor.closest('.native-chat-composer-card')`，否则向上找 `rounded* + border` 容器。
4. **定位 meta 行**：在 `editor.closest('[data-native-chat-composer-scope]')` 内找
   `[class*="text-2xs"]` 且含 `svg`、高 12–40px、`top >= card.bottom - 8` 的行；
   优先卡片外（真实结构），其次卡片内且在编辑器下方。找不到就扫描卡片下方的短 svg 行。
5. **放置**：`row.appendChild(hud)`，`hud.style.marginLeft='auto'`。
6. **回退**：卡片 `position:relative` + HUD `position:absolute; right:12px; bottom:6px`。
7. **重渲染**：`MutationObserver`（250ms 防抖）重新 attach；`WeakMap<card,node>` 防重复；
   所有 DOM 操作 try/catch，轮询失败静默。

## 验证记录

- 解包→重打包：`/tmp/asar-work/roundtrip2.asar` 与原始 `app.asar` **sha256 完全一致**
  （`67836a49…768b1`），且 header sha256 与 Info.plist 的 `ElectronAsarIntegrity` 相同
  （`bc6f2b41…dfab`）。
- 临时注入后 `node asar.mjs list` 输出：
  `out/renderer/index.html 7463 unpacked`、`out/renderer/cost-hud.js 10121 unpacked`。
- 从新 asar 重新解包出的 index.html 与注入源 `cmp` 一致，注入行位于第 83 行、`</head>` 前。
- `apply.sh` / `restore.sh` 在 `/tmp/orca-hud-test/OrcaTest.app`（真实 app 的完整副本）上端到端跑通：
  - apply 后：header hash = plist hash；`codesign --verify --deep --strict` 通过；
    主程序 + Helper(Renderer) 的 entitlements（含 `com.apple.security.cs.allow-jit`）保留；
    `flags=0x10002(adhoc,runtime)`。
  - 再次 apply：识别“already patched”，不改任何文件。
  - restore 后：`app.asar` sha256 回到 `67836a49…768b1`，index.html 无 marker，`cost-hud.js` 已删除，
    签名重新验证通过。
- `node test-cost-hud.mjs`：DOM stub 下 18 项断言全通过（插入一次、二次轮询更新文案、
  Tiptap contenteditable 路径、无 meta 行回退、fetch 失败不抛异常/不产生 unhandledRejection）。
