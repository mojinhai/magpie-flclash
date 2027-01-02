// Behavioral tests for service early binding (before core ready) and boot.js probe.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { createLocalService } from '../lib/service.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('index.mjs exports ONLY MagpieFlClashPlugin (Magpie calls every export as a plugin)', async () => {
  const mod = await import('../index.mjs')
  assert.deepEqual(Object.keys(mod), ['MagpieFlClashPlugin'])
  assert.equal(typeof mod.MagpieFlClashPlugin, 'function')
})

test('service answers /ping.js and buildingState before host finishes init', async (t) => {
  const svc = createLocalService({
    getApp: async () => null, isReady: () => false, pageDir: path.join(ROOT, 'page'), defaultPort: 0,
  })
  svc.listen(0)
  if (!svc.server.listening) await once(svc.server, 'listening')
  t.after(() => svc.close())
  const base = `http://127.0.0.1:${svc.server.address().port}`

  const ping = await fetch(base + '/ping.js')
  assert.equal(ping.status, 200)
  assert.match(await ping.text(), /__FC_SERVICE_UP=1/)

  const st = await (await fetch(base + '/api/state')).json()
  assert.equal(st.status.starting, true)
  assert.equal(st.status.running, false)
})

test('boot.js probes ping.js via script tag and navigates to configured service port', async () => {
  const bootSrc = fs.readFileSync(path.join(ROOT, 'page/boot.js'), 'utf8')
  const scripts = []
  let replaced = null
  const document = {
    getElementById: () => ({ textContent: '' }),
    createElement: (tag) => ({ tagName: tag.toUpperCase(), set src(v) { this._src = v; setTimeout(() => this.onload && this.onload(), 5) }, get src() { return this._src } }),
    head: { appendChild: (el) => { scripts.push(el); return el } },
    documentElement: { appendChild: (el) => { scripts.push(el); return el } },
  }
  const context = {
    window: { magpie: { ready: Promise.resolve(), options: { get: async () => ({ port: 4123 }) } } },
    document,
    location: { hostname: '127.0.0.1', replace: (url) => { replaced = url } },
    setTimeout, clearTimeout, Promise,
  }
  vm.createContext(context)
  vm.runInContext(bootSrc, context)
  await new Promise((r) => setTimeout(r, 120))
  assert.equal(replaced, 'http://127.0.0.1:4123/')
  assert.ok(scripts.length >= 1 && scripts[0].src.includes('ping.js'), 'probes ping.js before navigating')
})
