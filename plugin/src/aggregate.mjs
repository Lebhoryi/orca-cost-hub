import { emptyTokens, priceTurn, TOKENS } from './pricing.mjs'

const zeroSession = () => ({
  costCny: 0,
  hitPct: 0,
  tokens: emptyTokens(),
  turns: [],
  breakdown: []
})

function addTokens(target, turn) {
  target.input += Number(turn.inputTokens ?? 0) || 0
  target.cacheRead += Number(turn.cacheReadTokens ?? 0) || 0
  target.cacheWrite += Number(turn.cacheWriteTokens ?? 0) || 0
  target.output += Number(turn.outputTokens ?? 0) || 0
  target.reasoning += Number(turn.reasoningTokens ?? 0) || 0
}

function hitRate(cacheRead, input, cacheWrite) {
  const total = (Number(input) || 0) + (Number(cacheRead) || 0) + (Number(cacheWrite) || 0)
  return total > 0 ? (Number(cacheRead) || 0) / total * 100 : 0
}

let cachedDayStart = 0
let cachedDayEnd = 0
let cachedDayStr = ''

function dayInfo(ms) {
  if (ms >= cachedDayStart && ms < cachedDayEnd) {
    return { startMs: cachedDayStart, endMs: cachedDayEnd, day: cachedDayStr }
  }
  const d = new Date(ms)
  d.setHours(0, 0, 0, 0)
  cachedDayStart = d.getTime()
  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)
  cachedDayEnd = next.getTime()
  const p = n => String(n).padStart(2, '0')
  cachedDayStr = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
  return { startMs: cachedDayStart, endMs: cachedDayEnd, day: cachedDayStr }
}

function dayKey(ms) {
  return dayInfo(ms).day
}

function agentFamily(provider) {
  const p = String(provider ?? '').toLowerCase()
  if (p === 'pi' || p === 'dafeiyu' || p === 'lyngpt' || p === 'xingchi') return 'pi'
  if (p === 'codex' || p === 'openai') return 'codex'
  if (p === 'claude' || p === 'anthropic') return 'claude'
  return p
}

function mergeKeys(target, keys) {
  if (!Array.isArray(keys)) return
  for (const key of keys) if (typeof key === 'string' && key && !target.includes(key)) target.push(key)
}

function mergeCalls(calls, extra) {
  if (!calls) return [extra]
  if (!calls.length) return [extra]
  if (!extra) return calls
  return [...calls, extra]
}

function compactCall(call) {
  return {
    provider: call.provider ?? 'unknown',
    model: call.model ?? 'unknown',
    costCny: call._cost.costCny,
    costUsd: call._cost.costUsd,
    priced: call._cost.priced,
    estimated: call._cost.estimated,
    at: call.endedAt ?? 0,
    input: Number(call.inputTokens ?? 0),
    cacheRead: Number(call.cacheReadTokens ?? 0),
    cacheWrite: Number(call.cacheWriteTokens ?? 0),
    output: Number(call.outputTokens ?? 0),
    reasoning: Number(call.reasoningTokens ?? 0),
    hitPct: hitRate(call.cacheReadTokens, call.inputTokens, call.cacheWriteTokens)
  }
}

function finishPromptTurn(acc, complete) {
  const calls = acc.calls
  const tokens = emptyTokens()
  let costCny = 0
  let costUsd = 0
  let cacheRead = 0
  let input = 0
  let cacheWrite = 0
  let priced = true
  let estimated = false
  let at = 0
  let start = Infinity
  const keys = []
  const models = []
  for (const call of calls) {
    addTokens(tokens, call)
    costCny += call._cost.costCny
    costUsd += call._cost.costUsd
    priced = priced && call._cost.priced !== false
    estimated = estimated || call._cost.estimated === true
    cacheRead += Number(call.cacheReadTokens ?? 0)
    input += Number(call.inputTokens ?? 0)
    cacheWrite += Number(call.cacheWriteTokens ?? 0)
    mergeKeys(keys, call.keys)
    if (call.model && !models.includes(call.model)) models.push(call.model)
    const endedAt = Number(call.endedAt ?? 0)
    if (endedAt > at) at = endedAt
    if (endedAt < start) start = endedAt
  }
  if (!Number.isFinite(start)) start = 0
  const last = calls[calls.length - 1]
  const first = calls[0]
  const callDetails = calls.map(call => compactCall(call))
  return {
    id: calls.length === 1 ? last.id : `prompt:${last.sessionId}:${first.endedAt}:${last.endedAt}`,
    provider: last.provider ?? 'unknown',
    model: models.join(' / ') || last.model || 'unknown',
    costCny,
    costUsd,
    priced,
    estimated,
    at,
    start,
    input: tokens.input,
    cacheRead: tokens.cacheRead,
    cacheWrite: tokens.cacheWrite,
    output: tokens.output,
    reasoning: tokens.reasoning,
    tokens,
    hitPct: hitRate(cacheRead, input, cacheWrite),
    calls: callDetails,
    callCount: calls.length,
    complete,
    keys,
    sessionUuid: last.sessionUuid ?? null,
    sessionId: last.sessionId ?? null
  }
}

/**
 * Group raw model calls into user-visible prompt turns:
 * - Pi/Claude stream several tool-use assistant calls per reply; only a non-tool-use
 *   stop reason closes the reply.
 * - Codex rows are already grouped by the scanner's task/turn keys.
 * - DSH steps are grouped by their turn number when present.
 */
export function buildPromptTurns(rawTurns, options = {}) {
  let entries = rawTurns
  if (!options.deduped) {
    const unique = new Map()
    for (const turn of rawTurns) {
      const previous = unique.get(turn.id)
      if (!previous || (turn.endedAt ?? 0) >= (previous.endedAt ?? 0)) unique.set(turn.id, turn)
    }
    entries = unique.values()
  }
  const sorted = [...entries].sort((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0))
  const active = new Map()
  const completed = []

  const flush = (state, complete = true) => {
    if (!state || !state.calls.length) return
    if (!complete) return
    completed.push(finishPromptTurn(state, true))
  }

  for (const call of sorted) {
    const family = agentFamily(call.provider)
    const scope = `${family}:${call.sessionUuid || call.sessionId || call.provider}`
    let state = active.get(scope)

    if (family === 'pi' || family === 'claude') {
      if (!state) {
        state = { calls: [] }
        active.set(scope, state)
      }
      state.calls.push(call)
      const stop = call.stopReason ?? null
      const toolUse = stop === 'toolUse' || stop === 'tool_use'
      if (stop && !toolUse) {
        flush(state, true)
        active.delete(scope)
      } else if (!stop) {
        // Parsers without a stop reason cannot prove a group boundary; keep each
        // call visible as its own completed prompt so per-reply matching still works.
        flush(state, true)
        active.delete(scope)
      }
      continue
    }

    if ((family === 'dsh' || family === 'hermes') && call.turnId !== undefined && call.turnId !== null) {
      if (state && state.turnId !== call.turnId) {
        flush(state, true)
        active.delete(scope)
        state = undefined
      }
      if (!state) {
        state = { calls: [], turnId: call.turnId }
        active.set(scope, state)
      }
      state.calls.push(call)
      continue
    }

    // Codex already groups calls per task turn in scanner.mjs. Any other agent
    // record is treated as a complete turn by itself.
    completed.push(finishPromptTurn({ calls: [call] }, call.turnComplete !== false))
  }

  // Flush open DSH turn groups; Pi/Claude tool-use chains are still streaming
  // and stay out of the reply list until their closing stop reason arrives.
  for (const state of active.values()) {
    if (state.turnId !== undefined) flush(state, true)
  }

  return completed.sort((a, b) => a.at - b.at)
}

const reportBaseCache = new WeakMap()

function configFingerprint(config) {
  if (!config || typeof config !== 'object') return ''
  const rate = config.exchangeRate ?? ''
  const pm = config.providerMultipliers ? JSON.stringify(config.providerMultipliers) : ''
  const mm = config.modelMultipliers ? JSON.stringify(config.modelMultipliers) : ''
  return `${rate}|${pm}|${mm}`
}

function buildToday(priced, startMs, now, day) {
  const todayTokens = emptyTokens()
  let todayCny = 0
  let todayUsd = 0
  let todayHit = 0
  let todayTotal = 0
  let todayCount = 0
  const todayGroups = new Map()
  for (const turn of priced) {
    const endedAt = turn.endedAt ?? 0
    if (endedAt < startMs || endedAt > now) continue
    todayCount += 1
    addTokens(todayTokens, turn)
    todayCny += turn._cost.costCny
    todayUsd += turn._cost.costUsd
    todayHit += Number(turn.cacheReadTokens ?? 0)
    todayTotal += Number(turn.inputTokens ?? 0) + Number(turn.cacheReadTokens ?? 0) + Number(turn.cacheWriteTokens ?? 0)
    const provider = String(turn.provider ?? 'unknown').toLowerCase()
    const model = String(turn.model ?? 'unknown')
    const label = `${provider}:${model}`
    let group = todayGroups.get(label)
    if (!group) todayGroups.set(label, group = { provider, model, label, costCny: 0, costUsd: 0, calls: 0, priced: true, estimated: false })
    group.costCny += turn._cost.costCny
    group.costUsd += turn._cost.costUsd
    group.calls += 1
    group.priced = group.priced && turn._cost.priced !== false
    group.estimated = group.estimated || turn._cost.estimated === true
  }
  return {
    day,
    costCny: todayCny,
    costUsd: todayUsd,
    hitPct: todayTotal > 0 ? todayHit / todayTotal * 100 : 0,
    turns: todayCount,
    tokens: todayTokens,
    breakdown: [...todayGroups.values()].sort((a, b) => b.costCny - a.costCny)
  }
}

function buildSessionEntry(keyTurns, keyPrompts, normalized) {
  const session = zeroSession()
  const matched = keyTurns.get(normalized) ?? []
  const groups = new Map()
  let cacheHit = 0
  let cacheTotal = 0
  for (const turn of matched) {
    const cost = turn._cost
    session.costCny += cost.costCny
    addTokens(session.tokens, turn)
    cacheHit += Number(turn.cacheReadTokens ?? 0)
    cacheTotal += Number(turn.inputTokens ?? 0) + Number(turn.cacheReadTokens ?? 0) + Number(turn.cacheWriteTokens ?? 0)
    const provider = String(turn.provider ?? 'unknown').toLowerCase()
    const model = String(turn.model ?? 'unknown')
    const label = `${provider}:${model}`
    let group = groups.get(label)
    if (!group) {
      groups.set(label, group = {
        provider, model, label, costCny: 0, costUsd: 0, calls: 0, priced: true, estimated: false,
        tokens: { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 }
      })
    }
    group.costCny += cost.costCny
    group.costUsd += cost.costUsd
    group.calls += 1
    group.priced = group.priced && cost.priced !== false
    group.estimated = group.estimated || cost.estimated === true
    group.tokens.input += Number(turn.inputTokens ?? 0)
    group.tokens.cacheRead += Number(turn.cacheReadTokens ?? 0)
    group.tokens.cacheWrite += Number(turn.cacheWriteTokens ?? 0)
    group.tokens.output += Number(turn.outputTokens ?? 0)
  }
  session.hitPct = cacheTotal > 0 ? cacheHit / cacheTotal * 100 : 0
  session.breakdown = [...groups.values()].sort((a, b) => b.costCny - a.costCny)
  session.turns = (keyPrompts.get(normalized) ?? []).map(turn => ({
    id: turn.id,
    provider: turn.provider,
    model: turn.model,
    costCny: turn.costCny,
    costUsd: turn.costUsd,
    priced: turn.priced,
    estimated: turn.estimated,
    at: turn.at,
    start: turn.start,
    input: turn.input,
    cacheRead: turn.cacheRead,
    cacheWrite: turn.cacheWrite,
    output: turn.output,
    reasoning: turn.reasoning,
    tokens: turn.tokens,
    hitPct: turn.hitPct,
    callCount: turn.callCount,
    calls: turn.calls
  }))
  return session
}

function getReportBase(rawTurns, now, config) {
  const { startMs, day } = dayInfo(now)
  const cfgKey = configFingerprint(config)
  let base = reportBaseCache.get(rawTurns)
  if (base && base.length === rawTurns.length && base.cfgKey === cfgKey) {
    if (base.day !== day || base.maxEndedAt > base.todayAt && now >= base.todayAt) {
      if (base.day !== day || base.todayAt < base.maxEndedAt) {
        base.today = buildToday(base.priced, startMs, now, day)
        base.day = day
        base.todayAt = now
      }
    }
    return base
  }
  const deduped = new Map()
  for (const turn of rawTurns) {
    const previous = deduped.get(turn.id)
    if (!previous || (turn.endedAt ?? 0) >= (previous.endedAt ?? 0)) deduped.set(turn.id, turn)
  }
  const priced = []
  const keyTurns = new Map()
  let maxEndedAt = 0
  for (const turn of deduped.values()) {
    const keys = Array.isArray(turn.keys) ? [...new Set(turn.keys.map(k => String(k).toLowerCase()))] : []
    const item = { ...turn, keys, _cost: priceTurn(turn, config) }
    priced.push(item)
    const endedAt = turn.endedAt ?? 0
    if (endedAt > maxEndedAt) maxEndedAt = endedAt
    for (const key of keys) {
      const list = keyTurns.get(key)
      if (list) list.push(item)
      else keyTurns.set(key, [item])
    }
  }
  const promptTurns = buildPromptTurns(priced, { deduped: true })
  const keyPrompts = new Map()
  for (const turn of promptTurns) {
    if (turn.complete === false) continue
    for (const key of turn.keys || []) {
      const list = keyPrompts.get(key)
      if (list) list.push(turn)
      else keyPrompts.set(key, [turn])
    }
  }
  base = {
    length: rawTurns.length,
    cfgKey,
    priced,
    keyTurns,
    keyPrompts,
    maxEndedAt,
    day,
    todayAt: now,
    today: buildToday(priced, startMs, now, day),
    sessionCache: new Map()
  }
  reportBaseCache.set(rawTurns, base)
  return base
}

/**
 * Build the public /v1/cost response for the requested composer keys.
 */
export function buildReport(rawTurns, keys, now = Date.now(), config = {}) {
  const base = getReportBase(rawTurns, now, config)
  const sessions = Object.create(null)
  for (const requestedKey of keys) {
    const key = String(requestedKey)
    const normalized = key.toLowerCase()
    let session = base.sessionCache.get(normalized)
    if (!session) {
      session = buildSessionEntry(base.keyTurns, base.keyPrompts, normalized)
      base.sessionCache.set(normalized, session)
    }
    sessions[key] = session
  }
  return {
    now,
    today: base.today,
    sessions
  }
}

export function aggregateTurns(rawTurns, keys, now = Date.now(), config = {}) {
  return buildReport(rawTurns, keys, now, config)
}
