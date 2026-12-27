// Out-of-band watchdog for the FlClash proxy takeover.
//
// Why it exists: the plugin host (bun) is what starts mihomo and what edits
// Magpie's settings.json `proxy`. When the plugin is disabled, crashes, or is
// killed, the host dies without running cleanup — and Windows pipes the host's
// children into the same Job Object, so mihomo dies with it. Magpie's
// settings.json would then still say proxy=http://127.0.0.1:18090 (dead), and
// every Magpie model request would fail. This watchdog runs outside the host
// (WMI-created on Windows so it survives the Job Object) and:
//   - notices when the plugin is turned off (plugins.json entry off / gone),
//   - notices when the plugin's local service has not been reachable for a while,
//   - restores Magpie's proxy setting (the value we saved before taking over,
//     or empty), and stops the core we started.
//
// It uses only node builtins so it runs under bun or node alike.
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { magpieConfigDir } from './magpie-config.mjs'

const PLUGIN_DIR = path.resolve(process.argv[2] || path.join(import.meta.dirname, '..'))
const SERVICE_PORT = Number(process.argv[3]) || 3488
const CONFIG_DIR = magpieConfigDir()
const SETTINGS_PATH = path.join(CONFIG_DIR, 'settings.json')
const PLUGINS_PATH = path.join(CONFIG_DIR, 'plugins.json')
const DIR = path.join(CONFIG_DIR, 'flclash-plugin')
const BACKUP_PATH = path.join(DIR, 'proxy-backup.json')
const CORE_INFO_PATH = path.join(DIR, 'core-info.json')
const CORE_PID_PATH = path.join(DIR, 'core.pid')
const LOCK_PATH = path.join(DIR, 'watchdog-run.lock')

const INTERVAL_MS = 1000
const SERVICE_DOWN_GRACE_MS = 10000
const GIVE_UP_AFTER_MS = 180000

function norm(p) {
  return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

function isLoopbackProxy(url) {
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0)(:\d+)?\/?$/i.test(String(url || '').trim())
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) } catch { return fallback }
}

function writeJson(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const temp = `${file}.watchdog.tmp`
    fs.writeFileSync(temp, JSON.stringify(value, null, 2), 'utf8')
    fs.renameSync(temp, file)
  } catch {}
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try { process.kill(pid, 0); return true } catch (error) { return error?.code === 'EPERM' }
}

function acquireLock() {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.mkdirSync(DIR, { recursive: true })
      fs.writeFileSync(LOCK_PATH, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: 'wx' })
      return true
    } catch (error) {
      if (error?.code !== 'EEXIST') return false
      const info = readJson(LOCK_PATH, {})
      if (info.pid && info.pid !== process.pid && pidAlive(info.pid)) return false
      try { fs.unlinkSync(LOCK_PATH) } catch {}
    }
  }
  return false
}

function releaseLock() {
  try {
    const info = readJson(LOCK_PATH, {})
    if (info.pid === process.pid) fs.unlinkSync(LOCK_PATH)
  } catch {}
}

/** 'enabled' | 'disabled' | 'unknown' — what Magpie's plugins.json says about us. */
function pluginState() {
  try {
    const raw = fs.readFileSync(PLUGINS_PATH, 'utf8')
    const data = JSON.parse(raw)
    const list = Array.isArray(data.plugins) ? data.plugins : []
    const me = norm(PLUGIN_DIR)
    const entry = list.find((p) => p && typeof p.spec === 'string' && norm(p.spec) === me)
    if (!entry) return 'disabled'
    if (entry.off === true) return 'disabled'
    return 'enabled'
  } catch {
    return 'unknown'
  }
}

function restoreProxy() {
  const settings = readJson(SETTINGS_PATH, null)
  if (!settings || typeof settings !== 'object') return false
  const current = typeof settings.proxy === 'string' ? settings.proxy : ''
  if (!isLoopbackProxy(current)) return false
  const backup = readJson(BACKUP_PATH, {})
  const savedRaw = typeof backup.saved === 'string' ? backup.saved : ''
  const saved = isLoopbackProxy(savedRaw) ? '' : savedRaw
  settings.proxy = saved
  writeJson(SETTINGS_PATH, settings)
  if (backup && Object.prototype.hasOwnProperty.call(backup, 'saved')) {
    delete backup.saved
    delete backup.takenAt
    writeJson(BACKUP_PATH, backup)
  }
  return true
}

/** Remove per-provider proxy URLs we wrote into Magpie's providers.json (127.0.0.1:181xx listeners),
 *  so providers don't stay pointed at a dead port after the plugin is disabled. */
function cleanProviderProxies() {
  const file = path.join(CONFIG_DIR, 'providers.json')
  const data = readJson(file, null)
  if (!data || !Array.isArray(data.providers)) return
  const state = readJson(path.join(DIR, 'state.json'), {})
  const ports = new Set()
  if (state && state.providerRoutes && typeof state.providerRoutes === 'object') {
    for (const r of Object.values(state.providerRoutes)) {
      const p = Number(r && r.port)
      if (Number.isInteger(p)) ports.add(p)
    }
  }
  const ours = (url) => {
    const m = /^http:\/\/127\.0\.0\.1:(\d+)\/?$/i.exec(String(url || '').trim())
    if (!m) return false
    const p = Number(m[1])
    return ports.size ? ports.has(p) : (p >= 18100 && p < 18200)
  }
  let changed = false
  for (const p of data.providers) {
    if (p && typeof p === 'object' && typeof p.proxy === 'string' && ours(p.proxy)) {
      delete p.proxy
      changed = true
    }
  }
  if (changed) writeJson(file, data)
}

/** Kill the core this plugin started (only if it is still the recorded pid). */
function stopRecordedCore() {
  const info = readJson(CORE_INFO_PATH, {})
  const pid = Number(info.pid)
  if (pidAlive(pid)) {
    try { process.kill(pid) } catch {}
    try { process.kill(pid, 'SIGKILL') } catch {}
  }
  try { fs.writeFileSync(CORE_PID_PATH, '') } catch {}
  writeJson(CORE_INFO_PATH, {})
}

function probeService() {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port: SERVICE_PORT })
    let settled = false
    const done = (ok) => {
      if (settled) return
      settled = true
      try { socket.destroy() } catch {}
      resolve(ok)
    }
    socket.setTimeout(800, () => done(false))
    socket.once('connect', () => done(true))
    socket.once('error', () => done(false))
  })
}

// Hide our own console window if the host was created with one (bun:ffi;
// best effort — Win32_ProcessStartup.ShowWindow=0 already hides it at launch).
async function hideOwnConsole() {
  if (process.platform !== 'win32' || !process.versions.bun) return
  try {
    const { dlopen, FFIType } = await import('bun:ffi')
    const k32 = dlopen('kernel32.dll', { GetConsoleWindow: { args: [], returns: FFIType.ptr } })
    const u32 = dlopen('user32.dll', { ShowWindow: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.i32 } })
    const hwnd = k32.symbols.GetConsoleWindow()
    if (hwnd) u32.symbols.ShowWindow(hwnd, 0)
  } catch {}
}

async function main() {
  if (!acquireLock()) return
  await hideOwnConsole()
  process.on('exit', releaseLock)
  let downSince = 0
  let lastCleanup = 0
  for (;;) {
    const state = pluginState()
    if (state === 'disabled') {
      // Plugin turned off (Magpie writes "off": true): restore Magpie now and stop the core.
      restoreProxy()
      cleanProviderProxies()
      stopRecordedCore()
      // One more sweep shortly after in case Magpie rewrote settings.json.
      await new Promise((r) => setTimeout(r, 400))
      restoreProxy()
      cleanProviderProxies()
      lastCleanup = Date.now()
      releaseLock()
      process.exit(0)
    }
    const up = await probeService()
    if (up) {
      downSince = 0
      await new Promise((r) => setTimeout(r, INTERVAL_MS))
      continue
    }
    if (!downSince) downSince = Date.now()
    const downFor = Date.now() - downSince
    if (downFor >= SERVICE_DOWN_GRACE_MS) {
      // Host gone without cleanup (killed / crashed) or stuck restarting:
      // make Magpie usable again. The plugin re-takes the proxy when it comes back.
      restoreProxy()
      cleanProviderProxies()
    }
    if (downFor >= GIVE_UP_AFTER_MS) {
      // Magpie itself is probably closed; nothing left to guard.
      releaseLock()
      process.exit(0)
    }
    await new Promise((r) => setTimeout(r, INTERVAL_MS))
  }
}

main().catch(() => { releaseLock(); process.exit(0) })
