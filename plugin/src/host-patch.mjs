import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { execFile, spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DATA_DIR, KEY_PATH } from './local-key.mjs'

export const CONSENT_PATH = join(DATA_DIR, 'patch-consent.json')
const PLUGIN_DIR = dirname(dirname(fileURLToPath(import.meta.url)))
const REPO_ROOT = dirname(PLUGIN_DIR)

const DIALOG_TITLE = 'Orca Cost Hub 界面补丁'
const DIALOG_MESSAGE = [
  '是否允许修改 Orca 客户端文件以启用聊天界面内联显示（输入框下方 tok/s · cache · cost 与每条回复末尾费用）？',
  '',
  '• 允许：会自动备份原文件后再应用补丁（macOS 会打开终端并重启 Orca；Windows 完成后按 Ctrl+Shift+R 重载）。',
  '• 暂不修改：不改动任何客户端文件，仍可正常使用右侧「消费 HUD」面板和左下角「今日 ¥…」状态栏。'
].join('\n')

const REAPPLY_DIALOG_TITLE = 'Orca Cost Hub 补丁需要重新应用'
const REAPPLY_DIALOG_MESSAGE = [
  '检测到 Orca 已更新，聊天界面内联补丁（输入框下方 tok/s · cache · cost 与回复末尾费用）已被覆盖。',
  '',
  '是否立即打开「终端」重新应用补丁？（会自动备份、退出 Orca、注入并重启）'
].join('\n')

let promptInFlight = false

export function readConsent(consentPath = CONSENT_PATH) {
  try {
    if (!existsSync(consentPath)) return null
    const raw = JSON.parse(readFileSync(consentPath, 'utf8'))
    if (raw?.decision === 'allowed' || raw?.decision === 'declined') {
      return raw.decision
    }
    return null
  } catch {
    return null
  }
}

export function saveConsent(decision, consentPath = CONSENT_PATH, platform = process.platform) {
  if (decision !== 'allowed' && decision !== 'declined') {
    throw new Error(`Invalid consent decision: ${decision}`)
  }
  mkdirSync(dirname(consentPath), { recursive: true })
  const payload = {
    decision,
    platform,
    updatedAt: new Date().toISOString()
  }
  writeFileSync(consentPath, JSON.stringify(payload, null, 2) + '\n', 'utf8')
  return payload
}

export function detectPatchStatus(options = {}) {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const repoRoot = options.repoRoot ?? REPO_ROOT
  const consentPath = options.consentPath ?? CONSENT_PATH

  const decision = readConsent(consentPath)

  if (platform === 'darwin') {
    const appPath = env.ORCA_APP || '/Applications/Orca.app'
    const indexPath = join(appPath, 'Contents', 'Resources', 'app.asar.unpacked', 'out', 'renderer', 'index.html')
    let installed = false
    try {
      if (existsSync(indexPath)) {
        const html = readFileSync(indexPath, 'utf8')
        installed = html.includes('id="orca-cost-hud"') || html.includes('cost-hud.js')
      }
    } catch {
      installed = false
    }
    const scriptPath = join(repoRoot, 'host-patch', 'relaunch.sh')
    const available = existsSync(scriptPath)
    return { platform, supported: true, installed, available, decision, scriptPath, indexPath }
  }

  if (platform === 'win32') {
    const localAppData = env.LOCALAPPDATA || ''
    const pluginDir = options.pluginDir ?? PLUGIN_DIR
    const indexPath = join(localAppData, 'Programs', 'orca', 'resources', 'app.asar.unpacked', 'out', 'renderer', 'index.html')
    let installed = false
    try {
      if (existsSync(indexPath)) {
        const html = readFileSync(indexPath, 'utf8')
        installed = html.includes('usage-suite.js')
        if (installed) {
          // The injected bundle must also match this plugin version and key;
          // otherwise an old renderer script survived a plugin update.
          const suiteScript = join(indexPath, '..', 'usage-suite.js')
          const rendererPath = [join(pluginDir, 'renderer.js'), join(repoRoot, 'renderer.js')].find(existsSync)
          const keyPath = options.keyPath ?? KEY_PATH
          if (!existsSync(suiteScript)) {
            installed = false
          } else if (rendererPath && existsSync(keyPath)) {
            const key = readFileSync(keyPath, 'utf8').trim()
            if (/^[a-f0-9]{64}$/.test(key)) {
              const expected = readFileSync(rendererPath, 'utf8').replaceAll('__INSTALL_KEY__', key)
              if (readFileSync(suiteScript, 'utf8') !== expected) installed = false
            }
          }
        }
      }
    } catch {
      installed = false
    }
    const scriptPath = [join(pluginDir, 'setup.mjs'), join(repoRoot, 'setup.mjs')].find(existsSync) ?? join(repoRoot, 'setup.mjs')
    const available = existsSync(scriptPath)
    return { platform, supported: true, installed, available, decision, scriptPath, indexPath }
  }

  return { platform, supported: false, installed: false, available: false, decision, scriptPath: null, indexPath: null }
}

function escapeAppleScriptString(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function escapeSingleQuotedShell(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`
}

export function applyHostPatch(options = {}) {
  const status = options.status ?? detectPatchStatus(options)
  if (!status.supported) {
    return Promise.resolve({ ok: false, message: `当前平台（${status.platform}）暂不支持自动应用界面补丁。` })
  }
  if (!status.available || !status.scriptPath) {
    return Promise.resolve({
      ok: false,
      message: '未找到本地补丁脚本（host-patch/relaunch.sh 或 setup.mjs）。若仅安装了 plugin/ 子目录，请克隆完整仓库后手动执行。'
    })
  }
  if (status.installed) {
    return Promise.resolve({ ok: true, alreadyInstalled: true, message: '聊天界面内联补丁已安装。' })
  }

  if (status.platform === 'darwin') {
    // Launch Terminal.app so quitting Orca inside relaunch.sh does not kill the script itself.
    const cmd = `bash ${escapeSingleQuotedShell(status.scriptPath)}`
    const script = `tell application "Terminal"\nactivate\ndo script "${escapeAppleScriptString(cmd)}"\nend tell`
    return new Promise(resolve => {
      execFile('osascript', ['-e', script], { timeout: 15_000 }, error => {
        if (error) {
          resolve({ ok: false, message: `无法打开终端执行补丁脚本：${error.message}` })
          return
        }
        resolve({
          ok: true,
          message: '已在「终端」启动补丁脚本，将自动备份、退出 Orca、注入并重启。'
        })
      })
    })
  }

  if (status.platform === 'win32') {
    return new Promise(resolve => {
      execFile(
        process.execPath,
        [status.scriptPath, 'install'],
        {
          timeout: 30_000,
          windowsHide: true,
          env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', ELECTRON_NO_ASAR: '1' }
        },
        (error, stdout, stderr) => {
          if (error) {
            resolve({
              ok: false,
              message: `补丁安装失败：${(stderr || stdout || error.message).trim()}`
            })
            return
          }
          resolve({
            ok: true,
            message: '补丁已安装并已备份原文件，请按 Ctrl+Shift+R 重载 Orca 界面。'
          })
        }
      )
    })
  }

  return Promise.resolve({ ok: false, message: '不支持的平台。' })
}

export function showNativeConsentDialog(options = {}) {
  const platform = options.platform ?? process.platform
  const mode = options.mode ?? 'initial'
  const isReapply = mode === 'reapply'
  const title = isReapply ? REAPPLY_DIALOG_TITLE : DIALOG_TITLE
  const message = isReapply ? REAPPLY_DIALOG_MESSAGE : DIALOG_MESSAGE
  const cancelLabel = isReapply ? '稍后再说' : '暂不修改'
  const confirmLabel = isReapply ? '重新应用' : '允许修改'

  if (platform === 'darwin') {
    const script = [
      'display dialog',
      `"${escapeAppleScriptString(message)}"`,
      'with title',
      `"${escapeAppleScriptString(title)}"`,
      `buttons {"${escapeAppleScriptString(cancelLabel)}", "${escapeAppleScriptString(confirmLabel)}"}`,
      `default button "${escapeAppleScriptString(confirmLabel)}"`,
      `cancel button "${escapeAppleScriptString(cancelLabel)}"`
    ].join(' ')

    return new Promise(resolve => {
      execFile('osascript', ['-e', script], { timeout: 120_000 }, (error, stdout) => {
        if (error) {
          // Clicking cancel button causes osascript to exit with code 1 (-128 User canceled).
          const text = String(error.message || '')
          if (text.includes('-128') || text.toLowerCase().includes('cancel')) {
            resolve('declined')
            return
          }
          resolve(null)
          return
        }
        resolve(String(stdout).includes(confirmLabel) ? 'allowed' : 'declined')
      })
    })
  }

  if (platform === 'win32') {
    const ps = [
      'Add-Type -AssemblyName System.Windows.Forms',
      `$res = [System.Windows.Forms.MessageBox]::Show('${message.replace(/'/g, "''")}', '${title.replace(/'/g, "''")}', [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Question)`,
      'if ($res -eq [System.Windows.Forms.DialogResult]::Yes) { "allowed" } else { "declined" }'
    ].join('; ')

    return new Promise(resolve => {
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'ignore']
      })
      let out = ''
      child.stdout.on('data', chunk => { out += String(chunk) })
      child.once('error', () => resolve(null))
      child.once('close', () => {
        const trimmed = out.trim()
        if (trimmed === 'allowed' || trimmed === 'declined') resolve(trimmed)
        else resolve(null)
      })
    })
  }

  return Promise.resolve(null)
}

export async function maybePromptOnActivate(orca, options = {}) {
  if (promptInFlight) return { prompted: false, reason: 'in-flight' }
  const status = detectPatchStatus(options)
  if (!status.supported || status.installed || !status.available || status.decision === 'declined') {
    return { prompted: false, status }
  }

  const promptDialog = options.showDialog ?? showNativeConsentDialog
  const runApply = options.applyPatch ?? applyHostPatch
  const writeConsent = options.saveConsent ?? saveConsent

  promptInFlight = true
  try {
    // Previously allowed user: Orca update likely overwrote the client patch.
    if (status.decision === 'allowed') {
      if (status.platform === 'win32') {
        const result = await runApply({ ...options, status })
        orca?.log?.(`[usage-suite] auto re-applied host patch after update: ${result.message}`)
        return { prompted: false, autoReapplied: true, decision: 'allowed', result }
      }
      const choice = await promptDialog({ ...options, platform: status.platform, mode: 'reapply' })
      if (choice === 'allowed') {
        const result = await runApply({ ...options, status })
        orca?.log?.(`[usage-suite] user re-applied host patch after update: ${result.message}`)
        return { prompted: true, mode: 'reapply', decision: 'allowed', result }
      }
      // Keep decision as 'allowed' when user picks "稍后再说".
      orca?.log?.('[usage-suite] user postponed host patch reapply')
      return { prompted: true, mode: 'reapply', decision: 'postponed' }
    }

    // First-time consent prompt.
    const choice = await promptDialog({ ...options, platform: status.platform, mode: 'initial' })
    if (choice === 'allowed') {
      writeConsent('allowed', options.consentPath ?? CONSENT_PATH, status.platform)
      const result = await runApply({ ...options, status })
      orca?.log?.(`[usage-suite] user allowed host patch: ${result.message}`)
      return { prompted: true, mode: 'initial', decision: 'allowed', result }
    }
    if (choice === 'declined') {
      writeConsent('declined', options.consentPath ?? CONSENT_PATH, status.platform)
      orca?.log?.('[usage-suite] user declined host patch')
      return { prompted: true, mode: 'initial', decision: 'declined' }
    }
    return { prompted: true, mode: 'initial', decision: null }
  } finally {
    promptInFlight = false
  }
}
