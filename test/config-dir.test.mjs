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
