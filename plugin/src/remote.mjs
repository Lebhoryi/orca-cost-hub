import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const SSH_OPTS = ['-C', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=6', '-o', 'ServerAliveInterval=15']
const MAX_OUTPUT = 8 * 1024 * 1024

function runSsh(host, remoteCommand, { input = null, timeout = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn('ssh', [...SSH_OPTS, host, remoteCommand], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(value)
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      finish(new Error('ssh timeout'))
    }, timeout)
    if (timer.unref) timer.unref()
    child.stdout.on('data', chunk => {
      stdout += chunk
      if (stdout.length > MAX_OUTPUT) {
        try { child.kill() } catch {}
        finish(new Error('ssh output too large'))
      }
    })
    child.stderr.on('data', chunk => {
      if (stderr.length < 4096) stderr += chunk
    })
    child.on('error', error => finish(error))
    child.on('close', code => {
      if (code === 0) finish(null, stdout)
      else finish(new Error(stderr.trim().slice(0, 300) || `ssh exit ${code}`))
    })
    if (input !== null) child.stdin.end(input)
    else child.stdin.end()
  })
}

function validHost(host) {
  return typeof host === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.@:-]{0,127}$/.test(host)
}

const HELPER_FILES = [
  ['scanner.mjs', join(HERE, 'live-usage', 'scanner.mjs')],
  ['metrics.mjs', join(HERE, 'live-usage', 'metrics.mjs')],
  ['remote-scan.mjs', join(HERE, 'remote-scan.mjs')]
]

function helperStamp() {
  const hash = createHash('sha256')
  for (const [, file] of HELPER_FILES) hash.update(readFileSync(file))
  return hash.digest('hex').slice(0, 24)
}

async function ensureHelper(host) {
  const stamp = helperStamp()
  const probe = await runSsh(host, `mkdir -p "$HOME/.orca-cost-meter"; if [ -f "$HOME/.orca-cost-meter/.stamp" ] && [ "$(cat "$HOME/.orca-cost-meter/.stamp")" = "${stamp}" ]; then echo ok; fi`, { timeout: 10000 })
  if (probe.includes('ok')) return
  for (const [name, localPath] of HELPER_FILES) {
    await runSsh(host, `cat > "$HOME/.orca-cost-meter/${name}"`, {
      input: readFileSync(localPath),
      timeout: 15000
    })
  }
  await runSsh(host, `printf %s ${stamp} > "$HOME/.orca-cost-meter/.stamp"`, { timeout: 10000 })
}

export async function collectRemoteTurns(hosts, limits = {}) {
  const list = (Array.isArray(hosts) ? hosts : []).filter(validHost).slice(0, 8)
  if (!list.length) return []
  const maxTurns = limits.maxRecentTurns ?? 6000
  const maxFiles = limits.maxFilesPerProvider ?? 64
  const maxTail = limits.maxTailBytes ?? 4 * 1024 * 1024
  const results = await Promise.allSettled(list.map(async host => {
    await ensureHelper(host)
    const raw = await runSsh(host, `node "$HOME/.orca-cost-meter/remote-scan.mjs" ${maxTurns} ${maxFiles} ${maxTail}`, { timeout: 15000 })
    const parsed = JSON.parse(raw || '[]')
    if (!Array.isArray(parsed)) throw new Error('invalid remote output')
    return parsed.map(turn => ({
      ...turn,
      id: `remote:${host}:${turn.id}`,
      remoteHost: host
    }))
  }))
  return results.flatMap(result => result.status === 'fulfilled' ? result.value : [])
}
