import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { coreAssetFor, extractZipEntry, ensureCoreBinary } from '../lib/core-download.mjs'

function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) {
    c ^= b
    for (let i = 0; i < 8; i += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return (c ^ 0xffffffff) >>> 0
}

function buildZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, raw, method] of entries) {
    const nameBuf = Buffer.from(name)
    const comp = method === 8 ? zlib.deflateRawSync(raw) : raw
    const crc = crc32(raw)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(comp.length, 18)
    local.writeUInt32LE(raw.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(method, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(comp.length, 20)
    central.writeUInt32LE(raw.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    locals.push(local, nameBuf, comp)
    centrals.push(Buffer.concat([central, nameBuf]))
    offset += local.length + nameBuf.length + comp.length
  }
  const cd = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(cd.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, cd, eocd])
}

const fakeExe = Buffer.concat([Buffer.from('MZ'), Buffer.alloc(6 * 1024 * 1024, 7)])

test('coreAssetFor maps platforms and architectures to official release assets', () => {
  assert.ok(coreAssetFor('win32', 'x64').asset.includes('windows-amd64-compatible'))
  assert.equal(coreAssetFor('win32', 'x64').kind, 'zip')
  assert.ok(coreAssetFor('darwin', 'arm64').asset.includes('darwin-arm64'))
  assert.ok(coreAssetFor('linux', 'x64').asset.includes('linux-amd64-compatible'))
  assert.ok(coreAssetFor('android', 'arm64').asset.includes('android-arm64-v8'))
  assert.equal(coreAssetFor('win32', 'mips'), null)
})

test('extractZipEntry reads both deflate and stored entries by matching filename', () => {
  const zip = buildZip([
    ['README.txt', Buffer.from('hello', 'utf8'), 0],
    ['mihomo-windows-amd64-compatible.exe', fakeExe, 8],
  ])
  const got = extractZipEntry(zip, (n) => n.endsWith('.exe'))
  assert.ok(got.equals(fakeExe))
})

test('ensureCoreBinary downloads, extracts and caches a missing platform core; explicit bad corePath still throws', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-core-dl-'))
  const zip = buildZip([['mihomo.exe', fakeExe, 8]])
  let calls = 0
  const fetchImpl = async () => { calls += 1; return { ok: true, arrayBuffer: async () => zip } }
  const opts = {
    platform: 'win32', arch: 'x64', rootDir: dataDir, dataDir, log: () => {}, fetchImpl,
    pickLocal: async () => { throw new Error('missing bin core') },
  }
  const p1 = await ensureCoreBinary(opts)
  assert.ok(fs.existsSync(p1) && p1.endsWith('mihomo.exe'))
  assert.equal(calls, 1)
  // second call uses the cached binary, not the network
  const p2 = await ensureCoreBinary(opts)
  assert.equal(p2, p1)
  assert.equal(calls, 1)

  await assert.rejects(
    ensureCoreBinary({ ...opts, corePath: path.join(dataDir, 'nope.exe'), pickLocal: async () => { throw new Error('配置的 mihomo 核心不存在') } }),
    /不存在/,
  )
})

test('ensureCoreBinary rejects non-binary payloads (e.g. HTML error pages)', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-core-bad-'))
  const badZip = buildZip([['mihomo.exe', Buffer.from('not an exe'), 8]])
  const fetchImpl = async () => ({ ok: true, arrayBuffer: async () => badZip })
  await assert.rejects(
    ensureCoreBinary({
      platform: 'win32', arch: 'x64', rootDir: dataDir, dataDir, fetchImpl,
      pickLocal: async () => { throw new Error('missing') },
    }),
    /校验未通过/,
  )
})
