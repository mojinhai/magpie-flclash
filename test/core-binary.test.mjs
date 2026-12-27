// Behavior of pickCoreBinary: which file the plugin will try to run on each platform.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pickCoreBinary } from '../lib/mihomo.js'

function tempRoot({ files = [] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'magpie-flclash-test-'))
  fs.mkdirSync(path.join(root, 'bin'), { recursive: true })
  const ELF = Buffer.from([0x7f, 0x45, 0x4c, 0x46])
  const MZ = Buffer.from([0x4d, 0x5a, 0, 0])
  const MACHO = Buffer.from([0xcf, 0xfa, 0xed, 0xfe])
  for (const [name, body] of files) {
    let data = body
    if (body === 'ELF') data = ELF
    if (body === 'MZ') data = MZ
    if (body === 'MACHO') data = MACHO
    fs.writeFileSync(path.join(root, 'bin', name), data)
  }
  return root
}

test('android and linux skip a bundled macOS Mach-O bin/mihomo so auto-download can fetch the right ELF core', async () => {
  const androidRoot = tempRoot({ files: [['mihomo', 'MACHO']] })
  await assert.rejects(pickCoreBinary({ platform: 'android', rootDir: androidRoot }), /android/)

  const linuxRoot = tempRoot({ files: [['mihomo', 'MACHO'], ['mihomo-linux', 'ELF']] })
  const got = await pickCoreBinary({ platform: 'linux', rootDir: linuxRoot })
  assert.equal(path.basename(got), 'mihomo-linux')

  const androidWithElf = tempRoot({ files: [['mihomo', 'ELF']] })
  const elfGot = await pickCoreBinary({ platform: 'android', rootDir: androidWithElf })
  assert.equal(path.basename(elfGot), 'mihomo')
})

test('win32 skips an ELF binary named mihomo.exe and waits for download', async () => {
  const root = tempRoot({ files: [['mihomo.exe', 'ELF']] })
  await assert.rejects(pickCoreBinary({ platform: 'win32', rootDir: root }), /win32/)
})

test('win32 picks bin/mihomo.exe when present', async () => {
  const root = tempRoot({ files: [['mihomo.exe', 'x'], ['mihomo', 'x']] })
  const got = await pickCoreBinary({ platform: 'win32', rootDir: root })
  assert.equal(path.basename(got), 'mihomo.exe')
})

test('win32 does not pick the macOS/linux name and says what to do', async () => {
  const root = tempRoot({ files: [['mihomo', 'x']] })
  await assert.rejects(
    pickCoreBinary({ platform: 'win32', rootDir: root }),
    (error) => /win32/.test(error.message) && /corePath/.test(error.message),
  )
})

test('darwin picks bin/mihomo', async () => {
  const root = tempRoot({ files: [['mihomo', 'x']] })
  const got = await pickCoreBinary({ platform: 'darwin', rootDir: root })
  assert.equal(path.basename(got), 'mihomo')
})

test('corePath wins over the platform name and points at the given file', async () => {
  const root = tempRoot({ files: [['mihomo.exe', 'x']] })
  const custom = path.join(root, 'somewhere', 'core.exe')
  fs.mkdirSync(path.dirname(custom), { recursive: true })
  fs.writeFileSync(custom, 'x')
  const got = await pickCoreBinary({ platform: 'win32', rootDir: root, corePath: custom })
  assert.equal(got, custom)
})

test('a corePath that does not exist is an error, not a silent fallback', async () => {
  const root = tempRoot({ files: [['mihomo.exe', 'x']] })
  const missing = path.join(root, 'no-such-core.exe')
  await assert.rejects(
    pickCoreBinary({ platform: 'win32', rootDir: root, corePath: missing }),
    (error) => error.message.includes('不存在'),
  )
})

test('no core anywhere reports the platform', async () => {
  const root = tempRoot()
  await assert.rejects(
    pickCoreBinary({ platform: 'linux', rootDir: root }),
    (error) => error.message.includes('linux'),
  )
})

test('android picks bin/mihomo, and says android when missing', async () => {
  const root = tempRoot({ files: [['mihomo', 'x']] })
  const got = await pickCoreBinary({ platform: 'android', rootDir: root })
  assert.equal(path.basename(got), 'mihomo')

  const empty = tempRoot()
  await assert.rejects(
    pickCoreBinary({ platform: 'android', rootDir: empty }),
    (error) => error.message.includes('android'),
  )
})

test('a core file without the exec bit gets chmod 755 and is still picked', async () => {
  const root = tempRoot({ files: [['mihomo', 'x']] })
  const target = path.join(root, 'bin', 'mihomo')
  fs.chmodSync(target, 0o644)
  const got = await pickCoreBinary({ platform: 'android', rootDir: root })
  assert.equal(got, target)
})
