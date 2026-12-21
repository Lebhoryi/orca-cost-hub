import { createServer } from 'node:http'
import { HOST, PORT as COST_PORT } from './service.mjs'
import { INLINE_PORT } from './inline-server.mjs'
import { getAgyHudPayload } from './agy.mjs'
import { loadConfig } from './collector.mjs'

export const HUD_PORT = 47823
const CACHE_TTL_MS = 600
const UUID_RE = /^[0-9a-f-]{32,36}$/i

function fmtMoney(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return '¥0.00'
  if (n < 0.001) return '¥<0.001'
  if (n < 0.01) return `¥${n.toFixed(3)}`
  if (n < 100) return `¥${n.toFixed(2)}`
  return `¥${Math.round(n)}`
}

function fmtTok(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(Math.round(n))
}

function fmtCache(hitPct) {
  const n = Number(hitPct)
  if (!Number.isFinite(n) || n < 0) return null
  return n >= 99 ? `${n.toFixed(1)}%` : `${Math.round(n)}%`
}

async function fetchJson(url, options, timeoutMs = 2500) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, { ...options, signal: controller.signal, cache: 'no-store' })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

export function buildHudPayload(sessionId, costReport, usageMetric) {
  const key = sessionId ? `agent-session:${sessionId}` : ''
  const session = key ? costReport?.sessions?.[key] : null
  const todayCny = Number(costReport?.today?.costCny ?? 0)
  const sessionTotal = Number(session?.costCny ?? 0)
  const speed = Number.isFinite(usageMetric?.speed) && usageMetric.speed > 0 ? usageMetric.speed : null
  const hitRaw = Number.isFinite(usageMetric?.hit) && usageMetric.hit >= 0 ? usageMetric.hit : Number(session?.hitPct)
  const cacheStr = fmtCache(hitRaw)

  if (!sessionId || (!session && !usageMetric && !(costReport?.today))) {
    return {
      text: '',
      tooltip: '暂无数据',
      session: null,
      today: todayCny,
      ts: Date.now(),
      sessionTotal: 0,
      messages: []
    }
  }

  const parts = []
  if (speed !== null) parts.push(`${speed.toFixed(1)} tok/s`)
  if (cacheStr !== null && (session?.turns?.length || usageMetric)) parts.push(`cache ${cacheStr}`)
  if (sessionTotal > 0 || session?.turns?.length) parts.push(`cost ${fmtMoney(sessionTotal)}`)

  const messages = (Array.isArray(session?.turns) ? session.turns : []).slice(-400).map((turn) => {
    const ts = Number(turn.start || turn.at || 0)
    const endTs = Number(turn.at || ts || 0)
    const steps = Number(turn.callCount || 1)
    const stepText = steps > 1 ? ` · ${steps} 步` : ''
    const tooltip =
      `${fmtTok(turn.input)} in / ${fmtTok(turn.output)} out / ${fmtTok(turn.cacheRead)} 缓存命中${stepText}` +
      (turn.model ? ` · ${turn.model}` : '')
    return {
      id: String(turn.id ?? `ts:${ts}`),
      ts,
      ...(endTs ? { endTs } : {}),
      snippet: typeof turn.snippet === 'string' ? turn.snippet : '',
      text: `cost ${fmtMoney(turn.costCny)}`,
      tooltip
    }
  })

  const tipLines = []
  if (sessionTotal > 0) tipLines.push(`本会话 ${fmtMoney(sessionTotal)}`)
  if (speed !== null) tipLines.push(`输出速度 ${speed.toFixed(1)} tok/s`)
  if (cacheStr !== null && (session?.turns?.length || usageMetric)) tipLines.push(`缓存命中 ${cacheStr}`)
  if (todayCny > 0) tipLines.push(`今日合计 ${fmtMoney(todayCny)}`)

  return {
    text: parts.join(' · '),
    tooltip: tipLines.join('\n') || '暂无数据',
    session: key || null,
    today: todayCny,
    ts: Date.now(),
    sessionTotal,
    messages
  }
}

export function makeHudCompatServer(key) {
  const cache = new Map()
  return createServer((req, res) => {
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-private-network': 'true',
      'cache-control': 'no-store',
      'content-type': 'application/json; charset=utf-8'
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, headers)
      res.end()
      return
    }
    const urlObj = new URL(req.url || '/', `http://${HOST}:${HUD_PORT}`)
    if (urlObj.pathname === '/diag') {
      req.resume()
      req.on('end', () => {
        res.writeHead(204, headers)
        res.end()
      })
      return
    }
    if (urlObj.pathname !== '/cost') {
      res.writeHead(404, headers)
      res.end(JSON.stringify({ error: 'not found' }))
      return
    }
    const rawSession = (urlObj.searchParams.get('session') || '').trim().toLowerCase()
    const sessionId = UUID_RE.test(rawSession) ? rawSession : ''
    if (!sessionId) {
      res.writeHead(200, headers)
      res.end(JSON.stringify(buildHudPayload('', null, null)))
      return
    }
    const now = Date.now()
    const hit = cache.get(sessionId)
    if (hit && now - hit.at < CACHE_TTL_MS) {
      res.writeHead(200, headers)
      res.end(hit.body)
      return
    }
    const agentKey = `agent-session:${sessionId}`
    void Promise.all([
      fetchJson(`http://${HOST}:${COST_PORT}/v1/cost`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Cost-Meter': key },
        body: JSON.stringify({ keys: [agentKey] })
      }),
      // inline-server expects a raw JSON array of keys and returns a matching array.
      fetchJson(`http://${HOST}:${INLINE_PORT}/v1/usage`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Inline-Usage': key },
        body: JSON.stringify([agentKey])
      })
    ]).then(([costReport, usageReport]) => {
      const todayCny = Number(costReport?.today?.costCny ?? 0)
      const agyPayload = getAgyHudPayload(sessionId, loadConfig(), todayCny)
      let payload
      if (agyPayload) {
        payload = agyPayload
      } else {
        const usageMetric = Array.isArray(usageReport) ? usageReport[0] : null
        payload = buildHudPayload(sessionId, costReport, usageMetric)
      }
      const body = JSON.stringify(payload)
      if (cache.size > 64) cache.clear()
      cache.set(sessionId, { at: Date.now(), body })
      res.writeHead(200, headers)
      res.end(body)
    }).catch(() => {
      res.writeHead(200, headers)
      res.end(JSON.stringify(buildHudPayload('', null, null)))
    })
  })
}
