// Regression tests for the boot-page probe that avoids the "127.0.0.1 refused"
// browser error right after a Magpie restart:
// - the local service must answer /ping.js even while the core is still starting
//   (service binds before run()/core start in index.mjs);
// - boot.js must probe ping.js before navigating and fall back when CSP blocks it.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const index = readFileSync(path.join(ROOT, 'index.mjs'), 'utf8')
const boot = readFileSync(path.join(ROOT, 'page/boot.js'), 'utf8')

test('local service answers ping.js and binds before the core starts', () => {
  assert.ok(index.includes("tail === 'ping.js'"))
  assert.ok(index.includes('__FC_SERVICE_UP'))
  assert.ok(index.includes('buildingState()'))
  // startService must be invoked before run() in the plugin entry
  const entry = index.slice(index.indexOf('export const MagpieFlClashPlugin'))
  const startIdx = entry.indexOf('startService(')
  const runIdx = entry.indexOf('await run(')
  assert.ok(startIdx >= 0 && runIdx >= 0 && startIdx < runIdx, 'startService must be called before run')
})

test('boot page probes ping.js before navigating and handles CSP block', () => {
  assert.ok(boot.includes('ping.js'))
  assert.ok(boot.includes('probeService'))
  assert.ok(boot.includes('securitypolicyviolation'))
  assert.ok(boot.indexOf('probeService') < boot.lastIndexOf('location.replace(target)'))
})
