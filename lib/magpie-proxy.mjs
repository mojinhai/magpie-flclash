// Manage Magpie's own global proxy setting (proxy / pluginProxy / updateProxy)
// by surgically editing ~/.config/magpie/settings.json. Magpie reads that file
// on demand, so a change is effective without restarting the app (verified
// against the installed magpie CLI docs). Loopback addresses always go direct
// in Magpie, so our own 127.0.0.1 controller is never proxied.
import fs from 'node:fs'
import path from 'node:path'
import { magpieConfigDir } from './magpie-config.mjs'

function settingsPath() {
  return path.join(magpieConfigDir(), 'settings.json')
}

/** A loopback proxy URL is OUR takeover, never the user's real upstream proxy. */
export function isLoopbackProxy(url) {
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\]|0\.0\.0\.0)(:\d+)?\/?$/i.test(String(url || '').trim())
}

export function readSettings() {
  try {
    const raw = fs.readFileSync(settingsPath(), 'utf8').replace(/^\uFEFF/, '')
    const value = JSON.parse(raw)
    return value && typeof value === 'object' ? value : {}
  } catch {
    return {}
  }
}

function writeSettings(settings) {
  const target = settingsPath()
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const temp = `${target}.magpie-flclash.tmp`
  fs.writeFileSync(temp, JSON.stringify(settings, null, 2), 'utf8')
  fs.renameSync(temp, target)
}

/**
 * Point Magpie's global proxy at the local mihomo mixed-port. The previous
 * value is stored in `backup` (a plain object we persist in plugin state) the
 * first time we take over, so it can be restored verbatim later. A previous
 * value that is itself a loopback proxy is one of OUR dead takeovers (e.g. an
 * old mixed port) and must not be remembered as the user's proxy.
 */
export function activateProxy(proxyUrl, backup) {
  const settings = readSettings()
  if (!Object.prototype.hasOwnProperty.call(backup, 'saved')) {
    const current = typeof settings.proxy === 'string' ? settings.proxy : ''
    backup.saved = isLoopbackProxy(current) ? '' : current
    backup.takenAt = Date.now()
  }
  settings.proxy = proxyUrl
  writeSettings(settings)
  return { active: true, proxyUrl, saved: backup.saved }
}

export function restoreProxy(backup) {
  const settings = readSettings()
  const current = typeof settings.proxy === 'string' ? settings.proxy : ''
  const hasSaved = Boolean(backup) && Object.prototype.hasOwnProperty.call(backup, 'saved')
  const ours = isLoopbackProxy(current)
  // Nothing we took over and nothing to give back: leave the user's setting alone.
  if (!hasSaved && !ours) return { active: false, proxyUrl: current }
  let savedRaw = hasSaved ? String(backup.saved || '') : ''
  if (isLoopbackProxy(savedRaw)) savedRaw = ''
  // Do not clobber a non-loopback proxy the user changed by hand after we took over.
  if (ours || current === savedRaw) {
    settings.proxy = savedRaw
    writeSettings(settings)
  }
  if (hasSaved) {
    delete backup.saved
    delete backup.takenAt
  }
  return { active: false, proxyUrl: savedRaw }
}

export function currentProxy() {
  const value = readSettings().proxy
  return typeof value === 'string' ? value : ''
}
