// Static regression checks for the node sort controls and the theme switcher.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const html = readFileSync(path.join(ROOT, 'page/ui.html'), 'utf8')
const css = readFileSync(path.join(ROOT, 'page/style.css'), 'utf8')
const js = readFileSync(path.join(ROOT, 'page/app.js'), 'utf8')

test('nodes tab has sort controls and app handles delay/name sorting', () => {
  assert.ok(html.includes('id="sortSeg"'))
  for (const k of ['data-sort="default"', 'data-sort="delay"', 'data-sort="name"']) assert.ok(html.includes(k), k)
  assert.ok(js.includes("nodeSort === 'delay'"))
  assert.ok(js.includes("nodeSort === 'name'"))
  assert.ok(js.includes('fc_node_sort'))
})

test('theme switcher: auto/light/dark, persisted, dark palette in CSS', () => {
  assert.ok(html.includes('id="themeSelect"'))
  assert.ok(html.includes("localStorage.getItem('fc_theme')"))
  assert.ok(js.includes("const THEME_MODES = ['auto', 'light', 'dark']"))
  assert.ok(css.includes(':root[data-theme="dark"]'))
  assert.ok(css.includes('prefers-color-scheme: dark'))
})
