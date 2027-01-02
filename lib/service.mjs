// Local HTTP service factory for the plugin UI. Lives outside index.mjs so only
// MagpieFlClashPlugin is exported from index.mjs (Magpie calls every export there).
import fs from 'node:fs'
import crypto from 'node:crypto'
import http from 'node:http'
import path from 'node:path'

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
}

export function buildingState() {
  return {
    generatedAt: new Date().toISOString(),
    status: {
      running: false, ready: false, starting: true, coreVersion: null, mixedPort: null, controllerPort: null,
      mode: 'rule', autoStart: true, takeOverMagpie: false, magpieProxy: '', delayTestUrl: '',
      activeProfileId: null, activeProfileName: null, profilesCount: 0, uptimeMs: 0, up: 0, down: 0, upTotal: 0, downTotal: 0,
      lastError: null, platform: process.platform, dataDir: '', currentNode: null, logs: [], routeSummary: [],
    },
    profiles: { activeId: null, profiles: [] },
    proxies: { running: false, groups: [] },
    providerRoutes: { providers: [], routes: {} },
    last: null,
    error: '',
  }
}

/** Build only the slices requested by `part` (comma-separated names, or 'all').
 *  Slices are fetched in parallel (Promise.all), never one-after-another. */
export async function partSnapshot(app, part = 'all') {
  const want = new Set(String(part || 'all').split(',').map((s) => s.trim()).filter(Boolean))
  const has = (...names) => want.has('all') || names.some((n) => want.has(n))
  const out = { generatedAt: new Date().toISOString() }
  const jobs = []
  if (has('overview', 'status', 'profiles', 'nodes', 'providers', 'logs')) {
    jobs.push(Promise.resolve().then(() => app.status(has('logs'))).then((s) => { out.status = s }).catch(() => { out.status = {} }))
  }
  if (has('profiles')) {
    jobs.push(app.dispatch('profiles.list').then((v) => { out.profiles = v }).catch(() => { out.profiles = { activeId: null, profiles: [] } }))
  }
  if (has('nodes', 'proxies', 'providers')) {
    jobs.push(app.dispatch('proxies.list').then((v) => { out.proxies = v }).catch(() => { out.proxies = { running: false, groups: [] } }))
  }
  if (has('providers', 'providerRoutes')) {
    jobs.push(app.dispatch('providerRoutes.list').then((v) => { out.providerRoutes = v }).catch(() => { out.providerRoutes = { providers: [], routes: {} } }))
  }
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

/** Create an isolated local HTTP service instance. `getApp` returns (a promise
 *  for) the host app; `isReady()` says whether initial host state is available. */
export function createLocalService({ getApp, isReady = () => true, pageDir, defaultPort = 3488, extraRoutes = null, runCommand = null }) {
  const token = crypto.randomBytes(16).toString('hex')
  const sseClients = new Set()
  let lastApp = null
  const warmApp = async () => { try { lastApp = await getApp() } catch {} return lastApp }

  const broadcast = (event, data) => {
    const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
    for (const res of [...sseClients]) {
      try { res.write(frame) } catch { sseClients.delete(res) }
    }
  }

  const serveFile = (res, name) => {
    const file = path.join(pageDir, name)
    try {
      let body = fs.readFileSync(file)
      if (name === 'ui.html') body = Buffer.from(body.toString('utf8').replace(/%%FC_TOKEN%%/g, token), 'utf8')
      res.writeHead(200, { 'Content-Type': MIME[path.extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-store', ...(res.fcCors || {}) })
      res.end(body)
    } catch {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('not found')
    }
  }

  const handler = async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1')
      const pathname = decodeURIComponent(url.pathname)
      const tail = pathname.split('/').filter(Boolean).pop() || ''
      if (req.headers.origin === 'null') {
        res.fcCors = { 'Access-Control-Allow-Origin': 'null', Vary: 'Origin' }
      }
      if (req.method === 'OPTIONS' && (tail === 'cmd' || pathname.endsWith('/api/events'))) {
        res.writeHead(204, {
          ...(res.fcCors || {}),
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, X-FC-Token',
          'Access-Control-Max-Age': '600',
          'Cache-Control': 'no-store',
        })
        res.end()
        return
      }

      if (req.method === 'POST' && tail === 'cmd') {
        if (req.headers['x-fc-token'] !== token) {
          res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(res.fcCors || {}) })
          res.end(JSON.stringify({ ok: false, error: { code: 'magpie-flclash/error', message: '页面令牌失效，请刷新页面重试' } }))
          return
        }
        let payload = {}
        try { payload = JSON.parse((await readBody(req)) || '{}') } catch { payload = {} }
        const action = String(payload.action || '')
        if (!action) {
          res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8', ...(res.fcCors || {}) })
          res.end(JSON.stringify({ ok: false, error: { message: '缺少 action' } }))
          return
        }
        const args = payload.args && typeof payload.args === 'object' ? payload.args : {}
        let result
        try {
          const app = await getApp()
          lastApp = app
          result = runCommand ? await runCommand(action, args, app) : await app.handleRpc({ action, ...args })
        } catch (error) {
          result = { ok: false, error: { message: String(error?.message ?? error) } }
        }
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(res.fcCors || {}) })
        res.end(JSON.stringify(result))
        return
      }

      if (pathname.endsWith('/api/events')) {
        if (req.headers['x-fc-token'] !== token) {
          res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8', ...(res.fcCors || {}) })
          res.end(JSON.stringify({ ok: false, error: { message: '页面令牌失效' } }))
          return
        }
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-store',
          Connection: 'keep-alive',
          ...(res.fcCors || {}),
        })
        res.write(': connected\n\n')
        sseClients.add(res)
        warmApp()
        req.on('close', () => sseClients.delete(res))
        return
      }

      if (pathname.endsWith('/api/state')) {
        const app = isReady() ? await getApp() : null
        const state = app ? await partSnapshot(app, url.searchParams.get('part') || 'all') : buildingState()
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(res.fcCors || {}) })
        res.end(JSON.stringify(state))
        return
      }

      if (tail === 'state.js') {
        const app = isReady() ? await getApp() : null
        const state = app ? await partSnapshot(app, 'all') : buildingState()
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store', ...(res.fcCors || {}) })
        res.end(`window.__MAGPIE_FLCLASH_STATE__ = ${JSON.stringify(state)};\n`)
        return
      }

      if (tail === 'ping.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store', ...(res.fcCors || {}) })
        res.end('window.__FC_SERVICE_UP=1;\n')
        return
      }

      if (extraRoutes && await extraRoutes(req, res, { url, pathname, tail, sendJson: (status, value) => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(res.fcCors || {}) })
        res.end(JSON.stringify(value))
      } })) return

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, { 'Content-Type': 'application/json; charset=utf-8', ...(res.fcCors || {}) })
        res.end(JSON.stringify({ ok: false, error: { message: 'method not allowed' } }))
        return
      }

      const assets = { 'ui.html': 'ui.html', 'app.js': 'app.js', 'keyed.js': 'keyed.js', 'style.css': 'style.css', 'icon.svg': 'icon.svg' }
      if (assets[tail]) { serveFile(res, assets[tail]); return }
      if (tail === '' || tail === 'index.html' || !/\.[a-z0-9]+$/i.test(tail)) { serveFile(res, 'ui.html'); return }
      serveFile(res, tail)
    } catch (error) {
      try {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8', ...(res.fcCors || {}) })
        res.end(JSON.stringify({ ok: false, error: { message: String(error?.message ?? error) } }))
      } catch {}
    }
  }

  const server = http.createServer((req, res) => { handler(req, res) })
  server.on('connection', (socket) => socket.setKeepAlive(true))
  const heartbeat = setInterval(() => {
    if (!sseClients.size) return
    for (const res of sseClients) { try { res.write(': ping\n\n') } catch {} }
    // Live traffic push for connected pages (only when core running & someone listening).
    const s = lastApp?.core?.stats
    if (s && lastApp.core.running) {
      broadcast('traffic', { up: s.up || 0, down: s.down || 0, upTotal: s.upTotal || 0, downTotal: s.downTotal || 0 })
    }
  }, 1000)
  heartbeat.unref?.()

  let listening = false
  server.on('listening', () => { listening = true })
  server.on('close', () => { listening = false; clearInterval(heartbeat); sseClients.clear() })
  server.on('error', (error) => {
    if (error?.code === 'EADDRINUSE' && !server.listening && !closedByUs) {
      // A retiring host still owns the port: retry until it exits.
      const timer = setTimeout(() => {
        if (closedByUs || server.listening) return
        try { server.close(); server.listen(portValue, '127.0.0.1') } catch {}
      }, 1500)
      timer.unref?.()
    }
  })

  let closedByUs = false
  let portValue = defaultPort

  return {
    token,
    server,
    broadcast,
    sseCount: () => sseClients.size,
    get listening() { return server.listening },
    listen(port = defaultPort) {
      portValue = port
      try {
        server.listen(port, '127.0.0.1')
        server.unref?.()
      } catch {}
      return server
    },
    async close() {
      closedByUs = true
      clearInterval(heartbeat)
      sseClients.clear()
      try { server.closeAllConnections?.() } catch {}
      if (!server.listening) return
      await new Promise((resolve) => { server.close(() => resolve()) })
    },
  }
}
