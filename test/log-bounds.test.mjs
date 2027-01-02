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

test('tailCoreLog formats timestamps to YYYY-MM-DD HH:MM:SS, strips slog wrapper, filters DNS/startup noise', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-log-fmt-'))
  t.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }) } catch {} })
  const file = path.join(dir, 'core.log')
  const lines = [
    'time="2027-01-02T14:20:07.753274900+08:00" level=info msg="Sniffer is closed"',
    'time="2027-01-02T14:20:07.754274900+08:00" level=info msg="Mixed(http+socks) proxy listening at: 127.0.0.1:18090"',
    'time="2027-01-02T14:20:07.755274900+08:00" level=info msg="Start initial compatible provider 良心云"',
    'time="2027-01-02T14:20:31.913263600+08:00" level=info msg="[UDP] mihomo --> 223.5.5.5:53 using DIRECT"',
    'time="2027-01-02T14:20:12.958548300+08:00" level=error msg="sg新加坡05 failed: context deadline exceeded"',
    'time="2027-01-02T14:20:12.959059400+08:00" level=warning msg="It is recommended to use HTTPS"',
    '2027-01-02T06:20:31.678Z [magpie-flclash] 供应商分流：raccoon → 节点A',
  ]
  fs.writeFileSync(file, lines.join('\n') + '\n')
  const host = Object.create(MagpieFlClashHost.prototype)
  host.core = { logPath: file }; host.dataDir = dir; host.logLines = []
  const out = host.tailCoreLog(20)
  assert.equal(out.length, 4, '3 noisy lines filtered out')
  const expectedStamp = (iso) => { const d = new Date(iso); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}` }
  assert.equal(out[0], `${expectedStamp('2027-01-02T14:20:07.754274900+08:00')}  Mixed(http+socks) proxy listening at: 127.0.0.1:18090`)
  assert.equal(out[1], `${expectedStamp('2027-01-02T14:20:12.958548300+08:00')}  [错误] sg新加坡05 failed: context deadline exceeded`)
  assert.ok(out[2].includes('It is recommended to use HTTPS') && out[2].startsWith(expectedStamp('2027-01-02T14:20:12.959059400+08:00')))
  assert.equal(out[3], `${expectedStamp('2027-01-02T06:20:31.678Z')}  供应商分流：raccoon → 节点A`)
  for (const l of out) {
    assert.ok(!l.includes('level=') && !l.includes('msg=') && !l.includes('T20') && !l.includes('.9') && !l.includes('[magpie-flclash]'), 'clean log format: ' + l)
  }
})
