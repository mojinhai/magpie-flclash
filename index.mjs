// Magpie plugin host for the FlClash-style page.
//
// The page is sandboxed and can only talk to us via magpie.options.set({cmd,cmdId}),
// which restarts this host. We dedupe commands by cmdId, persist all mutable
// state on disk, publish fresh state to page/state.js, and use a single shared
// core (core-info.json + PID liveness) so multiple Magpie host instances never
// spawn duplicate mihomo processes. mihomo is spawned detached on POSIX.
import fs from 'node:fs'
import crypto from 'node:crypto'
import http from 'node:http'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { MagpieFlClashHost } from './lib/app.mjs'
import { magpieConfigDir } from './lib/magpie-config.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BASE = magpieConfigDir()
const DIR = path.join(BASE, 'flclash-plugin')
const STATE_FILE = path.join(HERE, 'page', 'state.js')
const PAGE_DIR = path.join(HERE, 'page')
const DEFAULT_SERVICE_PORT = 3488
const serviceLast = { last: null, error: '', cmdId: null }
const LAST_CMD = path.join(DIR, 'plugin-last-cmd.json')
const CORE_INFO = path.join(DIR, 'core-info.json')
const WATCHDOG_LOCK = path.join(DIR, 'watchdog.lock')
const CMD_LOCK = path.join(DIR, 'command.lock')

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}
function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.tmp`
  fs.writeFileSync(temp, JSON.stringify(value, null, 2))
  fs.renameSync(temp, file)
}
function writeStateJs(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true })
  fs.writeFileSync(STATE_FILE, `window.__MAGPIE_FLCLASH_STATE__ = ${JSON.stringify(state)};\n`)
}

function pidAlive(pid) {
  if (!pid || !Number.isInteger(pid)) return false
  try { process.kill(pid, 0); return true } catch (error) { return error?.code === 'EPERM' }
}

function acquireCmdLock(cmdId) {
  fs.mkdirSync(DIR, { recursive: true })
  const write = () => {
    const fd = fs.openSync(CMD_LOCK, 'wx')
    fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, cmdId, at: Date.now() }))
    fs.closeSync(fd)
    return true
  }
  try { return write() }
  catch (error) {
    if (error?.code !== 'EEXIST') return false
    let info = {}
    try { info = JSON.parse(fs.readFileSync(CMD_LOCK, 'utf8')) } catch {}
    // Reclaim a lock whose owner process is gone or whose lock is very old.
    // Magpie restarts the host on every options.set, so a runner can be killed
    // mid-test; without this check a new command would be blocked for minutes.
    if ((info.pid && !pidAlive(info.pid)) || (info.at && Date.now() - info.at > 5 * 60 * 1000)) {
      try { fs.unlinkSync(CMD_LOCK) } catch {}
      try { return write() } catch { return false }
    }
    return false
  }
}
function releaseCmdLock() {
  try { fs.unlinkSync(CMD_LOCK) } catch {}
}

let host = null
let initPromise = null
let hostReady = false
let watchdog = null
let serviceServer = null
let servicePort = 0
let liveTestRunning = false

async function getHost(options) {
  if (!host) {
    host = new MagpieFlClashHost({
      mixedPort: Number(options.mixedPort) || 18090,
      controllerPort: Number(options.controllerPort) || 18091,
      autoStart: options.autoStart !== false,
      mode: options.mode || 'rule',
      delayTestUrl: options.delayTestUrl || 'https://www.gstatic.com/generate_204',
      corePath: typeof options.corePath === 'string' ? options.corePath : '',
    })
    initPromise = host.init().catch((error) => { host.lastError = String(error?.message ?? error) })
  }
  await initPromise
  hostReady = true
  return host
}

function buildingState() {
  return {
    generatedAt: new Date().toISOString(),
    status: {
      running: false, ready: false, starting: true, coreVersion: null, mixedPort: null, controllerPort: null,
      mode: 'rule', autoStart: true, takeOverMagpie: false, magpieProxy: '', delayTestUrl: '',
      activeProfileId: null, activeProfileName: null, profilesCount: 0, uptimeMs: 0, up: 0, down: 0, upTotal: 0, downTotal: 0,
      lastError: null, platform: process.platform, dataDir: '', currentNode: null, logs: [],
    },
    profiles: { activeId: null, profiles: [] },
    proxies: { running: false, groups: [] },
    providerRoutes: { providers: [], routes: {} },
    last: null,
    error: '',
  }
}

/** Build a full state snapshot (same shape run() publishes). */
async function snapshot(app, last, error, cmdId) {
  return {
    generatedAt: new Date().toISOString(),
    // Echo the command id so the page can match a completion marker to its own
    // request; stale markers from a previous test must never end a new wait.
    ...(cmdId ? { cmdId } : {}),
    status: await app.status().catch(() => ({})),
    profiles: await app.dispatch('profiles.list').catch(() => ({ activeId: null, profiles: [] })),
    proxies: await app.dispatch('proxies.list').catch(() => ({ running: false, groups: [] })),
    providerRoutes: await app.dispatch('providerRoutes.list').catch(() => ({ providers: [], routes: {} })),
    last: last ?? null,
    error: error ?? '',
  }
}

/**
 * Test nodes one by one and republish state after each one, so the page can
 * show delays lighting up progressively instead of one big jump at the end.
 */
async function liveTestAll(app, args, cmdId) {
  const groupName = args.group
  const px = await app.dispatch('proxies.list')
  const groups = px.groups || []
  const targets = groupName
    ? groups.filter((g) => g.name === groupName)
    : groups.filter((g) => g.name !== 'GLOBAL' && g.testable !== false)
  const unique = []
  for (const g of targets) for (const n of (g.nodes || [])) if (!unique.includes(n.name)) unique.push(n.name)
  const total = unique.length
  let done = 0
  let cursor = 0
  const worker = async () => {
    for (;;) {
      const i = cursor++
      if (i >= unique.length) return
      const name = unique[i]
      try { await app.core.testNode(name, 4000) } catch {}
      done++
      // testNode caches the delay, so the next snapshot reflects it.
      // On the final node, publish the completion marker here so a lagging
      // worker cannot leave state stuck at "42/42" with no testDone.
      const last = done >= total
        ? { testDone: { group: groupName || 'all', total } }
        : { testProgress: { group: groupName || 'all', done, total, node: name } }
      serviceLast.last = last
      serviceLast.error = ''
      serviceLast.cmdId = cmdId
      writeStateJs(await snapshot(app, last, '', cmdId))
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, Math.max(1, total)) }, () => worker()))
  return { tested: total }
}

async function run(options = {}) {
  const app = await getHost(options)
  let last = null
  let error = ''
  const cmd = options.cmd
  const cmdId = options.cmdId
  const isLive = cmd === 'proxies.testAllLive'

  if (isLive && cmdId) {
    // Only live tests need the cross-process lock. They publish a progress
    // snapshot after each node, so two hosts testing at once overwrite each
    // other's snapshots and the page appears to test forever. Ordinary commands
    // (node/profile switches) are idempotent and must NEVER be dropped just
    // because a test holds the lock — that made the UI feel locked up.
    const done = readJson(LAST_CMD, {})
    if (done.id === cmdId) {
      // Another host already handled this exact request. Stay silent: writing
      // a state here would erase the runner's testDone marker.
      return {}
    }
    const locked = acquireCmdLock(cmdId)
    // A concurrent host is already running this test. Do not touch state.js at
    // all; even a null `last` would wipe the runner's progress/completion.
    if (!locked) return {}
    try {
      // Re-check inside the lock: another host may have finished between our
      // earlier read and acquiring the lock.
      if (readJson(LAST_CMD, {}).id === cmdId) return {}
      const group = String(options.args?.group || 'all')
      const result = await liveTestAll(app, options.args || {}, cmdId)
      // One stable completion snapshot carrying this cmdId. The page only
      // accepts a testDone whose cmdId matches its own request, so a stale
      // marker can never end a new test, and a missed transient frame can no
      // longer leave the button spinning until the 180s deadline.
      last = { testDone: { group, total: result?.tested || 0 } }
    } catch (e) {
      error = String(e?.message ?? e)
      last = {
        ok: false,
        error: { message: error },
        testDone: { group: 'all', total: 0, failed: true },
      }
    }
    // Mark done while still holding the lock so a concurrent host that acquires
    // it next sees this cmdId and skips execution.
    writeJson(LAST_CMD, { id: cmdId, at: Date.now() })
    releaseCmdLock()
  } else if (cmd && cmdId) {
    // Ordinary commands run directly. They are never gated by the test lock,
    // so switching nodes/profiles works even while a test is in progress.
    // They ARE deduped by cmdId: magpie restarts the host on every options.set
    // and hands it the same persisted options again, so without this gate a
    // 'core.stop' left in options would be replayed on every reload and kill
    // the core over and over (see docs/windows-portability.md).
    if (readJson(LAST_CMD, {}).id !== cmdId) {
      try {
        last = await app.handleRpc({ action: cmd, ...(options.args || {}) })
      } catch (e) {
        error = String(e?.message ?? e)
        last = { ok: false, error: { message: error } }
      }
      writeJson(LAST_CMD, { id: cmdId, at: Date.now() })
    }
  }

  const state = await snapshot(app, last, error, cmdId)
  writeStateJs(state)
  return state
}

/** Only one host in a process runs the watchdog; lock by PID file. */
function startWatchdog() {
  if (watchdog) return
  try {
    const info = readJson(WATCHDOG_LOCK, {})
    if (info.pid && pidAlive(info.pid) && info.pid !== process.pid) return
  } catch {}
  writeJson(WATCHDOG_LOCK, { pid: process.pid, at: Date.now() })
  watchdog = setInterval(async () => {
    try {
      const info = readJson(CORE_INFO, {})
      const app = await getHost({})
      const status = await app.status().catch(() => null)
      if (status?.autoStart !== false && !pidAlive(info.pid)) {
        await app.reload()
      }
    } catch {}
  }, 15000)
  if (typeof watchdog.unref === 'function') watchdog.unref()
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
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

/**
 * Local HTTP service that serves the real UI (page/ui.html) and its API.
 *
 * Magpie hosts plugin pages inside a sandboxed iframe (sandbox="allow-scripts",
 * CSP `sandbox allow-scripts`), which keeps an opaque origin even after the
 * frame navigates to this service: scripts load fine, but fetch()/XHR go out
 * with `Origin: null` and need a CORS preflight. So every response echoes
 * `Access-Control-Allow-Origin: null` (only for null origins) and OPTIONS
 * preflights are answered here. Because that would let any sandboxed frame on
 * the internet call us, commands additionally require a per-host random token
 * (X-FC-Token) that is baked into ui.html when it is served.
 */
function startService(options = {}) {
  if (serviceServer) return serviceServer
  const port = Number(options.port) || DEFAULT_SERVICE_PORT
  const serviceToken = crypto.randomBytes(16).toString('hex')

  const sendJson = (res, status, value) => {
    const body = JSON.stringify(value)
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(res.fcCors || {}) })
    res.end(body)
  }

  const serveFile = (res, name) => {
    const file = path.join(PAGE_DIR, name)
    try {
      let text = fs.readFileSync(file)
      // Per-host API token for the sandboxed page (ui.html placeholder).
      if (name === 'ui.html') text = Buffer.from(text.toString('utf8').replace(/%%FC_TOKEN%%/g, serviceToken), 'utf8')
      res.writeHead(200, { 'Content-Type': MIME[path.extname(name)] || 'application/octet-stream', 'Cache-Control': 'no-store', ...(res.fcCors || {}) })
      res.end(text)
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
      // Sandboxed plugin pages have an opaque origin: their fetch() shows up as
      // `Origin: null`. Allow only that (never mirror arbitrary origins).
      if (req.headers.origin === 'null') {
        res.fcCors = { 'Access-Control-Allow-Origin': 'null', Vary: 'Origin' }
      }
      if (req.method === 'OPTIONS' && tail === 'cmd') {
        res.writeHead(204, {
          ...(res.fcCors || {}),
          'Access-Control-Allow-Methods': 'POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, X-FC-Token',
          'Access-Control-Max-Age': '600',
          'Cache-Control': 'no-store',
        })
        res.end()
        return
      }

      if (req.method === 'POST' && tail === 'cmd') {
        if (req.headers['x-fc-token'] !== serviceToken) {
          sendJson(res, 403, { ok: false, error: { code: 'magpie-flclash/error', message: '页面令牌失效，请刷新页面重试' } })
          return
        }
        let payload = {}
        try { payload = JSON.parse((await readBody(req)) || '{}') } catch { payload = {} }
        const action = String(payload.action || '')
        if (!action) { sendJson(res, 400, { ok: false, error: { message: '缺少 action' } }); return }
        const args = payload.args && typeof payload.args === 'object' ? payload.args : {}
        let result
        try {
          const app = await getHost(options)
          if (action === 'proxies.testAllLive') {
            // Live test over HTTP: publish a state snapshot after every node so the
            // page's poll (state.js every 800ms) can show "测速中 done/total".
            if (!app.core?.running || !app.core.ready) {
              result = { ok: false, error: { code: 'magpie-flclash/error', message: '核心正在启动，请稍候' } }
            } else if (liveTestRunning) {
              result = { ok: false, error: { code: 'magpie-flclash/error', message: '正在测速中，请稍候' } }
            } else {
              liveTestRunning = true
              const cmdId = 'http-' + Date.now()
              const groupName = String(args.group || 'all')
              try {
                const out = await liveTestAll(app, args, cmdId)
                const doneLast = { testDone: { group: groupName, total: out?.tested || 0 } }
                serviceLast.last = doneLast
                serviceLast.error = ''
                serviceLast.cmdId = cmdId
                try { writeStateJs(await snapshot(app, doneLast, '', cmdId)) } catch {}
                result = { ok: true, value: { tested: out?.tested || 0 } }
              } catch (error) {
                const msg = String(error?.message ?? error)
                const errLast = { ok: false, error: { message: msg }, testDone: { group: 'all', total: 0, failed: true } }
                serviceLast.last = errLast
                serviceLast.error = msg
                serviceLast.cmdId = cmdId
                try { writeStateJs(await snapshot(app, errLast, msg, cmdId)) } catch {}
                result = { ok: false, error: { code: 'magpie-flclash/error', message: msg } }
              } finally {
                liveTestRunning = false
              }
            }
            sendJson(res, 200, result)
            return
          }
          result = await app.handleRpc({ action, ...args })
        } catch (error) {
          result = { ok: false, error: { message: String(error?.message ?? error) } }
        }
        serviceLast.last = result
        serviceLast.error = ''
        serviceLast.cmdId = typeof payload.cmdId === 'string' ? payload.cmdId : null
        // keep the old state.js on disk fresh too (other readers/tests)
        try { writeStateJs(await snapshot(await getHost(options), serviceLast.last, '', serviceLast.cmdId)) } catch {}
        sendJson(res, 200, result)
        return
      }

      if (pathname.endsWith('/api/state')) {
        if (!hostReady) { sendJson(res, 200, buildingState()); return }
        sendJson(res, 200, await snapshot(host, serviceLast.last, serviceLast.error, serviceLast.cmdId))
        return
      }

      if (tail === 'state.js') {
        const state = hostReady ? await snapshot(host, serviceLast.last, serviceLast.error, serviceLast.cmdId) : buildingState()
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store', ...(res.fcCors || {}) })
        res.end(`window.__MAGPIE_FLCLASH_STATE__ = ${JSON.stringify(state)};\n`)
        return
      }

      if (tail === 'ping.js') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store', ...(res.fcCors || {}) })
        res.end('window.__FC_SERVICE_UP=1;\n')
        return
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') { sendJson(res, 405, { ok: false, error: { message: 'method not allowed' } }); return }

      const assets = {
        'ui.html': 'ui.html',
        'app.js': 'app.js',
        'style.css': 'style.css',
        'icon.svg': 'icon.svg',
      }
      // Anything that is not a known asset (or is ui.html itself) loads the UI.
      // Relative requests from the page (state.js / api/...) are handled above;
      // under magpie web's service proxy the path is prefixed, hence tail lookup.
      if (assets[tail]) { serveFile(res, assets[tail]); return }
      if (tail === '' || tail === 'index.html' || !/\.[a-z0-9]+$/i.test(tail)) { serveFile(res, 'ui.html'); return }
      serveFile(res, tail)
    } catch (error) {
      try { sendJson(res, 500, { ok: false, error: { message: String(error?.message ?? error) } }) } catch {}
    }
  }

  const server = http.createServer((req, res) => { handler(req, res) })
  server.on('error', (error) => {
    // Port held by a retiring host: retry for a while in the background.
    if (error?.code === 'EADDRINUSE') {
      serviceServer = null
      setTimeout(() => { try { startService(options) } catch {} }, 1500).unref?.()
    }
  })
  // 127.0.0.1 only: the service is for this machine's Magpie window (or magpie web's proxy).
  try {
    server.listen(port, '127.0.0.1')
    serviceServer = server
    servicePort = port
    if (typeof server.unref === 'function') server.unref?.()
  } catch (error) {
    serviceServer = null
  }
  return server
}

/**
 * Start the out-of-band watchdog (lib/watchdog.mjs). It must survive this
 * host's death: Magpie kills the host (and its Job Object children, mihomo
 * included) when the plugin is disabled or restarted. On Windows a WMI-created
 * process is parented to the WMI provider, outside our Job Object.
 */
function startGuardianProcess(options = {}) {
  const script = path.join(HERE, 'lib', 'watchdog.mjs')
  const port = String(Number(options.port) || DEFAULT_SERVICE_PORT)
  const nodeArgs = process.versions.bun ? ['run', script, HERE, port] : [script, HERE, port]
  const quote = (s) => `"${String(s).replace(/"/g, '\\"')}"`
  const gLog = (m) => { try { fs.appendFileSync(path.join(DIR, 'guardian.log'), `${new Date().toISOString()} ${m}\n`) } catch {} }
  if (process.platform === 'win32') {
    const cmd = [process.execPath, ...nodeArgs].map(quote).join(' ')
    const logPath = path.join(DIR, 'guardian.log')
    // Win32_ProcessStartup.ShowWindow = 0 (SW_HIDE): otherwise the WMI-created
    // console (bun) pops a black Windows Terminal window on the desktop.
    const ps = `$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ShowWindow=[uint16]0}; $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine='${cmd.replace(/'/g, "''")}'; ProcessStartupInformation=$si}; Add-Content -Path '${logPath.replace(/'/g, "''")}' -Value ("wmi rc=" + $r.ReturnValue + " pid=" + $r.ProcessId)`
    gLog(`spawn exec=${process.execPath} ps=${ps.slice(0, 160)}`)
    try {
      // -EncodedCommand avoids all Windows command-line quoting mangling of the
      // embedded quotes in the WMI CommandLine argument.
      const encoded = Buffer.from(ps, 'utf16le').toString('base64')
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], { stdio: 'ignore', windowsHide: true })
      child.on('error', (e) => gLog(`powershell error: ${e?.message ?? e}`))
      child.on('exit', (code) => gLog(`powershell exit ${code}`))
      child.unref()
    } catch (e) { gLog(`spawn threw: ${e?.message ?? e}`) }
    return
  }
  try {
    const child = spawn(process.execPath, nodeArgs, { detached: true, stdio: 'ignore' })
    child.on('error', (e) => gLog(`watchdog error: ${e?.message ?? e}`))
    child.unref()
  } catch (e) { gLog(`spawn threw: ${e?.message ?? e}`) }
}

/** Magpie calls every exported function as a plugin. Export exactly one. */
export const MagpieFlClashPlugin = async (_input, options = {}) => {
  // Bind the local service FIRST, before the (slow, 5–10s) core start: when
  // Magpie restarts and the page opens immediately, boot.js navigates to
  // 127.0.0.1:3488 and must not hit "connection refused" while mihomo spawns.
  try { startService(options || {}) } catch {}
  try { await run(options || {}) } catch (error) {
    try { writeStateJs({ generatedAt: new Date().toISOString(), error: String(error?.message ?? error) }) } catch {}
  }
  try { startGuardianProcess(options || {}) } catch {}
  try { startWatchdog() } catch {}
  return {}
}
