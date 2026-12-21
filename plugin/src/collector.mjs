import { existsSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { scanRecentTurns, createFileScanCache } from './live-usage/scanner.mjs'
import { DEFAULT_CONFIG } from './pricing.mjs'
import { DATA_DIR, CONFIG_PATH, platformAppDataDir } from './local-key.mjs'
import { scanAgyRawTurns } from './agy.mjs'

export const LOCAL_KEY_DIR = DATA_DIR
export { CONFIG_PATH }
export const TURN_LIMITS = Object.freeze({
  maxRecentTurns: 6000,
  maxFilesPerProvider: 64,
  maxTailBytes: 4 * 1024 * 1024
})

const UUID_RE = /[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/ig
const BINDINGS_SQL = `
  SELECT r.session_id AS id,
         r.record_json ->> '$.provider' AS provider,
         link.value ->> '$.handle.provider' AS owner,
         link.value ->> '$.handle.agent' AS agent,
         link.value ->> '$.handle.threadId' AS threadId,
         link.value ->> '$.handle.nativeId' AS nativeId,
         link.value ->> '$.handle.sessionId' AS sessionId
    FROM agent_session_records r
    JOIN json_each(r.record_json, '$.providerHandleChain') AS link
   WHERE json_valid(r.record_json) AND link.type = 'object'
     AND nullif(r.record_json ->> '$.lease.provenHandleLinkId', '') = link.value ->> '$.linkId'
     AND coalesce(r.record_json ->> '$.sessionId', r.session_id) = r.session_id
     AND coalesce(r.record_json ->> '$.location.executionHostId', 'local') = 'local'
     AND coalesce(r.record_json ->> '$.location.wslDistro', '') = ''
   GROUP BY r.session_id HAVING count(*) = 1`

export function lastUuid(value) {
  const matches = String(value ?? '').match(UUID_RE)
  return matches && matches.length ? matches[matches.length - 1].toLowerCase() : null
}

function sessionIdentity(value) {
  const uuid = lastUuid(value)
  if (uuid) return uuid
  const raw = String(value ?? '').trim().toLowerCase()
  return /^local-[a-f0-9]{32,128}$/.test(raw) ? raw : null
}

function positiveNumber(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

function multiplierMap(value) {
  const out = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out
  for (const [key, raw] of Object.entries(value)) {
    const n = Number(raw)
    if (typeof key === 'string' && key.trim() && Number.isFinite(n) && n >= 0) out[key.toLowerCase()] = n
  }
  return out
}

function hostList(value) {
  if (!Array.isArray(value)) return []
  const out = []
  for (const item of value) {
    if (typeof item !== 'string') continue
    const host = item.trim()
    if (/^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,127}$/.test(host) && !out.includes(host)) out.push(host)
    if (out.length >= 8) break
  }
  return out
}

let configCache = { stamp: '', value: null }
const bindingIndexCache = new WeakMap()
let bindingsCache = { stamp: '', rows: [] }

function fileStamp(path) {
  try {
    const st = statSync(path)
    return `${st.mtimeMs}:${st.size}`
  } catch {
    return 'missing'
  }
}

export function loadConfig() {
  const stamp = fileStamp(CONFIG_PATH)
  if (configCache.value && configCache.stamp === stamp) return configCache.value
  const config = {
    exchangeRate: DEFAULT_CONFIG.exchangeRate,
    providerMultipliers: { ...DEFAULT_CONFIG.providerMultipliers },
    modelMultipliers: { ...DEFAULT_CONFIG.modelMultipliers },
    remoteHosts: []
  }
  if (!existsSync(CONFIG_PATH)) {
    configCache = { stamp, value: config }
    return config
  }
  try {
    const raw = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'))
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      config.exchangeRate = positiveNumber(raw.exchangeRate, config.exchangeRate)
      config.providerMultipliers = multiplierMap(raw.providerMultipliers)
      config.modelMultipliers = multiplierMap(raw.modelMultipliers)
      config.remoteHosts = hostList(raw.remoteHosts)
    }
  } catch {
    // Broken optional config falls back to defaults rather than breaking cost collection.
  }
  configCache = { stamp, value: config }
  return config
}

function appDataDir() {
  return platformAppDataDir()
}

function readBindings() {
  const dbPath = join(appDataDir(), 'orca', 'agent-session-domain.db')
  const stamp = fileStamp(dbPath)
  if (bindingsCache.stamp === stamp) return bindingsCache
  if (stamp === 'missing') {
    bindingsCache = { stamp, rows: [] }
    return bindingsCache
  }
  let db
  try {
    db = new DatabaseSync(dbPath, { readOnly: true })
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=250')
    const rows = db.prepare(BINDINGS_SQL).all().map(row => ({
      id: String(row.id ?? ''),
      provider: String(row.provider ?? '').toLowerCase(),
      owner: String(row.owner ?? '').toLowerCase(),
      agent: String(row.agent ?? '').toLowerCase(),
      threadId: row.threadId == null ? null : String(row.threadId),
      nativeId: row.nativeId == null ? null : String(row.nativeId),
      sessionId: row.sessionId == null ? null : String(row.sessionId)
    })).filter(row => row.id)
    bindingsCache = { stamp, rows }
    return bindingsCache
  } catch {
    return { stamp: 'error', rows: [] }
  } finally {
    try { db?.close() } catch {}
  }
}

export function loadBindings() {
  return readBindings().rows
}

function agentFamily(provider) {
  const p = String(provider ?? '').toLowerCase()
  if (p === 'pi' || p === 'dafeiyu' || p === 'lyngpt' || p === 'xingchi') return 'pi'
  if (p === 'codex' || p === 'openai') return 'codex'
  if (p === 'claude' || p === 'anthropic') return 'claude'
  return p
}

function bindingIndex(rows) {
  if (Array.isArray(rows)) {
    const cached = bindingIndexCache.get(rows)
    if (cached) return cached
  }
  const byUuid = new Map()
  for (const row of rows) {
    const candidates = [row.threadId, row.nativeId, row.sessionId]
    const uuids = new Set()
    for (const value of candidates) {
      const id = sessionIdentity(value)
      if (id) uuids.add(id)
    }
    // A handle's threadId can itself be the provider session UUID for Codex.
    for (const id of uuids) {
      const list = byUuid.get(id)
      if (list) list.push(row)
      else byUuid.set(id, [row])
    }
  }
  if (Array.isArray(rows)) bindingIndexCache.set(rows, byUuid)
  return byUuid
}

function aliasesForTurn(turn, bindings, identity = sessionIdentity(turn.sessionId)) {
  if (!identity) return []
  const keys = new Set()
  const provider = String(turn.provider ?? '').toLowerCase()
  const family = agentFamily(provider)
  if (provider) keys.add(`${provider}:${identity}`)
  if (family) keys.add(`${family}:${identity}`)
  for (const row of bindings.get(identity) ?? []) {
    if (row.id) keys.add(`agent-session:${row.id}`)
    const rowProvider = row.provider || row.agent
    if (rowProvider) keys.add(`${rowProvider}:${identity}`)
    if (row.agent) keys.add(`${row.agent}:${identity}`)
  }
  return [...keys].map(key => key.toLowerCase())
}

/**
 * Scan local agent logs and attach every resolvable Orca composer key
 * (agent-session UUID, provider UUID, or agent-family UUID) to each call.
 */
export function collectRawData(options = {}) {
  const now = options.now ?? Date.now()
  const config = options.config ?? loadConfig()
  const cache = options.cache ?? createFileScanCache()
  const scanned = scanRecentTurns({
    home: options.home ?? homedir(),
    cache,
    maxRecentTurns: options.maxRecentTurns ?? TURN_LIMITS.maxRecentTurns,
    maxFilesPerProvider: options.maxFilesPerProvider ?? TURN_LIMITS.maxFilesPerProvider,
    maxTailBytes: options.maxTailBytes ?? TURN_LIMITS.maxTailBytes
  })
  const bindingsResult = options.bindings
    ? { stamp: 'custom', rows: options.bindings }
    : readBindings()
  const agyTurns = options.home ? [] : scanAgyRawTurns(config)
  const agyStamp = agyTurns.length ? `${agyTurns.length}:${agyTurns[agyTurns.length - 1]?.endedAt ?? 0}` : '0'
  const fingerprint = `${scanned.fingerprint ?? ''}|${bindingsResult.stamp}|${agyStamp}|${JSON.stringify(config)}`
  if (options.cached && options.cached.fingerprint === fingerprint) return options.cached
  const bindings = bindingIndex(bindingsResult.rows)
  const aliasCache = new Map()
  const rawTurns = (scanned.turns || []).map(turn => {
    const provider = String(turn.provider ?? agentFamily(turn.provider) ?? 'unknown').toLowerCase()
    const identity = sessionIdentity(turn.sessionId)
    const aliasKey = `${provider}|${identity ?? ''}`
    let keys = aliasCache.get(aliasKey)
    if (!keys) {
      keys = aliasesForTurn(turn, bindings, identity)
      aliasCache.set(aliasKey, keys)
    }
    return {
      ...turn,
      provider,
      sessionUuid: lastUuid(turn.sessionId),
      keys
    }
  })
  for (const turn of agyTurns) rawTurns.push(turn)
  return { now, config, rawTurns, fingerprint }
}
