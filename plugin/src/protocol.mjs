export const API_HOST = '127.0.0.1:61236'
export const KEY_PATTERN = /^(?:agent-session|[a-z0-9-]{1,32}):[0-9a-f-]{36}$/i

export function validateKeys(value) {
  return Array.isArray(value) && value.length <= 64 && value.every(key => typeof key === 'string' && KEY_PATTERN.test(key))
}

export function requestFailure(req, key) {
  if (req.headers.host !== API_HOST) return 400
  if (req.headers.origin !== undefined && req.headers.origin !== 'null') return 403
  if (req.headers['x-cost-meter'] !== key) return 403
  return 0
}

export function corsHeaders() {
  return { 'Access-Control-Allow-Origin': 'null', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, X-Cost-Meter', 'Cache-Control': 'no-store', 'Vary': 'Origin' }
}
