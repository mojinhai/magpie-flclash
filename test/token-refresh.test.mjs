import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

// Load the real helper functions out of page/app.js in a mock browser sandbox.
function loadHelpers(fetchImpl, initialToken) {
  const src = fs.readFileSync(new URL('../page/app.js', import.meta.url), 'utf8')
  const start = src.indexOf('function extractServiceToken(')
  const end = src.indexOf('  async function send(cmd, args)')
  assert.ok(start > 0 && end > start, 'helpers found in app.js')
  const snippet = src.slice(start, end)
  const context = {
    window: { __FC_TOKEN__: initialToken },
    fetch: fetchImpl,
    Date: { now: () => 123456 },
    String,
  }
  vm.createContext(context)
  vm.runInContext(`${snippet}\nthis.__send = sendCmdWithTokenRefresh; this.__extract = extractServiceToken;`, context)
  return context
}

test('extractServiceToken pulls hex token from served HTML', () => {
  const c = loadHelpers(async () => ({ status: 200 }), 'a')
  assert.equal(c.__extract('<script>window.__FC_TOKEN__ = "0123456789abcdef";</script>'), '0123456789abcdef')
})

test('stale page token on 403 auto-fetches fresh token and retries command once', async () => {
  const calls = []
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, opts })
    if (String(url).startsWith('api/cmd')) {
      const hdr = opts.headers['X-FC-Token']
      if (hdr === '0123456789abcdef') return { status: 200, json: async () => ({ ok: true, value: 'ok' }) }
      return { status: 403, json: async () => ({ ok: false, error: { message: '页面令牌失效' } }) }
    }
    return { status: 200, text: async () => '<script>window.__FC_TOKEN__ = "0123456789abcdef";</script>' }
  }
  const c = loadHelpers(fetchImpl, 'oldtoken999')
  const res = await c.__send('proxies.select', { group: 'g', name: 'n' })
  const body = await res.json()
  assert.equal(body.ok, true)
  assert.equal(c.window.__FC_TOKEN__, '0123456789abcdef')
  assert.equal(calls.length, 3) // old POST (403) -> GET fresh HTML -> new POST (200)
  assert.equal(JSON.parse(calls[2].opts.body).action, 'proxies.select')
})

test('successful first POST does not fetch HTML again', async () => {
  let posts = 0
  const fetchImpl = async (url) => {
    if (String(url).startsWith('api/cmd')) { posts += 1; return { status: 200 } }
    throw new Error('unexpected HTML fetch')
  }
  const c = loadHelpers(fetchImpl, 'tok')
  const res = await c.__send('status', {})
  assert.equal(res.status, 200)
  assert.equal(posts, 1)
})
