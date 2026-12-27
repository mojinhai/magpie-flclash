// Where magpie keeps its config on this machine.
//
// One place, because three modules read it: index.mjs (plugin state dir),
// lib/app.mjs (data dir fallback) and lib/magpie-proxy.mjs (settings.json).
// The order is: MAGPIE_CONFIG_DIR if set, then $XDG_CONFIG_HOME/magpie,
// then the platform's Magpie config dir. On Android the host sets HOME to
// files/home. Magpie Android has two real layouts (see DataDirMigration.java
// and appdir.go):
//   - 完整版/轻量包（portable）: files/magpie/.portable beside files/magpie/magpie
//     puts settings.json & providers.json in files/magpie/data, and B
//     (~/.config/magpie) is deleted without a symlink. Our host inherits
//     HOME=files/home, so blindly using ~/.config/magpie would read an empty
//     dir that our own mkdirSync just created (no providers.json!).
//   - 内置 bun 版（targetSdk 34）: kernel runs from nativeLibraryDir, DataDirMigration
//     symlinks ~/.config/magpie -> files/magpie/data, so both paths work.
//   - Non-portable fallback: ~/.config/magpie.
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
