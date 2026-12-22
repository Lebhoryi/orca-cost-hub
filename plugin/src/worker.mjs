import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureLocalKey, HOST, PORT, SERVICE_VERSION } from './service.mjs'
import { makeUsageServer, refreshRemote, INLINE_PORT } from './inline-server.mjs'
import { makeHudCompatServer, HUD_PORT } from './hud-compat.mjs'
import {
  applyHostPatch,
  detectPatchStatus,
  maybePromptOnActivate,
  saveConsent,
  showNativeConsentDialog
} from './host-patch.mjs'

export { makeServer, PORT, HOST } from './service.mjs'
export { makeUsageServer } from './inline-server.mjs'
export { ensureLocalKey } from './service.mjs'

const STATUS_INTERVAL_MS = 15_000
const SERVICE_PATH = join(dirname(fileURLToPath(import.meta.url)), 'service.mjs')
const SPAWN_COOLDOWN_MS = 2500
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

let activeTimer = null
let remoteTimer = null
let inlineServer = null
let hudCompatServer = null
let lastSpawnAt = 0
let ensuredOnce = false

function formatMoney(value, digits = 2) {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return '¥—'
  return '¥' + n.toFixed(digits)
}

export function formatStatus(report) {
  const today = report?.today ?? {}
  const cost = Number(today?.costCny)
  const text = Number.isFinite(cost) ? `今日 ${formatMoney(cost, 2)}` : '今日 ¥—'
  const lines = []
  lines.push(`本机今日消费 ≈ ${formatMoney(cost, 4)} · 命中 ${Number(today?.hitPct || 0).toFixed(1)}% · ${Number(today?.turns || 0)} 次调用`)
  const providers = new Map()
  for (const row of Array.isArray(today?.breakdown) ? today.breakdown : []) {
    const name = String(row?.provider || 'unknown')
    const item = providers.get(name) || { name, costCny: 0, priced: false }
    item.costCny += Number(row?.costCny) || 0
    item.priced = item.priced || row?.priced !== false
    providers.set(name, item)
  }
  const parts = [...providers.values()]
    .sort((a, b) => b.costCny - a.costCny)
    .slice(0, 3)
    .map(item => `${item.name} ${item.priced ? formatMoney(item.costCny, 2) : '未定价'}`)
  if (parts.length) {
    lines.push(parts.join(' · ') + (providers.size > 3 ? ` · 另 ${providers.size - 3} 个` : ''))
  }
  return { text, tooltip: lines.join('\n'), tone: Number.isFinite(cost) && cost > 0 ? 'accent' : 'neutral' }
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    return await fetch(url, { ...options, signal: controller.signal, cache: 'no-store' })
  } finally {
    clearTimeout(timer)
  }
}

async function serviceHealth(timeoutMs = 900) {
  try {
    const response = await fetchWithTimeout(`http://${HOST}:${PORT}/v1/health`, {
      method: 'GET',
      headers: { Accept: 'application/json' }
    }, timeoutMs)
    if (!response.ok) return null
    const data = await response.json()
    return data && data.ok === true ? data : null
  } catch {
    return null
  }
}

async function serviceRequest(key, keys, timeoutMs = 4500) {
  const response = await fetchWithTimeout(`http://${HOST}:${PORT}/v1/cost`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Cost-Meter': key },
    body: JSON.stringify({ keys })
  }, timeoutMs)
  if (!response.ok) throw new Error('service http ' + response.status)
  const data = await response.json()
  if (!data || typeof data !== 'object' || !data.sessions || typeof data.sessions !== 'object') {
    throw new Error('invalid service response')
  }
  return data
}

export function resolveServiceExecutable(execPath = process.execPath, env = process.env, platform = process.platform) {
  const isOrcaRuntime = /orca-runtime(?:\.exe)?$/i.test(execPath)
  if (!isOrcaRuntime) {
    return { cmd: execPath, env: { ...env, ELECTRON_RUN_AS_NODE: '1' } }
  }
  const exeName = platform === 'win32' ? 'node.exe' : 'node'
  const candidates = []
  if (platform !== 'win32') {
    candidates.push('/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node')
  }
  const pathDirs = String(env.PATH || env.Path || '').split(delimiter).filter(Boolean)
  for (const dir of pathDirs) {
    candidates.push(join(dir, exeName))
  }
  for (const candidate of candidates) {
    if (existsSync(candidate)) return { cmd: candidate, env: { ...env } }
  }
  return { cmd: exeName, env: { ...env } }
}

function spawnService() {
  try {
    const { cmd, env } = resolveServiceExecutable()
    const child = spawn(cmd, [SERVICE_PATH, '--watch-pid', String(process.ppid)], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env
    })
    child.on('error', () => {})
    child.unref()
    return true
  } catch {
    return false
  }
}

async function ensureService(timeoutMs = 3500) {
  const health = await serviceHealth()
  if (health?.version === SERVICE_VERSION) return true
  if (health && health.version !== SERVICE_VERSION && Number.isInteger(health.pid) && health.pid > 0 && health.pid !== process.pid) {
    try { process.kill(health.pid) } catch {}
  }
  const now = Date.now()
  if (!ensuredOnce || now - lastSpawnAt >= SPAWN_COOLDOWN_MS) {
    lastSpawnAt = now
    ensuredOnce = true
    spawnService()
  }
  const deadline = Date.now() + Math.max(900, timeoutMs)
  while (Date.now() < deadline) {
    await sleep(140)
    const current = await serviceHealth()
    if (current?.version === SERVICE_VERSION) return true
  }
  return false
}

function startInlineServer(orca) {
  return new Promise(async resolve => {
    try {
      const key = ensureLocalKey()
      const server = makeUsageServer(key, undefined, INLINE_PORT)
      server.once('error', error => {
        orca.log?.(`[usage-suite] inline server failed: ${error?.code || error?.message || String(error)}`)
        resolve(false)
      })
      server.listen(INLINE_PORT, '127.0.0.1', () => {
        inlineServer = server
        void refreshRemote()
        remoteTimer = setInterval(() => { void refreshRemote() }, 10_000)
        if (typeof remoteTimer.unref === 'function') remoteTimer.unref()
        resolve(true)
      })
    } catch (error) {
      orca.log?.(`[usage-suite] inline server init failed: ${error?.message || String(error)}`)
      resolve(false)
    }
  })
}

function startHudCompatServer(orca) {
  if (hudCompatServer) return
  try {
    const key = ensureLocalKey()
    const server = makeHudCompatServer(key)
    server.once('error', error => {
      orca.log?.(`[usage-suite] hud compat server failed on ${HUD_PORT}: ${error?.code || error?.message || String(error)}`)
    })
    server.listen(HUD_PORT, '127.0.0.1', () => {
      hudCompatServer = server
      orca.log?.(`[usage-suite] hud compat server listening on 127.0.0.1:${HUD_PORT}`)
    })
  } catch (error) {
    orca.log?.(`[usage-suite] hud compat init failed: ${error?.message || String(error)}`)
  }
}

export default async function activate(orca) {
  const costHealth = async (visible, text, tooltip, tone = 'neutral') => {
    try {
      await orca.host.call('statusBar.update', {
        id: 'today-cost', visible, text, tone, tooltip
      })
    } catch (error) {
      orca.log?.(`[usage-suite] statusBar.update failed: ${error?.message || String(error)}`)
    }
  }

  let key = null
  let lastReport = null

  const fetchReport = async () => {
    if (!key) throw new Error('local key unavailable')
    try {
      const report = await serviceRequest(key, [])
      lastReport = report
      return report
    } catch {
      if (!(await ensureService())) throw new Error('local service unavailable')
      const report = await serviceRequest(key, [])
      lastReport = report
      return report
    }
  }

  function publicPatchStatus() {
    const s = detectPatchStatus()
    return {
      platform: s.platform,
      supported: s.supported,
      installed: s.installed,
      available: s.available,
      decision: s.decision
    }
  }

  if (orca.commands?.register) {
    orca.commands.register('cost.openPanel', async () => {
      try {
        await orca.host.call('panels.open', { id: 'cost-hud' })
      } catch {
        // Panel toggle fallback is harmless if host API differs.
      }
    })
    orca.commands.register('cost.patch', async () => {
      const status = detectPatchStatus()
      if (status.installed) return '聊天界面内联补丁已安装。'
      if (!status.supported) return `当前平台（${status.platform}）暂不支持自动应用界面补丁。`
      if (!status.available) {
        return '未找到本地补丁脚本（host-patch/relaunch.sh 或 setup.mjs）。请克隆完整仓库后手动执行。'
      }
      const choice = await showNativeConsentDialog()
      if (choice === 'allowed') {
        saveConsent('allowed')
        const result = await applyHostPatch({ status })
        return result.message
      }
      if (choice === 'declined') {
        saveConsent('declined')
        return '已选择暂不修改 Orca 客户端文件。'
      }
      return '已取消操作。'
    })
  }
  if (orca.panels?.handle) {
    orca.panels.handle('cost.snapshot', async () => {
      try {
        return await fetchReport()
      } catch (error) {
        if (lastReport) return lastReport
        throw error
      }
    })
    orca.panels.handle('cost.patch.status', async () => publicPatchStatus())
    orca.panels.handle('cost.patch.allow', async () => {
      const status = detectPatchStatus()
      saveConsent('allowed')
      const result = await applyHostPatch({ status })
      return { ...result, status: publicPatchStatus() }
    })
    orca.panels.handle('cost.patch.decline', async () => {
      saveConsent('declined')
      return { ok: true, message: '已选择暂不修改 Orca 客户端文件。', status: publicPatchStatus() }
    })
  }

  // Start both halves independently so one failing never hides the other.
  void startInlineServer(orca)
  startHudCompatServer(orca)
  // Ask once (non-blocking) if the optional client patch is not yet installed.
  void maybePromptOnActivate(orca)

  try {
    key = ensureLocalKey()
  } catch (error) {
    orca.log?.(`[usage-suite] local key failed: ${error?.message || String(error)}`)
    await costHealth(true, '今日 ¥—', '消费统计初始化失败', 'warning')
    return
  }

  let lastStatusSerial = ''
  let lastErrorSerial = ''
  const refreshStatus = async () => {
    try {
      const report = await fetchReport()
      lastErrorSerial = ''
      const status = formatStatus(report)
      const serial = status.text + '\n' + status.tooltip
      if (serial === lastStatusSerial) return
      lastStatusSerial = serial
      await orca.host.call('statusBar.update', {
        id: 'today-cost',
        visible: true,
        text: status.text,
        tone: status.tone === 'warning' ? 'warning' : 'neutral',
        tooltip: status.tooltip
      })
    } catch (error) {
      const message = error?.name === 'AbortError' ? 'request timeout' : (error?.message || String(error))
      if (lastErrorSerial !== message) {
        lastErrorSerial = message
        orca.log?.(`[usage-suite] status refresh failed: ${message}`)
        await costHealth(true, '今日 ¥—', `消费统计暂不可用: ${message}`, 'warning')
      }
    }
  }

  const ready = await ensureService(4000)
  if (ready) {
    orca.log?.(`[usage-suite] cost service ready on ${HOST}:${PORT}`)
    await refreshStatus()
  } else {
    orca.log?.('[usage-suite] local cost service failed to start')
    await costHealth(true, '今日 ¥—', '消费统计服务启动失败', 'warning')
  }
  activeTimer = setInterval(() => { void refreshStatus() }, STATUS_INTERVAL_MS)
  if (typeof activeTimer.unref === 'function') activeTimer.unref()
}

export function deactivate() {
  if (activeTimer) {
    clearInterval(activeTimer)
    activeTimer = null
  }
  if (remoteTimer) {
    clearInterval(remoteTimer)
    remoteTimer = null
  }
  if (inlineServer) {
    inlineServer.close()
    inlineServer.closeAllConnections?.()
    inlineServer = null
  }
  if (hudCompatServer) {
    hudCompatServer.close()
    hudCompatServer.closeAllConnections?.()
    hudCompatServer = null
  }
  // The detached loopback cost service intentionally stays alive so renderer
  // rows survive an Orca worker recycle. It watches the Orca main process and
  // exits once Orca itself is gone.
}
