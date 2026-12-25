import { createServer } from 'node:http'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createFileScanCache, scanRecentTurns } from './live-usage/scanner.mjs'
import { loadBindingRows, mapSessionsFromRows } from './inline-binding.mjs'
import { project, validKeys } from './inline-protocol.mjs'
import { collectRemoteTurns } from './remote.mjs'
import { loadConfig } from './collector.mjs'
import { platformAppDataDir } from './local-key.mjs'

let lastScan = 0
let index
let lastIndexFingerprint = ''
let remoteMetrics = Object.create(null)
let remoteLoading = false
let lastUsageRequestAt = 0

export function getLastUsageRequestAt() {
  return lastUsageRequestAt
}
const cache = createFileScanCache()
const address = '127.0.0.1'
export const INLINE_PORT = 61235
const dbPath = join(platformAppDataDir(), 'orca', 'agent-session-domain.db')
let cachedBindingStamp = ''
let cachedBindingRows = null

function dbStamp() {
  try {
    const st = statSync(dbPath)
    return `${st.mtimeMs}:${st.size}`
  } catch {
    return 'missing'
  }
}

function bindingRowsFor(stamp) {
  if (cachedBindingRows !== null && cachedBindingStamp === stamp) return cachedBindingRows
  if (stamp === 'missing') {
    cachedBindingStamp = stamp
    cachedBindingRows = []
    return cachedBindingRows
  }
  let db
  try {
    db = new DatabaseSync(dbPath, { readOnly: true })
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=250')
    cachedBindingRows = loadBindingRows(db)
    cachedBindingStamp = stamp
    return cachedBindingRows
  } catch {
    return cachedBindingRows ?? []
  } finally {
    try { db?.close() } catch {}
  }
}

function readRemoteHosts() {
  try {
    const config = loadConfig()
    return Array.isArray(config.remoteHosts)
      ? config.remoteHosts.filter(h => typeof h === 'string' && h.trim()).map(h => h.trim()).slice(0, 8)
      : []
  } catch {
    return []
  }
}

export async function refreshRemote() {
  if (remoteLoading) return
  const hosts = readRemoteHosts()
  if (!hosts.length) {
    remoteMetrics = Object.create(null)
    return
  }
  remoteLoading = true
  try {
    const turns = await collectRemoteTurns(hosts, { maxRecentTurns: 2400, maxFilesPerProvider: 24, maxTailBytes: 1024 * 1024 })
    turns.sort((a, b) => (b.endedAt ?? 0) - (a.endedAt ?? 0))
    const map = Object.create(null)
    for (const turn of turns) {
      if (turn.turnComplete === false) continue
      for (const key of turn.keys || []) {
        if (typeof key !== 'string') continue
        const lower = key.toLowerCase()
        if (!(lower in map)) map[lower] = turn
      }
    }
    remoteMetrics = map
  } catch {
    // Keep the last successful remote snapshot when SSH is temporarily unavailable.
  } finally {
    remoteLoading = false
  }
}

function providerFamily(provider, id) {
  // Pi sessions may use a custom model provider name (e.g. a gateway alias),
  // but Orca's session bindings key them under the 'pi' agent family.
  if (typeof id === 'string' && id.startsWith('pi:')) return 'pi'
  const p = String(provider ?? '').toLowerCase()
  if (p === 'pi') return 'pi'
  if (p === 'codex' || p === 'openai') return 'codex'
  if (p === 'claude' || p === 'anthropic') return 'claude'
  return p
}

function sample() {
  if (!index || Date.now() - lastScan >= 1350) {
    const scanned = scanRecentTurns({
      cache, maxRecentTurns: 4000, maxFilesPerProvider: 64, maxTailBytes: 1024 * 1024
    })
    const stamp = dbStamp()
    const fingerprint = `${scanned.fingerprint ?? ''}|${stamp}`
    if (!index || fingerprint !== lastIndexFingerprint) {
      const rows = bindingRowsFor(stamp)
      // The shared scanner keeps Pi's original channel name for pricing/breakdown.
      // cost breakdowns; Inline Usage's binding table keys on the agent family.
      const completed = scanned.turns
        .filter(turn => turn.turnComplete !== false)
        .map(turn => ({ ...turn, provider: providerFamily(turn.provider, turn.id) }))
      index = mapSessionsFromRows(rows, completed)
      lastIndexFingerprint = fingerprint
    }
    lastScan = Date.now()
  }
  return Object.assign(Object.create(null), index, remoteMetrics)
}

export function makeUsageServer(key, getIndex = sample, localPort = INLINE_PORT) {
  if (!/^[a-f0-9]{64}$/.test(key)) throw Error('Invalid local configuration')
  return createServer({ requestTimeout: 5000, headersTimeout: 5000, maxHeaderSize: 4096 }, async (req, res) => {
    const end = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(data === undefined ? undefined : JSON.stringify(data))
    }
    if (req.headers.host !== address + ':' + localPort || req.url !== '/v1/usage' ||
        (req.headers.origin && req.headers.origin !== 'null')) return end(403)
    res.setHeader('Access-Control-Allow-Origin', 'null')
    if (req.method === 'OPTIONS') {
      res.setHeader('Access-Control-Allow-Headers', 'content-type, x-inline-usage')
      res.setHeader('Access-Control-Allow-Methods', 'POST')
      res.setHeader('Access-Control-Max-Age', '600')
      return end(204)
    }
    if (req.method !== 'POST' || req.headers['x-inline-usage'] !== key) return end(403)
    lastUsageRequestAt = Date.now()
    let keys
    try {
      let body = ''
      for await (const chunk of req) {
        body += chunk
        if (body.length > 4096) return end(413)
      }
      keys = JSON.parse(body)
      if (!validKeys(keys)) return end(400)
    } catch { return end(400) }
    try {
      const current = getIndex()
      end(200, keys.map(k => project(current[k] ?? current[String(k).toLowerCase()])))
    } catch { end(503) }
  })
}
