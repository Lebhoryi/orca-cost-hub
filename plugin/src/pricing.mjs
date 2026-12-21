export const DEFAULT_CONFIG = Object.freeze({ exchangeRate: 7.2, providerMultipliers: {}, modelMultipliers: {} })

// LynGPT model square pricing (CNY per 1M tokens, checked 2026-12-18 from
// https://lyngpt.lynxi.com/#/intelligent-square/t /api/system/model/list).
// The square lists input, cached-read and output prices; cache writes use input.
const LYNGPT_CNY_PRICES = {
  'claude-fable-5': { input: 28, cacheRead: 2.94, cacheWrite: 28, output: 140 },
  'claude-fable-5-1': { input: 28, cacheRead: 0.84, cacheWrite: 28, output: 140 },
  'claude-fable-5-2': { input: 22.4, cacheRead: 0.56, cacheWrite: 22.4, output: 112 },
  'claude-haiku-4-5': { input: 7.7, cacheRead: 1.4, cacheWrite: 7.7, output: 38.5 },
  'claude-haiku-5-5': { input: 0.28, cacheRead: 0.042, cacheWrite: 0.28, output: 1.4 },
  'claude-opus-4-7': { input: 14, cacheRead: 1.54, cacheWrite: 14, output: 70 },
  'claude-opus-4-8': { input: 14, cacheRead: 1.54, cacheWrite: 14, output: 70 },
  'claude-opus-5': { input: 14, cacheRead: 1.54, cacheWrite: 14, output: 70 },
  'claude-opus-5-5': { input: 7.56, cacheRead: 0.385, cacheWrite: 7.56, output: 37.8 },
  'claude-sonnet-4-20250514': { input: 23.1, cacheRead: 2.31, cacheWrite: 23.1, output: 115.5 },
  'claude-sonnet-4-5-20250929': { input: 38.5, cacheRead: 1.54, cacheWrite: 38.5, output: 115.5 },
  'claude-sonnet-4-6': { input: 8.4, cacheRead: 0.91, cacheWrite: 8.4, output: 42 },
  'claude-sonnet-5': { input: 5.6, cacheRead: 0.56, cacheWrite: 5.6, output: 28 },
  'claude-sonnet-5-5': { input: 3.78, cacheRead: 0.385, cacheWrite: 3.78, output: 18.9 },
  'gemini-2.5-flash': { input: 2.31, cacheRead: 0.231, cacheWrite: 2.31, output: 19.25 },
  'gemini-2.5-pro': { input: 9.625, cacheRead: 0.9625, cacheWrite: 9.625, output: 77 },
  'gemini-3-flash-preview': { input: 3.85, cacheRead: 0.385, cacheWrite: 3.85, output: 23.1 },
  'gemini-3-pro-preview': { input: 15.4, cacheRead: 1.54, cacheWrite: 15.4, output: 92.4 },
  'gemini-3.1-pro-preview': { input: 15.4, cacheRead: 1.54, cacheWrite: 15.4, output: 92.4 },
  'gemini-3.5-flash': { input: 11.55, cacheRead: 1.155, cacheWrite: 11.55, output: 69.3 },
  'gemini-3.6-flash': { input: 5.775, cacheRead: 0.5775, cacheWrite: 5.775, output: 28.875 },
  'gemini-3.8-flash': { input: 5.775, cacheRead: 0.5775, cacheWrite: 5.775, output: 28.875 },
  'gemini-4-argon': { input: 15.4, cacheRead: 0.77, cacheWrite: 15.4, output: 77 },
  'gemini-4-hydrogen': { input: 12.6, cacheRead: 0.77, cacheWrite: 12.6, output: 63 },
  'gemini-4-neon': { input: 25.2, cacheRead: 1.4, cacheWrite: 25.2, output: 126 },
  'gemini-pro-orchestrator-neon': { input: 25.2, cacheRead: 1.4, cacheWrite: 25.2, output: 126 },
  'gpt-4-turbo': { input: 140, cacheRead: 2.1, cacheWrite: 140, output: 70 },
  'gpt-4.1': { input: 15.4, cacheRead: 3.85, cacheWrite: 15.4, output: 61.6 },
  'gpt-5': { input: 9.625, cacheRead: 0.9625, cacheWrite: 9.625, output: 77 },
  'gpt-5-codex': { input: 9.625, cacheRead: 0.9625, cacheWrite: 9.625, output: 77 },
  'gpt-5-pro-2025-10-06': { input: 115.5, cacheRead: 11.55, cacheWrite: 115.5, output: 924 },
  'gpt-5.2': { input: 13.475, cacheRead: 1.3475, cacheWrite: 13.475, output: 107.8 },
  'gpt-5.2-codex': { input: 13.475, cacheRead: 1.3475, cacheWrite: 13.475, output: 107.8 },
  'gpt-5.3-codex': { input: 13.475, cacheRead: 1.3475, cacheWrite: 13.475, output: 107.8 },
  'gpt-5.4': { input: 19.25, cacheRead: 1.925, cacheWrite: 19.25, output: 115.5 },
  'gpt-5.4-mini': { input: 5.775, cacheRead: 0.5775, cacheWrite: 5.775, output: 34.65 },
  'gpt-5.5': { input: 38.5, cacheRead: 3.85, cacheWrite: 38.5, output: 231 },
  'gpt-5.6': { input: 38.5, cacheRead: 4.06, cacheWrite: 38.5, output: 231 },
  'gpt-5.6-sol': { input: 38.5, cacheRead: 4.06, cacheWrite: 38.5, output: 231 },
  'gpt-6.1-sol': { input: 15.4, cacheRead: 0.91, cacheWrite: 15.4, output: 77 },
  'gpt-6.3-astra': { input: 5.152, cacheRead: 0.2576, cacheWrite: 5.152, output: 25.76 },
  'kimi-k3.1-pro': { input: 11.2077, cacheRead: 1.1214, cacheWrite: 11.2077, output: 58.625 },
  'minimax-m4': { input: 4.78677, cacheRead: 0.287203, cacheWrite: 4.78677, output: 19.1471 },
  'o4-mini': { input: 8.47, cacheRead: 0.847, cacheWrite: 8.47, output: 33.88 },
}

// Fallback pricing for models not listed by LynGPT (USD per 1M tokens;
// Anthropic official checked 2026-12-18, others earlier official rates).
const USD_PRICES = {
  'gpt-6.3-astra': { input: 8, cacheRead: 0.4, cacheWrite: 10, output: 40 },
  'claude-fable-5-2': { input: 8, cacheRead: 0.2, cacheWrite: 10, output: 40 },
  'claude-fable-5-1': { input: 10, cacheRead: 0.25, cacheWrite: 12.5, output: 50 },
  'claude-fable-5': { input: 10, cacheRead: 1, cacheWrite: 12.5, output: 50 },
  'claude-opus-5-5': { input: 4, cacheRead: 0.2, cacheWrite: 5, output: 20 },
  'claude-opus-5': { input: 5, cacheRead: 0.5, cacheWrite: 6.25, output: 25 },
  'claude-opus-4-8': { input: 5, cacheRead: 0.5, cacheWrite: 6.25, output: 25 },
  'claude-opus-4-7': { input: 5, cacheRead: 0.5, cacheWrite: 6.25, output: 25 },
  'claude-opus-4-6': { input: 5, cacheRead: 0.5, cacheWrite: 6.25, output: 25 },
  'claude-opus-4-5': { input: 5, cacheRead: 0.5, cacheWrite: 6.25, output: 25 },
  'claude-opus-4-1': { input: 15, cacheRead: 1.5, cacheWrite: 18.75, output: 75 },
  'claude-sonnet-5-5': { input: 2, cacheRead: 0.1, cacheWrite: 2.5, output: 10 },
  'claude-sonnet-5': { input: 2, cacheRead: 0.2, cacheWrite: 2.5, output: 10 },
  'claude-sonnet-4': { input: 3, cacheRead: 0.3, cacheWrite: 3.75, output: 15 },
  'claude-3-7-sonnet': { input: 3, cacheRead: 0.3, cacheWrite: 3.75, output: 15 },
  'claude-haiku-5-5': {
    input: 0.1, cacheRead: 0.01, cacheWrite: 0.125, output: 0.5, longThreshold: 100_000,
    long: { input: 0.5, cacheRead: 0.05, cacheWrite: 0.625, output: 2.5 }
  },
  'claude-haiku-4-5': { input: 1, cacheRead: 0.1, cacheWrite: 1.25, output: 5 },
  'gpt-5': { input: 1.25, cacheRead: 0.125, cacheWrite: 1.25, output: 10 },
  'gpt-5-mini': { input: 0.25, cacheRead: 0.025, cacheWrite: 0.25, output: 2 },
  'gpt-5-nano': { input: 0.05, cacheRead: 0.005, cacheWrite: 0.05, output: 0.4 },
  'gemini-2.5-pro': { input: 1.25, cacheRead: 0.31, cacheWrite: 1.25, output: 10 },
  'gemini-2.5-flash': { input: 0.3, cacheRead: 0.075, cacheWrite: 0.3, output: 2.5 },
  'gemini-helium': { input: 1.5, cacheRead: 0.075, cacheWrite: 1.5, output: 7.5 },
  grok: { input: 3, cacheRead: 0.75, cacheWrite: 3, output: 15 }
}

// Generic CNY fallbacks merged from orca-cost-hud (only consulted after exact LynGPT/USD entries).
const FALLBACK_CNY_PRICES = [
  [/kimi|moonshot/, { input: 4.4, cacheRead: 1.1, cacheWrite: 4.4, output: 18 }],
  [/glm|zhipu/, { input: 4.4, cacheRead: 0.8, cacheWrite: 4.4, output: 16 }],
  [/qwen|qwq/, { input: 3, cacheRead: 0.6, cacheWrite: 3, output: 9 }]
]

// DeepSeek official CNY prices per 1M tokens (api-docs.deepseek.com/zh-cn/quick_start/pricing, checked 2026-12-21).
// Off-peak rates; peak is exactly 2x. Off-peak is half of peak:
//   deepseek-flash: cache hit 0.02, cache miss 1, output 4
//   deepseek-v4-pro: cache hit 0.15, cache miss 4.5, output 13.5
//   deepseek-v4.1-flash-economy: cache hit 0.016, cache miss 0.8, output 3.2 (Volcano Ark economy tier)
// Legacy/aliased names (deepseek-v4-flash, deepseek-v4-flash-vision-exp, dated versions, provider suffixes)
// and the former deepseek-chat/deepseek-reasoner names are billed at the Flash rate.
const DEEPSEEK_PRICES = {
  flash: { cacheRead: 0.02, cacheMiss: 1, output: 4 },
  economy: { cacheRead: 0.016, cacheMiss: 0.8, output: 3.2 },
  pro: { cacheRead: 0.15, cacheMiss: 4.5, output: 13.5 }
}

function deepseekTier(name) {
  if (!name.includes('deepseek')) return null
  if (/(?:^|[-_.])economy(?:[-_.]|$)/.test(name)) return 'economy'
  if (/(?:^|[-_.])pro(?:[-_.]|$)/.test(name)) return 'pro'
  if (/(?:^|[-_.])flash(?:[-_.]|$)/.test(name)) return 'flash'
  if (/^deepseek-(?:chat|reasoner)(?:[-_.]|$)/.test(name)) return 'flash'
  return null
}
const TOKENS = ['input', 'cacheRead', 'cacheWrite', 'output', 'reasoning']

export function emptyTokens() { return Object.fromEntries(TOKENS.map(k => [k, 0])) }

// Chinese public holidays (Beijing calendar days) bill at the off-peak rate all day.
// Source: 国务院办公厅 notices (2026 Mid-Autumn/National Day + 2027).
const PEAK_HOLIDAYS = new Set([
  '2026-09-25', '2026-09-26', '2026-09-27',
  '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04',
  '2026-10-05', '2026-10-06', '2026-10-07',
  '2027-01-01', '2027-01-02', '2027-01-03',
  '2027-02-05', '2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09',
  '2027-02-10', '2027-02-11', '2027-02-12', '2027-02-13',
  '2027-04-03', '2027-04-04', '2027-04-05',
  '2027-05-01', '2027-05-02', '2027-05-03', '2027-05-04', '2027-05-05',
  '2027-06-09',
  '2027-09-15',
  '2027-10-01', '2027-10-02', '2027-10-03', '2027-10-04',
  '2027-10-05', '2027-10-06', '2027-10-07'
])

const BJ_OFFSET_MS = 8 * 3600_000
const MS_PER_DAY = 86_400_000
const peakDayCache = new Map()

function isOffPeakDay(bjDayIndex) {
  let cached = peakDayCache.get(bjDayIndex)
  if (cached !== undefined) return cached
  const d = new Date(bjDayIndex * MS_PER_DAY)
  const dow = d.getUTCDay()
  if (dow === 0 || dow === 6) {
    cached = true
  } else {
    const key = d.toISOString().slice(0, 10)
    cached = PEAK_HOLIDAYS.has(key)
  }
  if (peakDayCache.size >= 1024) peakDayCache.clear()
  peakDayCache.set(bjDayIndex, cached)
  return cached
}

export function isDeepseekPeak(at) {
  // Official peak: Beijing Mon-Fri 09:00-12:00 and 14:00-18:00 (UTC 01:00-04:00, 06:00-10:00).
  // Weekends and Chinese public holidays are off-peak all day.
  if (!Number.isFinite(at) || at <= 0) return false
  const bjMs = at + BJ_OFFSET_MS
  const bjDayIndex = Math.floor(bjMs / MS_PER_DAY)
  if (isOffPeakDay(bjDayIndex)) return false
  const hour = Math.floor((bjMs - bjDayIndex * MS_PER_DAY) / 3600_000)
  return (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18)
}

const LYNGPT_CNY_ORDERED = Object.entries(LYNGPT_CNY_PRICES).sort((a, b) => b[0].length - a[0].length)
const USD_ORDERED = Object.entries(USD_PRICES).sort((a, b) => b[0].length - a[0].length)

function findModelPrice(ordered, name) {
  for (const [match, tiers] of ordered) if (name.includes(match)) return tiers
  return null
}

const priceCache = new Map()

function computePriceFor(name) {
  const deepseek = deepseekTier(name)
  if (deepseek) return { currency: 'CNY', tiers: null, deepseek: DEEPSEEK_PRICES[deepseek] }
  const lyngpt = findModelPrice(LYNGPT_CNY_ORDERED, name)
  if (lyngpt) return { currency: 'CNY', tiers: lyngpt }
  if (name === 'gpt-6.3-astra' || name.includes('gpt-6.3-astra')) return { currency: 'USD', tiers: USD_PRICES['gpt-6.3-astra'], long: { input: 16, cacheRead: 0.8, cacheWrite: 20, output: 60 } }
  const usd = findModelPrice(USD_ORDERED, name)
  if (usd) return { currency: 'USD', tiers: usd, long: usd.long, longThreshold: usd.longThreshold }
  if (/grok[-_.]?(?:3|4|code)/i.test(name)) return { currency: 'USD', tiers: USD_PRICES.grok }
  for (const [pattern, tiers] of FALLBACK_CNY_PRICES) if (pattern.test(name)) return { currency: 'CNY', tiers }
  return null
}

function priceFor(model) {
  const name = String(model ?? '').toLowerCase()
  const cached = priceCache.get(name)
  if (cached !== undefined) return cached
  const result = computePriceFor(name)
  if (priceCache.size >= 512) priceCache.clear()
  priceCache.set(name, result)
  return result
}

export function priceTurn(turn, config = DEFAULT_CONFIG) {
  const model = String(turn.model ?? '')
  const raw = priceFor(model)
  if (!raw) return { costCny: 0, costUsd: 0, priced: false, estimated: false }
  const input = Number(turn.inputTokens ?? turn.input ?? 0)
  const cacheRead = Number(turn.cacheReadTokens ?? turn.cacheRead ?? 0)
  const cacheWrite = Number(turn.cacheWriteTokens ?? turn.cacheWrite ?? 0)
  const output = Number(turn.outputTokens ?? turn.output ?? 0)
  let cny
  let usd
  if (raw.deepseek) {
    const factor = isDeepseekPeak(turn.endedAt ?? turn.at ?? Date.now()) ? 2 : 1
    cny = (cacheRead * raw.deepseek.cacheRead * factor + (input + cacheWrite) * raw.deepseek.cacheMiss * factor + output * raw.deepseek.output * factor) / 1_000_000
    usd = cny / config.exchangeRate
  } else if (raw.currency === 'CNY') {
    const tiers = raw.tiers
    cny = (input * tiers.input + cacheRead * tiers.cacheRead + cacheWrite * tiers.cacheWrite + output * tiers.output) / 1_000_000
    usd = cny / config.exchangeRate
  } else {
    const long = raw.long && input + cacheRead + cacheWrite > (raw.longThreshold ?? 272_000)
    const tiers = long ? raw.long : raw.tiers
    usd = (input * tiers.input + cacheRead * tiers.cacheRead + cacheWrite * tiers.cacheWrite + output * tiers.output) / 1_000_000
    cny = usd * config.exchangeRate
  }
  const mult = Number(config.providerMultipliers?.[String(turn.provider ?? '').toLowerCase()] ?? 1) * Number(config.modelMultipliers?.[model] ?? 1)
  if (!Number.isFinite(mult) || mult < 0) throw new Error('Invalid pricing multiplier')
  return { costCny: cny * mult, costUsd: usd * mult, priced: true, estimated: false }
}

export { TOKENS }
