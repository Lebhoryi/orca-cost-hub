import { win32 as path } from 'node:path'

// SQLite projects only the active binding. A chat can have several previous
// threads, including threads owned by a different agent after a handoff.
const bindings = `
  SELECT r.session_id AS id,
         r.record_json ->> '$.provider' AS provider,
         link.value ->> '$.handle.provider' AS owner,
         link.value ->> '$.handle.agent' AS agent,
         link.value ->> '$.handle.threadId' AS threadId,
         link.value ->> '$.handle.nativeId' AS nativeId,
         link.value ->> '$.handle.sessionId' AS sessionId
    FROM agent_session_records r
    JOIN json_each(r.record_json, '$.providerHandleChain') AS link
   WHERE json_valid(r.record_json) AND link.type = 'object'
     AND nullif(r.record_json ->> '$.lease.provenHandleLinkId', '') = link.value ->> '$.linkId'
     AND coalesce(r.record_json ->> '$.sessionId', r.session_id) = r.session_id
     AND coalesce(r.record_json ->> '$.location.executionHostId', 'local') = 'local'
     AND coalesce(r.record_json ->> '$.location.wslDistro', '') = ''
   GROUP BY r.session_id HAVING count(*) = 1`

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i

function metricKey(provider, identity) {
  if (!/^[a-z][a-z0-9_-]*$/.test(provider ?? '') || typeof identity !== 'string') return null
  // Only parse the final path component. UUIDs in workspace names and
  // parent directories cannot identify a conversation.
  let id = path.basename(identity).replace(/\.jsonl$/i, '')
  if (provider === 'pi') id = id.replace(/^\d{4}-\d\d-\d\dT[\d:.-]+Z_/, '')
  if (provider === 'codex') id = id.replace(/^rollout-\d{4}-\d\d-\d\dT\d\d[:-]\d\d[:-]\d\d(?:\.\d+)?Z?-/, '')
  if (provider === 'dsh') id = id.replace(/^session-/, '')
  if (provider === 'hermes' && /^local-[a-f0-9]{32,128}$/i.test(id)) return provider + ':' + id.toLowerCase()
  return uuid.test(id) ? provider + ':' + id.toLowerCase() : null
}

function buildMetricIndex(metrics) {
  const index = Object.create(null)
  for (const turn of metrics) {
    if (turn?.turnComplete === false) continue
    const key = metricKey(turn?.provider, turn?.sessionId)
    if (!key) continue
    if (!index[key] || (turn.endedAt ?? 0) > (index[key].endedAt ?? 0)) index[key] = turn
  }
  return index
}

function applyBindings(index, rows) {
  for (const row of rows) {
    const { provider, owner, agent } = row
    if (!row.id || (owner ?? agent) !== provider || (agent && agent !== provider)) continue
    const ids = [row.threadId, row.nativeId, row.sessionId].filter(id => id != null)
    const key = metricKey(provider, ids[0])
    if (key && index[key] && ids.every(id => metricKey(provider, id) === key)) {
      index['agent-session:' + row.id] = index[key]
    }
  }
  return index
}

export function loadBindingRows(db) {
  return db.prepare(bindings).all()
}

export function mapSessionsFromRows(rows, metrics) {
  const index = buildMetricIndex(metrics)
  if (!Array.isArray(rows) || !rows.length) return index
  return applyBindings(index, rows)
}

export function mapSessions(db, metrics) {
  const index = buildMetricIndex(metrics)
  if (!db || !Object.keys(index).length) return index
  return applyBindings(index, loadBindingRows(db))
}
