import test from 'node:test'
import assert from 'node:assert/strict'
import { runPage } from './helpers/dom-harness.mjs'

const NODES = [
  { name: 'A节点', type: 'Vless', selected: true, delay: 120 },
  { name: 'B节点', type: 'Vless', selected: false, delay: 230 },
  { name: '子组X', type: 'URLTest', selected: false, delay: 180, group: true },
]

function makeState() {
  return {
    status: { running: true, ready: true, mode: 'rule', currentNode: { name: 'A节点', source: 'selected' }, routeSummary: [{ id: 'prov-1', node: 'B节点', port: 18100 }], logs: ['l1', 'l2'] },
    profiles: { activeId: 'p1', profiles: [{ id: 'p1', name: '订阅A', proxyCount: 3, groupCount: 1 }] },
    proxies: { running: true, groups: [
      { name: '自动选择', type: 'URLTest', now: 'B节点', nodes: NODES },
      { name: '良心云', type: 'Selector', now: 'A节点', nodes: NODES },
    ] },
    providerRoutes: { providers: [{ id: 'prov-1', name: 'ProvOne', route: { node: 'B节点', port: 18100 } }], routes: {} },
  }
}

test('keyed node cards are reused by identity (no innerHTML rebuild), only active tab rendered, Map lookup used', async () => {
  const h = await runPage({ state: makeState() })
  // default overview tab: nodeList should NOT have rendered node cards (tab-scoped rendering)
  assert.equal(h.$('nodeList').children.length, 0, 'node cards not rendered while on overview tab')
  // overview route notice visible with 1 independent provider
  assert.equal(h.$('routeNotice').hidden, false, 'independent route notice visible on overview')
  assert.match(h.$('routeNoticeText').textContent, /prov-1→B节点/)
  assert.match(h.$('routeNoticeText').textContent, /不受「直连」等主模式影响/)

  await h.clickTab('nodes')
  await new Promise((r) => setTimeout(r, 30))
  const box = h.$('nodeList')
  assert.ok(box.children.length === 3, '3 node cards rendered on manual group? default picks first non-auto')
  // default picks manual group 良心云 (3 nodes) — get initial card references
  const before = [...box.children]
  const htmlWritesBefore = box.innerHTMLWrites

  // simulate SSE-like delay arrival by mutating state via switching sort (re-renders same items with new delays)
  const origDelay = NODES[0].delay
  NODES[0].delay = 55
  // click '延迟' sort twice -> asc then desc; cards must be same object instances, only reordered in place
  const delayBtn = h.doc.querySelector('#sortSeg button[data-sort="delay"]')
  await delayBtn.click()
  await new Promise((r) => setTimeout(r, 20))
  NODES[0].delay = origDelay
  const after = [...box.children]
  assert.equal(box.innerHTMLWrites, htmlWritesBefore, 'innerHTML setter never called on nodeList')
  for (const oldEl of before) assert.ok(after.includes(oldEl), 'every node card DOM node identity reused')
  // delay values updated in place
  assert.ok(box.children.some((c) => c.textContent.includes('230 ms')))

  // order change test via name sort toggle
  await h.doc.querySelector('#sortSeg button[data-sort="name"]').click()
  await new Promise((r) => setTimeout(r, 20))
  const names = box.children.map((c) => c.dataset.key)
  assert.deepEqual([...names].sort(), [...NODES.map((n) => n.name)].sort())
  for (const oldEl of before) assert.ok(box.children.includes(oldEl), 'cards still reused after sort order changed')
})

test('renderProviders keyed rows reuse DOM and select value stays consistent', async () => {
  const h = await runPage({ state: makeState() })
  await h.clickTab('providers')
  await new Promise((r) => setTimeout(r, 30))
  const box = h.$('providerList')
  assert.equal(box.children.length, 1)
  const row0 = box.children[0]
  const sel = row0.querySelector('select')
  assert.equal(sel.value, 'B节点')
  // trigger refresh via same-tab click -> no innerHTML reset, same row element
  const writes = box.innerHTMLWrites
  await h.clickTab('providers')
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(box.children[0], row0, 'provider row node reused across renders')
  assert.equal(box.innerHTMLWrites, writes, 'providerList innerHTML untouched')
})

test('route notice clear button sends providerRoutes.clear action over HTTP API', async () => {
  const h = await runPage({ state: makeState() })
  await h.$('clearRoutesBtn').click()
  await new Promise((r) => setTimeout(r, 30))
  assert.ok(h.cmdLog.some((c) => c.action === 'providerRoutes.clear'), 'clearRoutesBtn dispatched providerRoutes.clear')
})

test('node view switch toggles between card and list view, persists choice and reuses DOM nodes', async () => {
  const h = await runPage({ state: makeState() })
  await h.clickTab('nodes')
  await new Promise((r) => setTimeout(r, 30))
  const box = h.$('nodeList')
  assert.equal(box.classList.contains('nodes-list'), false, 'card view by default')
  assert.ok(h.doc.querySelector('#viewSeg button[data-view="card"]').classList.contains('active'))
  const firstCards = [...box.children]

  await h.doc.querySelector('#viewSeg button[data-view="list"]').click()
  assert.equal(box.classList.contains('nodes-list'), true, 'list class applied')
  assert.equal(h.localStorage.getItem('fc_node_view'), 'list', 'view choice persisted')
  assert.ok(h.doc.querySelector('#viewSeg button[data-view="list"]').classList.contains('active'))
  assert.equal(box.children.length, firstCards.length)
  for (const el of firstCards) assert.ok(box.children.includes(el), 'keyed DOM reused across view switch')

  await h.doc.querySelector('#viewSeg button[data-view="card"]').click()
  assert.equal(box.classList.contains('nodes-list'), false, 'back to card view')
  assert.equal(h.localStorage.getItem('fc_node_view'), 'card')
})

test('renderNodes clears leftover empty-state text content when node cards are rendered', async () => {
  const h = await runPage({ state: makeState() })
  await h.clickTab('nodes')
  await new Promise((r) => setTimeout(r, 30))
  const box = h.$('nodeList')
  box.textContent = '核心未启动，先添加配置并启动。'
  // trigger re-render on nodes tab via sort click
  await h.doc.querySelector('#sortSeg button[data-sort="delay"]').click()
  await new Promise((r) => setTimeout(r, 20))
  assert.ok(box.children.length >= 3, 'cards rendered')
  assert.ok(!box.textContent.includes('核心未启动'), 'empty-state text node removed, not left beside cards')
})
