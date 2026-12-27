// Where magpie keeps its config on this machine.
//
// One place, because three modules read it: index.mjs (plugin state dir),
// lib/app.mjs (data dir fallback) and lib/magpie-proxy.mjs (settings.json).
// The order is: MAGPIE_CONFIG_DIR if set, then $XDG_CONFIG_HOME/magpie,
// then ~/.config/magpie. On Android the host sets HOME to files/home, so
// ~/.config/magpie is files/home/.config/magpie there (same as desktop Linux).
import os from 'node:os'
import path from 'node:path'

export function magpieConfigDir(env = process.env) {
  if (env.MAGPIE_CONFIG_DIR) return env.MAGPIE_CONFIG_DIR
  const xdg = env.XDG_CONFIG_HOME
  if (xdg) return path.join(xdg, 'magpie')
  return path.join(os.homedir(), '.config', 'magpie')
}
