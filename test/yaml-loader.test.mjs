import test from 'node:test'
import assert from 'node:assert/strict'
import { loadYaml, prefetchYamlFallback } from '../lib/yaml.mjs'
import { MagpieFlClashHost } from '../lib/app.mjs'

test('loadYaml resolves js-yaml and parses complex mihomo subscription YAML (anchors, flow maps, quotes)', () => {
  const text = `
common: &base
  type: ss
  port: 8388
proxies:
  - <<: *base
    name: "香港 01 | BGP"
    server: 10.0.0.1
  - name: '日本-02:专线'
    type: vmess
    server: example.com
    port: 443
proxy-groups:
  - {name: 手动选择, type: select, proxies: ["香港 01 | BGP", '日本-02:专线']}
`
  const doc = loadYaml(text)
  assert.equal(doc.proxies.length, 2)
  assert.equal(doc.proxies[0].type, 'ss')
  assert.equal(doc.proxies[0].port, 8388)
  assert.equal(doc.proxies[0].name, '香港 01 | BGP')
  assert.equal(doc.proxies[1].name, '日本-02:专线')
  assert.deepEqual(doc['proxy-groups'][0].proxies, ['香港 01 | BGP', '日本-02:专线'])

  const app = Object.create(MagpieFlClashHost.prototype)
  const parsed = app.parseProfile(text)
  assert.equal(parsed.proxyCount, 2)
  assert.throws(() => app.parseProfile('proxies:\n  - {name: 节点A, type: ss}\n  - {name: 节点A, type: ss}'), /重复/)
})

test('prefetchYamlFallback is a no-op resolved promise when js-yaml npm dependency is installed', async () => {
  await prefetchYamlFallback()
})
