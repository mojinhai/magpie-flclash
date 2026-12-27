// magpieConfigDir: one answer to "where is magpie's config" for every platform.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import { magpieConfigDir } from '../lib/magpie-config.mjs'

test('MAGPIE_CONFIG_DIR wins', () => {
  assert.equal(magpieConfigDir({ MAGPIE_CONFIG_DIR: '/tmp/mc' , XDG_CONFIG_HOME: '/x' }), '/tmp/mc')
})

test('XDG_CONFIG_HOME is respected like on linux desktops', () => {
  assert.equal(magpieConfigDir({ XDG_CONFIG_HOME: '/x' }), path.join('/x', 'magpie'))
})

test('falls back to ~/.config/magpie (what Android files/home gives os.homedir)', () => {
  assert.equal(magpieConfigDir({}), path.join(os.homedir(), '.config', 'magpie'))
})

function fakeFs(entries = {}) {
  // entries: map of path -> 'dir' | 'symlink' | 'file'
  return {
    existsSync: (p) => Object.prototype.hasOwnProperty.call(entries, p) ||
      Object.keys(entries).some((k) => k.startsWith(p + path.sep)),
    lstatSync: (p) => {
      if (!Object.prototype.hasOwnProperty.call(entries, p)) throw new Error('ENOENT')
      return { isSymbolicLink: () => entries[p] === 'symlink' }
    },
    statSync: (p) => {
      if (!Object.prototype.hasOwnProperty.call(entries, p)) throw new Error('ENOENT')
      return { isDirectory: () => entries[p] === 'dir' }
    },
  }
}

const AH = path.join(path.sep, 'data', 'user', '0', 'com.magpie.android', 'files', 'home')
const AA = path.join(path.dirname(AH), 'magpie', 'data')

test('Android portable Magpie (完整版/轻量包) resolves to files/magpie/data instead of stray ~/.config/magpie', () => {
  const dirB = path.join(AH, '.config', 'magpie')
  // Even if our plugin previously created a stray B/settings.json, A wins when B is not a symlink.
  const f = fakeFs({ [AA]: 'dir', [path.join(AA, 'settings.json')]: 'file', [path.join(AA, 'providers.json')]: 'file', [dirB]: 'dir', [path.join(dirB, 'settings.json')]: 'file' })
  assert.equal(magpieConfigDir({ HOME: AH }, 'android', f), AA)
})

test('Android symlink-bridged layout (内置 bun 版) uses ~/.config/magpie symlink', () => {
  const dirB = path.join(AH, '.config', 'magpie')
  const f = fakeFs({ [AA]: 'dir', [dirB]: 'symlink' })
  assert.equal(magpieConfigDir({ HOME: AH }, 'android', f), dirB)
})

test('Android non-portable layout with no portable data dir falls back to ~/.config/magpie', () => {
  const dirB = path.join(AH, '.config', 'magpie')
  const f = fakeFs({ [dirB]: 'dir', [path.join(dirB, 'settings.json')]: 'file' })
  assert.equal(magpieConfigDir({ HOME: AH }, 'android', f), dirB)
})
