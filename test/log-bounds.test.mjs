import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MagpieFlClashHost } from '../lib/app.mjs'

test('tailCoreLog seeks and reads at most 32KB on a 10MB log file and returns exact final lines', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-log-bounds-'))
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} })
  const file = path.join(dir, 'core.log')
  const rows = []
  for (let i = 0; i < 160000; i++) rows.push(`${new Date().toISOString()} [TCP] 第${i}行 中文日志内容填充填充填充填充`)
  rows.push('FINAL_MARKER_LINE')
  fs.writeFileSync(file, rows.join('\n') + '\n', 'utf8')
  assert.ok(fs.statSync(file).size > 8 * 1024 * 1024, 'test file is multi-megabyte (>8MB)')

  const host = Object.create(MagpieFlClashHost.prototype)
  host.core = { logPath: file }
  host.dataDir = dir
  host.logLines = []

  let bytesRead = 0
  const origRead = fs.readSync
  fs.readSync = function (...args) { const n = origRead.apply(this, args); bytesRead += n; return n }
  let tail
  const t0 = process.hrtime.bigint()
  try { tail = host.tailCoreLog(80) } finally { fs.readSync = origRead }
  const ms = Number(process.hrtime.bigint() - t0) / 1e6

  assert.ok(bytesRead > 1000, 'readSync actually invoked')
  assert.ok(bytesRead <= 32 * 1024, `read at most 32KB via seek (got ${bytesRead} bytes)`)
  assert.equal(tail.length, 80)
  assert.equal(tail[79], 'FINAL_MARKER_LINE')
  assert.ok(tail.every((l) => !l.includes('\uFFFD')), 'no broken multibyte char at window start')
  assert.ok(ms < 100, `bounded seek read is fast (${ms.toFixed(2)}ms)`)
})

test('rotateCoreLog keeps 5MB ceiling, preserves newest lines and does not rotate small logs', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-log-rot-'))
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} })
  const file = path.join(dir, 'core.log')
  const host = Object.create(MagpieFlClashHost.prototype)
  host.core = { logPath: file }
  host.dataDir = dir
  host.logLines = []

  fs.writeFileSync(file, 'small\nentry\n')
  assert.equal(host.rotateCoreLog(), false, 'small log untouched')
  assert.ok(host.tailCoreLog(5).includes('entry'))

  const big = []
  for (let i = 0; i < 120000; i++) big.push(`line-${i} ` + 'x'.repeat(60))
  big.push('TAIL_AFTER_ROTATE')
  fs.writeFileSync(file, big.join('\n') + '\n', 'utf8')
  assert.ok(fs.statSync(file).size > 5 * 1024 * 1024, 'log exceeds 5MB before rotation')

  assert.equal(host.rotateCoreLog(), true, 'rotation triggered over 5MB')
  assert.ok(fs.statSync(file).size <= 5 * 1024 * 1024, 'rotated file <= 5MB')
  assert.ok(host.tailCoreLog(5).includes('TAIL_AFTER_ROTATE'), 'newest lines preserved after rotation')
  // appending after rotation still works
  fs.appendFileSync(file, 'APPENDED_AFTER\n')
  assert.equal(host.tailCoreLog(1)[0], 'APPENDED_AFTER')
})

test('providerRoutes.clear backend removes only plugin routes, keeps others and reloads once', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-clear-routes-'))
  const prevEnv = process.env.MAGPIE_CONFIG_DIR
  process.env.MAGPIE_CONFIG_DIR = dir
  t.after(() => { if (prevEnv === undefined) delete process.env.MAGPIE_CONFIG_DIR; else process.env.MAGPIE_CONFIG_DIR = prevEnv; try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} })

  fs.writeFileSync(path.join(dir, 'providers.json'), JSON.stringify({ providers: [
    { id: 'a', name: 'A', proxy: 'http://127.0.0.1:18100' },
    { id: 'b', name: 'B', proxy: 'http://user-own:8080' },
  ] }))
  const host = Object.create(MagpieFlClashHost.prototype)
  host.dataDir = dir
  host.statePath = path.join(dir, 'state.json')
  host.state = { version: 1, settings: {}, profiles: [], selection: {}, providerRoutes: { a: { node: 'HK1', port: 18100 } } }
  host.logLines = []
  host.core = { running: true, logPath: path.join(dir, 'core.log') }
  let reloads = 0
  host.reload = async () => { reloads++ }

  const out = await host.dispatch('providerRoutes.clear')
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'providers.json'), 'utf8'))
  assert.equal(saved.providers[0].proxy, undefined, 'plugin-owned provider proxy removed')
  assert.equal(saved.providers[1].proxy, 'http://user-own:8080', 'unrelated provider proxy untouched')
  assert.deepEqual(host.state.providerRoutes, {})
  assert.equal(reloads, 1, 'core reloads once after clearing')
  assert.ok(out.providers.every((p) => !p.route))
})
