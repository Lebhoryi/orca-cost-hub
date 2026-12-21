import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { makeUsageServer } from '../plugin/src/inline-server.mjs'

test('only the requested numeric metrics are visible on the authenticated loopback endpoint', async t => {
  const key = randomBytes(32).toString('hex')
  const id = 'agent-session:109d6452-c831-4e89-a617-f7cff9dc10cd'
  const data = {[id]: {sessionId:id, sourceFile:'private', hitPct:0, tokensPerSecond:27, endedAt:91}}
  // Make the test Host match the selected port without touching the running plugin.
  const bind = (server, port) => new Promise((resolve,reject) =>
    server.once('error', reject).listen(port, '127.0.0.1', resolve))
  const probe = createServer()
  await bind(probe, 0)
  const port = probe.address().port
  await new Promise(resolve => probe.close(resolve))
  const server = makeUsageServer(key, () => data, port)
  await bind(server, port)
  t.after(() => server.close())
  const url = 'http://127.0.0.1:' + server.address().port + '/v1/usage'
  const post = (origin, token, keys) => fetch(url, {
    method:'POST', headers:{origin, 'x-inline-usage':token}, body: JSON.stringify(keys)
  })
  assert.equal((await post('https://example.com',key,[id])).status,403)
  assert.equal((await post('null','unknown',[id])).status,403)
  assert.equal((await post('null',key,['invalid'])).status,400)
  const res = await post('null',key,[id])
  assert.equal(res.status,200)
  assert.deepEqual(await res.json(), [{speed:27,hit:0,fresh:null,read:null,write:null,at:91}])
})
