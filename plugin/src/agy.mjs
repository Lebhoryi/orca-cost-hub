import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { platformAppDataDir } from './local-key.mjs'
import { priceTurn } from './pricing.mjs'

const UUID_RE = /^[0-9a-f-]{32,36}$/i
const AGY_ROOT = join(platformAppDataDir(), 'orca', 'agy-sessions')
const SESSION_DB = join(platformAppDataDir(), 'orca', 'agent-session-domain.db')

let dbStamp = ''
let agyBindings = new Map() // sessionId -> nativeId
let nativeToSession = new Map() // nativeId -> sessionId
let transcriptIndexStamp = ''
let transcriptIndexAt = 0
let transcriptIndex = new Map() // nativeId -> path
const parsedCache = new Map() // path -> { stamp, turns, messages, sessionTotal, tokens, hitPct, tps }

function fileStamp(path) {
  try {
    const st = statSync(path)
    return `${st.mtimeMs}:${st.size}`
  } catch {
    return 'missing'
  }
}

function loadBindings() {
  const stamp = fileStamp(SESSION_DB)
  if (stamp === dbStamp && agyBindings.size >= 0 && dbStamp !== '') return
  dbStamp = stamp
  const next = new Map()
  const rev = new Map()
  if (stamp === 'missing') {
    agyBindings = next
    nativeToSession = rev
    return
  }
  let db
  try {
    db = new DatabaseSync(SESSION_DB, { readOnly: true })
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=250')
    const rows = db.prepare(`
      SELECT session_id, record_json
        FROM agent_session_records
       WHERE json_valid(record_json)
         AND record_json ->> '$.provider' = 'antigravity'
    `).all()
    for (const row of rows) {
      const sid = String(row.session_id || '').toLowerCase()
      if (!UUID_RE.test(sid)) continue
      try {
        const rec = JSON.parse(row.record_json)
        const chain = Array.isArray(rec.providerHandleChain) ? rec.providerHandleChain : []
        for (let i = chain.length - 1; i >= 0; i -= 1) {
          const nativeId = String(chain[i]?.handle?.nativeId || '').toLowerCase()
          if (UUID_RE.test(nativeId)) {
            next.set(sid, nativeId)
            rev.set(nativeId, sid)
            break
          }
        }
      } catch {
        // skip malformed record
      }
    }
  } catch {
    // keep previous map on transient sqlite lock
    return
  } finally {
    try { db?.close() } catch {}
  }
  agyBindings = next
  nativeToSession = rev
}

function scanTranscriptIndex(force = false) {
  const now = Date.now()
  if (!force && transcriptIndex.size > 0 && now - transcriptIndexAt < 3000) return transcriptIndex
  const rootStamp = fileStamp(AGY_ROOT)
  if (rootStamp === 'missing') {
    transcriptIndex = new Map()
    transcriptIndexStamp = 'missing'
    transcriptIndexAt = now
    return transcriptIndex
  }
  if (!force && rootStamp === transcriptIndexStamp && now - transcriptIndexAt < 10_000) {
    transcriptIndexAt = now
    return transcriptIndex
  }
  const map = new Map()
  try {
    for (const bucket of readdirSync(AGY_ROOT, { withFileTypes: true })) {
      if (!bucket.isDirectory()) continue
      const brainDir = join(AGY_ROOT, bucket.name, 'brain')
      let brains
      try {
        brains = readdirSync(brainDir, { withFileTypes: true })
      } catch {
        continue
      }
      for (const brain of brains) {
        if (!brain.isDirectory()) continue
        const nativeId = brain.name.toLowerCase()
        if (!UUID_RE.test(nativeId)) continue
        const path = join(brainDir, brain.name, '.system_generated', 'logs', 'transcript.jsonl')
        if (existsSync(path)) map.set(nativeId, path)
      }
    }
  } catch {
    // keep previous index if directory unreadable
  }
  transcriptIndex = map
  transcriptIndexStamp = rootStamp
  transcriptIndexAt = now
  return map
}

export function resolveAgyTranscript(sessionId) {
  const sid = String(sessionId || '').trim().toLowerCase()
  if (!UUID_RE.test(sid)) return null
  loadBindings()
  const idx = scanTranscriptIndex()
  const nativeId = agyBindings.get(sid) || (idx.has(sid) ? sid : null)
  if (!nativeId) return null
  const path = idx.get(nativeId) || scanTranscriptIndex(true).get(nativeId)
  return path ? { sessionId: sid, nativeId, path } : null
}

function parseMs(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value > 1e12 ? value : value * 1000
  if (typeof value === 'string' && value) {
    const parsed = Date.parse(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

function agyTurnDurations(sessionId) {
  if (!UUID_RE.test(sessionId)) return []
  if (fileStamp(SESSION_DB) === 'missing') return []
  let db
  try {
    db = new DatabaseSync(SESSION_DB, { readOnly: true })
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=250')
    const rows = db.prepare(`
      SELECT turn_completed_at, payload_json
        FROM journal_items
       WHERE session_id = ?
         AND kind = 'turn'
         AND turn_completed_at IS NOT NULL
       ORDER BY sequence ASC
    `).all(sessionId)
    const durs = []
    for (const row of rows) {
      const done = Number(row.turn_completed_at)
      if (!Number.isFinite(done) || done <= 0) continue
      try {
        const payload = JSON.parse(row.payload_json)
        const start = Number(payload?.body?.startedAt ?? payload?.body?.requestedAt ?? payload?.observedAt ?? 0)
        durs.push(start > 0 && done > start ? done - start : 0)
      } catch {
        durs.push(0)
      }
    }
    return durs
  } catch {
    return []
  } finally {
    try { db?.close() } catch {}
  }
}

export function parseAgyTranscript(path, nativeId, sessionId, config) {
  const stamp = fileStamp(path)
  if (stamp === 'missing') return null
  const cfgKey = `${config?.exchangeRate ?? 7.2}`
  const cached = parsedCache.get(path)
  if (cached && cached.stamp === stamp && cached.cfgKey === cfgKey) return cached

  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch {
    return null
  }

  const keys = []
  if (sessionId) keys.push(`agent-session:${sessionId}`)
  if (nativeId) keys.push(`antigravity:${nativeId}`)

  const rawTurns = []
  const messages = []
  let pending = null // accumulates intermediate tool_call steps until final rendered reply
  let pendingEndTarget = null // { ts, output, idx } awaiting next GENERIC created_at
  let lastTps
  let sumOut = 0
  let sumDur = 0
  let totalInput = 0
  let totalCacheRead = 0
  let totalOutput = 0
  let totalCostCny = 0
  let lastCachePct

  const flushPending = (entry, contentText, stepTs) => {
    const inp = Number(entry.input_tokens || 0)
    const cacheRead = Number(entry.cache_read_tokens || 0)
    const cacheWrite = Number(entry.cache_write_tokens || 0)
    const out = Number(entry.output_tokens || 0)
    const model = String(entry.model || 'gemini-helium-high')
    const priced = priceTurn({
      provider: 'antigravity',
      model,
      inputTokens: inp,
      cacheReadTokens: cacheRead,
      cacheWriteTokens: cacheWrite,
      outputTokens: out,
      endedAt: stepTs || Date.now()
    }, config)
    const stepIndex = entry.step_index ?? rawTurns.length
    const stepId = `step-${stepIndex}`
    const turnId = `antigravity:${nativeId}:${stepId}`

    if (inp > 0 || cacheRead > 0 || cacheWrite > 0 || out > 0) {
      rawTurns.push({
        id: turnId,
        provider: 'antigravity',
        model,
        sessionId: nativeId,
        keys,
        inputTokens: inp,
        cacheReadTokens: cacheRead,
        cacheWriteTokens: cacheWrite,
        outputTokens: out,
        reasoningTokens: 0,
        endedAt: stepTs || Date.now(),
        turnComplete: true
      })
      totalInput += inp
      totalCacheRead += cacheRead
      totalOutput += out
      totalCostCny += priced.costCny
      const denom = inp + cacheRead + cacheWrite
      if (denom > 0) lastCachePct = (cacheRead / denom) * 100
    }

    const hasToolCalls = Array.isArray(entry.tool_calls) && entry.tool_calls.length > 0
    if (hasToolCalls && out > 0 && stepTs > 0) {
      pendingEndTarget = { ts: stepTs, output: out }
    }

    const acc = pending ?? {
      input: 0, cacheRead: 0, cacheWrite: 0, output: 0,
      costCny: 0, costIn: 0, costOut: 0, costCache: 0,
      steps: 0, startTs: stepTs || 0, model
    }
    acc.input += inp
    acc.cacheRead += cacheRead
    acc.cacheWrite += cacheWrite
    acc.output += out
    acc.costCny += priced.costCny
    acc.steps += 1
    acc.model = model
    if (!acc.startTs && stepTs) acc.startTs = stepTs

    const isFinalReply = !hasToolCalls && contentText.length > 0
    if (isFinalReply) {
      messages.push({
        id: stepId,
        ts: acc.startTs || stepTs,
        endTs: stepTs,
        snippet: contentText.replace(/\s+/g, ' ').trim().slice(0, 140),
        input: acc.input,
        cacheRead: acc.cacheRead,
        cacheWrite: acc.cacheWrite,
        output: acc.output,
        steps: acc.steps,
        costCny: acc.costCny,
        model: acc.model
      })
      pending = null
    } else {
      pending = acc
    }
  }

  for (const line of text.split('\n')) {
    if (!line || line[0] !== '{') continue
    let entry
    try {
      entry = JSON.parse(line)
    } catch {
      continue
    }
    const type = entry.type
    const stepTs = parseMs(entry.created_at)
    if (type === 'GENERIC' && pendingEndTarget && stepTs > pendingEndTarget.ts) {
      const dur = stepTs - pendingEndTarget.ts
      if (dur > 0 && dur < 120_000) {
        const rate = (pendingEndTarget.output / dur) * 1000
        if (Number.isFinite(rate) && rate > 0 && rate < 20_000) {
          lastTps = Math.round(rate * 10) / 10
          sumOut += pendingEndTarget.output
          sumDur += dur
        }
      }
      pendingEndTarget = null
    } else if (type === 'PLANNER_RESPONSE') {
      const contentText = typeof entry.content === 'string' ? entry.content.trim() : ''
      flushPending(entry, contentText, stepTs)
    } else if (type === 'USER_INPUT') {
      pendingEndTarget = null
    }
  }

  const tps = lastTps ?? (sumDur > 0 && sumOut > 0 ? Math.round(((sumOut / sumDur) * 1000) * 10) / 10 : undefined)
  const result = {
    stamp,
    cfgKey,
    rawTurns,
    messages,
    sessionTotal: totalCostCny,
    tokens: { input: totalInput, cacheRead: totalCacheRead, output: totalOutput },
    cachePct: lastCachePct,
    tps
  }
  if (parsedCache.size > 64) parsedCache.clear()
  parsedCache.set(path, result)
  return result
}

export function scanAgyRawTurns(config) {
  const idx = scanTranscriptIndex()
  if (idx.size === 0) return []
  loadBindings()
  const out = []
  for (const [nativeId, path] of idx.entries()) {
    const sid = nativeToSession.get(nativeId) || ''
    const parsed = parseAgyTranscript(path, nativeId, sid, config)
    if (parsed && parsed.rawTurns.length) {
      for (const turn of parsed.rawTurns) out.push(turn)
    }
  }
  return out
}

export function getAgyHudPayload(sessionId, config, todayCny = 0) {
  const resolved = resolveAgyTranscript(sessionId)
  if (!resolved) return null
  const parsed = parseAgyTranscript(resolved.path, resolved.nativeId, resolved.sessionId, config)
  if (!parsed) return null

  let tps = parsed.tps
  if (tps === undefined && parsed.messages.length > 0) {
    const lastMsg = parsed.messages[parsed.messages.length - 1]
    if (lastMsg.steps === 1 && lastMsg.output > 0) {
      const durs = agyTurnDurations(resolved.sessionId)
      const lastDur = durs[durs.length - 1] ?? 0
      if (durs.length === parsed.messages.length && lastDur > 0 && lastDur < 120_000) {
        const rate = (lastMsg.output / lastDur) * 1000
        if (Number.isFinite(rate) && rate > 0 && rate < 20_000) {
          tps = Math.round(rate * 10) / 10
        }
      }
    }
  }

  const fmtMoney = (v) => {
    const n = Number(v)
    if (!Number.isFinite(n) || n <= 0) return '¥0.00'
    if (n < 0.001) return '¥<0.001'
    if (n < 0.01) return `¥${n.toFixed(3)}`
    if (n < 100) return `¥${n.toFixed(2)}`
    return `¥${Math.round(n)}`
  }
  const fmtTok = (v) => {
    const n = Number(v)
    if (!Number.isFinite(n) || n <= 0) return '0'
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
    return String(Math.round(n))
  }

  const cacheStr = parsed.cachePct !== undefined
    ? (parsed.cachePct >= 99 ? `${parsed.cachePct.toFixed(1)}%` : `${Math.round(parsed.cachePct)}%`)
    : null
  const parts = []
  if (tps !== undefined) parts.push(`${tps.toFixed(1)} tok/s`)
  if (cacheStr !== null) parts.push(`cache ${cacheStr}`)
  if (parsed.sessionTotal > 0 || parsed.rawTurns.length > 0) parts.push(`cost ${fmtMoney(parsed.sessionTotal)}`)

  const messages = parsed.messages.slice(-400).map((m) => {
    const stepText = m.steps > 1 ? ` · ${m.steps} 步` : ''
    return {
      id: m.id,
      ts: m.ts,
      endTs: m.endTs,
      snippet: m.snippet,
      text: `cost ${fmtMoney(m.costCny)}`,
      tooltip: `${fmtTok(m.input)} in / ${fmtTok(m.output)} out / ${fmtTok(m.cacheRead)} 缓存命中${stepText} · ${m.model}`
    }
  })

  const tipLines = []
  if (parsed.sessionTotal > 0) tipLines.push(`本会话 ${fmtMoney(parsed.sessionTotal)}`)
  if (tps !== undefined) tipLines.push(`输出速度 ${tps.toFixed(1)} tok/s`)
  if (cacheStr !== null) tipLines.push(`缓存命中 ${cacheStr}`)
  if (todayCny > 0) tipLines.push(`今日合计 ${fmtMoney(todayCny)}`)

  return {
    text: parts.join(' · '),
    tooltip: tipLines.join('\n') || '暂无数据',
    session: `agent-session:${resolved.sessionId}`,
    today: todayCny,
    ts: Date.now(),
    sessionTotal: parsed.sessionTotal,
    messages
  }
}
