// Behavioral tests for Magpie sandbox iframe CORS (Origin: null) and token gate.
import test from 'node:test'
import assert from 'node:assert/strict'
import { startTestService, makeFakeApp, rpc } from './helpers/http-service.mjs'

test('service answers Origin:null preflight and mirrors ACAO null on responses only for Origin:null', async (t) => {
  const app = makeFakeApp()
  const { base, token } = await startTestService(app, t)

  const preflight = await fetch(base + '/api/cmd', {
    method: 'OPTIONS',
    headers: { Origin: 'null', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type,x-fc-token' },
  })
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'null')
  assert.ok((preflight.headers.get('access-control-allow-headers') || '').toLowerCase().includes('x-fc-token'))

  const ok = await rpc(base, token, 'status', {}, 'null')
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('access-control-allow-origin'), 'null')

  const crossSite = await rpc(base, token, 'status', {}, 'https://evil.example')
  assert.equal(crossSite.headers.get('access-control-allow-origin'), null, 'arbitrary origins are never allowed')
})

test('ui.html is served with real injected token (placeholder replaced) and no-store cache header', async (t) => {
  const { base } = await startTestService(makeFakeApp(), t)
  const res = await fetch(base + '/')
  assert.equal(res.headers.get('cache-control'), 'no-store')
  const html = await res.text()
  assert.ok(!html.includes('%%FC_TOKEN%%'), 'placeholder must be substituted on every serve')
  const token = (html.match(/window\.__FC_TOKEN__ = "([0-9a-f]+)"/) || [])[1]
  assert.ok(token && token.length >= 32)
  const wrong = await rpc(base, 'deadbeefdeadbeefdeadbeefdeadbeef', 'status')
  assert.equal(wrong.status, 403)
})
