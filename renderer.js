/* Orca Usage Suite • local desktop renderer (Inline Usage + Cost Meter) */
/* Inline Usage for Orca • local desktop renderer */
(() => {
  'use strict'
  if (window.top !== window || window.__orcaInlineUsageV1) return
  window.__orcaInlineUsageV1 = true

  const endpoint = 'http://127.0.0.1:61235/v1/usage'
  const localKey = '__INSTALL_KEY__'
  const scopeAttr = 'data-native-chat-composer-scope'
  const selector = '[' + scopeAttr + '] [data-composer-field] .native-chat-composer-card'
  const uuid = /[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/i
  const entries = new Map()
  let latest = new Map()
  let online = false
  let busy = false
  let timer, frame
  let requested = ''
  let failures = 0

  const style = document.createElement('style')
  style.textContent = [
    '.oiu-line{box-sizing:border-box;display:flex;align-items:center;justify-content:flex-end;gap:9px;',
    'width:max-content;max-width:100%;margin:4px 0 0 auto;padding:0 10px;min-height:18px;',
    'font:inherit;font-size:11px;line-height:18px;letter-spacing:0;font-variant-numeric:tabular-nums;',
    'color:var(--chat-foreground-faint,var(--muted-foreground,#858b96));white-space:nowrap;',
    'overflow:hidden;user-select:none;cursor:default;flex:none}',
    '.oiu-line[data-shared]{margin:0 0 0 auto;padding:0 0 0 5px}',
    '.oiu-line>span{display:inline-flex;align-items:center;gap:4px}',
    '.oiu-line b{font:inherit;font-weight:500;color:var(--chat-foreground-strong,currentColor)}',
    '.oiu-line .oiu-sep{width:1px;height:10px;flex:none;background:currentColor;opacity:.34}',
    '.oiu-line svg{display:block;width:13px;height:13px;flex:none;fill:none;stroke:currentColor}',
    '.oiu-line .oiu-fill{color:#0a967b}.dark .oiu-line .oiu-fill{color:#5ed6b6}',
    '.oiu-line[data-small]{gap:6px;padding-inline:4px}',
    '.oiu-line[data-small] .oiu-caption,.oiu-line[data-small] .oiu-pulse{display:none}',
    '.oiu-line[data-tiny]{gap:3px;font-size:10px;padding:0}.oiu-line[data-tiny] .oiu-sep{display:none}'
  ].join('')
  document.head.append(style)

  // Terminal-backed chats use a pane key instead of an Orca chat ID. Read only
  // the matching pane's mounted React props, never the global focused tab.
  function terminalKey(scope, pane) {
    const field = Object.keys(scope).find(k => k.startsWith('__reactFiber$'))
    if (!field) return ''
    let node = scope[field], root = node
    while (root?.return) root = root.return
    if (root?.stateNode?.current !== root && node.alternate) node = node.alternate
    for (let i = 0; node && i < 90; i++, node = node.return) {
      const p = node.memoizedProps
      if (!p || p.paneKey !== pane || typeof p.agent !== 'string' || !('sessionId' in p)) continue
      const base = typeof p.sessionId === 'string' ? p.sessionId.split(/[\\/]/).pop() : ''
      const ids = base.match(new RegExp(uuid.source, 'gi'))
      if (!ids || ids.length !== 1 || !/^[a-z0-9-]{1,32}$/i.test(p.agent)) return ''
      return (p.agent + ':' + ids[0]).toLowerCase()
    }
    return ''
  }

  function keyFor(card) {
    const scope = card.closest('[' + scopeAttr + ']')
    const id = scope?.getAttribute(scopeAttr)
    if (!id) return ''
    if (id.startsWith('agent-session:')) {
      const part = id.slice(14)
      return part.match(uuid)?.[0] === part ? id : ''
    }
    return terminalKey(scope, id)
  }

  function makeRow() {
    const row = document.createElement('span')
    row.className = 'oiu-line'
    row.setAttribute('role', 'group')
    // Fixed, local vector artwork. All metric values use textContent.
    row.innerHTML = '<span><svg class="oiu-pulse" viewBox="0 0 16 16" aria-hidden="true">' +
      '<path d="M1 8h3l2.4-5 3.2 10 2.3-5H15" stroke-width="1.55" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
      '<b></b> tok/s</span><span class="oiu-sep"></span>' +
      '<span><svg viewBox="0 0 16 16" stroke-width="2.4" aria-hidden="true"><circle cx="8" cy="8" r="6" opacity=".21"/>' +
      '<circle class="oiu-fill" cx="8" cy="8" r="6" pathLength="100" transform="rotate(-90 8 8)"/></svg>' +
      '<span class="oiu-caption">缓存命中</span><b></b></span>'
    return row
  }

  function paint(entry, metric) {
    const key = JSON.stringify(metric ?? null)
    if (entry.paintKey === key) return
    entry.paintKey = key
    const row = entry.row
    const speed = Number.isFinite(metric?.speed) && metric.speed > 0 ? metric.speed : null
    const hit = Number.isFinite(metric?.hit) && metric.hit >= 0 && metric.hit <= 100 ? metric.hit : null
    const speedText = speed === null ? '—' : speed.toFixed(1)
    const hitText = hit === null ? '—' : hit.toFixed(1) + '%'
    const [a, b] = row.querySelectorAll('b')
    a.textContent = speedText
    b.textContent = hitText
    row.querySelector('.oiu-fill').setAttribute('stroke-dasharray', (hit ?? 0) + ' 100')
    const lines = []
    if (!metric) lines.push('本会话暂无可用记录')
    else {
      if (Number.isFinite(metric.at)) lines.push('最近记录  ' + new Date(metric.at).toLocaleString('zh-CN', {hour12:false}))
      lines.push(speed === null ? '暂无可靠计时' : '估算输出速度  ' + speedText + ' tok/s')
      const total = metric.fresh + metric.read + metric.write
      if (hit !== null && total > 0) lines.push('缓存命中  ' + metric.read.toLocaleString() + ' / ' + total.toLocaleString() + ' 输入 token')
    }
    row.title = lines.join('\n')
    row.setAttribute('aria-label', '输出速度 ' + speedText + ' tok/s，缓存命中 ' + hitText)
  }

  function mount(card, entry) {
    const row = entry.row
    const width = card.clientWidth
    const footer = card.nextElementSibling
    const shared = width >= 660 && footer?.classList.contains('@container') &&
      footer.classList.contains('text-chat-foreground-faint')
    const parent = shared ? footer : card.parentElement
    row.toggleAttribute('data-shared', !!shared)
    row.toggleAttribute('data-small', width < 245)
    row.toggleAttribute('data-tiny', width < 155)
    if (row.parentNode !== parent) parent.appendChild(row)
    paint(entry, latest.get(entry.key))
  }

  const sizes = new ResizeObserver(schedule)
  function reconcile() {
    frame = 0
    if (document.hidden) return
    const present = new Set()
    for (const card of document.querySelectorAll(selector)) {
      if (!card.getClientRects().length || card.closest('[inert],[aria-hidden="true"]')) continue
      const key = keyFor(card)
      if (!key) continue
      present.add(card)
      let entry = entries.get(card)
      if (!entry) {
        entry = { row: makeRow() }
        entries.set(card, entry)
        sizes.observe(card)
      }
      entry.key = key
      if (online) mount(card, entry)
      else entry.row.remove()
    }
    for (const [card, entry] of entries) {
      if (present.has(card)) continue
      sizes.unobserve(card)
      entry.row.remove()
      entries.delete(card)
    }
    if (!busy && signature() !== requested) poll()
  }

  function signature() {
    return JSON.stringify([...new Set([...entries.values()].map(e => e.key))].slice(0, 32))
  }

  function schedule() {
    if (!frame && !document.hidden) frame = requestAnimationFrame(reconcile)
  }

  async function poll() {
    if (busy || document.hidden) return
    clearTimeout(timer)
    requested = signature()
    if (!entries.size) { latest.clear(); return }
    busy = true
    try {
      const response = await fetch(endpoint, {
        method:'POST', cache:'no-store', credentials:'omit', redirect:'error', referrerPolicy:'no-referrer',
        signal:AbortSignal.timeout(4000), headers:{ 'Content-Type':'application/json', 'X-Inline-Usage':localKey },
        body:requested
      })
      if (!response.ok) throw Error()
      const keys = JSON.parse(requested), data = await response.json()
      if (!Array.isArray(data) || data.length !== keys.length) throw Error()
      latest = new Map(keys.map((key, i) => [key, data[i]]))
      failures = 0
      online = true
    } catch {
      failures++
      latest.clear()
      if (failures >= 2) online = false
    } finally {
      busy = false
      schedule()
      if (!document.hidden) timer = setTimeout(poll, failures > 1 ? 8000 : 1800)
    }
  }

  // Ignore streamed message text and our own metric nodes.
  const watch = '[' + scopeAttr + '],.native-chat-composer-card,[data-composer-field]'
  new MutationObserver(changes => {
    if (frame || document.hidden) return
    for (const change of changes) {
      if (change.type === 'attributes' || change.target.closest?.('[data-composer-field]')) return schedule()
      for (const node of [...change.addedNodes, ...change.removedNodes]) {
        if (node.nodeType === 1 && (node.matches(watch) || node.querySelector(watch))) return schedule()
      }
    }
  }).observe(document.body, {subtree:true, childList:true, attributes:true, attributeFilter:[scopeAttr,'inert','aria-hidden']})
  document.addEventListener('visibilitychange', () => {
    clearTimeout(timer)
    if (!document.hidden) { requested = ''; schedule() }
  })
  // Covers tab switches where React keeps the DOM nodes and only changes CSS.
  setInterval(schedule, 2500)
  schedule()
})();

/* Orca Cost Meter • local desktop renderer */
(() => {
  'use strict'
  if (window.top !== window || window.__orcaCostMeterV1) return
  window.__orcaCostMeterV1 = true

  const endpoint = 'http://127.0.0.1:61236/v1/cost'
  const localKey = '__INSTALL_KEY__'
  const scopeAttr = 'data-native-chat-composer-scope'
  const cardSelector = '[' + scopeAttr + '] [data-composer-field] .native-chat-composer-card'
  const rootSelector = '[data-native-chat-root]'
  const agentMessageSelector = '[data-native-chat-message-author="agent"]'
  const actionsSelector = '[data-native-chat-reply-actions]'
  const uuid = /[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/i

  const composers = new Map()
  const replies = new Map()
  let latest = { today: null, sessions: {} }
  let online = false
  let busy = false
  let timer = 0
  let frame = 0
  let requested = ''
  let failures = 0

  const style = document.createElement('style')
  style.textContent = [
    '.ocm-line{box-sizing:border-box;display:inline-flex;align-items:center;gap:4px;',
    'width:max-content;max-width:100%;margin:4px 0 0 auto;padding:0 10px;min-height:18px;',
    'font:inherit;font-size:11px;line-height:18px;letter-spacing:0;font-variant-numeric:tabular-nums;',
    'color:var(--chat-foreground-faint,var(--muted-foreground,#858b96));white-space:nowrap;',
    'overflow:hidden;user-select:none;cursor:default;flex:none}',
    '.ocm-line[data-shared]{order:9999;margin:0 0 0 6px;padding:0 0 0 6px;border-left:1px solid currentColor}',
    '.ocm-line[data-shared]::before{content:"";display:none}',
    '.ocm-line>span{display:inline-flex;align-items:center}',
    '.ocm-line b{font:inherit;font-weight:500;color:var(--chat-foreground-strong,currentColor)}',
    '.ocm-turn b{font:inherit;font-weight:400;color:inherit}',
    '.ocm-line[data-small] .ocm-cap,.ocm-line[data-tiny] .ocm-cap{display:none}',
    '.ocm-line[data-tiny]{padding-inline:4px}',
    '.ocm-turn{box-sizing:border-box;display:inline-flex;flex-wrap:nowrap;align-items:center;gap:4px;',
    'width:max-content;max-width:100%;margin:0;padding:0;min-height:16px;',
    'font:inherit;font-size:12px;line-height:16px;letter-spacing:0;font-variant-numeric:tabular-nums;',
    'color:var(--chat-foreground-faint,var(--muted-foreground,#858b96));white-space:nowrap;',
    'overflow:hidden;user-select:none;cursor:default;flex:none}',
    '.ocm-turn[data-tiny] .ocm-turn-cap{display:none}',
    '.ocm-turn .ocm-turn-dot{width:1px;height:9px;flex:none;background:currentColor;opacity:.32;margin:0 2px}',
    '.ocm-line{transition:color .12s ease}',
    '.ocm-line:hover{color:var(--chat-foreground-strong,var(--foreground,currentColor))}',
    '.ocm-tip{position:fixed;z-index:2147483000;pointer-events:none;box-sizing:border-box;',
    'width:max-content;min-width:230px;max-width:320px;padding:10px 12px;border-radius:10px;',
    'font:inherit;font-size:11px;line-height:1.45;letter-spacing:0;font-variant-numeric:tabular-nums;',
    'color:var(--popover-foreground,var(--foreground,#111));background:var(--popover,var(--card,#fff));',
    'border:1px solid var(--border,rgba(128,128,128,.24));',
    'box-shadow:0 10px 28px rgba(0,0,0,.18),0 1px 3px rgba(0,0,0,.08);',
    'opacity:0;visibility:hidden;transform:translateY(2px);transition:opacity .1s ease,transform .1s ease;',
    'user-select:none;cursor:default}',
    '.ocm-tip[data-show]{opacity:1;visibility:visible;transform:none}',
    '.ocm-tip *{box-sizing:border-box}',
    '.ocm-tip-head{display:flex;align-items:baseline;justify-content:space-between;gap:20px}',
    '.ocm-tip-label{font-size:11px;color:var(--muted-foreground,#858b96)}',
    '.ocm-tip-value{font-size:14px;font-weight:600;line-height:1.2;letter-spacing:-.01em;white-space:nowrap}',
    '.ocm-tip-sub{margin-top:2px;font-size:11px;color:var(--muted-foreground,#858b96);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:290px}',
    '.ocm-tip-grid{display:flex;flex-wrap:wrap;gap:5px;margin-top:8px}',
    '.ocm-tip-chip{display:inline-flex;align-items:baseline;gap:4px;padding:2px 6px;border-radius:5px;',
    'background:color-mix(in srgb,currentColor 7%,transparent);white-space:nowrap}',
    '.ocm-tip-chip em{font-style:normal;font-size:10px;color:var(--muted-foreground,#858b96)}',
    '.ocm-tip-chip b{font-weight:500;font-size:11px}',
    '.ocm-tip-list{display:flex;flex-direction:column;gap:4px;margin-top:9px;padding-top:8px;',
    'border-top:1px solid color-mix(in srgb,currentColor 12%,transparent)}',
    '.ocm-tip-row{display:flex;align-items:baseline;justify-content:space-between;gap:18px;min-width:0}',
    '.ocm-tip-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--muted-foreground,#858b96)}',
    '.ocm-tip-amt{flex:none;font-weight:500}',
    '.ocm-tip-amt[data-muted]{color:var(--muted-foreground,#858b96);font-weight:400}',
    '.ocm-tip-more{font-size:10px;color:var(--muted-foreground,#858b96)}',
    '.ocm-tip-foot{margin-top:8px;font-size:10px;line-height:1.35;color:var(--muted-foreground,#858b96)}',
  ].join('')
  document.head.append(style)

  function finite(v) {
    return typeof v === 'number' && Number.isFinite(v) ? v : null
  }

  function compactTokens(value) {
    const n = Number(value)
    if (!Number.isFinite(n) || n <= 0) return '0'
    if (n >= 1_000_000_000) return (n / 1_000_000_000).toFixed(2).replace(/\.?0+$/, '') + 'B'
    if (n >= 1_000_000) return (n / 1_000_000).toFixed(2).replace(/\.?0+$/, '') + 'M'
    if (n >= 10_000) return (n / 1_000).toFixed(1).replace(/\.0$/, '') + 'K'
    if (n >= 1000) return (n / 1_000).toFixed(2).replace(/\.?0+$/, '') + 'K'
    return String(Math.round(n))
  }

  function formatCny(value, fallback = '—') {
    const n = finite(value)
    if (n === null) return fallback
    return '¥' + Math.max(0, n).toFixed(4)
  }

  function formatPct(value) {
    const n = finite(value)
    if (n === null) return '—'
    const clamped = Math.min(100, Math.max(0, n))
    return (clamped >= 99.95 ? '100' : clamped.toFixed(1)) + '%'
  }

  function h(tag, cls, text) {
    const node = document.createElement(tag)
    if (cls) node.className = cls
    if (text !== undefined) node.textContent = text
    return node
  }

  function tokenChip(label, value) {
    const chip = h('span', 'ocm-tip-chip')
    chip.append(h('em', '', label), h('b', '', compactTokens(value)))
    return chip
  }

  let tipEl = null
  let tipTarget = null

  function ensureTip() {
    if (tipEl && tipEl.isConnected) return tipEl
    tipEl = h('div', 'ocm-tip')
    tipEl.setAttribute('role', 'tooltip')
    document.body.append(tipEl)
    return tipEl
  }

  function hideTip() {
    tipTarget = null
    if (tipEl) tipEl.removeAttribute('data-show')
  }

  function buildSessionTip(session) {
    const frag = document.createDocumentFragment()
    const head = h('div', 'ocm-tip-head')
    head.append(h('span', 'ocm-tip-label', '本会话消费'), h('span', 'ocm-tip-value', session ? '≈ ' + formatCny(session.costCny) : '—'))
    frag.append(head)
    if (!session) {
      frag.append(h('div', 'ocm-tip-foot', '暂无可用记录'))
      return frag
    }
    const turns = Array.isArray(session.turns) ? session.turns.length : 0
    const sub = ['命中 ' + formatPct(session.hitPct)]
    if (turns > 0) sub.push(turns + ' 轮')
    frag.append(h('div', 'ocm-tip-sub', sub.join(' · ')))
    const t = session.tokens || {}
    const grid = h('div', 'ocm-tip-grid')
    grid.append(tokenChip('输入', t.input), tokenChip('缓存读', t.cacheRead))
    if (Number(t.cacheWrite) > 0) grid.append(tokenChip('缓存写', t.cacheWrite))
    grid.append(tokenChip('输出', t.output))
    if (Number(t.reasoning) > 0) grid.append(tokenChip('推理', t.reasoning))
    frag.append(grid)
    const breakdown = Array.isArray(session.breakdown) ? session.breakdown.filter(Boolean).slice() : []
    if (breakdown.length) {
      breakdown.sort((a, b) => (Number(b.costCny) || 0) - (Number(a.costCny) || 0))
      const list = h('div', 'ocm-tip-list')
      for (const row of breakdown.slice(0, 4)) {
        const line = h('div', 'ocm-tip-row')
        const label = row.label || ((row.provider ? row.provider + ':' : '') + (row.model || 'unknown'))
        line.append(h('span', 'ocm-tip-name', label))
        const amount = h('span', 'ocm-tip-amt', row.priced === false ? '未定价' : formatCny(row.costCny))
        if (row.priced === false) amount.setAttribute('data-muted', '')
        line.append(amount)
        list.append(line)
      }
      if (breakdown.length > 4) list.append(h('div', 'ocm-tip-row ocm-tip-more', '另有 ' + (breakdown.length - 4) + ' 个模型'))
      frag.append(list)
    }
    return frag
  }

  function buildTurnTip(turn) {
    const frag = document.createDocumentFragment()
    const priced = turn?.priced !== false
    const head = h('div', 'ocm-tip-head')
    head.append(h('span', 'ocm-tip-label', 'cost'), h('span', 'ocm-tip-value', turn ? (priced ? '≈ ' : '') + formatCny(turn.costCny) : '—'))
    frag.append(head)
    if (!turn) return frag
    const label = [turn.provider, turn.model].filter(Boolean).join(':')
    const sub = []
    if (label) sub.push(label)
    if (Array.isArray(turn.calls) && turn.calls.length > 1) sub.push(turn.calls.length + ' 次调用')
    if (sub.length) frag.append(h('div', 'ocm-tip-sub', sub.join(' · ')))
    const t = turn.tokens || turn
    const grid = h('div', 'ocm-tip-grid')
    grid.append(tokenChip('输入', t.input), tokenChip('缓存读', t.cacheRead))
    if (Number(t.cacheWrite) > 0) grid.append(tokenChip('缓存写', t.cacheWrite))
    grid.append(tokenChip('输出', t.output))
    if (Number(t.reasoning) > 0) grid.append(tokenChip('推理', t.reasoning))
    frag.append(grid)
    const foot = ['命中 ' + formatPct(turn.hitPct)]
    if (finite(turn.at) !== null) {
      foot.push(new Date(turn.at).toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' }))
    }
    if (!priced) foot.push('未配置价格')
    else if (turn.estimated) foot.push('估算')
    frag.append(h('div', 'ocm-tip-foot', foot.join(' · ')))
    return frag
  }

  function showTip(row) {
    if (!row || !row.isConnected) return
    const data = row._ocm
    if (!data) return
    tipTarget = row
    const tip = ensureTip()
    tip.replaceChildren(data.kind === 'session' ? buildSessionTip(data.data) : buildTurnTip(data.data))
    tip.setAttribute('data-show', '')
    const rect = row.getBoundingClientRect()
    const margin = 8
    const tw = tip.offsetWidth
    const th = tip.offsetHeight
    let left = data.kind === 'session' ? rect.right - tw : rect.left
    left = Math.max(margin, Math.min(window.innerWidth - tw - margin, left))
    let top = rect.top - th - 8
    if (top < margin) top = Math.min(window.innerHeight - th - margin, rect.bottom + 8)
    tip.style.left = Math.round(left) + 'px'
    tip.style.top = Math.round(Math.max(margin, top)) + 'px'
  }

  // Terminal-backed chats use a pane key instead of an Orca chat ID. Read only
  // the matching pane's mounted React props, never the global focused tab.
  function terminalKey(scope, pane) {
    const field = Object.keys(scope).find(k => k.startsWith('__reactFiber$'))
    if (!field) return ''
    let node = scope[field], root = node
    while (root?.return) root = root.return
    if (root?.stateNode?.current !== root && node.alternate) node = node.alternate
    for (let i = 0; node && i < 90; i++, node = node.return) {
      const p = node.memoizedProps
      if (!p || p.paneKey !== pane || typeof p.agent !== 'string' || !('sessionId' in p)) continue
      const base = typeof p.sessionId === 'string' ? p.sessionId.split(/[\\/]/).pop() : ''
      const ids = base.match(new RegExp(uuid.source, 'gi'))
      if (!ids || ids.length !== 1 || !/^[a-z0-9-]{1,32}$/i.test(p.agent)) return ''
      return (p.agent + ':' + ids[0]).toLowerCase()
    }
    return ''
  }

  function keyForScope(scope) {
    if (!scope) return ''
    const id = scope.getAttribute(scopeAttr)
    if (!id) return ''
    if (id.startsWith('agent-session:')) {
      const part = id.slice(14)
      return part.match(uuid)?.[0] === part ? id : ''
    }
    return terminalKey(scope, id)
  }

  function keyForCard(card) {
    return keyForScope(card.closest('[' + scopeAttr + ']'))
  }

  function keyForRoot(root) {
    if (!root) return ''
    const inside = root.querySelector('[' + scopeAttr + ']')
    if (inside) {
      const key = keyForScope(inside)
      if (key) return key
    }
    const around = root.closest('[' + scopeAttr + ']')
    if (around) {
      const key = keyForScope(around)
      if (key) return key
    }
    // Split panes keep one composer per native-chat root. If the composer is
    // portaled outside the root, fall back to the nearest visible scope.
    const pane = root.parentElement?.closest('[' + scopeAttr + ']')
    return pane ? keyForScope(pane) : ''
  }

  function makeComposerRow() {
    const row = document.createElement('span')
    row.className = 'ocm-line'
    row.setAttribute('role', 'group')
    row.innerHTML = '<span class="ocm-cap">本会话</span><b></b>'
    return row
  }

  function paintComposer(entry, session) {
    const key = JSON.stringify(session ? {
      c: session.costCny, h: session.hitPct, t: session.tokens,
      b: session.breakdown, n: Array.isArray(session.turns) ? session.turns.length : 0
    } : null)
    if (entry.paintKey === key) return
    entry.paintKey = key
    const row = entry.row
    const b = row.querySelector('b')
    row._ocm = { kind: 'session', data: session || null }
    row.removeAttribute('title')
    if (!session) {
      b.textContent = '—'
      row.setAttribute('aria-label', '本会话消费暂不可用')
      return
    }
    const costText = '≈ ' + formatCny(session.costCny)
    b.textContent = costText
    row.setAttribute('aria-label', '本会话消费 ' + formatCny(session.costCny) + '，命中 ' + formatPct(session.hitPct))
  }

  function mountComposer(card, entry) {
    const row = entry.row
    const width = card.clientWidth
    const footer = card.nextElementSibling
    const shared = width >= 660 && footer?.classList.contains('@container') &&
      footer.classList.contains('text-chat-foreground-faint')
    const parent = shared ? footer : card.parentElement
    row.toggleAttribute('data-shared', !!shared)
    row.toggleAttribute('data-small', width < 360)
    row.toggleAttribute('data-tiny', width < 240)
    if (row.parentNode !== parent) parent.appendChild(row)
    paintComposer(entry, latest.sessions[entry.key])
  }

  function makeTurnRow() {
    const row = document.createElement('div')
    row.className = 'ocm-turn'
    row.setAttribute('role', 'group')
    row.innerHTML = '<span class="ocm-turn-cap">cost</span><b></b><span class="ocm-turn-dot"></span><span class="ocm-turn-meta"></span>'
    return row
  }

  function paintTurn(entry, turn) {
    const key = JSON.stringify(turn ? {
      c: turn.costCny, p: turn.priced, e: turn.estimated, t: turn.tokens,
      a: turn.at, pr: turn.provider, m: turn.model, n: Array.isArray(turn.calls) ? turn.calls.length : 0,
      u: turn.hitPct
    } : null)
    if (entry.paintKey === key) return
    entry.paintKey = key
    const row = entry.row
    if (tipTarget === row && !turn) hideTip()
    if (!turn) {
      row.style.display = 'none'
      row._ocm = null
      row.removeAttribute('title')
      return
    }
    row.style.display = ''
    row._ocm = { kind: 'turn', data: turn }
    row.removeAttribute('title')
    const cost = formatCny(turn.costCny, '—')
    const priced = turn.priced !== false
    row.toggleAttribute('data-unpriced', !priced)
    row.toggleAttribute('data-tiny', entry.anchor ? entry.anchor.clientWidth < 420 : false)
    const b = row.querySelector('b')
    b.textContent = (priced ? '≈ ' : '') + cost
    const metaParts = []
    const label = turn.model || ''
    if (label) metaParts.push(label)
    if (!priced) metaParts.push('未定价')
    row.querySelector('.ocm-turn-meta').textContent = metaParts.join(' · ')
    row.setAttribute('aria-label', 'cost ' + cost + (label ? '，' + label : ''))
  }

  function readAnchorTime(anchor) {
    const actions = anchor.querySelector(actionsSelector)
    const time = actions?.querySelector('time[datetime]') || anchor.querySelector('time[datetime]')
    const raw = time?.getAttribute('datetime')
    if (!raw) return null
    const parsed = Date.parse(raw)
    return Number.isFinite(parsed) ? parsed : null
  }

  const turnsCache = new WeakMap()
  function pickTurn(session, timestamp) {
    if (!session || !Array.isArray(session.turns) || !session.turns.length) return null
    let turns = turnsCache.get(session.turns)
    if (!turns) {
      turns = session.turns.filter(t => t && finite(t.at) !== null)
      turnsCache.set(session.turns, turns)
    }
    if (!turns.length) return null
    if (timestamp === null) return null
    // Backend groups one prompt turn into one entry whose `at` is the final
    // assistant message time. Match nearest final message timestamp first.
    let best = null
    let bestDiff = Infinity
    for (const turn of turns) {
      const diff = Math.abs(turn.at - timestamp)
      if (diff < bestDiff) {
        best = turn
        bestDiff = diff
      }
    }
    if (best && bestDiff <= 120_000) return best
    // Fallback when clocks differ: assign the newest turn not after the reply
    // timestamp (plus a small grace window for rounding).
    let candidate = null
    for (const turn of turns) {
      if (turn.at <= timestamp + 5000) candidate = turn
    }
    if (candidate) return candidate
    return best && bestDiff <= 15 * 60_000 ? best : null
  }

  function mountReply(anchor, entry) {
    const actions = anchor.querySelector(actionsSelector)
    if (!actions) return false
    const row = entry.row
    row.style.display = ''
    const time = actions.querySelector('time[datetime]')
    if (time) {
      if (time.nextElementSibling !== row) time.insertAdjacentElement('afterend', row)
    } else if (row.parentNode !== actions || row !== actions.lastElementChild) {
      actions.appendChild(row)
    }
    const session = latest.sessions[entry.key]
    const turn = pickTurn(session, entry.timestamp)
    paintTurn(entry, turn)
    return true
  }

  const sizes = new ResizeObserver(schedule)
  function reconcile() {
    frame = 0
    if (document.hidden) return
    const presentComposers = new Set()
    for (const card of document.querySelectorAll(cardSelector)) {
      if (!card.getClientRects().length || card.closest('[inert],[aria-hidden="true"]')) continue
      const key = keyForCard(card)
      if (!key) continue
      presentComposers.add(card)
      let entry = composers.get(card)
      if (!entry) {
        entry = { row: makeComposerRow() }
        composers.set(card, entry)
        sizes.observe(card)
      }
      entry.key = key
      // Keep the row mounted even while the local service is reconnecting so
      // the session cost never disappears; it shows the last known value.
      mountComposer(card, entry)
    }
    for (const [card, entry] of composers) {
      if (presentComposers.has(card)) continue
      sizes.unobserve(card)
      entry.row.remove()
      composers.delete(card)
    }

    const presentReplies = new Set()
    const rootKeys = new Map()
    for (const anchor of document.querySelectorAll(rootSelector + ' ' + agentMessageSelector)) {
      if (!anchor.getClientRects().length || anchor.closest('[inert],[aria-hidden="true"]')) continue
      if (!anchor.querySelector(actionsSelector)) continue
      const root = anchor.closest(rootSelector)
      let key = rootKeys.get(root)
      if (key === undefined) {
        key = keyForRoot(root)
        rootKeys.set(root, key)
      }
      if (!key) continue
      presentReplies.add(anchor)
      let entry = replies.get(anchor)
      if (!entry) {
        entry = { row: makeTurnRow() }
        replies.set(anchor, entry)
        sizes.observe(anchor)
      }
      entry.key = key
      entry.anchor = anchor
      entry.timestamp = readAnchorTime(anchor)
      if (mountReply(anchor, entry)) continue
      entry.row.remove()
    }
    for (const [anchor, entry] of replies) {
      if (presentReplies.has(anchor)) continue
      sizes.unobserve(anchor)
      entry.row.remove()
      replies.delete(anchor)
    }
    if (tipTarget && (!tipTarget.isConnected || tipTarget.style.display === 'none')) hideTip()
    if (!busy && signature() !== requested) poll()
  }

  function signature() {
    const keys = new Set()
    for (const entry of composers.values()) if (entry.key) keys.add(entry.key)
    for (const entry of replies.values()) if (entry.key) keys.add(entry.key)
    return JSON.stringify([...keys].slice(0, 64))
  }

  function schedule() {
    if (!frame && !document.hidden) frame = requestAnimationFrame(reconcile)
  }

  async function poll() {
    if (busy || document.hidden) return
    clearTimeout(timer)
    requested = signature()
    if (requested === '[]') {
      latest = { today: null, sessions: {} }
      schedule()
      timer = setTimeout(poll, 3000)
      return
    }
    busy = true
    let hardTimer = 0
    try {
      const keys = JSON.parse(requested)
      const task = (async () => {
        const controller = new AbortController()
        const abortTimer = setTimeout(() => controller.abort(), 4500)
        try {
          const response = await fetch(endpoint, {
            method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
            signal: controller.signal,
            headers: { 'Content-Type': 'application/json', 'X-Cost-Meter': localKey },
            body: JSON.stringify({ keys })
          })
          if (!response.ok) throw Error('http')
          return await response.json()
        } finally {
          clearTimeout(abortTimer)
        }
      })()
      // A worker restart can leave a pooled socket half-closed; race a hard
      // timeout so the poll loop never stays stuck on a dead connection.
      const timeout = new Promise((_, reject) => {
        hardTimer = setTimeout(() => reject(new Error('timeout')), 6000)
      })
      const data = await Promise.race([task, timeout])
      if (!data || typeof data !== 'object' || !data.sessions || typeof data.sessions !== 'object') throw Error('shape')
      failures = 0
      online = true
      latest = { today: data.today || null, sessions: data.sessions }
    } catch {
      failures++
      // Keep the last successful payload. Transient Orca worker recycles or
      // service restarts must not wipe the inline costs off the screen.
      if (failures >= 2) online = false
    } finally {
      clearTimeout(hardTimer)
      busy = false
      schedule()
      if (!document.hidden) timer = setTimeout(poll, failures > 1 ? 4000 : 1800)
    }
  }

  document.addEventListener('mouseover', event => {
    const target = event.target instanceof Element ? event.target.closest('.ocm-line,.ocm-turn') : null
    if (!target) {
      if (tipTarget) hideTip()
      return
    }
    if (target !== tipTarget) showTip(target)
  }, true)
  document.addEventListener('mouseout', event => {
    if (!tipTarget) return
    const next = event.relatedTarget
    if (next instanceof Node && tipTarget.contains(next)) return
    hideTip()
  }, true)
  document.addEventListener('scroll', () => { if (tipTarget) hideTip() }, true)
  document.addEventListener('mousedown', hideTip, true)
  window.addEventListener('resize', hideTip)

  const isOurs = node => node?.nodeType === 1 && (node.classList?.contains('ocm-line') || node.classList?.contains('ocm-turn') || node.classList?.contains('ocm-tip'))
  const watch = '[' + scopeAttr + '],.native-chat-composer-card,[data-composer-field],' + rootSelector + ' ' + agentMessageSelector + ',' + actionsSelector
  new MutationObserver(changes => {
    if (frame || document.hidden) return
    for (const change of changes) {
      if (change.target?.closest?.('.ocm-line,.ocm-turn')) continue
      if (change.type === 'attributes') return schedule()
      if (change.type === 'characterData') continue
      for (const node of [...change.addedNodes, ...change.removedNodes]) {
        if (node.nodeType !== 1 || isOurs(node)) continue
        if (node.matches?.(watch) || node.querySelector?.(watch) || change.target?.matches?.('[data-composer-field]')) return schedule()
      }
    }
  }).observe(document.body, {
    subtree: true, childList: true, characterData: false,
    attributes: true, attributeFilter: [scopeAttr, 'inert', 'aria-hidden']
  })
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) hideTip()
    clearTimeout(timer)
    if (!document.hidden) { requested = ''; schedule() }
  })
  // Covers tab switches where React keeps the DOM nodes and only changes CSS.
  setInterval(schedule, 2200)
  schedule()
})()
