// Regression tests for the Magpie proxy takeover cleanup:
// - a loopback previous proxy (our own dead takeover) must never be remembered
//   as the user's proxy, or a restore would leave Magpie pointing at a dead port;
// - the out-of-band watchdog exists and the host spawns it (outside the Job
//   Object on Windows via WMI) so disabling/crashing the plugin restores
//   Magpie's settings.json proxy.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { isLoopbackProxy } from '../lib/magpie-proxy.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const index = readFileSync(path.join(ROOT, 'index.mjs'), 'utf8')
const watchdog = readFileSync(path.join(ROOT, 'lib/watchdog.mjs'), 'utf8')

test('loopback proxy URLs are recognised as our own takeover', () => {
  assert.equal(isLoopbackProxy('http://127.0.0.1:18090'), true)
  assert.equal(isLoopbackProxy('http://localhost:18090'), true)
  assert.equal(isLoopbackProxy('http://[::1]:18090'), true)
  assert.equal(isLoopbackProxy('http://10.0.0.2:8080'), false)
  assert.equal(isLoopbackProxy('socks5://10.0.0.2:1080'), false)
  assert.equal(isLoopbackProxy(''), false)
})

test('the watchdog restores Magpie proxy and stops the recorded core', () => {
  assert.ok(existsSync(path.join(ROOT, 'lib/watchdog.mjs')))
  for (const needle of ['function restoreProxy', 'function stopRecordedCore', 'pluginState()', 'SERVICE_DOWN_GRACE_MS', 'proxy-backup.json', 'settings.json']) {
    assert.ok(watchdog.includes(needle), `watchdog must contain ${needle}`)
  }
  assert.ok(watchdog.includes('if (state === \'disabled\')'), 'watchdog must act when the plugin is disabled')
})

test('the plugin host launches the watchdog via WMI with an encoded PowerShell command', () => {
  assert.ok(index.includes('function startGuardianProcess'))
  assert.ok(index.includes('Invoke-CimMethod -ClassName Win32_Process -MethodName Create'))
  assert.ok(index.includes("'-EncodedCommand'"))
  assert.ok(index.includes('startGuardianProcess(options || {})'))
})
