// Regression tests for the command path.
//
// 1. Magpie restarts the plugin host on every options.set and hands it the same
//    persisted options again, so a one-shot command left in options must run
//    only once per cmdId (a stale `core.stop` used to replay on every reload).
// 2. The page is served from the plugin's own local HTTP service and posts
//    commands to api/cmd — it must NOT call magpie.options.set for ordinary
//    commands (that restarts the host and kills the mihomo core child).
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const index = readFileSync(path.join(ROOT, 'index.mjs'), 'utf8')
const page = readFileSync(path.join(ROOT, 'page/app.js'), 'utf8')

test('ordinary commands are deduped by cmdId (a stale cmd is not replayed)', () => {
  assert.ok(
    index.includes("if (readJson(LAST_CMD, {}).id !== cmdId) {"),
    'index.mjs must gate non-live commands on LAST_CMD.id !== cmdId',
  )
  assert.ok(
    index.includes("writeJson(LAST_CMD, { id: cmdId, at: Date.now() })"),
    'index.mjs must record the handled cmdId for ordinary commands',
  )
})

test('the page posts commands to the local service, not to magpie.options.set', () => {
  assert.ok(page.includes("fetch('api/cmd'"), 'page must call the local api/cmd endpoint')
  assert.ok(!/magpie\.options\.set\s*\(/.test(page), 'page must not call bridge options.set for commands')
  assert.ok(index.includes('function startService('), 'index.mjs must host the local service')
  assert.ok(index.includes("tail === 'cmd'"), 'service must handle POST .../cmd')
  assert.ok(index.includes("tail === 'state.js'"), 'service must serve state.js')
})

test('the hosted Magpie page is a boot page that navigates to the service', () => {
  assert.ok(existsSync(path.join(ROOT, 'page/ui.html')), 'the real UI must exist as page/ui.html')
  const boot = readFileSync(path.join(ROOT, 'page/index.html'), 'utf8')
  assert.ok(boot.includes('boot.js'), 'page/index.html must load boot.js')
  const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
  assert.equal(pkg.magpie.page.service.port, 3488)
})
