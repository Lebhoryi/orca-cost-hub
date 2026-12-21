/* Orca cost HUD - injected by host-patch/apply.sh.
 * Plain IIFE, no imports. Two jobs, isolated per chat pane ([data-native-chat-root]):
 *   1. one small per-turn footer (`cost ¥0.004`) at the end of every agent reply;
 *   2. a live `NNN tok/s · cache NN% · cost ¥x.xx` readout below the input card
 *      (bottom-right of the host/path meta row) showing THAT window/pane's total cost.
 * Both read `http://127.0.0.1:47823/cost?session=<uuid>`, served by the plugin worker.
 *
 * Server contract:
 *   GET  /cost?session=<uuid> -> {text, tooltip, session, today, ts, sessionTotal, messages:[{id,ts,endTs,snippet,text,tooltip}]}
 *   POST /diag                <- what this script can/cannot find in the DOM (diagnostics)
 *
 * Everything is defensive: this file must never break the host app.
 */
(function () {
  'use strict';

  var GLOBAL = '__ORCA_COST_HUD__';
  if (window[GLOBAL]) return;
  var state = (window[GLOBAL] = {
    version: '3.5.1',
    observer: null,
    timer: null,
  });
  var panes = new Set();
  var paneByRoot = new WeakMap();
  var hudByCard = new WeakMap();

  var HUD_ID = 'orca-cost-hud';
  var HUD_ATTR = 'data-orca-cost-hud';
  var API = 'http://127.0.0.1:47823';
  var POLL_MS = 1000;
  var DEBOUNCE_MS = 200;
  var DIAG_MS = 15000;

  /** Per-reply footer: matches Orca's native `<time>` (`text-xs text-chat-foreground-faint tabular-nums`). */
  var MSG_SEL = '[data-native-chat-message-author]';
  var MSG_ID_ATTR = 'data-native-chat-message-id';
  var MSG_MARK = 'data-orca-cost-msg';
  var MSG_STYLE = [
    'font-family:var(--font-sans, inherit)',
    'font-size:var(--text-xs, 12px)',
    'font-weight:inherit',
    'letter-spacing:inherit',
    'opacity:0',
    'transition:opacity 120ms ease',
    'color:var(--chat-foreground-faint, inherit)',
    'font-variant-numeric:tabular-nums',
    'white-space:nowrap',
    'user-select:none',
    'line-height:var(--text-xs--line-height, 1.3333)',
    'margin-top:6px',
    'align-self:flex-start',
    'max-width:100%',
    'overflow:hidden',
    'text-overflow:ellipsis',
    'pointer-events:auto',
  ].join(';');

  var SEL = {
    editors:
      '[data-native-chat-prompt-editor="true"],' +
      '[data-placeholder-text*=""] [contenteditable="true"],' +
      '[data-native-chat-composer-scope] [contenteditable="true"],' +
      '[data-composer-field] [contenteditable="true"],' +
      'textarea[placeholder]',
    card: '.native-chat-composer-card',
    scope: '[data-native-chat-composer-scope]',
    toolbar: '[class*="group/toolbar"]',
    rowClass: '[class*="text-2xs"]',
  };

  /** Composer readout: inherits exact font, size, weight and color from Orca's meta row (`text-2xs text-chat-foreground-faint`). */
  var HUD_STYLE = [
    'font-family:inherit',
    'font-size:inherit',
    'font-weight:inherit',
    'letter-spacing:inherit',
    'opacity:1',
    'color:inherit',
    'white-space:nowrap',
    'font-variant-numeric:tabular-nums',
    'pointer-events:auto',
    'user-select:none',
    'line-height:inherit',
    'flex:0 0 auto',
    'margin-left:auto',
    'margin-right:6px',
    'min-width:15ch',
    'text-align:right',
    'padding-left:8px',
    'overflow:hidden',
    'text-overflow:ellipsis',
  ].join(';');

  function safe(fn) {
    try {
      return fn();
    } catch (_) {
      return undefined;
    }
  }

  function textOf(el) {
    return String((el && el.textContent) || '').replace(/\s+/g, ' ').trim();
  }

  function rectOf(el) {
    return (
      safe(function () {
        return el.getBoundingClientRect();
      }) || { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 }
    );
  }

  function clsOf(el) {
    return safe(function () {
      return String(el.className || '').slice(0, 160);
    }) || '';
  }

  function makeHud() {
    var el = document.createElement('div');
    el.id = HUD_ID;
    el.className = 'orca-cost-hud';
    el.setAttribute('data-orca-cost-hud', '1');
    el.setAttribute('role', 'status');
    el.style.cssText = HUD_STYLE;
    el.textContent = '';
    el.title = '';
    return el;
  }

  function makeMsgFooter() {
    var el = document.createElement('div');
    el.className = 'orca-cost-msg';
    el.setAttribute(MSG_MARK, '1');
    el.style.cssText = MSG_STYLE;
    el.textContent = '';
    el.title = '';
    return el;
  }

  /* ---------------------------------------------------------------- messages */

  function isAgentRow(row) {
    var author = row.getAttribute && row.getAttribute('data-native-chat-message-author');
    if (author === 'agent' || author === 'assistant') return true;
    // Some builds reuse the row for notices with author `system`.
    return false;
  }

  /**
   * Orca's own row ids look like
   *   legacy:pi:<session>:item:p:<session>:message%3Ats%3A1797679734750%3A0%3Aassistant
   * and do not carry the pi transcript entry id, so the message timestamp (ms) inside
   * the id is the bridge to the server's per-message costs.
   */
  function tsOfRowId(id) {
    if (!id) return null;
    var decoded = id;
    try {
      decoded = decodeURIComponent(decodeURIComponent(id));
    } catch (_) {
      /* keep the raw id */
    }
    var m = /ts:(\d{10,16})/.exec(decoded) || /ts%3A(\d{10,16})/.exec(id);
    return m ? m[1] : null;
  }

  /** Antigravity rows embed `["step-N","assistant"]` (double-URL-encoded). */
  function stepOfRowId(id) {
    if (!id) return null;
    var decoded = id;
    try {
      decoded = decodeURIComponent(decodeURIComponent(id));
    } catch (_) {
      /* keep the raw id */
    }
    var m = /\["(step-\d+)"/.exec(decoded) || /(step-\d+)/.exec(decoded);
    return m ? m[1] : null;
  }

  /**
   * Paint `消费 ¥0.004` under every agent reply the server knows the cost of.
   * Rows match on the transcript entry id when the build exposes it, otherwise on
   * the message timestamp embedded in the row id.
   */
  function normalizeText(value) {
    return String(value || '')
      .replace(/[`*_#>|~[\]()]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
  }

  /** Row text without our own footer, so the comparison stays stable. */
  function rowText(row, own) {
    var text = String(row.textContent || '');
    if (own && own.textContent) {
      var cut = text.lastIndexOf(own.textContent);
      if (cut >= 0) text = text.slice(0, cut) + text.slice(cut + own.textContent.length);
    }
    return normalizeText(text);
  }

  /**
   * Streaming / tool-run activity rows (e.g. `正在运行 2 条命令 …`, `处理中…`, `已运行 10 条命令`)
   * are progress lines, not replies: they carry no per-turn cost and must never show one.
   * A real reply may START with the same meta token (`已工作 1m 55s` header above its prose),
   * so a row that owns a timestamp/action line is always treated as a reply.
   */
  var ACTIVITY_PATTERNS = [
    /^(?:正在运行|已运行|正在执行|已执行|正在调用|已调用)/,
    /^(?:处理中|思考中|生成中|等待中|准备中|运行中)/,
    /^(?:已?工作(?:了)?|Worked for|Working for)\b/i,
    /^(?:Run|Ran)\s+\d+\s+command/i,
  ];
  function rowHasTime(row) {
    var el = safe(function () {
      return row.querySelector('[data-native-chat-reply-actions] time, time');
    });
    return !!el;
  }
  function isActivityRow(row, own) {
    var text = rowText(row, own);
    if (!text) return false;
    var head = text.slice(0, 48);
    var matches = false;
    for (var i = 0; i < ACTIVITY_PATTERNS.length; i += 1) {
      if (ACTIVITY_PATTERNS[i].test(head)) {
        matches = true;
        break;
      }
    }
    if (!matches) return false;
    // `已工作 1m 55s` + prose + `<time>` = a finished reply, not a progress line.
    return !rowHasTime(row);
  }

  /** Leading per-turn meta (`已工作 1m 55s ›`) that Orca renders above the reply prose. */
  var META_PREFIX_RE = /^(?:(?:已|共)?工作(?:了)?|Worked for|Working for)\s*[\d.,]+\s*(?:ms|s|m|h|分钟|分|秒|小时)\s*[\u203a>»]?\s*/i;
  function stripMeta(text) {
    return String(text || '').replace(META_PREFIX_RE, '').trim();
  }

  /** `data-orca-cost-always="1"` = newest reply in the session: never hidden. */
  var ALWAYS_ATTR = 'data-orca-cost-always';

  /** Footer is hidden until the reply row itself is hovered/focused. */
  var HOVER_CSS_ID = 'orca-cost-hud-hover-style';
  var HOVER_CSS =
    '[data-native-chat-message-author]:hover [data-orca-cost-msg],' +
    '[data-native-chat-message-author]:focus-within [data-orca-cost-msg]{opacity:1 !important}';
  function ensureHoverCss() {
    var existing = safe(function () {
      return document.getElementById(HOVER_CSS_ID);
    });
    if (existing) return existing;
    var style = safe(function () {
      var node = document.createElement('style');
      node.id = HOVER_CSS_ID;
      node.textContent = HOVER_CSS;
      (document.head || document.documentElement).appendChild(node);
      return node;
    });
    return style;
  }

  /**
   * Inline-style fallback for the hover rule: some builds' CSP drops injected <style>.
   * `mouseenter`/`mouseleave` on the row itself, so child hovering does not flicker.
   */
  function bindRowHover(row) {
    if (!row || row.__orcaCostHoverBound) return;
    row.__orcaCostHoverBound = true;
    var setOpacity = function (value) {
      var nodes = safe(function () {
        return row.querySelectorAll('[' + MSG_MARK + ']');
      });
      if (!nodes) return;
      for (var i = 0; i < nodes.length; i += 1) {
        if (nodes[i].getAttribute && nodes[i].getAttribute(ALWAYS_ATTR) === '1') continue;
        nodes[i].style.opacity = value;
      }
    };
    safe(function () {
      row.addEventListener('mouseenter', function () {
        setOpacity('1');
      });
      row.addEventListener('mouseleave', function () {
        setOpacity('0');
      });
    });
  }

  /**
   * The row of small buttons under a reply (copy · rewind · branch · time). Putting the cost
   * there keeps the chat compact: same line as the timestamp, right end.
   */
  function actionRowOf(row, own) {
    // Orca 1.4.314+ marks the reply action row with `data-native-chat-reply-actions`
    // and `data-native-chat-find-skip`. It is the line the timestamp lives on.
    var marked = safe(function () {
      return row.querySelector('[data-native-chat-reply-actions], [data-native-chat-find-skip]');
    });
    if (marked && marked !== own && marked !== row) return marked;
    var nodes = safe(function () {
      return row.querySelectorAll('div');
    });
    var list = nodes ? Array.prototype.slice.call(nodes) : [];
    var best = null;
    var bestTop = -Infinity;
    for (var i = 0; i < list.length; i += 1) {
      var el = list[i];
      if (el === row || el === own) continue;
      if (
        safe(function () {
          return el.querySelector('[data-orca-cost-msg]');
        })
      ) {
        continue;
      }
      var text = textOf(el);
      if (!text || text.length > 40) continue;
      if (text.indexOf(':') < 0) continue;
      if (
        !safe(function () {
          return el.querySelector('button, [role="button"], [data-native-chat-message-action]');
        })
      ) {
        continue;
      }
      var r = rectOf(el);
      if (!r.width || r.height > 48) continue;
      if (r.top > bestTop) {
        best = el;
        bestTop = r.top;
      }
    }
    return best;
  }

  /**
   * Park the readout right after the timestamp (`<time>`) on the action line, while keeping
   * it a child of `row` (outside the hover-only action container) so it stays always visible.
   */
  function timeAnchorOf(actionRow) {
    if (!actionRow) return null;
    var timeEl = safe(function () {
      return actionRow.querySelector('time');
    });
    if (timeEl && rectOf(timeEl).width > 0) return timeEl;
    var kids = actionRow.children;
    if (kids && kids.length) {
      for (var i = kids.length - 1; i >= 0; i -= 1) {
        var child = kids[i];
        if (!child || (child.getAttribute && child.getAttribute(MSG_MARK))) continue;
        if (rectOf(child).width > 0) return child;
      }
    }
    return actionRow;
  }

  /** Copy computed typography & color from Orca's native sibling element (e.g. `<time>`). */
  function matchNativeStyle(node, refEl) {
    if (!node || !refEl || typeof window.getComputedStyle !== 'function') return;
    var cs = safe(function () {
      return window.getComputedStyle(refEl);
    });
    if (!cs) return;
    if (cs.fontFamily) node.style.fontFamily = cs.fontFamily;
    if (cs.fontSize) node.style.fontSize = cs.fontSize;
    if (cs.fontWeight) node.style.fontWeight = cs.fontWeight;
    if (cs.letterSpacing) node.style.letterSpacing = cs.letterSpacing;
    if (cs.color) node.style.color = cs.color;
    node.style.opacity = '1';
  }

  function placeOnActionLine(node, row, actionRow) {
    var rowRect = rectOf(row);
    var aRect = actionRow ? rectOf(actionRow) : rowRect;
    var anchor = timeAnchorOf(actionRow);
    var anchorRect = anchor ? rectOf(anchor) : aRect;
    var rowPos = safe(function () {
      return window.getComputedStyle(row).position;
    });
    if (!rowPos || rowPos === 'static') row.style.position = 'relative';
    node.style.position = 'absolute';
    node.style.marginLeft = '';
    node.style.marginTop = '';
    node.style.alignSelf = '';
    node.style.pointerEvents = 'auto';
    if (anchor) matchNativeStyle(node, anchor);
    // Hidden by default; the pane-level hover rule in HOVER_CSS reveals it.
    node.style.opacity = '0';
    if (actionRow && anchorRect.right > 0) {
      var left = Math.max(0, Math.round(anchorRect.right - rowRect.left + 8));
      node.style.left = left + 'px';
      node.style.right = '';
      node.style.justifyContent = 'flex-start';
    } else {
      node.style.left = '';
      node.style.right = '0';
      node.style.justifyContent = 'flex-end';
    }
    if (actionRow && rowRect.height && aRect.height) {
      var top = aRect.top - rowRect.top;
      node.style.top = Math.max(0, Math.round(top)) + 'px';
      node.style.height = Math.round(aRect.height) + 'px';
      node.style.display = 'flex';
      node.style.alignItems = 'center';
    }
  }

  /** `¥0.42`, or `¥0.003` under a cent. */
  function moneyOf(value) {
    if (!(value > 0)) return '¥0';
    return value < 0.01 ? '¥' + value.toFixed(3) : '¥' + value.toFixed(2);
  }

  function paintRow(row, own, info, isNewest) {
    var node = own;
    var drop = function () {
      if (node && node.parentNode && node.parentNode.removeChild) node.parentNode.removeChild(node);
    };
    if (!info) {
      drop();
      return;
    }
    var actionRow = actionRowOf(row, node);
    var timeEl = safe(function () {
      return (actionRow || row).querySelector('time');
    });
    // A reply that is still streaming has no finished `<time>` line yet: never paint there.
    if (!timeEl || !rectOf(timeEl).width) {
      drop();
      return;
    }
    if (!actionRow) actionRow = safe(function () {
      return timeEl.parentElement;
    });
    if (!node) {
      node = makeMsgFooter();
      row.appendChild(node);
    } else if (node.parentNode !== row) {
      row.appendChild(node);
    }
    bindRowHover(row);
    if (actionRow) {
      placeOnActionLine(node, row, actionRow);
    } else {
      node.style.position = '';
      node.style.left = '';
      node.style.right = '';
      node.style.top = '';
      node.style.height = '';
      node.style.display = '';
      node.style.marginTop = '6px';
      node.style.alignSelf = 'flex-start';
    }
    if (node.textContent !== info.text) node.textContent = info.text;
    var tip = info.tooltip || '';
    if (node.title !== tip) node.title = tip;
    // Newest reply: always visible. Older replies: only while the row is hovered.
    node.setAttribute(ALWAYS_ATTR, isNewest ? '1' : '0');
    var hovered = safe(function () {
      return row.matches && row.matches(':hover');
    });
    node.style.opacity = isNewest || hovered ? '1' : '0';
  }

  /** Diagnostics: why a row did or did not land on the timestamp line. */
  function rowMeta(row, info) {
    var actions = safe(function () {
      return row.querySelector('[data-native-chat-reply-actions]');
    });
    var timeEl = safe(function () {
      return row.querySelector('time');
    });
    var footer = safe(function () {
      return row.querySelector('[' + MSG_MARK + ']');
    });
    return {
      matched: info ? 1 : 0,
      a: actions ? 1 : 0,
      t: timeEl ? 1 : 0,
      tw: timeEl ? Math.round(rectOf(timeEl).width) : 0,
      pos: footer ? String(footer.style.position || 'static') : '',
      top: footer ? String(footer.style.top || '') : '',
      left: footer ? String(footer.style.left || '') : '',
      tail: String((row.getAttribute && row.getAttribute(MSG_ID_ATTR)) || '').slice(-16),
    };
  }

  /**
   * Paint `cost ¥0.004` at the end of every agent reply inside ONE chat pane.
   * Matches directly on entry id or embedded `message:ts:<ms>` timestamp first (1:1 with
   * pi's `message.timestamp`), then falls back to positional tail alignment for any build
   * that omits timestamps. Stale footers on unmatched rows are always cleared.
   */
  function applyMessagesForPane(pane) {
    if (!pane || !pane.root) return;
    var rows = safe(function () {
      return pane.root.querySelectorAll(MSG_SEL);
    });
    if (!rows || !rows.length) return;
    var list = pane.list || [];
    var map = pane.messages || {};
    var byTs = pane.messagesByTs || {};
    var candidates = [];
    var activity = [];
    for (var i = 0; i < rows.length; i += 1) {
      var row = rows[i];
      if (!row || row.nodeType !== 1) continue;
      if (!isAgentRow(row)) continue;
      if (
        safe(function () {
          return row.closest('[data-native-chat-subagent-view]');
        })
      ) {
        continue;
      }
      var rowOwn = safe(function () {
        return row.querySelector('[' + MSG_MARK + ']');
      });
      if (isActivityRow(row, rowOwn)) {
        activity.push(row);
        continue;
      }
      candidates.push(row);
    }
    // Tool-run / streaming lines never carry a cost: drop any stale footer they still hold.
    for (var a = 0; a < activity.length; a += 1) {
      var stale = safe(function () {
        return activity[a].querySelector('[' + MSG_MARK + ']');
      });
      if (stale && stale.parentNode && stale.parentNode.removeChild) stale.parentNode.removeChild(stale);
    }
    if (!candidates.length) return;

    pane.align = { rows: candidates.length, listed: list.length, painted: 0, skipped: 0, activity: activity.length, lastHead: '', lastRow: '', rowInfo: [] };
    var matched = new Array(candidates.length);
    var matchedIndex = new Array(candidates.length);
    var usedList = {};

    // Pass 1: exact match by entry id, embedded `step-N` (Antigravity), or message timestamp (pi).
    for (var d = 0; d < candidates.length; d += 1) {
      var cand = candidates[d];
      var id = cand.getAttribute ? cand.getAttribute(MSG_ID_ATTR) : null;
      var ts = tsOfRowId(id);
      var stepId = stepOfRowId(id);
      var hit = (id && map[id]) || (stepId && map[stepId]) || (ts && byTs[ts]) || null;
      if (hit) {
        matched[d] = hit.entry;
        if (typeof hit.index === 'number') {
          matchedIndex[d] = hit.index;
          usedList[hit.index] = true;
        }
      }
    }

    // Pass 2: positional tail fallback for rows without a direct id/ts hit.
    var pointer = list.length - 1;
    for (var r = candidates.length - 1; r >= 0; r -= 1) {
      if (matched[r]) continue;
      while (pointer >= 0 && usedList[pointer]) pointer -= 1;
      if (pointer < 0) break;
      var candidate = candidates[r];
      var own = safe(function () {
        return candidate.querySelector('[' + MSG_MARK + ']');
      });
      var entry = list[pointer];
      var head = stripMeta(normalizeText(entry && entry.snippet)).slice(0, 32);
      var text = stripMeta(rowText(candidate, own));
      var ok = !head || head.length < 6 || text.indexOf(head) >= 0;
      if (ok) {
        matched[r] = entry;
        matchedIndex[r] = pointer;
        usedList[pointer] = true;
        pointer -= 1;
      } else {
        pane.align.skipped += 1;
        pane.align.lastHead = head;
        pane.align.lastRow = text.slice(0, 40);
        // Leave `pointer` in place so an unmatched streaming/newcomer row does not shift earlier replies.
        continue;
      }
    }

    // Paint every row (clearing stale footers wherever matched[k] is empty).
    for (var k = 0; k < candidates.length; k += 1) {
      var rowEl = candidates[k];
      var existing = safe(function () {
        return rowEl.querySelector('[' + MSG_MARK + ']');
      });
      var info = matched[k] || null;
      // Newest reply of the session stays visible; older ones only on hover.
      var isNewest = Boolean(info) && matchedIndex[k] === list.length - 1;
      paintRow(rowEl, existing, info, isNewest);
      if (info) pane.align.painted += 1;
      if (pane.align.rowInfo.length < 6) {
        var meta = safe(function () {
          return rowMeta(rowEl, info);
        });
        if (meta) pane.align.rowInfo.push(meta);
      }
    }
  }

  function applyAllMessages() {
    panes.forEach(function (pane) {
      applyMessagesForPane(pane);
    });
  }

  /* ---------------------------------------------------------------- composer */

  var UUID_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

  /**
   * Extract the Orca session id belonging strictly to THIS chat pane.
   * Supports all harness prefixes (`legacy:pi:<uuid>`, `legacy:dsh:<uuid>`,
   * `legacy:antigravity:<uuid>`, etc.) as well as `structured-agent-session-<uuid>`
   * on the composer scope / pane wrapper. Never reads rows outside `pane.root`.
   */
  function sessionIdOfPane(pane) {
    if (!pane || !pane.root) return '';
    var rows = safe(function () {
      return pane.root.querySelectorAll('[data-native-chat-message-id]');
    });
    if (rows && rows.length) {
      var counts = {};
      var best = '';
      var bestCount = 0;
      for (var i = rows.length - 1; i >= 0 && i > rows.length - 60; i -= 1) {
        if (
          safe(function () {
            return rows[i].closest('[data-native-chat-subagent-view]');
          })
        ) {
          continue;
        }
        var id = rows[i].getAttribute && rows[i].getAttribute('data-native-chat-message-id');
        var match =
          id &&
          (/(?:legacy:[a-z0-9_-]+|codex):([0-9a-f-]{32,36})/i.exec(id));
        if (!match) continue;
        var key = match[1].toLowerCase();
        counts[key] = (counts[key] || 0) + 1;
        if (counts[key] > bestCount) {
          best = key;
          bestCount = counts[key];
        }
      }
      if (best) return best;
    }
    // Fallback: composer scope / pane key (e.g. `structured-agent-session-<uuid>`).
    var scope = pane.card ? scopeOf(pane.card) : null;
    var candidates = [
      scope && scope.getAttribute && scope.getAttribute('data-native-chat-composer-scope'),
      pane.root.getAttribute && pane.root.getAttribute('data-pane-key'),
      safe(function () {
        var p = pane.root.closest('[data-pane-key], [data-tab-id]');
        return p ? p.getAttribute('data-pane-key') || p.getAttribute('data-tab-id') : '';
      }),
    ];
    for (var c = 0; c < candidates.length; c += 1) {
      var raw = candidates[c];
      if (!raw) continue;
      var sm = /structured-agent-session-([0-9a-f-]{32,36})/i.exec(raw) || UUID_RE.exec(raw);
      if (sm) return sm[1].toLowerCase();
    }
    return '';
  }

  function isPaneVisible(pane) {
    if (!pane || !pane.card) return false;
    if (!pane.card.isConnected && !document.contains(pane.card)) return false;
    if (rectOf(pane.card).width > 0) return true;
    if (pane.root && rectOf(pane.root).width > 0) return true;
    return false;
  }

  function activePanes() {
    var connected = [];
    var visible = [];
    panes.forEach(function (pane) {
      if (!pane.card || (!pane.card.isConnected && !document.contains(pane.card))) return;
      connected.push(pane);
      if (isPaneVisible(pane)) visible.push(pane);
    });
    return visible.length ? visible : connected;
  }

  function cardsOf(editor) {
    var card = safe(function () {
      return editor.closest(SEL.card);
    });
    if (card) return card;
    var node = editor.parentElement;
    for (var i = 0; node && i < 12; i += 1) {
      var cls = clsOf(node);
      if (/\brounded(-[a-z0-9]+)?\b/.test(cls) && /\bborder\b/.test(cls)) return node;
      if (node.hasAttribute && node.hasAttribute('data-native-chat-composer-scope')) return node;
      node = node.parentElement;
    }
    return null;
  }

  function scopeOf(card) {
    return (
      safe(function () {
        return card.closest(SEL.scope);
      }) ||
      card.parentElement ||
      card
    );
  }

  /** The bottom control row of the composer card (attach · model · mic · send). */
  function toolbarOf(card) {
    var direct = safe(function () {
      return card.querySelector(SEL.toolbar);
    });
    if (direct && !toolbarHasOurHud(direct)) return direct;
    var rows = safe(function () {
      return card.querySelectorAll('div');
    });
    var list = rows ? Array.prototype.slice.call(rows) : [];
    var editor = safe(function () {
      return card.querySelector(SEL.editors);
    });
    var editorBottom = editor ? rectOf(editor).bottom : 0;
    var best = null;
    var bestTop = -Infinity;
    for (var i = 0; i < list.length; i += 1) {
      var el = list[i];
      if (el.querySelector('[' + HUD_ATTR + ']')) continue;
      var hasSend = safe(function () {
        return el.querySelector('[data-native-chat-critical-action], [aria-label*="Send"], [aria-label*="Stop"]');
      });
      var hasControls = safe(function () {
        return el.querySelector('[data-composer-control]');
      });
      if (!hasSend && !hasControls) continue;
      var r = rectOf(el);
      if (!r.width || r.height < 16 || r.height > 80) continue;
      if (editorBottom && r.top < editorBottom - 4) continue;
      if (r.top > bestTop) {
        best = el;
        bestTop = r.top;
      }
    }
    return best;
  }

  function toolbarHasOurHud(el) {
    return Boolean(
      safe(function () {
        return el.querySelector('[' + HUD_ATTR + ']');
      })
    );
  }

  /** The `🖥 host 📁 path` line right under the card (fallback placement). */
  function metaRowOf(card) {
    var scope = scopeOf(card);
    var rows = safe(function () {
      return scope.querySelectorAll(SEL.rowClass);
    });
    var list = rows ? Array.prototype.slice.call(rows) : [];
    var cardRect = rectOf(card);
    var best = null;
    var bestTop = Infinity;
    for (var i = 0; i < list.length; i += 1) {
      var el = list[i];
      if (el === card || card.contains(el)) continue;
      if (!el.querySelector('svg')) continue;
      var text = textOf(el);
      if (!text || text.length > 240) continue;
      var r = rectOf(el);
      if (!r.height || r.height < 12 || r.height > 40) continue;
      if (cardRect.bottom && r.top < cardRect.bottom - 8) continue;
      if (r.top < bestTop) {
        best = el;
        bestTop = r.top;
      }
    }
    return best;
  }

  function applyLast(node, last) {
    if (!node || !last) return;
    if (node.textContent !== last.text) node.textContent = last.text;
    var tip = last.tooltip || '';
    if (node.title !== tip) node.title = tip;
  }

  function placeInToolbar(node, toolbar, last) {
    var right = toolbar.lastElementChild;
    if (right && right !== node) {
      if (node.parentNode !== toolbar || node.nextElementSibling !== right) {
        toolbar.insertBefore(node, right);
      }
    } else if (node.parentNode !== toolbar) {
      toolbar.appendChild(node);
    }
    node.style.position = '';
    node.style.right = '';
    node.style.bottom = '';
    node.style.fontFamily = 'var(--font-sans, inherit)';
    node.style.fontSize = 'var(--text-2xs, 11px)';
    node.style.color = 'var(--chat-foreground-faint, inherit)';
    node.style.opacity = '1';
    node.style.marginLeft = 'auto';
    node.style.marginRight = '6px';
    applyLast(node, last);
  }

  function placeInRow(node, row, last) {
    if (node.parentNode === row && row.lastElementChild === node) {
      applyLast(node, last);
      return;
    }
    if (node.parentNode !== row) row.appendChild(node);
    node.style.position = '';
    node.style.right = '';
    node.style.bottom = '';
    node.style.fontFamily = 'inherit';
    node.style.fontSize = 'inherit';
    node.style.fontWeight = 'inherit';
    node.style.letterSpacing = 'inherit';
    node.style.lineHeight = 'inherit';
    node.style.color = 'inherit';
    node.style.opacity = '1';
    node.style.marginLeft = 'auto';
    node.style.marginRight = '';
    applyLast(node, last);
  }

  function placeAtCardCorner(node, card, last) {
    if (node.parentNode === card && card.lastElementChild === node) {
      applyLast(node, last);
      return;
    }
    if (node.parentNode !== card) card.appendChild(node);
    var pos = safe(function () {
      return window.getComputedStyle(card).position;
    });
    if (!pos || pos === 'static') card.style.position = 'relative';
    node.style.position = 'absolute';
    node.style.right = '56px';
    node.style.bottom = '12px';
    node.style.fontFamily = 'var(--font-sans, inherit)';
    node.style.fontSize = 'var(--text-2xs, 11px)';
    node.style.color = 'var(--chat-foreground-faint, inherit)';
    node.style.opacity = '1';
    node.style.marginLeft = '';
    node.style.marginRight = '';
    applyLast(node, last);
  }

  function resetPaneData(pane) {
    pane.sessionPath = '';
    pane.last = { text: '', tooltip: '' };
    pane.messages = {};
    pane.messagesByTs = {};
    pane.list = [];
    pane.sessionTotal = null;
    pane.align = null;
    applyLast(pane.hud, pane.last);
    safe(function () {
      applyMessagesForPane(pane);
    });
  }

  function attach() {
    var editors = safe(function () {
      return document.querySelectorAll(SEL.editors);
    });
    if (!editors || !editors.length) return;
    for (var i = 0; i < editors.length; i += 1) {
      var editor = editors[i];
      if (editor.getAttribute && editor.getAttribute('data-native-chat-prompt-editor') !== 'true') {
        // Fallback matches are fine, but an off-screen duplicate is not.
        var dup = safe(function () {
          return editor.closest('[data-native-chat-composer-scope]');
        });
        if (dup && rectOf(dup).width === 0) continue;
      }
      var card = cardsOf(editor);
      if (!card) continue;
      var chatRoot = safe(function () {
        return editor.closest('[data-native-chat-root]');
      });
      var root = chatRoot || document.body || document.documentElement;
      if (!root) continue;

      var pane = paneByRoot.get(root);
      var node = hudByCard.get(card);
      if (!node) {
        node = makeHud();
        hudByCard.set(card, node);
      }
      if (!pane) {
        pane = {
          root: root,
          hasChatRoot: Boolean(chatRoot),
          card: card,
          hud: node,
          sessionId: '',
          sessionPath: '',
          last: null,
          messages: {},
          messagesByTs: {},
          list: [],
          sessionTotal: null,
          align: null,
        };
        paneByRoot.set(root, pane);
        panes.add(pane);
      } else {
        pane.card = card;
        pane.hud = node;
      }

      var sessionId = safe(function () {
        return sessionIdOfPane(pane);
      }) || '';
      if (sessionId !== pane.sessionId) {
        pane.sessionId = sessionId;
        resetPaneData(pane);
      }

      var row = safe(function () {
        return metaRowOf(card);
      });
      if (row) {
        placeInRow(node, row, pane.last);
        continue;
      }
      var toolbar = safe(function () {
        return toolbarOf(card);
      });
      if (toolbar) {
        placeInToolbar(node, toolbar, pane.last);
        continue;
      }
      placeAtCardCorner(node, card, pane.last);
    }
    panes.forEach(function (pane) {
      if (!pane.card || (!pane.card.isConnected && !document.contains(pane.card))) {
        panes.delete(pane);
      }
    });
  }

  function scheduleAttach() {
    if (state.timer) return;
    state.timer = window.setTimeout(function () {
      state.timer = null;
      muted(function () {
        safe(attach);
        safe(applyAllMessages);
      });
    }, DEBOUNCE_MS);
  }

  /** Run our own DOM edits without waking the MutationObserver (that feedback loop flickered). */
  function muted(fn) {
    var observer = state.observer;
    if (observer) safe(function () {
      observer.disconnect();
    });
    try {
      return fn();
    } finally {
      if (observer) {
        safe(function () {
          observer.observe(document.documentElement, { childList: true, subtree: true });
        });
      }
    }
  }

  /** A mutation inside our own nodes is our own doing: ignore it. */
  function fromUs(mutations) {
    for (var i = 0; i < mutations.length; i += 1) {
      var target = mutations[i] && mutations[i].target;
      if (!target || target.nodeType !== 1) continue;
      if (
        !safe(function () {
          return target.closest('[data-orca-cost-hud],[data-orca-cost-msg]');
        })
      ) {
        return false;
      }
    }
    return mutations.length > 0;
  }

  /* ------------------------------------------------------------------ diag */

  var lastDiag = '';

  /** What the renderer can see; the worker appends it to a log file. */
  function diagReport() {
    var editors = safe(function () {
      return document.querySelectorAll(SEL.editors);
    });
    var editorList = editors ? Array.prototype.slice.call(editors) : [];
    var cardsFound = safe(function () {
      return document.querySelectorAll(SEL.card);
    });
    var rows = safe(function () {
      return document.querySelectorAll(MSG_SEL);
    });
    var rowList = rows ? Array.prototype.slice.call(rows) : [];
    var hudNodes = safe(function () {
      return document.querySelectorAll('div[' + HUD_ATTR + ']');
    });
    var footers = safe(function () {
      return document.querySelectorAll('[' + MSG_MARK + ']');
    });
    var sample = '';
    for (var i = 0; i < rowList.length && i < 8; i += 1) {
      var r = rowList[i];
      sample +=
        '[' +
        (r.getAttribute(MSG_ID_ATTR) || '?') +
        '/' +
        (r.getAttribute('data-native-chat-message-author') || '?') +
        '] ';
    }
    var editor = editorList[0];
    var card = editor ? safe(function () {
      return cardsOf(editor);
    }) : null;
    return {
      href: String((typeof location !== 'undefined' && location.href) || '').slice(0, 120),
      ver: state.version,
      editors: editorList.length,
      editorAttrs: editor
        ? {
            tag: editor.tagName,
            prompt: editor.getAttribute('data-native-chat-prompt-editor'),
            placeholder: String(editor.getAttribute('data-placeholder-text') || '').slice(0, 40),
          }
        : null,
      cards: cardsFound ? cardsFound.length : 0,
      cardFound: Boolean(card),
      cardClass: card ? clsOf(card) : '',
      toolbarFound: card
        ? Boolean(
            safe(function () {
              return toolbarOf(card);
            })
          )
        : false,
      toolbarClass: card
        ? (function () {
            var t = safe(function () {
              return toolbarOf(card);
            });
            return t ? clsOf(t) : '';
          })()
        : '',
      metaRowFound: card
        ? Boolean(
            safe(function () {
              return metaRowOf(card);
            })
          )
        : false,
      hudNodes: hudNodes ? hudNodes.length : 0,
      hudParent: (function () {
        if (!hudNodes || !hudNodes.length) return '';
        var p = hudNodes[0].parentElement;
        return p ? p.tagName + '.' + clsOf(p).slice(0, 80) : '';
      })(),
      msgRows: rowList.length,
      footers: footers ? footers.length : 0,
      hoverCss: Boolean(
        safe(function () {
          return document.getElementById(HOVER_CSS_ID);
        })
      ),
      footerOpacity:
        footers && footers.length ? String(footers[0].style.opacity || '(none)') : '',
      sidebar: safe(sidebarDiag) || null,
      panes: (function () {
        var out = [];
        panes.forEach(function (p) {
          out.push({
            visible: isPaneVisible(p),
            hasChatRoot: p.hasChatRoot,
            sessionId: p.sessionId || '',
            sessionTotal: p.sessionTotal,
            text: p.last ? p.last.text : '',
            listed: p.list ? p.list.length : 0,
            align: p.align || null,
          });
        });
        return out;
      })(),
      rowSample: sample,
    };
  }

  function sendDiag() {
    var report = safe(diagReport);
    if (!report) return;
    var body = '';
    try {
      body = JSON.stringify(report);
    } catch (_) {
      return;
    }
    if (body === lastDiag) return;
    lastDiag = body;
    try {
      var posted = window.fetch(API + '/diag', {
        method: 'POST',
        // text/plain keeps this a "simple" request: no CORS preflight.
        headers: { 'content-type': 'text/plain;charset=UTF-8' },
        body: body,
        keepalive: true,
      });
      if (posted && typeof posted.catch === 'function') posted.catch(function () {});
    } catch (_) {
      /* diagnostics must never throw */
    }
  }

  /* ------------------------------------------------------------------ poll */

  function paintPane(pane, data, requestedSessionId) {
    if (!pane || !data || typeof data !== 'object') return;
    if (requestedSessionId && pane.sessionId !== requestedSessionId) return;
    var text = typeof data.text === 'string' ? data.text : '';
    var tooltip = typeof data.tooltip === 'string' ? data.tooltip : '';
    pane.last = { text: text, tooltip: tooltip };
    var sessionKey = typeof data.session === 'string' ? data.session : '';
    if (sessionKey !== pane.sessionPath) {
      // Another chat (or cleared session): never carry previous footers across.
      pane.sessionPath = sessionKey;
      pane.messages = {};
      pane.messagesByTs = {};
      pane.list = [];
      pane.align = null;
    }
    if (Array.isArray(data.messages)) {
      if (data.messages.length > 0) {
        var map = {};
        var byTs = {};
        for (var i = 0; i < data.messages.length; i += 1) {
          var row = data.messages[i];
          if (!row || typeof row.text !== 'string' || !row.text) continue;
          var entry = { text: row.text, tooltip: typeof row.tooltip === 'string' ? row.tooltip : '' };
          var hit = { entry: entry, index: i };
          if (typeof row.id === 'string' && row.id) map[row.id] = hit;
          if (typeof row.ts === 'number' || typeof row.ts === 'string') byTs[String(row.ts)] = hit;
          if (typeof row.endTs === 'number' || typeof row.endTs === 'string') byTs[String(row.endTs)] = hit;
        }
        pane.messages = map;
        pane.messagesByTs = byTs;
        pane.list = data.messages;
        pane.sessionTotal = typeof data.sessionTotal === 'number' ? data.sessionTotal : null;
      } else if (!sessionKey) {
        pane.messages = {};
        pane.messagesByTs = {};
        pane.list = [];
        pane.sessionTotal = 0;
      }
    }
    muted(function () {
      safe(function () {
        applyMessagesForPane(pane);
      });
      if (pane.hud && (pane.hud.isConnected || document.contains(pane.hud))) {
        applyLast(pane.hud, pane.last);
      }
    });
    safe(sendDiag);
  }

  function pollPane(pane) {
    if (!pane || typeof window.fetch !== 'function') return;
    // Refresh sessionId before fetching in case rows landed since last attach.
    var latestId = safe(function () {
      return sessionIdOfPane(pane);
    }) || '';
    if (latestId !== pane.sessionId) {
      pane.sessionId = latestId;
      muted(function () {
        resetPaneData(pane);
      });
    }
    // Inside a real Orca `[data-native-chat-root]`, a brand-new chat with no sessionId
    // must stay blank rather than polling the global latest session from another window.
    if (!pane.sessionId && pane.hasChatRoot) {
      if (pane.last && pane.last.text) {
        muted(function () {
          resetPaneData(pane);
        });
      }
      return;
    }
    var requestedId = pane.sessionId;
    var url = API + '/cost' + (requestedId ? '?session=' + encodeURIComponent(requestedId) : '');
    var p;
    try {
      p = window.fetch(url, { cache: 'no-store' });
    } catch (_) {
      return;
    }
    Promise.resolve(p)
      .then(function (res) {
        if (!res || !res.ok) throw new Error('HTTP ' + (res ? res.status : 'n/a'));
        return res.json();
      })
      .then(function (data) {
        safe(function () {
          paintPane(pane, data, requestedId);
        });
      })
      .catch(function () {
        /* server down / CORS / not yet started: keep last value, never throw */
      });
  }

  function poll() {
    var list = activePanes();
    for (var i = 0; i < list.length; i += 1) {
      pollPane(list[i]);
    }
  }

  var PLUGIN_KEY = 'local.orca-cost-hud';

  function sidebarDiag() {
    var root = safe(function () {
      return document.querySelector('[data-right-sidebar-open]');
    });
    var items = safe(function () {
      return document.querySelectorAll('[data-activity-plugin-key], [data-activity-item-id]');
    });
    var list = [];
    if (items) {
      for (var i = 0; i < items.length && i < 16; i += 1) {
        var el = items[i];
        list.push({
          tag: el.tagName,
          pluginKey: el.getAttribute('data-activity-plugin-key') || '',
          itemId: el.getAttribute('data-activity-item-id') || '',
          label: String(el.getAttribute('aria-label') || '').slice(0, 40),
          current: el.getAttribute('aria-current') || '',
        });
      }
    }
    var toggle = findRightSidebarToggle();
    return {
      open: root ? String(root.getAttribute('data-right-sidebar-open')) : 'missing',
      toggleFound: Boolean(toggle),
      toggleLabel: toggle ? String(toggle.getAttribute('aria-label') || '').slice(0, 40) : '',
      items: list,
    };
  }

  function postClickDiag(payload) {
    try {
      var posted = window.fetch(API + '/diag', {
        method: 'POST',
        headers: { 'content-type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify(payload),
        keepalive: true,
      });
      if (posted && typeof posted.catch === 'function') posted.catch(function () {});
    } catch (_) {
      /* diagnostics must never throw */
    }
  }

  function findTodayStatusButton(target) {
    var el = target && target.nodeType === 1 ? target : target && target.parentElement;
    if (!el || typeof el.closest !== 'function') return null;
    var btn = safe(function () {
      return el.closest('button');
    });
    if (!btn) return null;
    var label = String(btn.getAttribute('aria-label') || '');
    var text = textOf(btn);
    var matched =
      label.indexOf('今日消费') >= 0 ||
      label.indexOf('消费 HUD: 今日模型明细') >= 0 ||
      /今日\s*¥/.test(text);
    if (!matched) return null;
    var r = rectOf(btn);
    if (r.width > 0 && typeof window.innerHeight === 'number' && window.innerHeight > 0) {
      if (r.top < window.innerHeight - 100) return null;
    }
    return btn;
  }

  function findCostHudPanelButton(excludeEl) {
    var selectors = [
      'button[data-activity-plugin-key="' + PLUGIN_KEY + '"]',
      'button[data-activity-item-id="cost-hud"]',
      'button[aria-label*="消费 HUD"]',
    ];
    for (var i = 0; i < selectors.length; i += 1) {
      var nodes = safe(function () {
        return document.querySelectorAll(selectors[i]);
      });
      if (!nodes) continue;
      for (var j = 0; j < nodes.length; j += 1) {
        var candidate = nodes[j];
        if (!candidate || candidate === excludeEl) continue;
        var label = String(candidate.getAttribute('aria-label') || '');
        if (i === 2 && (label.indexOf('今日消费') >= 0 || label.indexOf('今日模型明细') >= 0)) {
          continue;
        }
        return candidate;
      }
    }
    return null;
  }

  function findRightSidebarToggle() {
    var byLabel = safe(function () {
      return document.querySelector(
        'button[aria-label*="Toggle right sidebar"],button[aria-label*="右侧边栏"],button[aria-label*="右栏"]'
      );
    });
    if (byLabel) return byLabel;
    var all = safe(function () {
      return document.querySelectorAll('button.sidebar-toggle');
    });
    if (!all || !all.length) return null;
    var best = null;
    var bestLeft = -1;
    var halfW = typeof window.innerWidth === 'number' && window.innerWidth > 0 ? window.innerWidth * 0.5 : 0;
    for (var i = 0; i < all.length; i += 1) {
      var btn = all[i];
      var r = rectOf(btn);
      if (r.width > 0 && r.left >= halfW && r.left > bestLeft) {
        best = btn;
        bestLeft = r.left;
      }
    }
    return best;
  }

  function openCostHudSidebar(clickedBtn) {
    var panelBtn = findCostHudPanelButton(clickedBtn);
    if (panelBtn) {
      safe(function () {
        panelBtn.click();
      });
      postClickDiag({
        kind: 'click',
        ver: state.version,
        action: 'clicked-panel',
        label: String(panelBtn.getAttribute('aria-label') || '').slice(0, 60),
        pluginKey: panelBtn.getAttribute('data-activity-plugin-key') || '',
        current: panelBtn.getAttribute('aria-current') || '',
      });
      return true;
    }
    var toggleBtn = findRightSidebarToggle();
    if (!toggleBtn) {
      postClickDiag({
        kind: 'click',
        ver: state.version,
        action: 'miss-both',
        sidebar: safe(sidebarDiag) || null,
      });
      return false;
    }
    safe(function () {
      toggleBtn.click();
    });
    postClickDiag({
      kind: 'click',
      ver: state.version,
      action: 'clicked-toggle',
      toggleLabel: String(toggleBtn.getAttribute('aria-label') || '').slice(0, 60),
      sidebar: safe(sidebarDiag) || null,
    });
    var tries = 0;
    function retry() {
      var btn = findCostHudPanelButton(clickedBtn);
      if (btn) {
        var current = safe(function () {
          return btn.getAttribute('aria-current');
        });
        if (current !== 'page' && current !== 'true') {
          safe(function () {
            btn.click();
          });
        }
        postClickDiag({
          kind: 'click',
          ver: state.version,
          action: 'retry-hit',
          tries: tries,
          current: current || '',
        });
        return;
      }
      tries += 1;
      if (tries < 8 && typeof window.setTimeout === 'function') {
        window.setTimeout(retry, 80);
      } else {
        postClickDiag({
          kind: 'click',
          ver: state.version,
          action: 'retry-miss',
          tries: tries,
          sidebar: safe(sidebarDiag) || null,
        });
      }
    }
    if (typeof window.setTimeout === 'function') {
      window.setTimeout(retry, 80);
    }
    return true;
  }

  function onStatusBarClick(event) {
    if (!event) return;
    if (typeof event.button === 'number' && event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    var statusBtn = findTodayStatusButton(event.target);
    if (!statusBtn) return;
    if (openCostHudSidebar(statusBtn)) {
      safe(function () {
        event.preventDefault();
      });
      safe(function () {
        event.stopPropagation();
      });
    }
  }

  function start() {
    safe(ensureHoverCss);
    safe(attach);
    safe(applyAllMessages);
    safe(poll);
    safe(sendDiag);
    if (typeof document.addEventListener === 'function') {
      safe(function () {
        document.addEventListener('click', onStatusBarClick, true);
      });
    }
    window.setInterval(function () {
      safe(poll);
    }, POLL_MS);
    window.setInterval(function () {
      safe(sendDiag);
    }, DIAG_MS);

    if (typeof window.MutationObserver === 'function' && document.documentElement) {
      var observer = new window.MutationObserver(function (mutations) {
        if (safe(function () {
          return fromUs(mutations);
        })) {
          return;
        }
        scheduleAttach();
      });
      state.observer = observer;
      safe(function () {
        observer.observe(document.documentElement, { childList: true, subtree: true });
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', start, { once: true });
  } else {
    start();
  }
})();
