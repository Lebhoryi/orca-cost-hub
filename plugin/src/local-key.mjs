import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'

export function platformDataDir(env = process.env, platform = process.platform, home = homedir()) {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support')
  if (platform === 'win32') return env.LOCALAPPDATA || join(home, 'AppData', 'Local')
  return env.XDG_DATA_HOME || join(home, '.local', 'share')
}

export function platformAppDataDir(env = process.env, platform = process.platform, home = homedir()) {
  if (platform === 'darwin') return join(home, 'Library', 'Application Support')
  if (platform === 'win32') return env.APPDATA || join(home, 'AppData', 'Roaming')
  return env.XDG_CONFIG_HOME || join(home, '.config')
}

export const DATA_DIR = join(platformDataDir(), 'OrcaUsageSuite')
export const CONFIG_PATH = join(DATA_DIR, 'config.json')
export const KEY_PATH = join(DATA_DIR, 'local.key')

export function ensureLocalKey() {
  mkdirSync(DATA_DIR, { recursive: true })
  if (!existsSync(KEY_PATH)) writeFileSync(KEY_PATH, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 })
  const key = readFileSync(KEY_PATH, 'utf8').trim()
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('invalid local key')
  return key
}
