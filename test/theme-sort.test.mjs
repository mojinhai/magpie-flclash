// Behavioral tests for node sorting and theme switcher on real page/app.js in a DOM harness.
import test from 'node:test'
import assert from 'node:assert/strict'
import { runPage } from './helpers/dom-harness.mjs'

const GROUP_NODES = [
  { name: 'node10', type: 'Vless', selected: false, delay: null },
  { name: 'node2', type: 'Vless', selected: false, delay: 300 },
  { name: 'node1', type: 'Vless', selected: true, delay: 80 },
]

test('sort controls order by delay (unmeasured last) and name, persist localStorage', async () => {
  const state = { status: { running: true, ready: true }, proxies: { running: true, groups: [{ name: '手动', type: 'Selector', nodes: GROUP_NODES }] } }
  const h = await runPage({ state })
  await h.clickTab('nodes')
  await new Promise((r) => setTimeout(r, 30))
  const names = () => h.$('nodeList').children.map((c) => c.dataset.key)

  assert.deepEqual(names(), ['node10', 'node2', 'node1'], 'default order preserved initially')

  await h.doc.querySelector('#sortSeg button[data-sort="delay"]').click()
  await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual(names(), ['node1', 'node2', 'node10'], 'delay asc puts unmeasured last')
  assert.equal(h.localStorage.getItem('fc_node_sort'), 'delay')

  await h.doc.querySelector('#sortSeg button[data-sort="delay"]').click()
  await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual(names(), ['node2', 'node1', 'node10'], 'delay desc reverses measured nodes')

  await h.doc.querySelector('#sortSeg button[data-sort="name"]').click()
  await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual(names(), ['node1', 'node2', 'node10'], 'natural name sort uses numeric collation')
})

test('theme switcher sets/removes data-theme attribute and persists fc_theme', async () => {
  const h = await runPage({ state: { status: { running: false } } })
  const sel = h.$('themeSelect')
  sel.value = 'light'
  await sel.dispatch('change')
  assert.equal(h.doc.documentElement.getAttribute('data-theme'), 'light')
  assert.equal(h.localStorage.getItem('fc_theme'), 'light')

  sel.value = 'dark'
  await sel.dispatch('change')
  assert.equal(h.doc.documentElement.getAttribute('data-theme'), 'dark')

  sel.value = 'auto'
  await sel.dispatch('change')
  assert.equal(h.doc.documentElement.getAttribute('data-theme'), null)
  assert.equal(h.localStorage.getItem('fc_theme'), 'auto')
})

test('page hidden pauses fallback polling and visibilitychange refreshes once visible', async () => {
  const state = { status: { running: true, ready: true, mode: 'rule' } }
  const h = await runPage({ state })
  const before = h.fetchLog.filter((u) => u.includes('api/state')).length
  assert.ok(h.intervalCbs.length >= 1, 'fallback interval registered')
  h.doc.hidden = true
  for (const cb of h.intervalCbs) cb()
  const duringHidden = h.fetchLog.filter((u) => u.includes('api/state')).length
  assert.equal(duringHidden, before, 'no fallback polling while document.hidden')
  h.doc.hidden = false
  await h.doc.dispatch('visibilitychange')
  await new Promise((r) => setTimeout(r, 30))
  const afterVisible = h.fetchLog.filter((u) => u.includes('api/state')).length
  assert.ok(afterVisible > before, 'visibilitychange triggers fresh fetch when visible again')
})
