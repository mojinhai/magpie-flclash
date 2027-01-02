import test from 'node:test'
import assert from 'node:assert/strict'
import { startTestService, makeFakeApp, rpc } from './helpers/http-service.mjs'

test('SSE stream requires token and delivers broadcast events to connected readers', async (t) => {
  const { base, token, svc } = await startTestService(makeFakeApp(), t)

  const denied = await fetch(base + '/api/events')
  assert.equal(denied.status, 403)

  const res = await fetch(base + '/api/events', { headers: { 'X-FC-Token': token, Origin: 'null' } })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('access-control-allow-origin'), 'null')
  assert.match(res.headers.get('content-type') || '', /text\/event-stream/)

  const reader = res.body.getReader()
  const dec = new TextDecoder()
  let acc = ''
  // drain initial ': connected'
  const first = await reader.read()
  acc += dec.decode(first.value)
  assert.ok(acc.includes('connected'))

  const gotPromise = (async () => {
    while (!acc.includes('event: test')) {
      const chunk = await reader.read()
      acc += dec.decode(chunk.value, { stream: true })
    }
    return acc
  })()
  // allow handler registration
  await new Promise((r) => setTimeout(r, 30))
  svc.broadcast('test', { type: 'done', delays: { HK01: 42 } })
  const timeout = new Promise((_, rej) => setTimeout(() => rej(new Error('SSE event timeout')), 2000))
  const text = await Promise.race([gotPromise, timeout])
  assert.ok(text.includes('"HK01":42'))
  await reader.cancel()
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(svc.sseCount(), 0, 'closed client cleaned from set')
})
