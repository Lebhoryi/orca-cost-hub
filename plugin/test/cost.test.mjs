import test from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { DEFAULT_CONFIG, isDeepseekPeak, priceTurn } from '../src/pricing.mjs'
import { buildPromptTurns, buildReport } from '../src/aggregate.mjs'
import { validateKeys, KEY_PATTERN } from '../src/protocol.mjs'
import { makeServer, formatStatus } from '../src/worker.mjs'
import { collectRawData } from '../src/collector.mjs'
import { parseCodexLines, parseDshLines, parseHermesLines } from '../src/live-usage/scanner.mjs'

const KEY = 'a'.repeat(64)
const U1 = '11111111-1111-4111-8111-111111111111'
const U2 = '22222222-2222-4222-8222-222222222222'
const THURSDAY_PEAK = Date.parse('2026-12-17T02:00:00Z') // 10:00 Beijing, UTC peak window
const THURSDAY_OFFPEAK = Date.parse('2026-12-17T12:00:00Z') // 04:00–06:00 UTC gap
const SATURDAY = Date.parse('2026-12-19T02:00:00Z') // Saturday in Beijing

test('prices gpt-6.3-astra with official USD rates, long-context tier, and multipliers', () => {
  const short = priceTurn({ model: 'gpt-6.3-astra', provider: 'pi', inputTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, endedAt: THURSDAY_OFFPEAK }, DEFAULT_CONFIG)
  assert.equal(short.priced, true)
  assert.ok(Math.abs(short.costUsd - 0.8) < 1e-9)
  assert.ok(Math.abs(short.costCny - 0.8 * 7.2) < 1e-9)

  const long = priceTurn({ model: 'gpt-6.3-astra', provider: 'pi', inputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheWriteTokens: 1_000_000, outputTokens: 1_000_000, endedAt: THURSDAY_OFFPEAK }, DEFAULT_CONFIG)
  assert.ok(Math.abs(long.costUsd - (16 + 0.8 + 20 + 60)) < 1e-9)
  assert.ok(Math.abs(long.costCny - (16 + 0.8 + 20 + 60) * 7.2) < 1e-9)

  const doubled = priceTurn({ model: 'gpt-6.3-astra', provider: 'pi', inputTokens: 100_000, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, endedAt: THURSDAY_OFFPEAK }, { ...DEFAULT_CONFIG, providerMultipliers: { pi: 2 } })
  assert.ok(Math.abs(doubled.costUsd - 1.6) < 1e-9)
})

test('prices deepseek-flash with UTC peak windows and Beijing weekends', () => {
  assert.equal(isDeepseekPeak(THURSDAY_PEAK), true)
  assert.equal(isDeepseekPeak(THURSDAY_OFFPEAK), false)
  assert.equal(isDeepseekPeak(SATURDAY), false)

  const peak = priceTurn({ model: 'deepseek-flash', provider: 'pi', inputTokens: 1_000_000, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, endedAt: THURSDAY_PEAK }, DEFAULT_CONFIG)
  const off = priceTurn({ model: 'deepseek-flash', provider: 'pi', inputTokens: 1_000_000, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, endedAt: THURSDAY_OFFPEAK }, DEFAULT_CONFIG)
  const weekend = priceTurn({ model: 'deepseek-flash', provider: 'pi', inputTokens: 1_000_000, cacheReadTokens: 0, cacheWriteTokens: 0, outputTokens: 0, endedAt: SATURDAY }, DEFAULT_CONFIG)
  assert.ok(Math.abs(peak.costCny - 2) < 1e-9)
  assert.ok(Math.abs(off.costCny - 1) < 1e-9)
  assert.ok(Math.abs(weekend.costCny - 1) < 1e-9)

  const proPeak = priceTurn({ model: 'deepseek-v4-pro', provider: 'pi', inputTokens: 1_000_000, cacheReadTokens: 1_000_000, outputTokens: 1_000_000, endedAt: THURSDAY_PEAK }, DEFAULT_CONFIG)
  const proOff = priceTurn({ model: 'deepseek-v4-pro', provider: 'pi', inputTokens: 1_000_000, cacheReadTokens: 1_000_000, outputTokens: 1_000_000, endedAt: THURSDAY_OFFPEAK }, DEFAULT_CONFIG)
  assert.ok(Math.abs(proPeak.costCny - (9.0 + 0.30 + 27.0)) < 1e-9)
  assert.ok(Math.abs(proOff.costCny - (4.5 + 0.15 + 13.5)) < 1e-9)

  const unpriced = priceTurn({ model: 'unknown-model', provider: 'somewhere', inputTokens: 100, outputTokens: 10, endedAt: THURSDAY_OFFPEAK }, DEFAULT_CONFIG)
  assert.equal(unpriced.priced, false)
  assert.equal(unpriced.costCny, 0)
})

test('prices every DeepSeek model alias with official CNY rates', () => {
  const flashAliases = [
    'deepseek-flash',
    'deepseek-v4-flash',
    'deepseek-v4-flash-vision-exp',
    'deepseek-v4.1-flash',
    'deepseek-v4.1-flash-1214',
    'deepseek-v4.1-flash-uncensored',
    'deepseek-flash-custom',
    'deepseek-chat',
    'deepseek-reasoner'
  ]
  for (const model of flashAliases) {
    const off = priceTurn({ model, provider: 'dsh', inputTokens: 1_000_000, cacheReadTokens: 1_000_000, outputTokens: 1_000_000, endedAt: THURSDAY_OFFPEAK }, DEFAULT_CONFIG)
    const peak = priceTurn({ model, provider: 'dsh', inputTokens: 1_000_000, cacheReadTokens: 1_000_000, outputTokens: 1_000_000, endedAt: THURSDAY_PEAK }, DEFAULT_CONFIG)
    assert.equal(off.priced, true, model)
    assert.ok(Math.abs(off.costCny - (0.02 + 1 + 4)) < 1e-9, model)
    assert.ok(Math.abs(peak.costCny - 2 * (0.02 + 1 + 4)) < 1e-9, model)
    assert.ok(Math.abs(off.costUsd - off.costCny / DEFAULT_CONFIG.exchangeRate) < 1e-9, model)
  }
  for (const model of ['deepseek-v4-pro', 'deepseek-v4.1-pro', 'deepseek-v4-pro-0813']) {
    const off = priceTurn({ model, provider: 'dsh', inputTokens: 1_000_000, cacheReadTokens: 1_000_000, outputTokens: 1_000_000, endedAt: THURSDAY_OFFPEAK }, DEFAULT_CONFIG)
    const peak = priceTurn({ model, provider: 'dsh', inputTokens: 1_000_000, cacheReadTokens: 1_000_000, outputTokens: 1_000_000, endedAt: THURSDAY_PEAK }, DEFAULT_CONFIG)
    assert.equal(off.priced, true, model)
    assert.ok(Math.abs(off.costCny - (0.15 + 4.5 + 13.5)) < 1e-9, model)
    assert.ok(Math.abs(peak.costCny - 2 * (0.15 + 4.5 + 13.5)) < 1e-9, model)
  }
})

test('prices DeepSeek Harness turns when the model is nested in message.source', () => {
  const lines = [
    { type: 'step/start', time: '2026-12-17T02:00:00Z', data: { turn: 1, step: 1 } },
    {
      type: 'assistant/message',
      time: '2026-12-17T02:00:02Z',
      data: {
        turn: 1,
        step: 1,
        message: { role: 'assistant', source: { model: 'deepseek-flash' } },
        usage: { inputTokens: 1000, cacheReadTokens: 200, cacheWriteTokens: 0, outputTokens: 100 },
        stream: []
      }
    }
  ]
  const turns = parseDshLines(lines, { sessionId: 's1', sourceFile: 'session.jsonl' })
  assert.equal(turns.length, 1)
  assert.equal(turns[0].model, 'deepseek-flash')
  assert.equal(priceTurn(turns[0], DEFAULT_CONFIG).priced, true)
})

test('groups Pi tool-use calls into one reply and aggregates today/session/breakdown', () => {
  const t0 = THURSDAY_OFFPEAK - 20_000
  const keys = [`agent-session:${U1}`, `pi:${U1}`, `custom-pi:${U1}`]
  const raw = [
    {
      id: 'pi:call1', provider: 'pi', sessionId: U1, sessionUuid: U1, model: 'deepseek-flash',
      inputTokens: 100, cacheReadTokens: 300, cacheWriteTokens: 0, outputTokens: 50, reasoningTokens: 0,
      endedAt: t0, stopReason: 'toolUse', keys
    },
    {
      id: 'pi:call2', provider: 'pi', sessionId: U1, sessionUuid: U1, model: 'deepseek-flash',
      inputTokens: 100, cacheReadTokens: 300, cacheWriteTokens: 0, outputTokens: 100, reasoningTokens: 0,
      endedAt: t0 + 5000, stopReason: 'stop', keys
    },
    {
      id: 'codex:call3', provider: 'codex', sessionId: `rollout-2026-12-17T12-00-00-${U2}`, sessionUuid: U2, model: 'gpt-6.3-astra',
      inputTokens: 1000, cacheReadTokens: 1000, cacheWriteTokens: 0, outputTokens: 100, reasoningTokens: 0,
      endedAt: t0 + 8000, turnComplete: true, keys: [`agent-session:${U2}`, `codex:${U2}`]
    },
    // Duplicate id with newer timestamp must not double-count.
    {
      id: 'pi:call2', provider: 'pi', sessionId: U1, sessionUuid: U1, model: 'deepseek-flash',
      inputTokens: 100, cacheReadTokens: 300, cacheWriteTokens: 0, outputTokens: 100, reasoningTokens: 0,
      endedAt: t0 + 5000, stopReason: 'stop', keys
    }
  ]
  const prompts = buildPromptTurns(raw.map(turn => ({ ...turn, _cost: priceTurn(turn, DEFAULT_CONFIG) })))
  assert.equal(prompts.length, 2)
  const piTurn = prompts.find(t => t.provider === 'pi')
  assert.equal(piTurn.callCount, 2)
  assert.equal(piTurn.calls.length, 2)
  assert.equal(piTurn.output, 150)
  assert.ok(Math.abs(piTurn.hitPct - 75) < 1e-9)

  const now = THURSDAY_OFFPEAK + 60_000
  const report = buildReport(raw, [`agent-session:${U1}`, `agent-session:${U2}`, 'agent-session:missing'], now, DEFAULT_CONFIG)
  assert.equal(report.sessions[`agent-session:${U1}`].turns.length, 1)
  assert.equal(report.sessions[`agent-session:${U2}`].turns.length, 1)
  assert.equal(report.sessions['agent-session:missing'].turns.length, 0)
  assert.equal(report.sessions[`agent-session:${U1}`].breakdown[0].label, 'pi:deepseek-flash')
  assert.equal(report.sessions[`agent-session:${U2}`].breakdown[0].label, 'codex:gpt-6.3-astra')
  assert.equal(report.today.turns, 3)
  assert.ok(report.today.costCny > 0)
  assert.equal(report.sessions[`agent-session:${U1}`].turns[0].calls.length, 2)
  assert.equal(JSON.stringify(report.sessions).includes('sourceFile'), false)
  assert.equal(JSON.stringify(report.sessions).includes('sessionUuid'), false)
})

test('parses Hermes API call logs and groups tool loops into one prompt turn', () => {
  const sid = 'local-' + 'ab'.repeat(32)
  const lines = [
    `2026-12-17 16:50:08,593 INFO [${sid}] agent.turn_context: conversation turn: session=${sid} model=deepseek-flash provider=custom platform=acp history=0 msg='x'`,
    `2026-12-17 16:50:10,050 INFO [${sid}] agent.conversation_loop: API call #1: model=deepseek-flash provider=custom in=17114 out=347 total=17461 latency=1.4s cache=2304/17114 (13%) id=abc hdr=0.64s ttfb=0.65s ttft=0.65s first=reasoning`,
    `2026-12-17 16:50:21,128 INFO [${sid}] agent.conversation_loop: API call #2: model=deepseek-flash provider=custom in=20330 out=565 total=20895 latency=2.0s cache=17024/20330 (84%) id=def hdr=0.58s ttfb=0.59s ttft=0.59s first=reasoning`,
    `2026-12-17 16:50:25,000 INFO [${sid}] agent.conversation_loop: Turn ended: reason=text_response(finish_reason=stop) model=deepseek-flash api_calls=2/60 session=${sid}`
  ]
  const turns = parseHermesLines(lines, { sourceFile: 'agent.log', fallbackMtimeMs: 1 })
  assert.equal(turns.length, 2)
  assert.equal(turns[0].provider, 'hermes')
  assert.equal(turns[0].inputTokens, 14810)
  assert.equal(turns[0].cacheReadTokens, 2304)
  assert.equal(turns[0].outputTokens, 347)
  assert.equal(turns[0].turnId, 'turn-1')
  assert.ok(Math.abs(turns[0].tokensPerSecond - 347 / 0.75) < 1e-6)
  const prompts = buildPromptTurns(turns.map(turn => ({ ...turn, sessionUuid: null, _cost: priceTurn(turn, DEFAULT_CONFIG) })))
  assert.equal(prompts.length, 1)
  assert.equal(prompts[0].callCount, 2)
  assert.equal(prompts[0].output, 912)
  assert.ok(prompts[0].costCny > 0)
})

test('validates request keys and status bar text', () => {
  assert.equal(validateKeys([]), true)
  assert.equal(validateKeys([`agent-session:${U1}`]), true)
  assert.equal(validateKeys(['../../notes']), false)
  assert.equal(validateKeys(['pi:not-a-uuid']), false)
  assert.equal(KEY_PATTERN.test(`pi:${U1}`), true)
  assert.ok(formatStatus({ today: { costCny: 12.3456, hitPct: 87.3, turns: 2, tokens: {}, breakdown: [] } }).text.startsWith('今日 ¥12.35'))
})

function rawRequest(port, { method = 'GET', path = '/v1/cost', headers = {}, body = '' } = {}) {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers }, res => {
      let data = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { data += chunk })
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }))
    })
    req.on('error', reject)
    if (body) req.write(body)
    req.end()
  })
}

test('HTTP API enforces host/origin/key/limits and returns the contract', async () => {
  const sampleRaw = [{
    id: 'pi:http1', provider: 'pi', sessionId: U1, sessionUuid: U1, model: 'gpt-6.3-astra',
    inputTokens: 1_000, cacheReadTokens: 2_000, cacheWriteTokens: 0, outputTokens: 100, reasoningTokens: 0,
    endedAt: Date.now() - 1000, stopReason: 'stop', keys: [`agent-session:${U1}`, `pi:${U1}`, `custom-pi:${U1}`]
  }]
  const data = { rawTurns: sampleRaw, config: DEFAULT_CONFIG }
  let reports = 0
  const server = makeServer(KEY, () => data, 0, () => { reports += 1 })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const port = server.address().port
  try {
    const pre = await rawRequest(port, { method: 'OPTIONS', headers: { Origin: 'null', Host: `127.0.0.1:${port}` } })
    assert.equal(pre.status, 204)
    assert.equal(pre.headers['access-control-allow-origin'], 'null')

    const wrongOrigin = await rawRequest(port, { method: 'POST', headers: { Origin: 'https://evil.example', Host: `127.0.0.1:${port}`, 'X-Cost-Meter': KEY }, body: JSON.stringify({ keys: [] }) })
    assert.equal(wrongOrigin.status, 403)

    const wrongHost = await rawRequest(port, { method: 'POST', headers: { Host: 'evil.example', 'X-Cost-Meter': KEY }, body: JSON.stringify({ keys: [] }) })
    assert.equal(wrongHost.status, 403)

    const wrongKey = await rawRequest(port, { method: 'POST', headers: { Host: `127.0.0.1:${port}`, 'X-Cost-Meter': 'b'.repeat(64) }, body: JSON.stringify({ keys: [] }) })
    assert.equal(wrongKey.status, 403)

    const badBody = await rawRequest(port, { method: 'POST', headers: { Host: `127.0.0.1:${port}`, 'X-Cost-Meter': KEY }, body: JSON.stringify({ keys: ['../../notes'] }) })
    assert.equal(badBody.status, 400)

    const tooBig = await rawRequest(port, { method: 'POST', headers: { Host: `127.0.0.1:${port}`, 'X-Cost-Meter': KEY }, body: 'x'.repeat(70_000) })
    assert.equal(tooBig.status, 413)

    const get = await rawRequest(port, { method: 'GET', headers: { Host: `127.0.0.1:${port}`, 'X-Cost-Meter': KEY } })
    assert.equal(get.status, 405)

    const notFound = await rawRequest(port, { method: 'POST', path: '/other', headers: { Host: `127.0.0.1:${port}`, 'X-Cost-Meter': KEY }, body: '{}' })
    assert.equal(notFound.status, 404)

    const ok = await rawRequest(port, {
      method: 'POST',
      headers: { Origin: 'null', Host: `127.0.0.1:${port}`, 'X-Cost-Meter': KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ keys: [`agent-session:${U1}`, `agent-session:${U2}`] })
    })
    assert.equal(ok.status, 200)
    assert.equal(ok.headers['access-control-allow-origin'], 'null')
    const payload = JSON.parse(ok.body)
    assert.ok(payload.now > 0)
    assert.equal(typeof payload.today.costCny, 'number')
    assert.ok(payload.sessions[`agent-session:${U1}`].costCny > 0)
    assert.equal(payload.sessions[`agent-session:${U2}`].turns.length, 0)
    assert.equal(Array.isArray(payload.sessions[`agent-session:${U1}`].turns), true)
    assert.equal(JSON.stringify(payload).includes('sourceFile'), false)
    assert.ok(reports >= 1)
  } finally {
    await new Promise(resolve => server.close(resolve))
  }
})

test('real local smoke produces consistent non-negative cost data', () => {
  const data = collectRawData()
  assert.ok(Array.isArray(data.rawTurns))
  let agentKey = ''
  for (const turn of data.rawTurns) {
    agentKey = (turn.keys || []).find(k => k.startsWith('agent-session:') && k.length > 30) || ''
    if (agentKey) break
  }
  if (agentKey) {
    const report = buildReport(data.rawTurns, [agentKey], Date.now(), data.config)
    const session = report.sessions[agentKey]
    assert.ok(session.costCny >= 0)
    assert.ok(session.hitPct >= 0 && session.hitPct <= 100)
    assert.ok(Array.isArray(session.breakdown))
    assert.ok(Array.isArray(session.turns))
    assert.ok(session.turns.every(turn => turn.costCny >= 0 && typeof turn.at === 'number'))
  }
  assert.ok(Number.isFinite(buildReport(data.rawTurns, [], Date.now(), data.config).today.costCny))
})

test('parses Codex task_complete timing for tok/s and keeps in-progress turns incomplete', () => {
  const lines = [
    { timestamp: '2026-12-23T09:20:17.118Z', payload: { type: 'task_started', turn_id: 'codex-turn', started_at: 1798017617 } },
    {
      timestamp: '2026-12-23T09:20:30.069Z',
      payload: {
        type: 'item_completed',
        turn_id: 'codex-turn',
        item: { type: 'CommandExecution', id: 'call-1' },
        started_at_ms: 1798017630069,
        completed_at_ms: 1798017631000
      }
    },
    {
      timestamp: '2026-12-23T09:20:30.543Z',
      payload: {
        type: 'item_completed',
        turn_id: 'codex-turn',
        item: { type: 'AgentMessage', phase: 'commentary' },
        started_at_ms: 1798017629992,
        completed_at_ms: 1798017629997
      }
    },
    {
      timestamp: '2026-12-23T09:21:26.940Z',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: { output_tokens: 1000, reasoning_output_tokens: 100 },
          last_token_usage: { input_tokens: 1000, cached_input_tokens: 800, output_tokens: 1000, reasoning_output_tokens: 100 }
        }
      }
    },
    {
      timestamp: '2026-12-23T09:21:26.945Z',
      payload: {
        type: 'task_complete',
        turn_id: 'codex-turn',
        started_at: 1798017617,
        completed_at: 1798017686,
        duration_ms: 70000,
        time_to_first_token_ms: 10000
      }
    }
  ]
  const turns = parseCodexLines(lines, { sessionId: 'rollout-test', sourceFile: 'rollout-test.jsonl' })
  assert.equal(turns.length, 1)
  assert.equal(turns[0].turnComplete, true)
  assert.equal(turns[0].durationMs, 70000)
  assert.equal(turns[0].ttftMs, 10000)
  assert.equal(turns[0].decodeMs, 59069)
  assert.ok(Math.abs(turns[0].tokensPerSecond - 1000 / 59.069) < 1e-6)
  assert.equal(turns[0].hitPct, 80)

  const partial = parseCodexLines([
    { timestamp: '2026-12-23T09:20:17.118Z', payload: { type: 'task_started', turn_id: 'live', started_at: 1798017617 } },
    {
      timestamp: '2026-12-23T09:20:30.543Z',
      payload: {
        type: 'token_count',
        info: {
          total_token_usage: { output_tokens: 200, reasoning_output_tokens: 0 },
          last_token_usage: { input_tokens: 5000, cached_input_tokens: 0, output_tokens: 200, reasoning_output_tokens: 0 }
        }
      }
    }
  ], { sessionId: 'rollout-live', sourceFile: 'rollout-live.jsonl' })
  assert.equal(partial.length, 1)
  assert.equal(partial[0].turnComplete, false)
  assert.equal(partial[0].tokensPerSecond, null)
  assert.equal(partial[0].hitPct, 0)
})

test('prices Claude models with official USD rates (including dated ids)', () => {
  const at = Date.parse('2026-12-18T12:00:00Z')
  const oneM = (model, tokens = {}) => priceTurn({
    model, provider: 'claude', inputTokens: 1_000_000, cacheReadTokens: 1_000_000,
    cacheWriteTokens: 1_000_000, outputTokens: 1_000_000, endedAt: at, ...tokens
  }, DEFAULT_CONFIG)
  const opus55 = oneM('claude-opus-5-5')
  assert.equal(opus55.priced, true)
  assert.ok(Math.abs(opus55.costUsd - (4 + 0.2 + 5 + 20)) < 1e-9)
  assert.ok(Math.abs(opus55.costCny - (4 + 0.2 + 5 + 20) * 7.2) < 1e-9)
  assert.ok(Math.abs(oneM('claude-opus-5-5-20260923').costUsd - opus55.costUsd) < 1e-9)
  const sonnet55 = oneM('claude-sonnet-5-5')
  assert.ok(Math.abs(sonnet55.costUsd - (2 + 0.1 + 2.5 + 10)) < 1e-9)
  const haiku55 = oneM('claude-haiku-5-5')
  assert.ok(Math.abs(haiku55.costUsd - (0.5 + 0.05 + 0.625 + 2.5)) < 1e-9)
})
