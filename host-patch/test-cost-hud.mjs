/* Tiny DOM stub test for cost-hud.js. Run: node test-cost-hud.mjs */
import fs from 'node:fs';
import vm from 'node:vm';

const code = fs.readFileSync(new URL('./cost-hud.js', import.meta.url), 'utf8');
const realSetTimeout = setTimeout;

function matchesSimple(el, sel) {
  sel = sel.trim();
  if (!sel) return false;
  const combo = sel.match(/^([a-zA-Z][\w-]*)(\[.*\])$/);
  if (combo) return matchesSimple(el, combo[1]) && matchesSimple(el, combo[2]);
  const tagClass = sel.match(/^([a-zA-Z][\w-]*)(\.[\w-]+)$/);
  if (tagClass) return matchesSimple(el, tagClass[1]) && matchesSimple(el, tagClass[2]);
  const bare = sel.match(/^\[([^\]=*]+)\]$/);
  if (bare) {
    const name = bare[1];
    return name === 'class' ? !!el.className : el.getAttribute(name) !== null;
  }
  const bracket = sel.match(/^\[([^\]=*]+)(?:(\*?)=)"?([^"\]]*)"?\]$/);
  if (bracket) {
    const [, name, op, value] = bracket;
    const actual = name === 'class' ? el.className : el.getAttribute(name);
    if (actual === null || actual === undefined) return false;
    if (op === '*') return String(actual).includes(value);
    return String(actual) === value;
  }
  if (sel.startsWith('.')) return String(el.className || '').split(/\s+/).includes(sel.slice(1));
  if (sel.startsWith('#')) return el.id === sel.slice(1);
  return el.tagName.toLowerCase() === sel.toLowerCase();
}

class El {
  constructor(tag, opts = {}) {
    this.tagName = tag.toUpperCase();
    this.nodeType = 1;
    this.children = [];
    this.parentElement = null;
    this._attrs = new Map();
    this.className = opts.className || '';
    this.id = opts.id || '';
    this._text = opts.text || '';
    this.title = '';
    this.style = { cssText: '', position: '' };
    this._rect = opts.rect || { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
    for (const [k, v] of Object.entries(opts.attrs || {})) this._attrs.set(k, v);
    (opts.children || []).forEach((c) => this.appendChild(c));
  }
  appendChild(child) {
    if (child.parentElement) child.parentElement.children = child.parentElement.children.filter((c) => c !== child);
    this.children.push(child);
    child.parentElement = this;
    return child;
  }
  insertBefore(child, ref) {
    if (!ref) return this.appendChild(child);
    if (child.parentElement) child.parentElement.children = child.parentElement.children.filter((c) => c !== child);
    const i = this.children.indexOf(ref);
    this.children.splice(i < 0 ? this.children.length : i, 0, child);
    child.parentElement = this;
    return child;
  }
  removeChild(child) {
    this.children = this.children.filter((c) => c !== child);
    if (child.parentElement === this) child.parentElement = null;
    return child;
  }
  get textContent() {
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v) {
    this._text = String(v);
    this.children.forEach((c) => (c.parentElement = null));
    this.children = [];
  }
  get lastElementChild() {
    return this.children.length ? this.children[this.children.length - 1] : null;
  }
  get nextElementSibling() {
    if (!this.parentElement) return null;
    const i = this.parentElement.children.indexOf(this);
    return i >= 0 ? this.parentElement.children[i + 1] || null : null;
  }
  get firstElementChild() {
    return this.children.length ? this.children[0] : null;
  }
  get isConnected() {
    let n = this;
    while (n.parentElement) n = n.parentElement;
    return n === docEl;
  }
  contains(other) {
    for (let n = other; n; n = n.parentElement) if (n === this) return true;
    return false;
  }
  getAttribute(name) {
    if (name === 'class') return this.className;
    return this._attrs.has(name) ? this._attrs.get(name) : null;
  }
  setAttribute(name, value) {
    if (name === 'class') this.className = String(value);
    else if (name === 'id') this.id = String(value);
    else this._attrs.set(name, String(value));
  }
  hasAttribute(name) {
    return name === 'class' || name === 'id' ? true : this._attrs.has(name);
  }
  matches(sel) {
    return sel.split(',').some((s) => matchesSimple(this, s));
  }
  closest(sel) {
    for (let n = this; n; n = n.parentElement) if (n.nodeType === 1 && n.matches(sel)) return n;
    return null;
  }
  _descendants(out = []) {
    for (const c of this.children) {
      out.push(c);
      c._descendants(out);
    }
    return out;
  }
  querySelectorAll(sel) {
    const out = [];
    for (const part of sel.split(',').map((s) => s.trim())) {
      const pieces = part.split(/\s+/);
      let candidates;
      if (pieces.length === 1) {
        candidates = this._descendants().filter((el) => matchesSimple(el, pieces[0]));
      } else {
        const right = pieces[pieces.length - 1];
        const left = pieces.slice(0, -1).join(' ');
        candidates = this._descendants().filter(
          (el) =>
            matchesSimple(el, right) &&
            !!el.parentElement &&
            el.parentElement.closest(left),
        );
      }
      for (const c of candidates) if (!out.includes(c)) out.push(c);
    }
    return out;
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
  getBoundingClientRect() {
    return this._rect;
  }
}

function timeActions() {
  const actions = new El('div', { attrs: { 'data-native-chat-reply-actions': 'true' } });
  const time = new El('time', {
    text: '20:12',
    rect: { top: 300, bottom: 320, left: 120, right: 156, width: 36, height: 20 },
  });
  actions.appendChild(time);
  return actions;
}

let docEl;
function makeDocument(tree) {
  docEl = new El('html', { children: [tree] });
  const document = {
    readyState: 'complete',
    documentElement: docEl,
    body: tree,
    createElement(tag) {
      return new El(tag);
    },
    querySelectorAll(sel) {
      return docEl.querySelectorAll(sel);
    },
    querySelector(sel) {
      return docEl.querySelector(sel);
    },
    contains(el) {
      return docEl.contains(el);
    },
    addEventListener() {},
  };
  return document;
}

function composerDom(withMetaRow, editorKind = 'textarea', withToolbar = true) {
  const textarea =
    editorKind === 'tiptap'
      ? new El('div', {
          className: 'w-full bg-transparent px-2 py-1 text-sm outline-none is-editor-empty',
          attrs: {
            'data-native-chat-prompt-editor': 'true',
            'data-placeholder-text': '随心输入，@ 引用文件，/ 使用命令',
            role: 'textbox',
            contenteditable: 'true',
          },
          rect: { top: 115, bottom: 165, left: 20, right: 600, width: 580, height: 50 },
        })
      : new El('textarea', {
          attrs: { placeholder: '随心输入，@ 引用文件，/ 使用命令' },
          rect: { top: 115, bottom: 165, left: 20, right: 600, width: 580, height: 50 },
        });
  const send = new El('button', {
    attrs: { 'aria-label': '发送', 'data-native-chat-critical-action': '' },
    rect: { top: 170, bottom: 194, left: 580, right: 604, width: 24, height: 24 },
  });
  const modelButton = new El('button', {
    attrs: { 'data-composer-control': 'model', 'aria-expanded': 'false' },
    rect: { top: 170, bottom: 194, left: 460, right: 540, width: 80, height: 24 },
  });
  const leftGroup = new El('div', {
    className: 'flex shrink-0 items-center gap-0.5',
    children: [modelButton],
  });
  const rightGroup = new El('div', {
    className: 'flex shrink-0 items-center gap-0.5',
    children: [send],
  });
  const toolbar = new El('div', {
    className: 'group/toolbar flex w-full items-center justify-between gap-2 text-chat-foreground-faint',
    attrs: { 'data-compact': 'false', 'data-terminal': 'false' },
    rect: { top: 166, bottom: 198, left: 20, right: 620, width: 600, height: 32 },
    children: [leftGroup, rightGroup],
  });
  const card = new El('div', {
    className: 'group/composer border p-1.5 shadow-xs rounded-xl native-chat-composer-card',
    rect: { top: 100, bottom: 200, left: 20, right: 620, width: 600, height: 100 },
    children: withToolbar ? [textarea, toolbar] : [textarea],
  });
  const children = [card];
  if (withMetaRow) {
    const icon1 = new El('svg');
    const icon2 = new El('svg');
    const host = new El('span', { children: [icon1, new El('span', { text: "🖥 Lebhoryi's MacBook Pro" })] });
    const cwd = new El('span', { children: [icon2, new El('span', { text: '📁 ~' })] });
    const right = new El('span', { className: 'ml-auto flex min-w-0 shrink items-center empty:hidden' });
    const metaRow = new El('div', {
      className:
        '@container mt-1 flex h-5.5 shrink-0 min-w-0 items-center gap-1.5 px-3 text-2xs text-chat-foreground-faint',
      rect: { top: 205, bottom: 227, left: 20, right: 620, width: 600, height: 22 },
      children: [host, cwd, right],
    });
    children.push(metaRow);
  }
  const scope = new El('div', {
    className: 'relative w-full',
    attrs: { 'data-native-chat-composer-scope': 'draft-1' },
    rect: { top: 100, bottom: 227, left: 20, right: 620, width: 600, height: 127 },
    children,
  });
  const body = new El('body', { children: [scope] });
  return { body, card, textarea, toolbar, rightGroup, metaRow: children[1] };
}

async function run({ withMetaRow, fetchImpl, editorKind = 'textarea', withToolbar = true }) {
  const { body, card, toolbar, rightGroup, metaRow } = composerDom(withMetaRow, editorKind, withToolbar);
  const document = makeDocument(body);
  const intervals = [];
  const timeouts = [];
  const observers = [];
  const sandbox = {
    console,
    document,
    getComputedStyle: (el) => ({ position: el.style.position || 'static' }),
    fetch: fetchImpl,
    setInterval: (fn) => {
      intervals.push(fn);
      return intervals.length;
    },
    clearInterval() {},
    setTimeout: (fn) => {
      timeouts.push(fn);
      return timeouts.length;
    },
    clearTimeout() {},
    MutationObserver: class {
      constructor(cb) {
        this.cb = cb;
        observers.push(this);
      }
      observe() {}
      disconnect() {}
    },
    queueMicrotask,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(code, ctx, { filename: 'cost-hud.js' });
  const tick = async () => {
    for (let i = 0; i < 8; i += 1) await new Promise((r) => realSetTimeout(r, 0));
  };
  await tick();
  return { document, card, toolbar, rightGroup, metaRow, intervals, timeouts, observers, tick };
}

function assert(cond, msg) {
  if (!cond) throw new Error('ASSERT FAILED: ' + msg);
  console.log('ok - ' + msg);
}

async function main() {
  // Poll 1 -> 53.4..., poll 2 -> 61.2...
  let call = 0;
  const responses = [
    {
      text: '53.4 tok/s · cache 99.3% · cost ¥0.34',
      tooltip: 'turn cost ¥0.34',
      sessionTotal: 1.2,
      messages: [
        { id: 'm-1', ts: 1797679734750, snippet: 'reply text', text: 'cost ¥0.004', tooltip: 'in ¥0.001 · out ¥0.003 · 300 in / 90 out / 9.0k 缓存命中' },
        { id: 'm-2', ts: 1797679811287, snippet: 'second reply body', text: 'cost ¥0.002', tooltip: 'in ¥0.001 · out ¥0.001 · 200 in / 40 out / 8.0k 缓存命中' },
      ],
    },
    {
      text: '61.2 tok/s · cache 99.5% · cost ¥0.41',
      tooltip: 'turn cost ¥0.41',
      sessionTotal: 1.31,
      messages: [
        { id: 'm-1', ts: 1797679734750, snippet: 'reply text', text: 'cost ¥0.004', tooltip: 'in ¥0.001 · out ¥0.003 · 300 in / 90 out / 9.0k 缓存命中' },
        { id: 'm-2', ts: 1797679811287, snippet: 'second reply body', text: 'cost ¥0.006', tooltip: 'in ¥0.002 · out ¥0.004 · 250 in / 60 out / 8.0k 缓存命中' },
      ],
    },
  ];

  /** Routes /diag (diagnostics) and /cost (the HUD payload) like the worker does. */
  function route(hits, costImpl) {
    return async (url, init) => {
      const u = String(url);
      hits.push(u);
      if (u.includes('/diag')) return { ok: true, status: 204, json: async () => ({}) };
      return costImpl(u, init);
    };
  }

  const hits = [];
  const env = await run({
    withMetaRow: true,
    fetchImpl: route(hits, async () => {
      const body = responses[Math.min(call, responses.length - 1)];
      call += 1;
      return { ok: true, status: 200, json: async () => body };
    }),
  });
  const huds = env.document.querySelectorAll('#orca-cost-hud');
  assert(huds.length === 1, 'exactly one HUD inserted on first attach');
  const hud = huds[0];
  assert(hud.parentElement === env.metaRow, 'HUD lives in the host/path row under the input card (no layout churn)');
  assert(env.metaRow.lastElementChild === hud, 'HUD is the last cell of that row, i.e. bottom-right');
  assert(hud.textContent === responses[0].text, 'text rendered from first poll');
  assert(hud.title === responses[0].tooltip, 'tooltip applied from first poll');
  assert(hud.style.marginLeft === 'auto', 'margin-left:auto pushes the HUD right');
  assert(hits.some((u) => u.includes('/diag')), 'diagnostics posted to /diag');

  // second poll
  env.intervals[0]();
  await env.tick();
  assert(hud.textContent === responses[1].text, 'text updated on second poll');
  assert(hud.title === responses[1].tooltip, 'tooltip updated on second poll');

  // simulate React re-render: remove the HUD, fire the MutationObserver debounce
  env.metaRow.removeChild(hud);
  env.observers[0].cb();
  env.timeouts.forEach((fn) => fn());
  await env.tick();
  const huds2 = env.document.querySelectorAll('#orca-cost-hud');
  assert(huds2.length === 1, 'observer re-attach keeps exactly one HUD');
  assert(huds2[0].parentElement === env.metaRow, 'HUD re-attached to the host/path row after a re-render');
  assert(huds2[0].textContent === responses[1].text, 're-attached HUD is painted immediately');

  // per-reply footer: appended under the agent row carrying the transcript entry id
  const reply = env.document.createElement('div');
  reply.setAttribute('data-native-chat-message-author', 'agent');
  reply.setAttribute('data-native-chat-message-id', 'm-1');
  reply._rect = { top: 240, bottom: 320, left: 40, right: 640, width: 600, height: 80 };
  const replyBody = env.document.createElement('span');
  replyBody.textContent = 'reply text';
  reply.appendChild(replyBody);
  const replyActions = env.document.createElement('div');
  replyActions.className = 'flex items-center gap-1';
  replyActions.setAttribute('data-native-chat-reply-actions', 'true');
  replyActions._rect = { top: 300, bottom: 320, left: 40, right: 640, width: 600, height: 20 };
  const copyBtn = env.document.createElement('button');
  copyBtn.setAttribute('aria-label', '复制');
  copyBtn._rect = { top: 300, bottom: 320, left: 40, right: 64, width: 24, height: 20 };
  const clock = env.document.createElement('time');
  clock.textContent = '20:04';
  clock._rect = { top: 300, bottom: 320, left: 120, right: 156, width: 36, height: 20 };
  replyActions.appendChild(copyBtn);
  replyActions.appendChild(clock);
  reply.appendChild(replyActions);
  env.document.body.appendChild(reply);
  env.intervals[0]();
  await env.tick();
  const footers = env.document.querySelectorAll('[data-orca-cost-msg]');
  assert(footers.length === 1, 'one footer under the known assistant reply');
  assert(footers[0].parentElement === reply, 'footer stays a child of the reply row, not of the hover-only action row');
  assert(footers[0].style.position === 'absolute', 'footer is absolutely placed on the timestamp line, so it is always visible');
  assert(footers[0].style.left === '124px', 'footer sits directly after the <time> element (156 - 40 + 8 = 124px)');
  assert(footers[0].style.right === '', 'footer is anchored left after <time>, not pinned to far right');
  assert(footers[0].textContent.startsWith('cost ¥') || footers[0].textContent.startsWith('会话 cost ¥'), 'footer text comes from the poll payload');
  assert(footers[0].title.includes('缓存命中'), 'footer tooltip carries the token split');
  assert(footers[0].style.opacity === '0', 'a reply that is not the newest keeps its cost hidden by default');
  assert(
    env.document.querySelectorAll('#orca-cost-hud-hover-style').length === 1,
    'hover stylesheet is injected so the footer appears while the reply row is hovered',
  );

  // a user row with the same id must never get a footer
  const userRow = env.document.createElement('div');
  userRow.setAttribute('data-native-chat-message-author', 'user');
  userRow.setAttribute('data-native-chat-message-id', 'm-2');
  env.document.body.appendChild(userRow);
  env.observers[0].cb();
  env.timeouts.forEach((fn) => fn());
  await env.tick();
  assert(env.document.querySelectorAll('[data-orca-cost-msg]').length === 1, 'user rows never get a footer');

  // Orca's real row ids only carry a timestamp: match on that instead of the entry id
  const orcaRow = env.document.createElement('div');
  orcaRow.setAttribute('data-native-chat-message-author', 'agent');
  orcaRow.setAttribute(
    'data-native-chat-message-id',
    'legacy:pi:sess:item%3Ap%3Asess%3Amessage%253Ats%253A1797679734750%253A0%253Aassistant',
  );
  const orcaActions = env.document.createElement('div');
  orcaActions.setAttribute('data-native-chat-reply-actions', 'true');
  const orcaTime = env.document.createElement('time');
  orcaTime.textContent = '20:06';
  orcaTime._rect = { top: 300, bottom: 320, left: 120, right: 156, width: 36, height: 20 };
  orcaActions.appendChild(orcaTime);
  orcaRow.appendChild(orcaActions);
  env.document.body.appendChild(orcaRow);
  env.observers[0].cb();
  env.timeouts.forEach((fn) => fn());
  await env.tick();
  const tsFooters = env.document.querySelectorAll('[data-orca-cost-msg]');
  assert(tsFooters.length === 2, 'row without a transcript id is matched by the timestamp in its row id');
  const lastFooter = tsFooters[tsFooters.length - 1];
  assert(
    lastFooter.textContent.startsWith('会话 cost ¥') || lastFooter.textContent.startsWith('cost ¥'),
    'timestamp-matched footer carries a cost',
  );
  assert(lastFooter.title.includes('缓存命中'), 'timestamp-matched footer keeps the token split');

  // tool-run / streaming activity rows never carry a cost, even when their ts matches
  const busyRow = env.document.createElement('div');
  busyRow.setAttribute('data-native-chat-message-author', 'agent');
  busyRow.setAttribute(
    'data-native-chat-message-id',
    'legacy:pi:sess:item%3Ap%3Asess%3Amessage%253Ats%253A1797679734750%253A1%253Aassistant',
  );
  const busyText = env.document.createElement('span');
  busyText.textContent = '正在运行 2 条命令 cd /tmp && npm install -g @deepseek-ai/dsh@latest';
  busyRow.appendChild(busyText);
  env.document.body.appendChild(busyRow);
  env.observers[0].cb();
  env.timeouts.forEach((fn) => fn());
  await env.tick();
  assert(
    busyRow.querySelectorAll('[data-orca-cost-msg]').length === 0,
    'tool-run activity rows never show a cost',
  );

  // a reply that is still streaming has no finished <time> line: no cost yet
  const streamRow = env.document.createElement('div');
  streamRow.setAttribute('data-native-chat-message-author', 'agent');
  streamRow.setAttribute(
    'data-native-chat-message-id',
    'legacy:pi:sess:item%3Ap%3Asess%3Amessage%253Ats%253A1797679734750%253A3%253Aassistant',
  );
  const streamText = env.document.createElement('span');
  streamText.textContent = '正在生成的回答，还没结束';
  streamRow.appendChild(streamText);
  env.document.body.appendChild(streamRow);
  env.observers[0].cb();
  env.timeouts.forEach((fn) => fn());
  await env.tick();
  assert(
    streamRow.querySelectorAll('[data-orca-cost-msg]').length === 0,
    'streaming replies without a finished <time> never show a cost',
  );

  // a finished reply may start with `已工作 1m 55s`; it still owns its cost (it has a <time>)
  const workedRow = env.document.createElement('div');
  workedRow.setAttribute('data-native-chat-message-author', 'agent');
  workedRow.setAttribute(
    'data-native-chat-message-id',
    'legacy:pi:sess:item%3Ap%3Asess%3Amessage%253Ats%253A1797679734750%253A2%253Aassistant',
  );
  const workedActions = env.document.createElement('div');
  workedActions.setAttribute('data-native-chat-reply-actions', 'true');
  const workedTime = env.document.createElement('time');
  workedTime.textContent = '20:10';
  workedTime._rect = { top: 300, bottom: 320, left: 120, right: 156, width: 36, height: 20 };
  workedActions.appendChild(workedTime);
  const workedText = env.document.createElement('span');
  workedText.textContent =
    '已工作 1m 55s 坏安装：npm 中断过 —— dsh/ 只有 node_modules，缺 lib/bin.js，暂存目录才是完整包。';
  workedRow.appendChild(workedActions);
  workedRow.appendChild(workedText);
  env.document.body.appendChild(workedRow);
  env.observers[0].cb();
  env.timeouts.forEach((fn) => fn());
  await env.tick();
  assert(
    workedRow.querySelectorAll('[data-orca-cost-msg]').length === 1,
    'a finished reply prefixed with `已工作 1m 55s` keeps its cost',
  );

  // unknown message id: no footer
  const stranger = env.document.createElement('div');
  stranger.setAttribute('data-native-chat-message-author', 'agent');
  stranger.setAttribute('data-native-chat-message-id', 'm-unknown');
  env.document.body.appendChild(stranger);
  env.observers[0].cb();
  env.timeouts.forEach((fn) => fn());
  await env.tick();
  assert(stranger.querySelectorAll('[data-orca-cost-msg]').length === 0, 'unknown row id gets no footer');

  // React re-render wipes the row: observer puts the footer back
  // (drop the unmatched rows first: alignment stops at the newest unmatched row on purpose)
  for (const extra of [stranger, orcaRow, userRow, busyRow, workedRow, streamRow]) {
    if (extra.parentElement) extra.parentElement.removeChild(extra);
  }
  reply.children = [replyBody, replyActions];
  replyBody.parentElement = reply;
  replyActions.parentElement = reply;
  env.observers[0].cb();
  env.timeouts.forEach((fn) => fn());
  await env.tick();
  const footers2 = env.document.querySelectorAll('[data-orca-cost-msg]');
  assert(footers2.length === 1, 'footer re-attached after a re-render');
  env.intervals[0]();
  await env.tick();
  assert(footers2[0].textContent === 'cost ¥0.004', 'footer text stays current across polls');
  assert(footers2[0].parentElement === reply, 'footer keeps its anchor across polls');

  // real 1.4.314 DOM: Tiptap contenteditable, no <textarea>
  const envT = await run({
    withMetaRow: true,
    editorKind: 'tiptap',
    fetchImpl: route([], async () => ({ ok: true, status: 200, json: async () => responses[0] })),
  });
  const tiptapHuds = envT.document.querySelectorAll('#orca-cost-hud');
  assert(tiptapHuds.length === 1, 'Tiptap contenteditable composer detected (no textarea)');
  assert(tiptapHuds[0].parentElement === envT.metaRow, 'Tiptap HUD lands in the host/path row');

  // fallback 1: details row switched off -> the composer toolbar row
  const envBar = await run({
    withMetaRow: false,
    withToolbar: true,
    fetchImpl: route([], async () => ({ ok: true, status: 200, json: async () => responses[0] })),
  });
  const barHud = envBar.document.querySelectorAll('#orca-cost-hud');
  assert(barHud.length === 1, 'toolbar fallback inserts exactly one HUD');
  assert(barHud[0].parentElement === envBar.toolbar, 'toolbar fallback attaches inside the input card');
  assert(envBar.toolbar.children[envBar.toolbar.children.length - 1] === envBar.rightGroup, 'send/model group stays last in the toolbar');
  assert(envBar.toolbar.children.indexOf(barHud[0]) === envBar.toolbar.children.length - 2, 'fallback HUD sits just before the send group');

  // fallback 2: neither toolbar nor meta row -> absolute corner of the card
  const env2 = await run({
    withMetaRow: false,
    withToolbar: false,
    fetchImpl: route([], async () => ({ ok: true, status: 200, json: async () => responses[0] })),
  });
  const fallback = env2.document.querySelectorAll('#orca-cost-hud');
  assert(fallback.length === 1, 'corner fallback inserts exactly one HUD');
  assert(fallback[0].parentElement === env2.card, 'corner fallback HUD appended to the card');
  assert(fallback[0].style.position === 'absolute', 'corner fallback uses absolute positioning');
  assert(env2.card.style.position === 'relative', 'card made position:relative for the fallback');

  // real Orca rows: ids without the entry id, no usable timestamp -> match on the reply head from the end
  const envOrder = await run({
    withMetaRow: true,
    fetchImpl: route([], async () => ({ ok: true, status: 200, json: async () => responses[0] })),
  });
  const mk = (text, id) => {
    const el = envOrder.document.createElement('div');
    el.setAttribute('data-native-chat-message-author', 'agent');
    el.setAttribute('data-native-chat-message-id', id);
    const span = envOrder.document.createElement('span');
    span.textContent = text;
    el.appendChild(span);
    const actions = envOrder.document.createElement('div');
    actions.setAttribute('data-native-chat-reply-actions', 'true');
    const time = envOrder.document.createElement('time');
    time.textContent = '20:08';
    time._rect = { top: 300, bottom: 320, left: 120, right: 156, width: 36, height: 20 };
    actions.appendChild(time);
    el.appendChild(actions);
    envOrder.document.body.appendChild(el);
    return el;
  };
  const first = mk('reply text with more words', 'legacy:pi:sess:item%3Ap%3Asess%3Amessage%253Ats%253A1797000000000%253A0%253Aassistant');
  const second = mk('second reply body tail', 'legacy:pi:sess:item%3Ap%3Asess%3Amessage%253Ats%253A1797000001000%253A0%253Aassistant');
  envOrder.observers[0].cb();
  envOrder.timeouts.forEach((fn) => fn());
  await envOrder.tick();
  const orderFooters = envOrder.document.querySelectorAll('[data-orca-cost-msg]');
  assert(orderFooters.length === 2, 'rows without a known id are aligned from the end by the reply text');
  assert(orderFooters[0].parentElement === first && orderFooters[1].parentElement === second, 'footers stay on their own rows, in order');
  assert(orderFooters[1].textContent === 'cost ¥0.002', 'every row shows only its own reply cost');
  assert(orderFooters[0].textContent === 'cost ¥0.004', 'the older row gets the older reply cost');
  assert(orderFooters[0].style.opacity === '0', 'older replies keep the cost hidden by default');
  assert(orderFooters[1].style.opacity === '1', 'only the newest reply shows the cost permanently');

  // unmatched tail: no guessing further back
  const strangerRow = mk('totally different words', 'legacy:pi:sess:item%3Ap%3Asess%3Amessage%253Ats%253A1797000002000%253A0%253Aassistant');
  envOrder.observers[0].cb();
  envOrder.timeouts.forEach((fn) => fn());
  await envOrder.tick();
  assert(
    envOrder.document.querySelectorAll('[data-orca-cost-msg]').length === 2,
    'a row that does not match the reply head gets no footer',
  );
  assert(!strangerRow.querySelector('[data-orca-cost-msg]'), 'the newcomer row stays clean');

  // multi-pane isolation: two [data-native-chat-root] panes in the same window must show their own
  // session's HUD and per-turn footers without leaking across panes, and a brand-new empty pane stays blank.
  {
    const mkPane = (sessionId, replyTs, replyText, scopeKey) => {
      const { card, metaRow } = composerDom(true, 'tiptap', true);
      const scope = new El('div', {
        className: 'relative w-full',
        attrs: { 'data-native-chat-composer-scope': scopeKey },
        rect: { top: 100, bottom: 227, left: 20, right: 620, width: 600, height: 127 },
        children: [card, metaRow],
      });
      const children = [];
      if (sessionId && replyTs) {
        const msg = new El('div', {
          attrs: {
            'data-native-chat-message-author': 'agent',
            'data-native-chat-message-id': `legacy:pi:${sessionId}:item%3Ap%3A${sessionId}%3Amessage%253Ats%253A${replyTs}%253A0%253Aassistant`,
          },
          rect: { top: 20, bottom: 80, left: 20, right: 620, width: 600, height: 60 },
          children: [new El('span', { text: replyText }), timeActions()],
        });
        children.push(msg);
      }
      children.push(scope);
      return new El('div', {
        attrs: { 'data-native-chat-root': 'true' },
        rect: { top: 0, bottom: 300, left: 0, right: 640, width: 640, height: 300 },
        children,
      });
    };
    const sidA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const sidB = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const paneA = mkPane(sidA, 1797684000001, 'alpha answer', `structured-agent-session-${sidA}`);
    const paneB = mkPane(sidB, 1797684000002, 'beta answer', `structured-agent-session-${sidB}`);
    const paneEmpty = mkPane('', 0, '', 'draft-new');
    const body = new El('body', { children: [paneA, paneB, paneEmpty] });
    const document = makeDocument(body);
    const intervals = [];
    const seenUrls = [];
    const bySid = {
      [sidA]: {
        text: '95.2 tok/s · cache 99.1% · cost ¥1.23',
        tooltip: 'session A',
        session: '/tmp/a.jsonl',
        sessionTotal: 1.23,
        messages: [{ id: 'a1', ts: 1797684000001, snippet: 'alpha answer', text: 'cost ¥0.045', tooltip: 'in/out A' }],
      },
      [sidB]: {
        text: '12.4 tok/s · cache 80% · cost ¥0.02',
        tooltip: 'session B',
        session: '/tmp/b.jsonl',
        sessionTotal: 0.02,
        messages: [{ id: 'b1', ts: 1797684000002, snippet: 'beta answer', text: 'cost ¥0.008', tooltip: 'in/out B' }],
      },
    };
    const sandbox = {
      console,
      document,
      getComputedStyle: (el) => ({ position: el.style.position || 'static' }),
      fetch: async (url) => {
        const u = String(url);
        seenUrls.push(u);
        if (u.includes('/diag')) return { ok: true, status: 204, json: async () => ({}) };
        const m = /[?&]session=([^&]+)/.exec(u);
        const sid = m ? decodeURIComponent(m[1]) : '';
        return { ok: true, status: 200, json: async () => bySid[sid] || { text: '', tooltip: '', session: null, messages: [] } };
      },
      setInterval: (fn) => {
        intervals.push(fn);
        return intervals.length;
      },
      clearInterval() {},
      setTimeout: (fn) => {
        fn();
        return 1;
      },
      clearTimeout() {},
      MutationObserver: class {
        observe() {}
        disconnect() {}
      },
      queueMicrotask,
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInContext(code, vm.createContext(sandbox), { filename: 'cost-hud.js' });
    for (let i = 0; i < 8; i += 1) await new Promise((r) => realSetTimeout(r, 0));

    const hudA = paneA.querySelector('[data-orca-cost-hud]');
    const hudB = paneB.querySelector('[data-orca-cost-hud]');
    const hudE = paneEmpty.querySelector('[data-orca-cost-hud]');
    const footerA = paneA.querySelector('[data-orca-cost-msg]');
    const footerB = paneB.querySelector('[data-orca-cost-msg]');
    assert(hudA && hudA.textContent === '95.2 tok/s · cache 99.1% · cost ¥1.23', 'pane A HUD shows session A total & tok/s');
    assert(hudB && hudB.textContent === '12.4 tok/s · cache 80% · cost ¥0.02', 'pane B HUD shows session B total & tok/s');
    assert(hudE && hudE.textContent === '', 'brand-new empty pane does not leak another window cost');
    assert(footerA && footerA.textContent === 'cost ¥0.045', 'pane A reply shows only its own turn cost (no 会话 cost)');
    assert(footerB && footerB.textContent === 'cost ¥0.008', 'pane B reply shows only its own turn cost (no 会话 cost)');
    assert(!seenUrls.some((u) => u.endsWith('/cost')), 'chat-root panes never fall back to global /cost without session');

    // Antigravity double-encoded step-N row id matching
    const sidG = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const paneG = mkPane('', 0, '', `structured-agent-session-${sidG}`);
    const agyMsg = new El('div', {
      attrs: {
        'data-native-chat-message-author': 'agent',
        'data-native-chat-message-id': `legacy:antigravity:${sidG}:item%3Ap%3Anative%3Anative%2Fmessage%253A%255B%2522step-42%2522%252C%2522assistant%2522%255D`,
      },
      rect: { top: 20, bottom: 80, left: 20, right: 620, width: 600, height: 60 },
      children: [new El('span', { text: 'gemini answer' }), timeActions()],
    });
    paneG.children.unshift(agyMsg);
    agyMsg.parentElement = paneG;
    bySid[sidG] = {
      text: '112.0 tok/s · cache 95.0% · cost ¥0.42',
      tooltip: 'gemini session',
      session: '/tmp/agy-sessions/h/brain/native/.system_generated/logs/transcript.jsonl',
      sessionTotal: 0.42,
      messages: [{ id: 'step-42', ts: 1797685000000, snippet: 'unrelated snippet', text: 'cost ¥0.12', tooltip: 'in/out G' }],
    };
    const observers = [];
    const body2 = new El('body', { children: [paneG] });
    const doc2 = makeDocument(body2);
    const sb2 = {
      console,
      document: doc2,
      getComputedStyle: (el) => ({ position: el.style.position || 'static' }),
      fetch: sandbox.fetch,
      setInterval: () => 1,
      clearInterval() {},
      setTimeout: (fn) => { fn(); return 1; },
      clearTimeout() {},
      MutationObserver: class { constructor(cb) { this.cb = cb; observers.push(this); } observe() {} disconnect() {} },
      queueMicrotask,
    };
    sb2.window = sb2;
    sb2.globalThis = sb2;
    vm.runInContext(code, vm.createContext(sb2), { filename: 'cost-hud.js' });
    for (let i = 0; i < 8; i += 1) await new Promise((r) => realSetTimeout(r, 0));
    const hudG = paneG.querySelector('[data-orca-cost-hud]');
    const footerG = paneG.querySelector('[data-orca-cost-msg]');
    assert(hudG && hudG.textContent === '112.0 tok/s · cache 95.0% · cost ¥0.42', 'antigravity pane HUD shows Gemini session total & tok/s');
    assert(footerG && footerG.textContent === 'cost ¥0.12', 'antigravity double-encoded step-42 matches directly');

    // Codex `codex:<threadId>:<turnId>:N` row id extraction and positional footer matching
    const sidC = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const paneC = mkPane('', 0, '', 'draft-codex');
    const codexMsg = new El('div', {
      attrs: {
        'data-native-chat-message-author': 'agent',
        'data-native-chat-message-id': `codex:${sidC}:turn-1:1`,
      },
      rect: { top: 20, bottom: 80, left: 20, right: 620, width: 600, height: 60 },
      children: [new El('span', { text: 'Found Vibex for you.' }), timeActions()],
    });
    paneC.children.unshift(codexMsg);
    codexMsg.parentElement = paneC;
    bySid[sidC] = {
      text: '48.2 tok/s · cache 91% · cost ¥2.34',
      tooltip: 'codex session',
      session: '/tmp/.codex/sessions/2026/12/19/rollout.jsonl',
      sessionTotal: 2.34,
      messages: [{ id: 'msg_final', ts: 1797685000000, snippet: 'Found Vibex for you.', text: 'cost ¥0.89', tooltip: 'in/out C' }],
    };
    const body3 = new El('body', { children: [paneC] });
    const doc3 = makeDocument(body3);
    const sb3 = {
      console,
      document: doc3,
      getComputedStyle: (el) => ({ position: el.style.position || 'static' }),
      fetch: sandbox.fetch,
      setInterval: () => 1,
      clearInterval() {},
      setTimeout: (fn) => { fn(); return 1; },
      clearTimeout() {},
      MutationObserver: class { constructor(cb) { this.cb = cb; } observe() {} disconnect() {} },
      queueMicrotask,
    };
    sb3.window = sb3;
    sb3.globalThis = sb3;
    vm.runInContext(code, vm.createContext(sb3), { filename: 'cost-hud.js' });
    for (let i = 0; i < 8; i += 1) await new Promise((r) => realSetTimeout(r, 0));
    const hudC = paneC.querySelector('[data-orca-cost-hud]');
    const footerC = paneC.querySelector('[data-orca-cost-msg]');
    assert(hudC && hudC.textContent === '48.2 tok/s · cache 91% · cost ¥2.34', 'codex pane extracts threadId from codex:<uuid>:... row id');
    assert(footerC && footerC.textContent === 'cost ¥0.89', 'codex reply matches positionally by snippet');
  }

  // fetch failure: must not throw / reject
  let rejected = false;
  process.once('unhandledRejection', () => {
    rejected = true;
  });
  const env3 = await run({
    withMetaRow: true,
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED');
    },
  });
  assert(env3.document.querySelectorAll('#orca-cost-hud').length === 1, 'HUD still attached when fetch fails');
  await env3.tick();
  assert(rejected === false, 'no unhandled promise rejection when fetch fails');

  // status bar click -> open right sidebar Cost HUD panel
  {
    const statusLabel = new El('span', { text: '今日 ¥494' });
    const statusBtn = new El('button', {
      attrs: {
        'data-pressable': 'true',
        'aria-label': '今日 ¥494, 今日消费：¥494 · 消费 HUD: 今日模型明细',
      },
      children: [statusLabel],
    });
    const otherBtn = new El('button', {
      attrs: {
        'data-pressable': 'true',
        'aria-label': 'Other plugin',
      },
      text: '其他',
    });
    let panelClicks = 0;
    const panelBtn = new El('button', {
      attrs: {
        'data-activity-plugin-key': 'local.orca-cost-hud',
        'aria-label': '消费 HUD',
      },
    });
    panelBtn.click = () => {
      panelClicks += 1;
    };
    const body = new El('body', { children: [statusBtn, otherBtn, panelBtn] });
    const doc = makeDocument(body);
    const listeners = [];
    doc.addEventListener = (type, fn, capture) => {
      listeners.push({ type, fn, capture });
    };
    const sb = {
      console,
      document: doc,
      getComputedStyle: (el) => ({ position: el.style.position || 'static' }),
      fetch: async () => ({ ok: true, json: async () => ({}) }),
      setInterval: () => 1,
      clearInterval() {},
      setTimeout: (fn) => {
        fn();
        return 1;
      },
      clearTimeout() {},
      MutationObserver: class {
        constructor(cb) {
          this.cb = cb;
        }
        observe() {}
        disconnect() {}
      },
      queueMicrotask,
    };
    sb.window = sb;
    sb.globalThis = sb;
    vm.runInContext(code, vm.createContext(sb), { filename: 'cost-hud.js' });
    const clickListener = listeners.find((l) => l.type === 'click' && l.capture === true);
    assert(Boolean(clickListener), 'status bar click capture listener registered');

    let prevented = false;
    let stopped = false;
    clickListener.fn({
      button: 0,
      target: statusLabel,
      preventDefault() {
        prevented = true;
      },
      stopPropagation() {
        stopped = true;
      },
    });
    assert(panelClicks === 1, 'clicking bottom-left today item clicks Cost HUD right-sidebar button');
    assert(prevented && stopped, 'handled status bar click stops default notification command');

    let otherPrevented = false;
    clickListener.fn({
      button: 0,
      target: otherBtn,
      preventDefault() {
        otherPrevented = true;
      },
      stopPropagation() {},
    });
    assert(panelClicks === 1 && !otherPrevented, 'other status bar buttons are untouched');

    // Closed sidebar fallback: ignore left sidebar toggle, click right toggle, then activate panel button.
    body.removeChild(panelBtn);
    let leftToggleClicks = 0;
    let toggleClicks = 0;
    const leftToggleBtn = new El('button', {
      className: 'sidebar-toggle',
      rect: { top: 8, bottom: 32, left: 20, right: 44, width: 24, height: 24 },
      attrs: { 'aria-label': 'Toggle sidebar' },
    });
    leftToggleBtn.click = () => {
      leftToggleClicks += 1;
    };
    const closedSidebar = new El('div', { attrs: { 'data-right-sidebar-open': 'false' } });
    const toggleBtn = new El('button', {
      className: 'sidebar-toggle',
      rect: { top: 8, bottom: 32, left: 1180, right: 1204, width: 24, height: 24 },
      attrs: { 'aria-label': 'Toggle right sidebar' },
    });
    toggleBtn.click = () => {
      toggleClicks += 1;
      closedSidebar.setAttribute('data-right-sidebar-open', 'true');
      body.appendChild(panelBtn);
    };
    body.appendChild(leftToggleBtn);
    body.appendChild(closedSidebar);
    body.appendChild(toggleBtn);
    let fallbackPrevented = false;
    clickListener.fn({
      button: 0,
      target: statusBtn,
      preventDefault() {
        fallbackPrevented = true;
      },
      stopPropagation() {},
    });
    assert(leftToggleClicks === 0, 'left sidebar toggle is never clicked');
    assert(toggleClicks === 1 && panelClicks === 2 && fallbackPrevented, 'closed sidebar toggles open then activates Cost HUD panel');
  }

  console.log('\nALL COST-HUD STUB TESTS PASSED');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
