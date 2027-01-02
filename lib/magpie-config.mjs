// Magpie config dir resolution: MAGPIE_CONFIG_DIR -> $XDG_CONFIG_HOME/magpie -> ~/.config/magpie.
// On Android (HOME=files/home), portable Magpie keeps settings in files/magpie/data (no symlink
// for ~/.config/magpie) while bun-pack builds symlink ~/.config/magpie -> files/magpie/data.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const MAGPIE_MARKER_FILES = ['settings.json', 'gateway.json', 'providers.json', 'plugin-providers.json', 'plugins.json']

function hasMagpieFiles(dir, fsLike) {
  try {
    return MAGPIE_MARKER_FILES.some((name) => fsLike.existsSync(path.join(dir, name)))
  } catch {
    return false
  }
}

export function magpieConfigDir(env = process.env, platform = process.platform, fsLike = fs) {
  if (env.MAGPIE_CONFIG_DIR) return env.MAGPIE_CONFIG_DIR
  const xdg = env.XDG_CONFIG_HOME
  if (xdg) return path.join(xdg, 'magpie')
  const homeDir = env.HOME || os.homedir()
  const dirB = path.join(homeDir, '.config', 'magpie')
  if (platform !== 'android') return dirB

  const filesDir = path.dirname(homeDir) // .../files/home -> .../files
  const dirA = path.join(filesDir, 'magpie', 'data')

  // Symlink bridge (bun variant): B points straight at A.
  try {
    if (fsLike.lstatSync(dirB).isSymbolicLink()) return dirB
  } catch {}
  // Portable layout: Magpie's real files are in files/magpie/data.
  try {
    if (fsLike.statSync(dirA).isDirectory() && (hasMagpieFiles(dirA, fsLike) || !fsLike.existsSync(dirB))) {
      return dirA
    }
  } catch {}
  return dirB
}
