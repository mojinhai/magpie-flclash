// Regression tests for the "节点点了切不过去 / 测速没反应" fixes:
// - the page must not drop clicks behind a global busy flag;
// - node clicks get optimistic feedback;
// - the node list is not rebuilt on every poll when nothing changed;
// - proxies.testAllLive is handled over the HTTP API (not only the legacy options path).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const index = readFileSync(path.join(ROOT, 'index.mjs'), 'utf8')
const app = readFileSync(path.join(ROOT, 'page/app.js'), 'utf8')

test('page no longer drops clicks behind a global busy lock', () => {
  assert.ok(!/\bif\s*\(\s*busy\s*\)\s*return/.test(app), 'no busy-guard in send()/handlers')
  assert.ok(app.includes('let pending = 0'))
  assert.ok(app.includes('optimisticSelect('))
  assert.ok(app.includes('if (sig === lastNodesSig) return'))
  assert.ok(app.includes('if (sig === lastProfilesSig) return'))
})

test('node clicks are allowed while a live test is running', () => {
  const clickHandler = app.slice(app.indexOf("row.addEventListener('click'"))
  assert.ok(!clickHandler.slice(0, 400).includes('if (testing) return'))
})

test('HTTP api/cmd handles proxies.testAllLive with progress snapshots', () => {
  assert.ok(index.includes("action === 'proxies.testAllLive'"))
  assert.ok(index.includes('let liveTestRunning = false'))
  assert.ok(index.includes('liveTestAll(app, args, cmdId)'))
})
