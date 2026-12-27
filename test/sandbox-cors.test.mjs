// Regression checks: Magpie hosts plugin pages in a sandboxed iframe (opaque origin
// → Origin: null). The local service must answer CORS preflight for Origin: null,
// gate commands on the per-host token baked into ui.html, and the page must send it.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const index = readFileSync(path.join(ROOT, 'index.mjs'), 'utf8')
const page = readFileSync(path.join(ROOT, 'page/app.js'), 'utf8')
const html = readFileSync(path.join(ROOT, 'page/ui.html'), 'utf8')

test('service answers CORS preflight and echoes ACAO null only for Origin: null', () => {
  assert.ok(index.includes("req.headers.origin === 'null'"))
  assert.ok(index.includes("'Access-Control-Allow-Origin': 'null'"))
  assert.ok(index.includes("req.method === 'OPTIONS' && tail === 'cmd'"))
  assert.ok(index.includes("'Access-Control-Allow-Headers': 'Content-Type, X-FC-Token'"))
  assert.ok(index.includes("'Access-Control-Allow-Methods': 'POST, OPTIONS'"))
})

test('commands require the per-host token; ui.html serves it via %%FC_TOKEN%% placeholder', () => {
  assert.ok(index.includes('crypto.randomBytes(16).toString(\'hex\')'))
  assert.ok(index.includes("replace(/%%FC_TOKEN%%/g, serviceToken)"))
  assert.ok(index.includes("req.headers['x-fc-token'] !== serviceToken"))
  assert.ok(html.includes('window.__FC_TOKEN__ = "%%FC_TOKEN%%"'))
  // the placeholder must not collide with the variable name anymore
  assert.ok(!index.includes('/__FC_TOKEN__/g'))
})

test('page sends X-FC-Token header and keeps error banners sticky', () => {
  assert.ok(page.includes("'X-FC-Token': token || ''"))
  assert.ok(page.includes('sendCmdWithTokenRefresh(cmd, args)'))
  assert.ok(page.includes('stickyBanner'))
  assert.ok(page.includes("stickyBanner = '✗ 命令发送失败：'"))
})
