import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, unlinkSync, copyFileSync, statSync } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Script } from 'node:vm'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'

// When spawned by Orca's plugin host via ELECTRON_RUN_AS_NODE, Electron's
// patched fs treats app.asar as an archive mount. Disable that interception so
// the raw archive header can be read like plain Node does.
process.noAsar = true

const root = dirname(fileURLToPath(import.meta.url))
const localAppData = process.env.LOCALAPPDATA
const base = join(localAppData, 'OrcaUsageSuite')
const legacyInlineBase = join(localAppData, 'OrcaInlineUsage')
const legacyCostBase = join(localAppData, 'OrcaCostMeter')
const resources = join(localAppData, 'Programs', 'orca', 'resources')
const renderer = join(resources, 'app.asar.unpacked', 'out', 'renderer')
const mode = process.argv[2] || 'check'
const digest = data => createHash('sha256').update(data).digest('hex')
const read = file => readFileSync(file, 'utf8')
const keyPath = join(base, 'local.key')
const configPath = join(base, 'config.json')
const suiteScript = join(renderer, 'usage-suite.js')
const legacyInlineScript = join(renderer, 'inline-usage.js')
const legacyCostScript = join(renderer, 'cost-meter.js')
const html = join(renderer, 'index.html')
const app = readFileSync(join(resources, 'app.asar'))
const files = JSON.parse(app.toString('utf8', 16, 16 + app.readUInt32LE(12))).files
const header = files.out.files.renderer.files
const originalHash = header['index.html'].integrity.hash
const comment = '<!-- CSP is relaxed during development; electron-vite injects a stricter policy for production builds -->'
const suiteTag = '<script defer src="../../../app.asar.unpacked/out/renderer/usage-suite.js"></script>'
const legacyTags = [
  '<script defer src="../../../app.asar.unpacked/out/renderer/inline-usage.js"></script>',
  '<script defer src="../../../app.asar.unpacked/out/renderer/cost-meter.js"></script>'
]
// Optional Orca Usage Statusbar icon patch (orca-usage-statusbar-zh/host-patch/apply-windows.mjs).
// Keep it intact when this script re-applies the Usage Suite renderer patch.
const ICON_TAG = '<script id="orca-usage-real-icons" defer src="../../../app.asar.unpacked/out/renderer/usage-icons.js"></script>'
assert.strictEqual(comment.length, 105, 'Unsupported index.html comment layout')
assert(suiteTag.length <= comment.length, 'Suite script tag does not fit the CSP comment slot')
const paddedSuite = suiteTag.padEnd(comment.length)
const backupDir = join(base, 'backups')
const baselineHtml = join(backupDir, 'baseline-index-' + originalHash.slice(0, 16) + '.html')
const source = read(html)

function normalize(text) {
  let out = text
  const known = [suiteTag, ...legacyTags].map(tag => tag.padEnd(comment.length))
  for (const padded of known) out = out.split(padded).join(comment)
  for (const tag of [suiteTag, ...legacyTags]) {
    const escaped = tag.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    out = out.replace(new RegExp(escaped + '\\s*', 'g'), comment)
  }
  out = out.split(ICON_TAG).join('')
  return out
}

const clean = normalize(source)
assert(digest(clean) === originalHash && clean.includes(comment), 'Unrecognized index.html. No files changed.')
const hasIcons = source.includes(ICON_TAG)
const suitePatched = clean.replace(comment, paddedSuite)
const withIcon = hasIcons ? suitePatched.replace('</head>', ICON_TAG + '</head>') : suitePatched
// app.asar marks out/renderer/index.html as unpacked with a fixed `size`; Electron
// reads only that many bytes from app.asar.unpacked, so the patched file must stay
// byte-for-byte the same length. Minify when the icon tag pushes it over, then pad.
function fitIndexHtml(text, size) {
  let out = text
  if (Buffer.byteLength(out) > size) out = out.replace(/>\s+</g, '><').replace(/\n\s*/g, '')
  const len = Buffer.byteLength(out)
  assert(len <= size, `Patched index.html (${len} bytes) exceeds the ${size}-byte slot in app.asar`)
  if (len < size) out = out.replace('</html>', ' '.repeat(size - len) + '</html>')
  assert.equal(Buffer.byteLength(out), size)
  return out
}
const patched = fitIndexHtml(withIcon, header['index.html'].size)

const entry = clean.match(/src="\.\/assets\/(index-[\w-]+\.js)"/)?.[1]
assert(entry && header.assets.files[entry], 'Unsupported Orca layout')
const jsPath = join(renderer, 'assets', entry)
const stock = header.assets.files[entry]
const legacyEntryHash = '0b56c1b1ce86dfc72a04c5ba5528dfd7867c81e56734504cb358a8cb6fbbadd7'
const entryBytes = readFileSync(jsPath)
const stockBytes = entryBytes.subarray(0, stock.size)
assert(digest(stockBytes) === stock.integrity.hash, 'Orca JS differs from the installed archive')
const legacy = digest(entryBytes) === legacyEntryHash
assert(legacy || entryBytes.equals(stockBytes), 'Unknown custom JS detected. Refusing to overwrite.')

function write(file, data) {
  const tmp = file + '.orca-usage-' + process.pid + '.tmp'
  writeFileSync(tmp, data, { flag: 'wx' })
  try { renameSync(tmp, file) } catch (err) { try { unlinkSync(tmp) } catch {} throw err }
}

function preserve(file, data) {
  if (!existsSync(file)) writeFileSync(file, data, { flag: 'wx' })
}

function ensureKey() {
  mkdirSync(base, { recursive: true })
  if (!existsSync(keyPath)) {
    let migrated = false
    for (const legacy of [join(legacyCostBase, 'local.key'), join(legacyInlineBase, 'local.key')]) {
      try {
        const key = read(legacy).trim()
        if (/^[a-f0-9]{64}$/.test(key)) {
          writeFileSync(keyPath, key, { flag: 'wx', mode: 0o600 })
          migrated = true
          break
        }
      } catch {}
    }
    if (!migrated) writeFileSync(keyPath, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 })
  }
  const key = read(keyPath).trim()
  assert(/^[a-f0-9]{64}$/.test(key), 'Invalid OrcaUsageSuite local.key')
  return key
}

function migrateConfig() {
  if (existsSync(configPath)) return
  mkdirSync(base, { recursive: true })
  const legacyConfig = join(legacyCostBase, 'config.json')
  if (existsSync(legacyConfig)) {
    try { copyFileSync(legacyConfig, configPath) } catch {}
  }
}

function expectedRenderer() {
  const key = ensureKey()
  return read(join(root, 'renderer.js')).replaceAll('__INSTALL_KEY__', key)
}

function stopService(dir) {
  const pidFile = join(dir, 'service.pid')
  if (!existsSync(pidFile)) return
  const pid = Number(read(pidFile).trim())
  if (!Number.isSafeInteger(pid) || pid <= 0) return
  try {
    if (process.platform === 'win32') {
      const command = `$p=Get-CimInstance Win32_Process -Filter "ProcessId=${pid}" -ErrorAction SilentlyContinue; if($p){$p.CommandLine}`
      const commandLine = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
        encoding: 'utf8', windowsHide: true, timeout: 5000
      })
      if (!/service\.mjs/i.test(commandLine) || !/orca-(?:usage-suite|cost-hub)/i.test(commandLine)) return
    } else {
      const commandLine = read(`/proc/${pid}/cmdline`)
      if (!/service\.mjs/.test(commandLine) || !/orca-(?:usage-suite|cost-hub)/.test(commandLine)) return
    }
    process.kill(pid)
  } catch {
    // Already stopped or PID was reused by an unrelated process.
  } finally {
    try { unlinkSync(pidFile) } catch {}
  }
}

function stopLegacyServices() {
  for (const dir of [base, legacyCostBase]) {
    const pidFile = join(dir, 'service.pid')
    if (!existsSync(pidFile)) continue
    const pid = Number(read(pidFile).trim())
    if (!Number.isSafeInteger(pid) || pid <= 0) continue
    try {
      process.kill(pid)
    } catch {}
    try { unlinkSync(pidFile) } catch {}
  }
}

if (mode === 'install') {
  migrateConfig()
  const script = expectedRenderer()
  new Script(script)
  mkdirSync(backupDir, { recursive: true })
  preserve(baselineHtml, clean)
  stopLegacyServices()
  const priorSuite = existsSync(suiteScript) ? read(suiteScript) : null
  const priorIndex = source
  const priorEntry = legacy ? entryBytes : null
  try {
    write(suiteScript, script)
    if (legacy) write(jsPath, stockBytes)
    if (source !== patched) write(html, patched)
    for (const file of [legacyInlineScript, legacyCostScript]) {
      if (existsSync(file)) unlinkSync(file)
    }
    assert.equal(digest(readFileSync(jsPath)), stock.integrity.hash)
    assert.equal(read(html), patched)
    assert.equal(read(suiteScript), script)
  } catch (error) {
    if (read(html) !== priorIndex) write(html, priorIndex)
    if (priorEntry !== null) write(jsPath, priorEntry)
    if (priorSuite !== null) write(suiteScript, priorSuite)
    else if (existsSync(suiteScript)) unlinkSync(suiteScript)
    throw error
  }
  console.log('Installed Orca Usage Suite renderer patch. Press Ctrl+Shift+R in Orca. Backup:', backupDir)
} else if (mode === 'restore' || mode === 'stock') {
  if (!existsSync(baselineHtml) || digest(normalize(read(baselineHtml))) !== originalHash) {
    writeFileSync(baselineHtml, clean, { flag: 'w' })
  }
  if (source !== clean) write(html, clean)
  if (legacy) write(jsPath, stockBytes)
  for (const file of [suiteScript, legacyInlineScript, legacyCostScript]) {
    if (existsSync(file)) unlinkSync(file)
  }
  stopLegacyServices()
  console.log('Restored stock Orca renderer. Reload Orca.')
} else if (mode === 'check') {
  const keyOk = existsSync(keyPath) && /^[a-f0-9]{64}$/.test(read(keyPath).trim())
  const installed = keyOk && existsSync(suiteScript) && !legacy &&
    source === patched && read(suiteScript) === expectedRenderer() &&
    !existsSync(legacyInlineScript) && !existsSync(legacyCostScript)
  console.log(JSON.stringify({ installed, legacy, backup: backupDir }, null, 2))
  if (!installed) process.exitCode = 1
} else {
  throw Error('Usage: node setup.mjs install|check|restore|stock')
}
