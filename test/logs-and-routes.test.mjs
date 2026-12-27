// Static regression checks for: mihomo log capture + plugin event log,
// per-provider routing (listeners + providers.json proxy) and watchdog cleanup.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const app = readFileSync(path.join(ROOT, 'lib/app.mjs'), 'utf8')
const mihomo = readFileSync(path.join(ROOT, 'lib/mihomo.js'), 'utf8')
const watchdog = readFileSync(path.join(ROOT, 'lib/watchdog.mjs'), 'utf8')
const index = readFileSync(path.join(ROOT, 'index.mjs'), 'utf8')
const page = readFileSync(path.join(ROOT, 'page/app.js'), 'utf8')
const html = readFileSync(path.join(ROOT, 'page/ui.html'), 'utf8')

test('mihomo stdout/stderr is captured into core.log; log rotates at 3MB', () => {
  assert.ok(mihomo.includes("stdio: ['ignore', 'pipe', 'pipe']"))
  assert.ok(mihomo.includes('attachLogPipe(child.stdout)'))
  assert.ok(mihomo.includes("fs.renameSync(this.logPath, `${this.logPath}.1`)"))
})

test('plugin events are appended to the log: node switch, mode switch, route changes', () => {
  assert.ok(app.includes('event(message)'))
  assert.ok(app.includes('切换节点：'))
  assert.ok(app.includes('切换模式：'))
  assert.ok(app.includes('供应商分流：'))
  assert.ok(app.includes('供应商分流取消：'))
  assert.ok(app.includes('logs: this.tailCoreLog(80)'))
})

test('per-provider routing: mihomo listeners pinned to a node + Magpie providers.json proxy', () => {
  assert.ok(mihomo.includes('buildConfig(profile, mode = \'rule\', listeners = [])'))
  assert.ok(mihomo.includes('source.listeners = listeners.map'))
  assert.ok(app.includes('buildRouteListeners()'))
  assert.ok(app.includes("type: 'mixed', port, listen: '127.0.0.1', proxy: r.node"))
  assert.ok(app.includes("case 'providerRoutes.list'"))
  assert.ok(app.includes("case 'providerRoutes.set'"))
  assert.ok(app.includes('p.proxy = url'))
  assert.ok(app.includes('ensureProviderProxies()'))
  assert.ok(index.includes("providerRoutes: await app.dispatch('providerRoutes.list')"))
})

test('reload keeps Magpie proxy (avoids Magpie restarting the host on proxy change)', () => {
  assert.ok(app.includes('keepProxy: true'))
  assert.ok(app.includes('!options.keepProxy'))
})

test('watchdog removes per-provider proxy URLs on disable / service down', () => {
  assert.ok(watchdog.includes('function cleanProviderProxies'))
  assert.ok(watchdog.includes('cleanProviderProxies()'))
})

test('page has a 分流 tab with per-provider node selects, filtering info entries', () => {
  assert.ok(html.includes('data-tab="providers"'))
  assert.ok(html.includes('id="providerList"'))
  assert.ok(page.includes('function renderProviders()'))
  assert.ok(page.includes("send('providerRoutes.set'"))
  assert.ok(page.includes('/剩余流量|套餐到期|流量：|到期：/'))
})
