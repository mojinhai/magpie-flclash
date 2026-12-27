import test from 'node:test'
import assert from 'node:assert/strict'
import { describeSpawnFailure } from '../lib/mihomo.js'

test('Android EACCES spawn failure returns root chcon guidance and binary path', () => {
  const msg = "EACCES: permission denied, posix_spawn '/data/data/com.magpie.android/files/magpie/data/plugins-local/magpie-flclash/bin/mihomo'"
  const out = describeSpawnFailure('/data/data/com.magpie.android/bin/mihomo', msg, 'android')
  assert.match(out, /chcon u:object_r:apk_data_file:s0/)
  assert.match(out, /execute_no_trans/)
})

test('POSIX EACCES outside Android suggests chmod 755', () => {
  const out = describeSpawnFailure('/tmp/mihomo', 'spawn /tmp/mihomo EACCES', 'darwin')
  assert.match(out, /chmod 755/)
  assert.doesNotMatch(out, /chcon/)
})

test('non-permission errors pass through unchanged', () => {
  assert.equal(describeSpawnFailure('/tmp/mihomo', 'ENOENT bad file', 'android'), 'ENOENT bad file')
})
