// Minimal DOM + vm harness that runs real page/keyed.js and page/app.js against real page/ui.html.
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

function camel(s) { return s.replace(/-([a-z])/g, (_, c) => c.toUpperCase()) }

class El {
  constructor(tag, doc) {
    this.tagName = String(tag).toUpperCase()
    this.ownerDocument = doc
    this.nodeType = 1
    this.children = []
    this.parentNode = null
    this.dataset = {}
    this.attrs = {}
    this.style = {}
    this._className = ''
    this._text = ''
    this._html = null
    this.value = ''
    this.checked = false
    this.disabled = false
    this.hidden = false
    this._listeners = {}
    this.innerHTMLWrites = 0
    const self = this
    this.classList = {
      get _set() { return new Set(self._className ? self._className.split(/\s+/).filter(Boolean) : []) },
      _sync(set) { self._className = [...set].join(' ') },
      add(...cs) { const s = this._set; cs.forEach((c) => s.add(c)); this._sync(s) },
      remove(...cs) { const s = this._set; cs.forEach((c) => s.delete(c)); this._sync(s) },
      contains(c) { return this._set.has(c) },
      toggle(c, force) {
        const s = this._set
        const want = force === undefined ? !s.has(c) : !!force
        if (want) s.add(c); else s.delete(c)
        this._sync(s)
        return want
      },
    }
  }
  get className() { return this._className }
  set className(v) { this._className = String(v || '') }
  get childNodes() { return this._text ? [{ nodeType: 3, _isText: true }, ...this.children] : [...this.children] }
  get id() { return this.attrs.id || '' }
  set id(v) { this.attrs.id = v }
  get textContent() {
    if (this.children.length) return this._text + this.children.map((c) => c.textContent).join('')
    return this._text
  }
  set textContent(v) { this._text = String(v ?? ''); this._html = null; this.children.forEach((c) => { c.parentNode = null }); this.children = [] }
  get innerHTML() {
    if (this._html !== null) return this._html
    return this._text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  }
  set innerHTML(v) { this.innerHTMLWrites++; this._html = String(v); this._text = ''; this.children.forEach((c) => { c.parentNode = null }); this.children = [] }
  appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); this.children.push(c); c.parentNode = this; return c }
  removeChild(c) { if (c && c._isText) { this._text = ''; return c } const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c }
  insertBefore(n, ref) {
    if (n.parentNode) n.parentNode.removeChild(n)
    const i = ref ? this.children.indexOf(ref) : -1
    if (i < 0) this.children.push(n)
    else this.children.splice(i, 0, n)
    n.parentNode = this
    return n
  }
  remove() { if (this.parentNode) this.parentNode.removeChild(this) }
  setAttribute(k, v) {
    this.attrs[k] = String(v)
    if (k.startsWith('data-')) this.dataset[camel(k.slice(5))] = String(v)
    if (k === 'class') this.className = String(v)
  }
  getAttribute(k) { return this.attrs[k] ?? null }
  removeAttribute(k) { delete this.attrs[k] }
  addEventListener(type, fn) { (this._listeners[type] ||= []).push(fn) }
  async dispatch(type, extra = {}) {
    const ev = { target: this, preventDefault() {}, stopPropagation() {}, ...extra }
    const fns = this._listeners[type] || []
    for (const f of fns) await f(ev)
  }
  click() { return this.dispatch('click') }
  querySelectorAll(sel) { return queryAll(this, sel) }
  querySelector(sel) { return queryAll(this, sel)[0] || null }
}

function matchSimple(el, sel) {
  // supports tag, #id, .cls, [attr="v"], [attr] compound
  const re = /([a-zA-Z0-9_-]+)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g
  let m, matchedAny = false
  while ((m = re.exec(sel))) {
    matchedAny = true
    if (m[1]) { if (el.tagName !== m[1].toUpperCase()) return false }
    else if (m[2]) { if (el.id !== m[2]) return false }
    else if (m[3]) { if (!el.classList.contains(m[3])) return false }
    else if (m[4]) {
      const key = m[4]
      const val = key.startsWith('data-') ? el.dataset[camel(key.slice(5))] : (el[key] !== undefined && (key === 'id' || key === 'role' || key === 'type')) ? el[key] : el.attrs[key]
      if (m[5] === undefined) { if (val === undefined || val === '' && key.startsWith('data-') && !(key in el.attrs)) return false; if (val === undefined) return false }
      else if (String(val) !== m[5]) return false
    }
  }
  return matchedAny
}

function matchesChain(el, selector) {
  const parts = selector.trim().split(/\s+/).filter(Boolean)
  if (!parts.length || !matchSimple(el, parts[parts.length - 1])) return false
  let cur = el.parentNode
  for (let i = parts.length - 2; i >= 0; i--) {
    while (cur && !matchSimple(cur, parts[i])) cur = cur.parentNode
    if (!cur) return false
    cur = cur.parentNode
  }
  return true
}

function walk(root, out = []) {
  for (const c of root.children) { out.push(c); walk(c, out) }
  return out
}

function queryAll(root, selector) {
  return walk(root).filter((el) => matchesChain(el, selector))
}

class Doc extends El {
  constructor() {
    super('#document', null)
    this.ownerDocument = this
    this.documentElement = new El('html', this)
    this.head = new El('head', this.documentElement)
    this.body = new El('body', this.documentElement)
    this.documentElement.appendChild(this.head)
    this.documentElement.appendChild(this.body)
    this.hidden = false
  }
  createElement(tag) { return new El(tag, this) }
  getElementById(id) { return walk(this.documentElement).find((e) => e.id === id) || null }
  querySelectorAll(sel) { return queryAll(this.documentElement, sel) }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null }
}

function loadHtmlIntoDocument(html, doc) {
  const voidTags = new Set(['meta', 'link', 'input', 'br', 'hr', 'img'])
  const stack = [doc.body]
  const cleaned = html.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<!--[\s\S]*?-->/g, '')
  const re = /<(\/?)([a-zA-Z0-9-]+)([^>]*)>/g
  let m
  while ((m = re.exec(cleaned))) {
    const closing = m[1] === '/'
    const tag = m[2].toLowerCase()
    if (tag === 'html' || tag === 'head' || tag === 'body' || tag === '!doctype') continue
    if (closing) { if (stack.length > 1 && stack[stack.length - 1].tagName === tag.toUpperCase()) stack.pop(); continue }
    const el = new El(tag, doc)
    const attrRe = /([\w-]+)(?:="([^"]*)")?/g
    let a
    while ((a = attrRe.exec(m[3]))) {
      if (!a[1]) continue
      el.setAttribute(a[1], a[2] ?? '')
      if (a[1] === 'value') el.value = a[2] || ''
    }
    stack[stack.length - 1].appendChild(el)
    if (!voidTags.has(tag)) stack.push(el)
  }
}

export async function runPage({ state = {}, onCmd = null, hash = '', fetchLog = [] } = {}) {
  const doc = new Doc()
  loadHtmlIntoDocument(fs.readFileSync(path.join(ROOT, 'page/ui.html'), 'utf8'), doc)
  const store = new Map()
  const localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) }
  const cmdLog = []
  const intervalCbs = []
  const pendingResolvers = []

  function sliceFor(partStr) {
    const want = new Set(String(partStr || 'all').split(','))
    const has = (...names) => want.has('all') || names.some((n) => want.has(n))
    const out = { generatedAt: new Date().toISOString() }
    if (has('overview', 'status', 'profiles', 'nodes', 'providers', 'logs')) out.status = state.status || {}
    if (has('profiles')) out.profiles = state.profiles || { activeId: null, profiles: [] }
    if (has('nodes', 'proxies', 'providers')) out.proxies = state.proxies || { running: true, groups: [] }
    if (has('providers', 'providerRoutes')) out.providerRoutes = state.providerRoutes || { providers: [], routes: {} }
    return out
  }

  const fetchImpl = async (url, init = {}) => {
    fetchLog.push(String(url))
    if (String(url).includes('api/state')) {
      const part = new URL(String(url), 'http://x').searchParams.get('part')
      return { ok: true, status: 200, json: async () => sliceFor(part) }
    }
    if (String(url).includes('api/cmd')) {
      const body = JSON.parse(init.body || '{}')
      cmdLog.push(body)
      if (onCmd) return { ok: true, status: 200, json: async () => await onCmd(body) }
      return { ok: true, status: 200, json: async () => ({ ok: true, value: {} }) }
    }
    if (String(url).includes('api/events')) {
      // keep open until test ends
      return { ok: true, status: 200, body: { getReader: () => ({ read: () => new Promise((resolve) => pendingResolvers.push(resolve)), cancel: async () => {} }) } }
    }
    return { ok: true, status: 200, text: async () => '' }
  }

  const windowObj = { __FC_TOKEN__: 'tok-test' }
  const ctx = {
    window: windowObj, document: doc, localStorage, location: { hash }, history: { replaceState() {} },
    fetch: fetchImpl, setTimeout, clearTimeout, setInterval: (fn) => { intervalCbs.push(fn); return intervalCbs.length }, clearInterval: () => {},
    TextDecoder, URL, console: { log() {}, warn() {}, error() {} },
  }
  windowObj.window = windowObj
  windowObj.document = doc
  windowObj.localStorage = localStorage
  vm.createContext(ctx)
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'page/keyed.js'), 'utf8'), ctx)
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'page/app.js'), 'utf8'), ctx)
  await new Promise((r) => setTimeout(r, 80))
  return {
    doc, ctx, windowObj, cmdLog, fetchLog, localStorage, intervalCbs,
    $: (id) => doc.getElementById(id),
    clickTab: (name) => doc.querySelector(`.fc-tab[data-tab="${name}"]`).click(),
    pushSse(event, data) {
      // dispatch by invoking a new reader? simpler: expose SSE frame handler via internal handleSseEvent not exported;
      // use fetch mock for refresh path instead
    },
  }
}
