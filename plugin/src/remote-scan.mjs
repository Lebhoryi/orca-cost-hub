#!/usr/bin/env node
// Remote helper for Orca Cost Meter. Runs on an SSH host with Node >= 24.
// It mirrors the local collector's parsing but reads the remote Orca DB so
// remote chat panes (agent-session UUIDs) map to their provider sessions.
import { DatabaseSync } from 'node:sqlite'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { scanRecentTurns, createFileScanCache } from './scanner.mjs'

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

function lastUuid(value) {
  const matches = String(value ?? '').match(UUID_RE)
  return matches && matches.length ? matches[matches.length - 1].toLowerCase() : null
}

function sessionIdentity(value) {
  const uuid = lastUuid(value)
  if (uuid) return uuid
  const raw = String(value ?? '').trim().toLowerCase()
  return /^local-[a-f0-9]{32,128}$/.test(raw) ? raw : null
}

function family(provider) {
  const p = String(provider ?? '').toLowerCase()
  if (p === 'pi' || p === 'dafeiyu' || p === 'lyngpt' || p === 'xingchi') return 'pi'
  if (p === 'codex' || p === 'openai') return 'codex'
  if (p === 'claude' || p === 'anthropic') return 'claude'
  return p
}

function loadBindings() {
  const home = homedir()
  const candidates = [
    process.env.ORCA_DOMAIN_DB,
    join(home, '.orca', 'agent-session-domain.db'),
    join(home, '.config', 'orca', 'agent-session-domain.db'),
    join(home, '.local', 'share', 'orca', 'agent-session-domain.db')
  ].filter(Boolean)
  const path = candidates.find(candidate => existsSync(candidate))
  if (!path) return new Map()
  let db
  try {
    db = new DatabaseSync(path, { readOnly: true })
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=250')
    const rows = db.prepare(BINDINGS_SQL).all()
    const map = new Map()
    for (const row of rows) {
      if (!row.id) continue
      const ids = new Set()
      for (const value of [row.threadId, row.nativeId, row.sessionId]) {
        const id = sessionIdentity(value)
        if (id) ids.add(id)
      }
      for (const id of ids) {
        const list = map.get(id)
        if (list) list.push(row)
        else map.set(id, [row])
      }
    }
    return map
  } catch {
    return new Map()
  } finally {
    try { db?.close() } catch {}
  }
}

function aliasesFor(turn, bindings) {
  const identity = sessionIdentity(turn.sessionId)
  if (!identity) return []
  const keys = new Set()
  const provider = String(turn.provider ?? 'unknown').toLowerCase()
  const group = family(provider)
  keys.add(`${provider}:${identity}`)
  if (group) keys.add(`${group}:${identity}`)
  for (const row of bindings.get(identity) || []) {
    if (row.id) keys.add(`agent-session:${row.id}`)
    const rowProvider = String(row.provider || row.agent || '').toLowerCase()
    const rowAgent = String(row.agent || '').toLowerCase()
    if (rowProvider) keys.add(`${rowProvider}:${identity}`)
    if (rowAgent) keys.add(`${rowAgent}:${identity}`)
  }
  return [...keys].map(k => k.toLowerCase())
}

const maxTurns = Number(process.argv[2]) || 6000
const maxFiles = Number(process.argv[3]) || 64
const maxTailBytes = Number(process.argv[4]) || 4 * 1024 * 1024
const bindings = loadBindings()
const scanned = scanRecentTurns({
  home: homedir(),
  cache: createFileScanCache(),
  maxRecentTurns: maxTurns,
  maxFilesPerProvider: maxFiles,
  maxTailBytes
})
const out = (scanned.turns || []).map(turn => {
  const uuid = lastUuid(turn.sessionId)
  return {
    id: turn.id,
    provider: String(turn.provider ?? 'unknown').toLowerCase(),
    sessionId: turn.sessionId,
    sessionUuid: uuid,
    model: turn.model ?? null,
    inputTokens: turn.inputTokens ?? 0,
    cacheReadTokens: turn.cacheReadTokens ?? 0,
    cacheWriteTokens: turn.cacheWriteTokens ?? 0,
    outputTokens: turn.outputTokens ?? 0,
    reasoningTokens: turn.reasoningTokens ?? 0,
    tokensPerSecond: turn.tokensPerSecond ?? null,
    ttftMs: turn.ttftMs ?? null,
    decodeMs: turn.decodeMs ?? null,
    durationMs: turn.durationMs ?? null,
    endedAt: turn.endedAt ?? 0,
    stopReason: turn.stopReason ?? null,
    turnComplete: turn.turnComplete,
    turnId: turn.turnId ?? null,
    hitPct: turn.hitPct ?? 0,
    keys: aliasesFor(turn, bindings)
  }
})
process.stdout.write(JSON.stringify(out))
