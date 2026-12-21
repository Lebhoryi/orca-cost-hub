import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const DATA_DIR = join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'OrcaUsageSuite')
export const CONFIG_PATH = join(DATA_DIR, 'config.json')
export const KEY_PATH = join(DATA_DIR, 'local.key')

export function ensureLocalKey() {
  mkdirSync(DATA_DIR, { recursive: true })
  if (!existsSync(KEY_PATH)) writeFileSync(KEY_PATH, randomBytes(32).toString('hex'), { flag: 'wx', mode: 0o600 })
  const key = readFileSync(KEY_PATH, 'utf8').trim()
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error('invalid local key')
  return key
}
