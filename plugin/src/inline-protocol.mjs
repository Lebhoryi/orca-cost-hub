const ID = /^(?:agent-session|[a-z0-9-]{1,32}):[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i

export function validKeys(keys) {
  return Array.isArray(keys) && keys.length > 0 && keys.length <= 32 &&
    keys.every(k => typeof k === 'string' && ID.test(k))
}

// Whitelist numbers, never forward a raw scanner record, path or conversation ID.
export function project(turn) {
  if (!turn) return null
  const numeric = n => Number.isFinite(n) && n >= 0 ? n : null
  return {
    speed: turn.tokensPerSecond > 0 ? numeric(turn.tokensPerSecond) : null,
    hit: turn.hitPct <= 100 ? numeric(turn.hitPct) : null,
    fresh: numeric(turn.inputTokens),
    read: numeric(turn.cacheReadTokens),
    write: numeric(turn.cacheWriteTokens),
    at: numeric(turn.endedAt)
  }
}
