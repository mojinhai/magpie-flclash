// Behavioral tests for merged native batch speedtest and single-flight dedupe.
import test from 'node:test'
import assert from 'node:assert/strict'
import { MihomoCore } from '../lib/mihomo.js'
import { MagpieFlClashHost } from '../lib/app.mjs'

test('MihomoCore.testBatch calls native testGroup once for a named group (no per-node loop) and emits events', async () => {
  const core = Object.create(MihomoCore.prototype)
  core.delayCache = new Map()
  const groupCalls = []
  const nodeCalls = []
  core.testNode = async (name) => { nodeCalls.push(name); return 10 }
  core.snapshotProxies = async () => ({
    groups: [
      { name: '自动选择', type: 'URLTest', nodes: [{ name: 'n1' }, { name: 'n2' }] },
      { name: '手动组', type: 'Selector', testable: true, nodes: [{ name: 'n1' }, { name: 'n2' }, { name: 'n3' }] },
    ],
  })
  core.testGroup = async (g, timeout) => {
    groupCalls.push([g, timeout])
    return { n1: 120, n2: 230, n3: 0 }
  }

  const events = []
  const out = await core.testBatch({ group: '手动组', timeout: 3500 }, (e) => events.push(e))
  assert.deepEqual(groupCalls, [['手动组', 3500]], 'one native group call instead of looping nodes')
  assert.equal(nodeCalls.length, 0, 'legacy per-node testNode not used')
  assert.deepEqual(out.delays, { n1: 120, n2: 230, n3: 0 })
  assert.equal(out.tested, 3)
  assert.ok(Number.isFinite(out.ms))
  assert.equal(events[events.length - 1].type, 'done')

  // all-groups mode deduplicates into merged delays map and runs non-GLOBAL testable groups
  const allOut = await core.testBatch({ timeout: 3500 })
  assert.ok(allOut.delays.n1 > 0)
  assert.equal(core.delayCache.get('n1'), undefined, 'mocked testGroup bypassed cache; delays map still populated')
})

test('host runBatchTest single-flights concurrent callers into one underlying run and proxies.testAll merges legacy action', async () => {
  const host = Object.create(MagpieFlClashHost.prototype)
  let runs = 0
  host.core = {
    running: true,
    ready: true,
    async testBatch({ group, timeout }) {
      runs += 1
      await new Promise((r) => setTimeout(r, 30))
      return { group, timeout, tested: 2, delays: { a: 50 }, ms: 30 }
    },
  }
  const [r1, r2] = await Promise.all([
    host.dispatch('proxies.testAll', { group: 'g1' }),
    host.dispatch('proxies.testAllLive', { group: 'g1' }),
  ])
  assert.equal(runs, 1, 'concurrent test requests share one kernel run')
  assert.equal(r1.tested, 2)
  assert.equal(r2.tested, 2)
})
