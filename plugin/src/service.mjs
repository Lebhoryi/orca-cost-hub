import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, writeFileSync, appendFileSync, unlinkSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { buildReport } from './aggregate.mjs'
import { collectRawData, loadConfig, LOCAL_KEY_DIR, TURN_LIMITS } from './collector.mjs'
import { collectRemoteTurns } from './remote.mjs'
import { createFileScanCache } from './live-usage/scanner.mjs'
import { validateKeys } from './protocol.mjs'
import { ensureLocalKey } from './local-key.mjs'

export { ensureLocalKey }

export const PORT = 61236
export const HOST = '127.0.0.1'
export const SERVICE_VERSION = '2026-12-21.3'

const RAW_CACHE_MS = 700
const REMOTE_REFRESH_MS = 10_000
const PID_PATH = join(LOCAL_KEY_DIR, 'service.pid')
const LOG_PATH = join(LOCAL_KEY_DIR, 'service.log')

function appendServiceLog(message) {
  try {
    mkdirSync(LOCAL_KEY_DIR, { recursive: true })
    appendFileSync(LOG_PATH, `${new Date().toISOString()} ${message}\n`)
  } catch {
    // Logging must never take the local cost service down.
  }
}

export function makeServer(key, getRaw, localPort = PORT, onReport = null, getReport = null) {
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('Invalid local key')
  let server
  const boundHost = () => `${HOST}:${server?.address()?.port ?? localPort}`
  server = createServer({ requestTimeout: 5000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (req, res) => {
    const end = (status, data, extra = {}) => {
      if (res.writableEnded) return
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra })
      res.end(data === undefined ? undefined : JSON.stringify(data))
    }
    const url = (req.url || '').split('?')[0]
    const origin = req.headers.origin
    const host = req.headers.host
    if (host !== boundHost()) return end(403)
    if (origin !== undefined && origin !== 'null') return end(403)
    if (url === '/v1/health') {
      if (req.method !== 'GET') return end(405, undefined, { Allow: 'GET' })
      return end(200, { ok: true, version: SERVICE_VERSION, pid: process.pid })
    }
    const cors = {
      'Access-Control-Allow-Origin': 'null',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Cost-Meter',
      'Cache-Control': 'no-store',
      Vary: 'Origin'
    }
    if (req.method === 'OPTIONS') {
      return end(204, undefined, cors)
    }
    if (url !== '/v1/cost') return end(404)
    if (req.method !== 'POST') return end(405, undefined, { Allow: 'POST, OPTIONS', ...cors })
    if (req.headers['x-cost-meter'] !== key) return end(403)
    let raw = ''
    try {
      for await (const chunk of req) {
        raw += chunk
        if (Buffer.byteLength(raw) > 65536) return end(413)
      }
    } catch {
      return end(400)
    }
    let keys
    try {
      const parsed = JSON.parse(raw)
      keys = parsed?.keys
      if (!validateKeys(keys)) return end(400)
    } catch {
      return end(400)
    }
    try {
      const now = Date.now()
      const data = await getRaw()
      const report = typeof getReport === 'function'
        ? await getReport(keys, now, data)
        : buildReport(data.rawTurns, keys, now, data.config)
      if (typeof onReport === 'function') {
        try { onReport(report) } catch {}
      }
      end(200, report, cors)
    } catch {
      end(503)
    }
  })
  return server
}

export function createCostService() {
  const cache = createFileScanCache()
  let rawCache = { at: 0, data: null }
  let lastLocalData = null
  const remoteCache = { at: 0, loading: false, turns: [] }
  const reportCache = new Map()
  let remoteLoggedError = ''

  const refreshRemote = async () => {
    if (remoteCache.loading) return
    const config = loadConfig()
    const hosts = config.remoteHosts || []
    if (!hosts.length) {
      remoteCache.turns = []
      remoteCache.at = Date.now()
      return
    }
    remoteCache.loading = true
    try {
      remoteCache.turns = await collectRemoteTurns(hosts, TURN_LIMITS)
      remoteCache.at = Date.now()
      remoteLoggedError = ''
    } catch (error) {
      const message = error?.message || String(error)
      remoteCache.at = Date.now()
      if (remoteLoggedError !== message) {
        remoteLoggedError = message
        appendServiceLog(`remote scan failed: ${message}`)
      }
    } finally {
      remoteCache.loading = false
      rawCache.at = 0
    }
  }

  const getRaw = async () => {
    const now = Date.now()
    if (rawCache.data && now - rawCache.at < RAW_CACHE_MS) return rawCache.data
    const config = loadConfig()
    const remoteHosts = config.remoteHosts || []
    if (!remoteHosts.length) {
      // Remote collection disabled: drop any previously cached remote turns immediately.
      if (remoteCache.turns.length) rawCache.at = 0
      remoteCache.turns = []
    } else if (!remoteCache.loading && now - remoteCache.at >= REMOTE_REFRESH_MS) {
      void refreshRemote()
    }
    const local = collectRawData({ cache, now, config, cached: lastLocalData })
    lastLocalData = local
    const rawTurns = remoteCache.turns.length ? [...local.rawTurns, ...remoteCache.turns] : local.rawTurns
    const data = rawTurns === local.rawTurns && rawCache.data?.fingerprint === local.fingerprint
      ? rawCache.data
      : { ...local, rawTurns }
    rawCache = { at: Date.now(), data }
    return data
  }

  const localDay = ms => {
    const d = new Date(ms)
    const p = n => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
  }

  const getReport = async (keys, now = Date.now(), rawData = null) => {
    const data = rawData ?? (await getRaw())
    const fingerprint = `${data.fingerprint || ''}|${remoteCache.turns.length}:${remoteCache.at}`
    const cacheKey = JSON.stringify(keys) + '|' + localDay(now)
    if (data.fingerprint) {
      const hit = reportCache.get(cacheKey)
      if (hit && hit.fingerprint === fingerprint) return { ...hit.report, now }
    }
    const report = buildReport(data.rawTurns, keys, now, data.config)
    if (data.fingerprint) {
      if (reportCache.size >= 8) reportCache.delete(reportCache.keys().next().value)
      reportCache.set(cacheKey, { fingerprint, report })
    }
    return report
  }

  return { getRaw, getReport }
}

function cleanupPidFile() {
  try {
    if (existsSync(PID_PATH) && readFileSync(PID_PATH, 'utf8').trim() === String(process.pid)) unlinkSync(PID_PATH)
  } catch {}
}

function watchParentProcess() {
  const index = process.argv.indexOf('--watch-pid')
  const pid = Number(process.argv[index + 1])
  if (index < 0 || !Number.isSafeInteger(pid) || pid <= 0) return
  const timer = setInterval(() => {
    try {
      process.kill(pid, 0)
    } catch (error) {
      if (error?.code === 'ESRCH') process.exit(0)
    }
  }, 15_000)
  if (typeof timer.unref === 'function') timer.unref()
}

export async function startService() {
  const key = ensureLocalKey()
  const service = createCostService()
  const server = makeServer(key, service.getRaw, PORT, null, service.getReport)
  await new Promise((resolveStart, rejectStart) => {
    const onError = error => {
      server.off('listening', onListening)
      rejectStart(error)
    }
    const onListening = () => {
      server.off('error', onError)
      resolveStart()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(PORT, HOST)
  })
  try {
    mkdirSync(LOCAL_KEY_DIR, { recursive: true })
    writeFileSync(PID_PATH, String(process.pid))
  } catch {}
  appendServiceLog(`listening on ${HOST}:${PORT} pid=${process.pid} version=${SERVICE_VERSION}`)
  watchParentProcess()
  const shutdown = () => {
    cleanupPidFile()
    server.close(() => process.exit(0))
    setTimeout(() => process.exit(0), 500).unref?.()
  }
  process.on('SIGTERM', shutdown)
  process.on('SIGINT', shutdown)
  process.on('exit', cleanupPidFile)
}

function isMainModule() {
  if (!process.argv[1]) return false
  const current = resolve(process.argv[1])
  const self = fileURLToPath(import.meta.url)
  return process.platform === 'win32'
    ? current.toLowerCase() === self.toLowerCase()
    : current === self
}

if (isMainModule()) {
  startService().catch(error => {
    if (error?.code === 'EADDRINUSE') {
      // Another healthy service instance already owns the loopback port.
      process.exit(0)
    }
    appendServiceLog(`startup failed: ${error?.stack || error?.message || String(error)}`)
    process.exit(1)
  })
}
