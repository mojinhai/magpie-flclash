// Behavioral tests for Magpie proxy takeover/restore and the real watchdog process.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { isLoopbackProxy, activateProxy, restoreProxy } from '../lib/magpie-proxy.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('loopback proxy detection and real settings.json activate/restore round-trip', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-proxy-test-'))
  const prev = process.env.MAGPIE_CONFIG_DIR
  process.env.MAGPIE_CONFIG_DIR = tmp
  t.after(() => {
    if (prev === undefined) delete process.env.MAGPIE_CONFIG_DIR
    else process.env.MAGPIE_CONFIG_DIR = prev
    fs.rmSync(tmp, { recursive: true, force: true })
  })

  const settingsFile = path.join(tmp, 'settings.json')
  fs.writeFileSync(settingsFile, JSON.stringify({ proxy: 'http://10.0.0.2:8080', theme: 'dark' }))

  assert.equal(isLoopbackProxy('http://127.0.0.1:18090'), true)
  assert.equal(isLoopbackProxy('socks5://10.0.0.2:1080'), false)

  const backup = {}
  activateProxy('http://127.0.0.1:18090', backup)
  assert.equal(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).proxy, 'http://127.0.0.1:18090')
  assert.equal(backup.saved, 'http://10.0.0.2:8080')

  restoreProxy(backup)
  const after = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
  assert.equal(after.proxy, 'http://10.0.0.2:8080')
  assert.equal(after.theme, 'dark', 'other Magpie settings untouched')
  assert.equal(backup.saved, undefined)
})

test('real watchdog child process restores proxy, cleans provider routes and exits when plugin is disabled', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-wd-test-'))
  try {
    const dataDir = path.join(tmp, 'flclash-plugin')
    fs.mkdirSync(dataDir, { recursive: true })
    const settingsFile = path.join(tmp, 'settings.json')
    const providersFile = path.join(tmp, 'providers.json')
    fs.writeFileSync(settingsFile, JSON.stringify({ proxy: 'http://127.0.0.1:18090' }))
    fs.writeFileSync(path.join(dataDir, 'proxy-backup.json'), JSON.stringify({ saved: 'http://10.0.0.9:7890' }))
    fs.writeFileSync(providersFile, JSON.stringify({ providers: [
      { id: 'a', proxy: 'http://127.0.0.1:18101' },
      { id: 'b', proxy: 'http://127.0.0.1:8080' },
      { id: 'c', proxy: 'direct' },
    ] }))
    fs.writeFileSync(path.join(dataDir, 'state.json'), JSON.stringify({ providerRoutes: { a: { node: 'HK', port: 18101 } } }))
    // Use a custom route port outside 18100-18199 to prove state.json ports are honored:
    const customData = JSON.parse(fs.readFileSync(providersFile, 'utf8'))
    customData.providers[0].proxy = 'http://127.0.0.1:18321'
    fs.writeFileSync(providersFile, JSON.stringify(customData))
    fs.writeFileSync(path.join(dataDir, 'state.json'), JSON.stringify({ providerRoutes: { a: { node: 'HK', port: 18321 } } }))

    // plugin listed with off:true in plugins.json -> watchdog takes disabled branch on tick 1
    const specPath = path.join(tmp, 'plugin-src')
    fs.mkdirSync(specPath, { recursive: true })
    fs.writeFileSync(path.join(tmp, 'plugins.json'), JSON.stringify({ plugins: [{ spec: specPath, off: true }] }))

    const script = path.join(ROOT, 'lib', 'watchdog.mjs')
    const child = spawn(process.execPath, [script, specPath, '39999'], {
      env: { ...process.env, MAGPIE_CONFIG_DIR: tmp },
      stdio: 'ignore',
      windowsHide: true,
    })
    const timeout = setTimeout(() => { try { child.kill('SIGKILL') } catch {} }, 8000)
    const [code] = await once(child, 'exit')
    clearTimeout(timeout)
    assert.equal(code, 0, 'watchdog exited cleanly on disabled plugin')

    assert.equal(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).proxy, 'http://10.0.0.9:7890')
    const provs = JSON.parse(fs.readFileSync(providersFile, 'utf8')).providers
    assert.equal(provs.find((p) => p.id === 'a').proxy, undefined, 'custom-port provider proxy removed')
    assert.equal(provs.find((p) => p.id === 'b').proxy, 'http://127.0.0.1:8080', 'non-route proxy left alone')
    assert.equal(provs.find((p) => p.id === 'c').proxy, 'direct')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})
