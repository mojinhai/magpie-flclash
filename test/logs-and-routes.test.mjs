// Behavioral tests for provider routing listeners, providers.json proxy edits
// and plugin event logging — using temp config/data directories only.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MagpieFlClashHost } from '../lib/app.mjs'
import { MihomoCore } from '../lib/mihomo.js'

function makeTempHost(t, { routes = {} } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-routes-test-'))
  const prevEnv = process.env.MAGPIE_CONFIG_DIR
  process.env.MAGPIE_CONFIG_DIR = tmp
  t.after(() => {
    if (prevEnv === undefined) delete process.env.MAGPIE_CONFIG_DIR
    else process.env.MAGPIE_CONFIG_DIR = prevEnv
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  fs.writeFileSync(path.join(tmp, 'providers.json'), JSON.stringify({
    providers: [
      { id: 'workbuddy', name: '', off: false },
      { id: 'raccoon', name: '', off: false },
      { id: 'kiro', hidden: true, name: '' },
    ],
  }, null, 2))
  fs.writeFileSync(path.join(tmp, 'plugin-providers.json'), JSON.stringify([
    { id: 'raccoon', name: '商汤小浣熊' }, { id: 'workbuddy', name: 'WorkBuddy' },
  ]))
  fs.mkdirSync(path.join(tmp, 'flclash-plugin'), { recursive: true })

  const app = Object.create(MagpieFlClashHost.prototype)
  app.dataDir = path.join(tmp, 'flclash-plugin')
  app.statePath = path.join(app.dataDir, 'state.json')
  app.state = { version: 1, settings: { autoStart: true, takeOverMagpie: true, mode: 'rule' }, activeProfileId: 'p1', profiles: [], selection: {}, providerRoutes: routes }
  app.logLines = []
  app.core = Object.assign(new MihomoCore({ rootDir: tmp, dataDir: app.dataDir, config: { mixedPort: 18090 } }), {
    running: true, ready: true, mixedPort: 18090, controllerPort: 18091, mode: 'rule',
    portAvailable: async () => true,
    snapshotProxies: async () => ({ groups: [{ name: 'g', type: 'Selector', nodes: [{ name: 'HK-01' }, { name: 'JP-02' }] }] }),
  })
  app.reload = async () => { app.reloaded = (app.reloaded || 0) + 1 }
  return app
}

test('setProviderRoute writes proxy into providers.json and opens pinned mihomo listener config; clearAll restores all', async (t) => {
  const app = makeTempHost(t)
  const res = await app.dispatch('providerRoutes.set', { provider: 'workbuddy', node: 'HK-01' })
  assert.equal(res.routes.workbuddy.node, 'HK-01')
  assert.ok(res.routes.workbuddy.port >= 18100 && res.routes.workbuddy.port < 18200)
  const onDisk = JSON.parse(fs.readFileSync(app.providersJsonPath(), 'utf8'))
  assert.equal(onDisk.providers.find((p) => p.id === 'workbuddy').proxy, `http://127.0.0.1:${res.routes.workbuddy.port}`)

  const listeners = app.buildRouteListeners()
  assert.equal(listeners.length, 1)
  assert.equal(listeners[0].proxy, 'HK-01')
  assert.equal(listeners[0].listen, '127.0.0.1')
  const built = app.core.buildConfig({ mode: 'rule', tun: { enable: true }, proxies: [{ name: 'HK-01', type: 'ss' }] }, 'rule', listeners)
  assert.equal(built.listeners[0].proxy, 'HK-01')
  assert.equal(built.tun, undefined)
  assert.equal(built['mixed-port'], 18090)

  // hidden placeholders excluded; names resolved from plugin-providers.json
  assert.deepEqual(res.providers.map((p) => p.name), ['WorkBuddy', '商汤小浣熊'])

  await app.dispatch('providerRoutes.set', { provider: 'raccoon', node: 'JP-02' })
  await app.dispatch('providerRoutes.clear', {})
  const cleared = JSON.parse(fs.readFileSync(app.providersJsonPath(), 'utf8'))
  assert.equal(cleared.providers.some((p) => p.proxy), false)
  assert.deepEqual(app.state.providerRoutes, {})
})

test('event() writes plugin event into core.log and tailCoreLog returns recent lines', async (t) => {
  const app = makeTempHost(t)
  fs.mkdirSync(path.dirname(app.core.logPath), { recursive: true })
  fs.writeFileSync(app.core.logPath, 'old line\n')
  app.event('切换节点：[手动] → HK-01')
  const lines = app.tailCoreLog(80)
  assert.equal(lines[0], 'old line')
  assert.ok(lines.some((l) => l.includes('切换节点：[手动] → HK-01')))
})

test('parseProfile parses real YAML via js-yaml and validates duplicate names', async (t) => {
  const app = makeTempHost(t)
  const parsed = app.parseProfile('proxies:\n  - {name: 香港A, type: ss, server: 1.2.3.4, port: 8388}\nproxy-groups:\n  - {name: 手动, type: select, proxies: [香港A]}\n')
  assert.equal(parsed.proxyCount, 1)
  assert.equal(parsed.groupCount, 1)
  assert.equal(parsed.data.proxies[0].name, '香港A')
  assert.throws(() => app.parseProfile('proxies:\n  - {name: a, type: ss}\n  - {name: a, type: ss}\n'), /重复/)
})
