import test from 'node:test'
import assert from 'node:assert/strict'
import { buildProviderRoutesList } from '../lib/app.mjs'

test('hides Magpie hidden template placeholders (kiro, qoder-cn) and resolves Chinese names', () => {
  const raw = [
    { id: 'kiro', name: '', hidden: true, off: false },
    { id: 'qoder-cn', name: '', hidden: true, proxy: 'direct' },
    { id: 'raccoon', name: '', off: false },
    { id: 'workbuddy-ai', name: '', off: false },
    { id: 'loomy', name: '', off: true },
  ]
  const names = { raccoon: '商汤小浣熊', workbuddy: 'WorkBuddy', 'workbuddy-ai': 'WorkBuddy AI' }
  const out = buildProviderRoutesList(raw, names, {})
  assert.deepEqual(out.map((p) => p.id), ['raccoon', 'workbuddy-ai', 'loomy'])
  assert.equal(out[0].name, '商汤小浣熊')
  assert.equal(out[1].name, 'WorkBuddy AI')
  assert.equal(out[2].off, true)
})

test('keeps a hidden provider visible if user already assigned a route to it', () => {
  const raw = [{ id: 'kiro', name: '', hidden: true }]
  const routes = { kiro: { node: 'HK', port: 18101 } }
  const out = buildProviderRoutesList(raw, {}, routes)
  assert.equal(out.length, 1)
  assert.equal(out[0].name, 'Kiro')
  assert.equal(out[0].route.node, 'HK')
})
