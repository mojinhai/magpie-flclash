// Magpie plugin entry. IMPORTANT: Magpie calls EVERY exported function in this
// file as a plugin entry point, so export ONLY MagpieFlClashPlugin. Helpers live
// in lib/service.mjs and lib/app.mjs.
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { MagpieFlClashHost } from './lib/app.mjs'
import { magpieConfigDir } from './lib/magpie-config.mjs'
import { createLocalService } from './lib/service.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DIR = path.join(magpieConfigDir(), 'flclash-plugin')
const PAGE_DIR = path.join(HERE, 'page')
const DEFAULT_SERVICE_PORT = 3488

let host = null
let initPromise = null
let watchdog = null
let service = null

function pidAlive(pid) {
  if (!pid || !Number.isInteger(pid)) return false
  try { process.kill(pid, 0); return true } catch (error) { return error?.code === 'EPERM' }
}

function getHost(options = {}) {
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
  return { host, initPromise }
}

const READ_ONLY_ACTIONS = new Set(['status', 'logs', 'profiles.list', 'proxies.list', 'providerRoutes.list'])

function ensureService(options = {}) {
  if (service) return service
  const { host: app, initPromise: init } = getHost(options)
  service = createLocalService({
    pageDir: PAGE_DIR,
    defaultPort: DEFAULT_SERVICE_PORT,
    isReady: () => Boolean(app.loaded),
    getApp: async () => { await init.catch(() => {}); return app },
    runCommand: async (action, args, liveApp) => {
      try {
        if (action === 'proxies.testAll' || action === 'proxies.testAllLive') {
          const value = await liveApp.runBatchTest(args, (ev) => service.broadcast('test', ev))
          service.broadcast('changed', { action: 'proxies.list' })
          return { ok: true, value }
        }
        const r = await liveApp.handleRpc({ action, ...args })
        if (r?.ok) {
          if (action === 'proxies.test' && r.value?.name) {
            service.broadcast('test', { type: 'node', node: r.value.name, delays: { [r.value.name]: r.value.delay } })
          }
          if (!READ_ONLY_ACTIONS.has(action)) service.broadcast('changed', { action })
        }
        return r
      } catch (error) {
        return { ok: false, error: { code: 'magpie-flclash/error', message: String(error?.message ?? error) } }
      }
    },
  })
  // Bind port FIRST so page opens immediately while mihomo is still starting.
  service.listen(Number(options.port) || DEFAULT_SERVICE_PORT)
  service.initPromise = init
  return service
}

/** Lightweight in-process liveness tick: checks only recorded core PID and host
 *  flags (no app.status() log reads or /connections calls). Never overrides a
 *  manual user stop (userStopped). */
function startWatchdog() {
  if (watchdog) return
  watchdog = setInterval(async () => {
    try {
      if (host?.loaded && typeof host.rotateCoreLog === 'function') host.rotateCoreLog()
      if (!host || !host.loaded || host.starting || host.userStopped) return
      if (host.settings().autoStart === false || !host.state.activeProfileId) return
      const info = host.readCoreInfo()
      const pidOk = Boolean(info && pidAlive(info.pid))
      if (!host.core?.running && !pidOk) return
      if (!pidOk || !host.core?.running) await host.reload().catch(() => {})
    } catch {}
  }, 15000)
  if (typeof watchdog.unref === 'function') watchdog.unref()
}

/** Spawn the out-of-band watchdog (lib/watchdog.mjs) outside this host's Job
 *  Object so disabling/crashing the plugin restores Magpie's proxy settings. */
function startGuardianProcess(options = {}) {
  const script = path.join(HERE, 'lib', 'watchdog.mjs')
  const port = String(Number(options.port) || DEFAULT_SERVICE_PORT)
  const nodeArgs = process.versions.bun ? ['run', script, HERE, port] : [script, HERE, port]
  const quote = (s) => `"${String(s).replace(/"/g, '\\"')}"`
  const gLog = (m) => {
    try { fs.mkdirSync(DIR, { recursive: true }); fs.appendFileSync(path.join(DIR, 'guardian.log'), `${new Date().toISOString()} ${m}\n`) } catch {}
  }
  if (process.platform === 'win32') {
    const cmd = [process.execPath, ...nodeArgs].map(quote).join(' ')
    const logPath = path.join(DIR, 'guardian.log')
    const ps = `$si = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ShowWindow=[uint16]0}; $r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine='${cmd.replace(/'/g, "''")}'; ProcessStartupInformation=$si}; Add-Content -Path '${logPath.replace(/'/g, "''")}' -Value ("wmi rc=" + $r.ReturnValue + " pid=" + $r.ProcessId)`
    try {
      const encoded = Buffer.from(ps, 'utf16le').toString('base64')
      const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded], { stdio: 'ignore', windowsHide: true })
      child.on('error', (e) => gLog(`powershell error: ${e?.message ?? e}`))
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

export const MagpieFlClashPlugin = async (_input, options = {}) => {
  const svc = ensureService(options || {})
  await svc.initPromise
  try { startGuardianProcess(options || {}) } catch {}
  try { startWatchdog() } catch {}
  return {}
}
