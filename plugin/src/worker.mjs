import { execFile, spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureLocalKey, HOST, PORT, SERVICE_VERSION } from './service.mjs'
import { makeUsageServer, refreshRemote, INLINE_PORT, getLastUsageRequestAt } from './inline-server.mjs'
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
const PATCH_WATCH_INTERVAL_MS = 15_000
const RELOAD_CHECK_DELAY_MS = 6000
const SERVICE_PATH = join(dirname(fileURLToPath(import.meta.url)), 'service.mjs')
const SPAWN_COOLDOWN_MS = 2500
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

let activeTimer = null
let remoteTimer = null
let inlineServer = null
let hudCompatServer = null
let patchWatchTimer = null
let patchReloadTimer = null
let patchBusy = false
let lastSpawnAt = 0
let ensuredOnce = false

function reloadOrcaWindow() {
  if (process.platform !== 'win32') return Promise.resolve('unsupported-platform')
  // WScript.Shell AppActivate/SendKeys returns success even when the keys never
  // reach the Orca window. Bring Orca to the foreground explicitly, verify it is
  // really the foreground window, send Ctrl+Shift+R via keybd_event and then
  // restore the previous foreground window.
  const script = `$ErrorActionPreference = 'SilentlyContinue'
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class OrcaReloadKey {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
}
"@
$prev = [OrcaReloadKey]::GetForegroundWindow()
$p = Get-Process Orca | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { Write-Output 'no-window'; exit 0 }
$h = $p.MainWindowHandle
[OrcaReloadKey]::keybd_event(0x12, 0, 0, [UIntPtr]::Zero)
[OrcaReloadKey]::keybd_event(0x12, 0, 2, [UIntPtr]::Zero)
[OrcaReloadKey]::ShowWindow($h, 9) | Out-Null
[OrcaReloadKey]::SetForegroundWindow($h) | Out-Null
Start-Sleep -Milliseconds 250
if ([OrcaReloadKey]::GetForegroundWindow() -ne $h) { Write-Output 'focus-failed'; exit 0 }
[OrcaReloadKey]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)
[OrcaReloadKey]::keybd_event(0x10, 0, 0, [UIntPtr]::Zero)
[OrcaReloadKey]::keybd_event(0x52, 0, 0, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 60
[OrcaReloadKey]::keybd_event(0x52, 0, 2, [UIntPtr]::Zero)
[OrcaReloadKey]::keybd_event(0x10, 0, 2, [UIntPtr]::Zero)
[OrcaReloadKey]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)
Start-Sleep -Milliseconds 250
if ($prev -ne [IntPtr]::Zero -and $prev -ne $h) { [OrcaReloadKey]::SetForegroundWindow($prev) | Out-Null }
Write-Output 'sent'`
  return new Promise(resolve => {
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      timeout: 12_000, windowsHide: true
    }, (error, stdout) => {
      if (error) resolve('error: ' + (error.message || String(error)))
      else resolve(String(stdout || '').trim() || 'unknown')
    })
  })
}

async function reloadRendererAndVerify(orca, appliedAt) {
  for (let attempt = 1; attempt <= 2; attempt++) {
    const baseline = Date.now()
    const result = await reloadOrcaWindow()
    orca.log?.(`[usage-suite] renderer auto reload attempt ${attempt}: ${result}`)
    if (result !== 'sent') {
      if (result === 'unsupported-platform' || result === 'no-window') return false
      await sleep(1500)
      continue
    }
    await sleep(4000)
    if (getLastUsageRequestAt() >= baseline - 500) {
      orca.log?.('[usage-suite] renderer reload confirmed; inline usage is polling')
      return true
    }
    // The reload was sent but no chat composer is mounted right now (the user
    // may be on another view); don't reload twice, just nudge once.
    break
  }
  if (getLastUsageRequestAt() >= appliedAt - 500) return true
  orca.log?.('[usage-suite] renderer auto reload unconfirmed')
  try {
    await orca.host?.call?.('notifications.show', {
      title: 'Orca Cost Hub 界面补丁已更新',
      body: '聊天界面内联费用尚未刷新时，请按 Ctrl+Shift+R 重载 Orca 界面。'
    })
  } catch {}
  return false
}

function scheduleRendererReload(orca, appliedAt) {
  if (patchReloadTimer) return
  patchReloadTimer = setTimeout(async () => {
    patchReloadTimer = null
    try {
      if (getLastUsageRequestAt() >= appliedAt - 500) {
        orca.log?.('[usage-suite] renderer already loaded patched bundle')
        return
      }
      await reloadRendererAndVerify(orca, appliedAt)
    } catch (error) {
      orca.log?.(`[usage-suite] renderer auto reload failed: ${error?.message || String(error)}`)
    }
  }, RELOAD_CHECK_DELAY_MS)
  patchReloadTimer.unref?.()
}

async function autoApplyPatch(orca, source) {
  if (patchBusy) return
  patchBusy = true
  try {
    const status = detectPatchStatus()
    if (status.installed || !status.supported || !status.available || status.decision !== 'allowed') return
    const appliedAt = Date.now()
    const result = await applyHostPatch({ status })
    orca.log?.(`[usage-suite] auto re-applied host patch (${source}): ${result.message}`)
    if (result.ok && !result.alreadyInstalled) scheduleRendererReload(orca, appliedAt)
  } catch (error) {
    orca.log?.(`[usage-suite] auto patch failed: ${error?.message || String(error)}`)
  } finally {
    patchBusy = false
  }
}

function startPatchWatch(orca) {
  if (patchWatchTimer) return
  void autoApplyPatch(orca, 'watch-start')
  patchWatchTimer = setInterval(() => { void autoApplyPatch(orca, 'watch') }, PATCH_WATCH_INTERVAL_MS)
  patchWatchTimer.unref?.()
}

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

function spawnService() {
  try {
    const child = spawn(process.execPath, [SERVICE_PATH, '--watch-pid', String(process.ppid)], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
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
        const appliedAt = Date.now()
        const result = await applyHostPatch({ status })
        if (result.ok && !result.alreadyInstalled) scheduleRendererReload(orca, appliedAt)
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
      const appliedAt = Date.now()
      const result = await applyHostPatch({ status })
      if (result.ok && !result.alreadyInstalled) scheduleRendererReload(orca, appliedAt)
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
  // Once allowed, keep watching so an Orca update that overwrites the renderer
  // patch is repaired automatically without waiting for the next launch.
  void maybePromptOnActivate(orca).then(result => {
    if (result?.autoReapplied && result.result?.ok && !result.result?.alreadyInstalled) {
      scheduleRendererReload(orca, Date.now())
    }
  }).finally(() => { startPatchWatch(orca) })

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
  if (patchWatchTimer) {
    clearInterval(patchWatchTimer)
    patchWatchTimer = null
  }
  if (patchReloadTimer) {
    clearTimeout(patchReloadTimer)
    patchReloadTimer = null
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
