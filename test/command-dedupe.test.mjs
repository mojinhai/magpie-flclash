// Behavioral tests for the local HTTP command service and state slicing.
import test from 'node:test'
import assert from 'node:assert/strict'
import { startTestService, makeFakeApp, rpc } from './helpers/http-service.mjs'

test('commands require per-host token, run handleRpc and return its result without extra status snapshots', async (t) => {
  const app = makeFakeApp()
  const { base, token } = await startTestService(app, t)

  const noToken = await rpc(base, '', 'proxies.select', { group: 'g', name: 'n' })
  assert.equal(noToken.status, 403)
  assert.equal(noToken.body.ok, false)
  assert.equal(app.calls.length, 0, 'unauthorized command never reaches host')

  const before = app.calls.length
  const ok = await rpc(base, token, 'proxies.select', { group: 'g', name: 'n' })
  assert.equal(ok.status, 200)
  assert.deepEqual(ok.body, { ok: true, value: { echo: 'proxies.select', name: 'n' } })
  const rpcCalls = app.calls.slice(before)
  assert.equal(rpcCalls.length, 1, 'exactly one RPC execution, no post-command snapshot')
  assert.equal(rpcCalls[0][0], 'handleRpc')
})

test('state slicing: ?part=nodes omits profiles/routes; unparameterized /api/state still returns full state', async (t) => {
  const app = makeFakeApp()
  const { base } = await startTestService(app, t)

  const sliced = await (await fetch(base + '/api/state?part=nodes')).json()
  assert.ok(sliced.status && sliced.proxies, 'nodes part includes status and proxies')
  assert.equal(sliced.profiles, undefined, 'nodes part does not fetch profiles')
  assert.equal(sliced.providerRoutes, undefined, 'nodes part does not read Magpie providers.json')
  assert.equal(sliced.status.logs, undefined, 'non-log slice does not tail core.log')
  assert.deepEqual(app.calls.map((c) => c[1] || c[0]).sort(), ['proxies.list', 'status'].sort())
  const routesCalls = app.calls.filter((c) => c[1] === 'providerRoutes.list').length
  assert.equal(routesCalls, 0, 'nodes slice never triggers providerRoutes.list')

  app.calls.length = 0
  const full = await (await fetch(base + '/api/state')).json()
  assert.ok(full.status && full.profiles && full.proxies && full.providerRoutes)
  assert.ok(Array.isArray(full.status.logs))
})

test('service answers /state.js dynamically and uses no disk page/state.js artifact', async (t) => {
  const app = makeFakeApp()
  const { base } = await startTestService(app, t)
  const res = await fetch(base + '/state.js')
  assert.equal(res.status, 200)
  const text = await res.text()
  assert.match(text, /^window\.__MAGPIE_FLCLASH_STATE__ = \{.*\};\n$/)
})

test('same command dispatched twice runs twice (no stale options replay channel)', async (t) => {
  const app = makeFakeApp()
  const { base, token } = await startTestService(app, t)
  await rpc(base, token, 'core.start')
  await rpc(base, token, 'core.start')
  assert.deepEqual(app.calls.map((c) => c[1].action), ['core.start', 'core.start'])
})
