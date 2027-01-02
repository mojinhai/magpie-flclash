// Local HTTP service factory for the plugin UI. Lives outside index.mjs so only
// MagpieFlClashPlugin is exported from index.mjs (Magpie calls every export there).
import fs from 'node:fs'
import crypto from 'node:crypto'
import http from 'node:http'
import path from 'node:path'

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.png': 'image/png' }
const EMPTY_PROXIES = () => ({ running: false, groups: [] })
const EMPTY_ROUTES = () => ({ providers: [], routes: {} })
const EMPTY_PROFILES = () => ({ activeId: null, profiles: [] })

export function buildingState() {
  return {
    generatedAt: new Date().toISOString(),
    status: {
      running: false, ready: false, starting: true, coreVersion: null, mixedPort: null, controllerPort: null,
      mode: 'rule', autoStart: true, takeOverMagpie: false, magpieProxy: '', delayTestUrl: '', activeProfileId: null,
      activeProfileName: null, profilesCount: 0, uptimeMs: 0, up: 0, down: 0, upTotal: 0, downTotal: 0,
      lastError: null, platform: process.platform, dataDir: '', currentNode: null, logs: [], routeSummary: [],
    },
    profiles: EMPTY_PROFILES(), proxies: EMPTY_PROXIES(), providerRoutes: EMPTY_ROUTES(), last: null, error: '',
  }
}

/** Build only the slices requested by `part` (comma-separated, or 'all'), fetched in parallel. */
export async function partSnapshot(app, part = 'all') {
  const want = new Set(String(part || 'all').split(',').map((s) => s.trim()).filter(Boolean))
  const has = (...names) => want.has('all') || names.some((n) => want.has(n))
  const out = { generatedAt: new Date().toISOString() }
  const jobs = []
  const load = (fn, apply, fallback) => jobs.push(Promise.resolve().then(fn).then((v) => apply(v)).catch(() => apply(fallback)))
  if (has('overview', 'status', 'profiles', 'nodes', 'providers', 'logs')) load(() => app.status(has('logs')), (v) => { out.status = v }, {})
  if (has('profiles')) load(() => app.dispatch('profiles.list'), (v) => { out.profiles = v }, EMPTY_PROFILES())
  if (has('nodes', 'proxies', 'providers')) load(() => app.dispatch('proxies.list'), (v) => { out.proxies = v }, EMPTY_PROXIES())
  if (has('providers', 'providerRoutes')) load(() => app.dispatch('providerRoutes.list'), (v) => { out.providerRoutes = v }, EMPTY_ROUTES())
  await Promise.all(jobs)
  if (want.has('all')) { out.last = null; out.error = '' }
  return out
}

function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on('data', (chunk) => {
      size += chunk.length
      if (size > limit) { reject(new Error('request body too large')); try { req.destroy() } catch {} return }
      chunks.push(chunk)
    })
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

/** Create an isolated local HTTP service instance with token auth, CORS for sandboxed pages and SSE push. */
export function createLocalService({ getApp, isReady = () => true, pageDir, defaultPort = 3488, runCommand = null }) {
  const token = crypto.randomBytes(16).toString('hex')
  const sseClients = new Set()
  let lastApp = null
  let closedByUs = false
  let portValue = defaultPort

  const broadcast = (event, data) => {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    for (const res of [...sseClients]) { try { res.write(frame) } catch { sseClients.delete(res) } }
  }
  const sendJson = (res, status, value) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(res.fcCors || {}) })
    res.end(JSON.stringify(value))
  }
  const serveFile = (res, name) => {
    try {
      let body = fs.readFileSync(path.join(pageDir, name))
      if (name === 'ui.html') body = Buffer.from(body.toString('utf8').replace(/%%FC_TOKEN%%/g, token), 'utf8')
      res.writeHead(200, { 'Content-Type': MIME[path.extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-store', ...(res.fcCors || {}) })
      res.end(body)
    } catch { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('not found') }
  }

  const handler = async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const pathname = decodeURIComponent(url.pathname)
      const tail = pathname.split('/').filter(Boolean).pop() || ''
      if (req.headers.origin === 'null') res.fcCors = { 'Access-Control-Allow-Origin': 'null', Vary: 'Origin' }
      if (req.method === 'OPTIONS' && (tail === 'cmd' || pathname.endsWith('/api/events') || pathname.endsWith('/api/state'))) {
        res.writeHead(204, { ...(res.fcCors || {}), 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, X-FC-Token', 'Access-Control-Max-Age': '600', 'Cache-Control': 'no-store' })
        res.end()
        return
      }
      if (req.method === 'POST' && tail === 'cmd') {
        if (req.headers['x-fc-token'] !== token) return sendJson(res, 403, { ok: false, error: { code: 'magpie-flclash/error', message: '页面令牌失效，请刷新页面重试' } })
        let payload = {}
        try { payload = JSON.parse((await readBody(req)) || '{}') } catch { payload = {} }
        const action = String(payload.action || '')
        if (!action) return sendJson(res, 400, { ok: false, error: { message: '缺少 action' } })
        const args = payload.args && typeof payload.args === 'object' ? payload.args : {}
        let result
        try {
          const app = await getApp()
          lastApp = app
          result = runCommand ? await runCommand(action, args, app) : await app.handleRpc({ action, ...args })
        } catch (error) { result = { ok: false, error: { message: String(error?.message ?? error) } } }
        return sendJson(res, 200, result)
      }
      if (pathname.endsWith('/api/events')) {
        if (req.headers['x-fc-token'] !== token) return sendJson(res, 403, { ok: false, error: { message: '页面令牌失效' } })
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-store', Connection: 'keep-alive', ...(res.fcCors || {}) })
        res.write(': connected\n\n')
        sseClients.add(res)
        try { lastApp = await getApp() } catch {}
        req.on('close', () => sseClients.delete(res))
        return
      }
      if (pathname.endsWith('/api/state') || tail === 'state.js') {
        const app = isReady() ? await getApp() : null
        const state = app ? await partSnapshot(app, pathname.endsWith('/api/state') ? (url.searchParams.get('part') || 'all') : 'all') : buildingState()
        if (tail === 'state.js') {
          res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store', ...(res.fcCors || {}) })
          return res.end(`window.__MAGPIE_FLCLASH_STATE__ = ${JSON.stringify(state)};\n`)
        }
        return sendJson(res, 200, state)
      }
      if (tail === 'ping.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store', ...(res.fcCors || {}) })
        return res.end('window.__FC_SERVICE_UP=1;\n')
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { ok: false, error: { message: 'method not allowed' } })
      const assets = { 'ui.html': 'ui.html', 'app.js': 'app.js', 'keyed.js': 'keyed.js', 'style.css': 'style.css', 'icon.svg': 'icon.svg' }
      if (assets[tail]) return serveFile(res, assets[tail])
      if (tail === '' || tail === 'index.html' || !/\.[a-z0-9]+$/i.test(tail)) return serveFile(res, 'ui.html')
      return serveFile(res, tail)
    } catch (error) { try { sendJson(res, 500, { ok: false, error: { message: String(error?.message ?? error) } }) } catch {} }
  }

  const server = http.createServer((req, res) => { handler(req, res) })
  server.on('connection', (socket) => socket.setKeepAlive(true))
  const heartbeat = setInterval(() => {
    if (!sseClients.size) return
    for (const res of sseClients) { try { res.write(': ping\n\n') } catch {} }
    const s = lastApp?.core?.stats
    if (s && lastApp.core.running) broadcast('traffic', { up: s.up || 0, down: s.down || 0, upTotal: s.upTotal || 0, downTotal: s.downTotal || 0 })
  }, 1000)
  heartbeat.unref?.()
  server.on('close', () => { clearInterval(heartbeat); sseClients.clear() })
  server.on('error', (error) => {
    if (error?.code === 'EADDRINUSE' && !server.listening && !closedByUs) {
      const timer = setTimeout(() => {
        if (closedByUs || server.listening) return
        try { server.close(); server.listen(portValue, '127.0.0.1') } catch {}
      }, 1500)
      timer.unref?.()
    }
  })

  return {
    token, server, broadcast,
    sseCount: () => sseClients.size,
    get listening() { return server.listening },
    listen(port = defaultPort) {
      portValue = port
      try { server.listen(port, '127.0.0.1'); server.unref?.() } catch {}
      return server
    },
    async close() {
      closedByUs = true
      clearInterval(heartbeat)
      sseClients.clear()
      try { server.closeAllConnections?.() } catch {}
      if (server.listening) await new Promise((resolve) => { server.close(() => resolve()) })
    },
  }
}
