import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { mapSessions } from '../plugin/src/inline-binding.mjs'

const a = '10895bd5-a249-444b-8de7-f07e3328d4a9'
const b = '8d62d715-2d9a-44dd-bbee-05fcc35ece84'
const codex = { provider: 'codex', sessionId: 'rollout-2026-12-17T15-05-40-' + a, endedAt: 42 }
const pi = { provider: 'pi', sessionId: a, endedAt: 67 }
const active = { linkId: 'current', handle: { provider: 'codex', threadId: a } }

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec('CREATE TABLE agent_session_records(session_id TEXT PRIMARY KEY, record_json TEXT)')
  const insert = db.prepare('INSERT INTO agent_session_records VALUES (?, ?)')
  function add(id, overrides = {}) {
    insert.run(id, JSON.stringify({
      sessionId: id, provider: 'codex', lease: { provenHandleLinkId: 'current' },
      providerHandleChain: [active], ...overrides
    }))
  }
  return { db, add }
}

test('terminal keys stay provider-qualified, and the latest original turn wins in either order', () => {
  const dsh = { provider: 'dsh', sessionId: 'session-' + b, endedAt: 1 }
  const older = { ...codex, endedAt: 21 }
  for (const turns of [[older, pi, codex, dsh], [codex, older, dsh, pi]]) {
    const result = mapSessions(null, turns)
    assert.equal(Object.getPrototypeOf(result), null)
    assert.equal(result['codex:' + a], codex)
    assert.equal(result['pi:' + a], pi)
    assert.equal(result['dsh:' + b], dsh)
    assert.equal(Object.keys(result).length, 3)
  }
})

test('the proven link governs each pane, independent of history order or the newest global turn', t => {
  const { db, add } = fixture(t)
  const previous = { linkId: 'past', handle: { provider: 'codex', threadId: b } }
  const other = { provider: 'codex', sessionId: b, endedAt: 999 }
  add('first', { providerHandleChain: [active, previous] })
  add('second', { providerHandleChain: [active, previous], lease: { provenHandleLinkId: 'past' } })
  db.exec('PRAGMA query_only = ON')
  const result = mapSessions(db, [other, codex, pi])
  assert.equal(result['agent-session:first'], codex)
  assert.equal(result['agent-session:second'], other)
  assert.equal(mapSessions(db, [other, pi])['agent-session:first'], undefined)
})

test('Pi filenames use the session UUID at the end, never a parent directory UUID', t => {
  const { db, add } = fixture(t)
  const nativeId = 'C:\\Users\\test\\' + b + '\\2026-12-17T03-08-06-565Z_' + a.toUpperCase() + '.jsonl'
  const record = value => ({ provider: 'pi', providerHandleChain: [
    { linkId: 'current', handle: { agent: 'pi', nativeId: value } }
  ] })
  add('win', record(nativeId))
  add('unix', record(nativeId.replaceAll('\\', '/')))
  add('bad', record('/tmp/' + a + '/another.jsonl'))
  const result = mapSessions(db, [codex, pi, { ...pi, sessionId: b }])
  assert.equal(result['agent-session:win'], pi)
  assert.equal(result['agent-session:unix'], pi)
  assert.equal(result['agent-session:bad'], undefined)
})

test('missing, duplicate, foreign and conflicting bindings never reuse a different pane', t => {
  const { db, add } = fixture(t)
  add('interrupted', { lease: {} })
  add('lost', { lease: { provenHandleLinkId: 'no-such-link' } })
  add('foreign', { location: { executionHostId: 'remote' } })
  add('wsl', { location: { executionHostId: 'local', wslDistro: 'Linux' } })
  add('mismatch', { sessionId: 'other' })
  add('provider', { provider: 'pi' })
  add('duplicate', { providerHandleChain: [active, active] })
  add('mixed', { providerHandleChain: [{ ...active, handle: { ...active.handle, agent: 'pi' } }] })
  add('ambiguous', { providerHandleChain: [{ ...active, handle: { ...active.handle, nativeId: b } }] })
  db.prepare('INSERT INTO agent_session_records VALUES (?, ?)').run('corrupt', '{')
  const result = mapSessions(db, [pi, codex, { ...codex, sessionId: b }])
  assert.deepEqual(Object.keys(result).filter(k => k.startsWith('agent-session:')), [])
})

test('Hermes local session IDs map to their Orca agent-session pane', t => {
  const { db, add } = fixture(t)
  const sid = 'local-' + 'cd'.repeat(32)
  const hermesId = '6a1f08c0-4c7a-4a1e-9f4e-2d3c1b0a9e8d'
  add(hermesId, {
    provider: 'hermes',
    providerHandleChain: [{
      linkId: 'current',
      handle: { provider: 'hermes', agent: 'hermes', transport: 'acp', nativeId: sid }
    }]
  })
  const turn = { provider: 'hermes', sessionId: sid, endedAt: 123 }
  assert.equal(mapSessions(db, [turn])['agent-session:' + hermesId], turn)
})
