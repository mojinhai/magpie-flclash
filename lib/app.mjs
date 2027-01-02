// Magpie-hosted FlClash-style controller. Adapted from dsh-flclash host/app.js
// (GPL-3.0; see LICENSE / THIRD-PARTY-NOTICES.md shipped alongside).
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { load as parseYaml } from './js-yaml.mjs'
import { MihomoCore } from './mihomo.js'
import { activateProxy, restoreProxy, currentProxy } from './magpie-proxy.mjs'
import { magpieConfigDir } from './magpie-config.mjs'

const PACKAGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BUILTIN_PROVIDER_NAMES = {
  workbuddy: 'WorkBuddy',
  'workbuddy-ai': 'WorkBuddy AI',
  'trae-cn': 'Trae CN',
  loomy: 'Loomy（讯飞）',
  raccoon: '商汤小浣熊',
  kiro: 'Kiro',
  'qoder-cn': 'Qoder CN',
}

/** Pure mapping from providers.json entries to the provider rows shown on 分流 tab.
 *  Magpie pre-seeds hidden template entries (e.g. kiro, qoder-cn with hidden:true)
 *  that never appear on Magpie's 供应商 page — omit them unless the user already
 *  gave them a custom route. Display names come from providers.json name, else
 *  plugin-providers.json (e.g. id raccoon -> 商汤小浣熊), else built-in labels. */
export function buildProviderRoutesList(providersRaw, pluginNames = {}, routes = {}) {
  return (Array.isArray(providersRaw) ? providersRaw : [])
    .filter((p) => p && typeof p === 'object' && p.id)
    .filter((p) => p.hidden !== true || Boolean(routes[p.id]))
    .map((p) => {
      const id = String(p.id)
      const name = String(p.name || pluginNames[id] || BUILTIN_PROVIDER_NAMES[id] || id)
      return {
        id,
        name,
        off: p.off === true,
        hidden: p.hidden === true,
        proxy: typeof p.proxy === 'string' ? p.proxy : '',
        route: routes[id] || null,
      }
    })
}
const DEFAULT_SETTINGS = {
  autoStart: true,
  takeOverMagpie: true,
  mode: 'rule',
  delayTestUrl: 'https://www.gstatic.com/generate_204',
}
const PROFILE_NAME_LIMIT = 80

export class MagpieFlClashHost {
  constructor(options = {}) {
    this.config = options && typeof options === 'object' ? { ...options } : {}
    this.packageDir = PACKAGE_DIR
    const base = magpieConfigDir()
    this.dataDir = this.config.dataDir
      ? path.resolve(String(this.config.dataDir))
      : path.join(base, 'flclash-plugin')
    this.statePath = path.join(this.dataDir, 'state.json')
    this.proxyBackupPath = path.join(this.dataDir, 'proxy-backup.json')
    this.state = this.defaultState()
    this.proxyBackup = this.readProxyBackup()
    this.core = null
    this.ready = null
    this.disposed = false
    this.userStopped = false
    this.loaded = false
    this.starting = false
    this.lastError = null
    this.startedAt = 0
    this.proxyInfo = { mixedPort: null, controllerPort: null, version: null }
    this.reloadChain = Promise.resolve()
    this.logLines = []
  }

  defaultState() {
    return {
      version: 1,
      settings: { ...DEFAULT_SETTINGS, ...pickSettings(this.config) },
      activeProfileId: null,
      profiles: [],
      selection: {},
      providerRoutes: {},
    }
  }

  readProxyBackup() {
    try { return JSON.parse(fs.readFileSync(this.proxyBackupPath, 'utf8')) || {} } catch { return {} }
  }

  saveProxyBackup() {
    fs.mkdirSync(this.dataDir, { recursive: true })
    const temp = `${this.proxyBackupPath}.tmp`
    fs.writeFileSync(temp, JSON.stringify(this.proxyBackup, null, 2), 'utf8')
    fs.renameSync(temp, this.proxyBackupPath)
  }

  log(message) {
    const line = `[magpie-flclash] ${message}`
    try { console.log(line) } catch {}
    this.logLines.push(`${new Date().toISOString()} ${line}`)
    if (this.logLines.length > 200) this.logLines.splice(0, this.logLines.length - 200)
  }

  /** Durable plugin event (node switch, mode switch, route change…) appended to runtime/core.log
   *  so it shows up in the 日志 tab, mixed by time with mihomo's connection log lines. */
  event(message) {
    this.log(message)
    try {
      const file = this.core?.logPath || path.join(this.dataDir, 'runtime', 'core.log')
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.appendFileSync(file, `${new Date().toISOString()} [magpie-flclash] ${message}\n`)
      if (!this._lastLogRotateCheck || Date.now() - this._lastLogRotateCheck > 30000) {
        this._lastLogRotateCheck = Date.now()
        this.rotateCoreLog()
      }
    } catch {}
  }

  async init() {
    await this.loadState()
    this.loaded = true
    // One-time migration: import the existing DSH-flclash subscription so the
    // user doesn't have to copy any URL by hand.
    await this.maybeImportFromDsh()
    if (this.state.settings.autoStart && this.state.activeProfileId) {
      try { await this.ensureRunning() }
      catch (error) {
        this.lastError = errorText(error)
        this.log(`auto start failed: ${this.lastError}`)
      }
    }
  }

  async maybeImportFromDsh() {
    if (this.state.profiles.length > 0) return
    const dshStatePath = path.join(os.homedir(), '.dsh', 'flclash-plugin', 'state.json')
    let dsh
    try { dsh = JSON.parse(await fsp.readFile(dshStatePath, 'utf8')) } catch { return }
    if (!Array.isArray(dsh?.profiles) || dsh.profiles.length === 0) return
    const source = dsh.profiles.find((p) => p.id === dsh.activeProfileId) || dsh.profiles[0]
    if (!source?.url) return
    try {
      const text = await this.fetchSubscription(source.url)
      const parsed = this.parseProfile(text)
      const profile = {
        id: source.id || crypto.randomUUID(),
        name: source.name || 'Imported profile',
        type: 'url',
        url: source.url,
        createdAt: source.createdAt || Date.now(),
        updatedAt: Date.now(),
        proxyCount: parsed.proxyCount,
        groupCount: parsed.groupCount,
      }
      await fsp.writeFile(this.profilePath(profile), text, 'utf8')
      this.state.profiles.push(profile)
      this.state.activeProfileId = profile.id
      await this.saveState()
      this.log(`imported DSH profile "${profile.name}" (${profile.proxyCount} proxies)`)
    } catch (error) {
      this.log(`DSH profile import skipped: ${errorText(error)}`)
    }
  }

  async loadState() {
    await fsp.mkdir(this.dataDir, { recursive: true })
    await fsp.mkdir(path.join(this.dataDir, 'profiles'), { recursive: true })
    try {
      const raw = await fsp.readFile(this.statePath, 'utf8')
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
      if (parsed && typeof parsed === 'object') {
        this.state = {
          version: 1,
          settings: { ...DEFAULT_SETTINGS, ...(parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : {}) },
          activeProfileId: typeof parsed.activeProfileId === 'string' ? parsed.activeProfileId : null,
          profiles: Array.isArray(parsed.profiles) ? parsed.profiles.filter(isProfileRecord) : [],
          selection: parsed.selection && typeof parsed.selection === 'object' && !Array.isArray(parsed.selection) ? parsed.selection : {},
          providerRoutes: normalizeProviderRoutes(parsed.providerRoutes),
          secret: typeof parsed.secret === 'string' ? parsed.secret : undefined,
        }
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') this.log(`state read failed: ${errorText(error)}`)
    }
    const settings = this.state.settings
    if (!['rule', 'global', 'direct'].includes(settings.mode)) settings.mode = 'rule'
    if (!this.state.profiles.some((profile) => profile.id === this.state.activeProfileId)) {
      this.state.activeProfileId = null
    }
    this.secret = this.state.secret || crypto.randomBytes(18).toString('hex')
    this.state.secret = this.secret
    await this.saveState()
    this.coreInfoPath = path.join(this.dataDir, 'core-info.json')
    this.core = new MihomoCore({
      rootDir: this.packageDir,
      dataDir: this.dataDir,
      config: {
        ...this.config,
        delayTestUrl: settings.delayTestUrl,
      },
      secret: this.secret,
      onExit: () => this.handleCoreExit(),
      onLog: (line) => { if (/error|fatal|failed/i.test(line)) this.log(line) },
    })
  }

  async saveState() {
    await fsp.mkdir(this.dataDir, { recursive: true })
    const temp = `${this.statePath}.tmp`
    await fsp.writeFile(temp, JSON.stringify(this.state, null, 2), 'utf8')
    await fsp.rename(temp, this.statePath)
  }

  readCoreInfo() {
    try {
      const info = JSON.parse(fs.readFileSync(this.coreInfoPath, 'utf8'))
      if (info && Number.isInteger(info.pid) && Number.isInteger(info.mixedPort)) return info
    } catch {}
    return null
  }

  writeCoreInfo() {
    try {
      fs.writeFileSync(this.coreInfoPath, JSON.stringify({
        pid: this.core.child?.pid ?? null,
        mixedPort: this.core.mixedPort,
        controllerPort: this.core.controllerPort,
        secret: this.secret,
        startedAt: this.startedAt,
      }, null, 2))
    } catch (error) { this.log(`core-info write failed: ${errorText(error)}`) }
  }

  clearCoreInfo() {
    try { fs.writeFileSync(this.coreInfoPath, JSON.stringify({})) } catch {}
  }

  settings() { return { ...DEFAULT_SETTINGS, ...this.state.settings } }

  // ── Per-provider routing ────────────────────────────────────────────────
  // Each provider in Magpie's providers.json can carry its own `proxy` URL.
  // For every assigned provider we open a dedicated mihomo mixed listener on
  // 127.0.0.1:181xx whose `proxy` field pins one node, and point the
  // provider's proxy at it. Unassigned providers keep following the global
  // proxy (the plugin's main mixed port with rule mode).
  providersJsonPath() { return path.join(magpieConfigDir(), 'providers.json') }

  readMagpieProvidersFile() {
    try {
      const raw = fs.readFileSync(this.providersJsonPath(), 'utf8')
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
      return { ok: true, parsed, raw }
    } catch { return { ok: false, parsed: null, raw: '' } }
  }

  readMagpieProviders() {
    const r = this.readMagpieProvidersFile()
    return r.ok && Array.isArray(r.parsed?.providers) ? r.parsed.providers : []
  }

  buildRouteListeners() {
    const out = []
    const routes = this.state.providerRoutes || {}
    for (const [pid, r] of Object.entries(routes)) {
      if (!r || typeof r.node !== 'string' || !r.node) continue
      const port = Number(r.port)
      if (!Number.isInteger(port) || port < 1024 || port > 65535) continue
      out.push({ name: 'fc-prov-' + String(pid).replace(/[^a-zA-Z0-9_-]/g, '_'), type: 'mixed', port, listen: '127.0.0.1', proxy: r.node })
    }
    return out
  }

  readPluginProviderNames() {
    try {
      const raw = fs.readFileSync(path.join(magpieConfigDir(), 'plugin-providers.json'), 'utf8')
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
      const map = {}
      for (const item of Array.isArray(parsed) ? parsed : (parsed?.providers || [])) {
        if (item && item.id && typeof item.name === 'string' && item.name) map[String(item.id)] = item.name
      }
      return map
    } catch {
      return {}
    }
  }

  async clearAllProviderRoutes() {
    const routes = this.state.providerRoutes || {}
    if (!Object.keys(routes).length) return await this.listProviderRoutes()
    const raw = this.readMagpieProvidersFile()
    if (raw.ok && Array.isArray(raw.parsed?.providers)) {
      for (const p of raw.parsed.providers) {
        if (p && routes[String(p.id)]) delete p.proxy
      }
      const file = this.providersJsonPath()
      const temp = `${file}.fc-tmp`
      fs.writeFileSync(temp, JSON.stringify(raw.parsed, null, 2), 'utf8')
      fs.renameSync(temp, file)
    }
    this.state.providerRoutes = {}
    await this.saveState()
    this.event('全部供应商分流已恢复跟随全局')
    if (this.core?.running || this.starting) await this.reload()
    return await this.listProviderRoutes()
  }

  async listProviderRoutes() {
    const raw = this.readMagpieProvidersFile()
    const list = raw.ok && Array.isArray(raw.parsed?.providers) ? raw.parsed.providers : []
    const routes = this.state.providerRoutes || {}
    return { providers: buildProviderRoutesList(list, this.readPluginProviderNames(), routes), routes }
  }

  writeProviderProxy(id, url) {
    try {
      const r = this.readMagpieProvidersFile()
      if (!r.ok || !Array.isArray(r.parsed?.providers)) return false
      const p = r.parsed.providers.find((x) => x && String(x.id) === String(id))
      if (!p) return false
      if (typeof url === 'string' && url) p.proxy = url
      else delete p.proxy
      const file = this.providersJsonPath()
      const temp = `${file}.fc-tmp`
      fs.writeFileSync(temp, JSON.stringify(r.parsed, null, 2), 'utf8')
      fs.renameSync(temp, file)
      return true
    } catch (error) {
      this.event(`写 Magpie providers.json 失败：${errorText(error)}`)
      return false
    }
  }

  /** Re-apply our provider proxy URLs when Magpie rewrote providers.json (e.g. after
   *  editing providers / quota refresh). Best effort; called from status(). */
  ensureProviderProxies() {
    const routes = this.state.providerRoutes || {}
    if (!Object.keys(routes).length) return
    try {
      const r = this.readMagpieProvidersFile()
      if (!r.ok || !Array.isArray(r.parsed?.providers)) return
      let changed = false
      for (const [id, route] of Object.entries(routes)) {
        const p = r.parsed.providers.find((x) => x && String(x.id) === String(id))
        if (!p) continue
        const want = `http://127.0.0.1:${route.port}`
        if (p.proxy !== want) { p.proxy = want; changed = true }
      }
      if (changed) {
        const file = this.providersJsonPath()
        const temp = `${file}.fc-tmp`
        fs.writeFileSync(temp, JSON.stringify(r.parsed, null, 2), 'utf8')
        fs.renameSync(temp, file)
      }
    } catch {}
  }

  async allocateRoutePort(routes) {
    const used = new Set(Object.values(routes || {}).map((r) => Number(r && r.port)).filter((n) => Number.isInteger(n)))
    if (this.core?.mixedPort) used.add(Number(this.core.mixedPort))
    if (this.core?.controllerPort) used.add(Number(this.core.controllerPort))
    for (let port = 18100; port < 18200; port += 1) {
      if (used.has(port)) continue
      try { if (await this.core.portAvailable(port)) return port } catch {}
    }
    throw new Error('没有空闲的本地端口（18100-18199）')
  }

  async setProviderRoute(input = {}) {
    const id = String(input.provider || '')
    const node = typeof input.node === 'string' ? input.node.trim() : ''
    if (!id) throw new Error('缺少供应商 id')
    const target = this.readMagpieProviders().find((p) => p && String(p.id) === id)
    if (!target) throw new Error(`Magpie 里没有供应商 ${id}`)
    const routes = { ...(this.state.providerRoutes || {}) }
    const existing = routes[id] || null
    const label = target.name || id
    if (!node) {
      if (!existing) return await this.listProviderRoutes()
      this.writeProviderProxy(id, '')
      delete routes[id]
      this.state.providerRoutes = routes
      await this.saveState()
      this.event(`供应商分流取消：${label} 恢复跟随全局`)
      if (this.core?.running || this.starting) await this.reload()
      return await this.listProviderRoutes()
    }
    if (!this.core?.running || !this.core.ready) throw new Error('核心正在启动，请稍候')
    let names = new Set()
    try {
      const snap = await this.core.snapshotProxies()
      names = new Set((snap.groups || []).flatMap((g) => (g.nodes || []).map((n) => n.name)))
    } catch {}
    if (names.size && !names.has(node)) throw new Error('节点不存在：' + node)
    const hadSame = existing && existing.node === node && routes[id]
    let port = existing ? Number(existing.port) : 0
    if (!Number.isInteger(port) || port < 1024) port = await this.allocateRoutePort(routes)
    routes[id] = { node, port }
    this.state.providerRoutes = routes
    await this.saveState()
    const url = `http://127.0.0.1:${port}`
    this.writeProviderProxy(id, url)
    if (!hadSame) {
      this.event(`供应商分流：${label} → ${node}（${url}，核心将重启加载监听端口）`)
      await this.reload()
    }
    return await this.listProviderRoutes()
  }

  activeProfile() {
    return this.state.profiles.find((profile) => profile.id === this.state.activeProfileId) ?? null
  }

  profilePath(profile) { return path.join(this.dataDir, 'profiles', `${profile.id}.yaml`) }

  async readProfileText(profile = this.activeProfile()) {
    if (!profile) throw new Error('尚未选择配置')
    try { return await fsp.readFile(this.profilePath(profile), 'utf8') } catch (error) { throw new Error(`读取配置失败：${errorText(error)}`) }
  }

  async ensureRunning() {
    if (this.disposed) throw new Error('插件已卸载')
    this.userStopped = false
    if (this.starting) return await this.ready
    if (this.core?.running) {
      if (!this.core.ready) await this.core.waitForApi(30000)
      await this.syncMagpieProxy()
      return this.status()
    }
    // Attach to a core already started by another Magpie plugin host instance
    // instead of spawning a second mihomo on the next free port.
    const shared = this.readCoreInfo()
    if (shared && pidAlive(shared.pid)) {
      try {
        const info = await this.core.attach(shared.mixedPort, shared.controllerPort, shared.secret)
        this.proxyInfo = info
        this.startedAt = shared.startedAt || Date.now()
        await this.syncMagpieProxy()
        this.log(`attached to existing core pid=${shared.pid} mixed=${info.mixedPort}`)
        return this.status()
      } catch (error) {
        this.log(`attach failed: ${errorText(error)}`)
      }
    }
    // Several hosts can race to start a core (magpie restarts the host on
    // every options.set, and another host may still be starting one). The
    // lock makes only ONE host spawn mihomo; the others wait for it to show
    // up in core-info.json and attach to that same core.
    if (!this.acquireSpawnLock()) {
      for (let i = 0; i < 80; i += 1) {
        await delay(250)
        const s = this.readCoreInfo()
        if (s && pidAlive(s.pid)) {
          try {
            const info = await this.core.attach(s.mixedPort, s.controllerPort, s.secret)
            this.proxyInfo = info
            this.startedAt = s.startedAt || Date.now()
            await this.syncMagpieProxy()
            this.log(`attached to existing core pid=${s.pid} mixed=${info.mixedPort} (waited ${i * 250}ms)`)
            return this.status()
          } catch {}
        }
      }
      if (!this.acquireSpawnLock()) throw new Error('另一个实例正在启动核心，请稍后再试')
    }
    const profile = this.activeProfile()
    if (!profile) { this.releaseSpawnLock(); throw new Error('尚未导入配置，请先在"配置"中添加订阅或粘贴 YAML') }
    this.starting = true
    this.lastError = null
    this.ready = (async () => {
      try {
        const text = await this.readProfileText(profile)
        const parsed = this.parseProfile(text)
        const settings = this.settings()
        const info = await this.core.start(parsed.data, {
          mode: settings.mode,
          delayTestUrl: settings.delayTestUrl,
          listeners: this.buildRouteListeners(),
        })
        this.proxyInfo = info
        this.startedAt = Date.now()
        try { fs.writeFileSync(path.join(this.dataDir, 'core.pid'), String(this.core.child?.pid ?? '')) } catch {}
        this.writeCoreInfo()
        // Remember the user's manual node picks across core restarts: mihomo
        // does not persist them (store-selected cache.db never gets written),
        // so without this a restart falls back to the profile default (自动选择).
        await this.applySavedSelection()
        await this.syncMagpieProxy()
        this.log(`core running mixed=${info.mixedPort} controller=${info.controllerPort}`)
        return this.status()
      } catch (error) {
        this.lastError = errorText(error)
        this.log(`start failed: ${this.lastError}`)
        await this.stopCore({ keepError: true })
        throw error
      } finally {
        this.starting = false
        this.releaseSpawnLock()
      }
    })()
    return await this.ready
  }

  get spawnLockPath() { return path.join(this.dataDir, 'core-spawn.lock') }

  acquireSpawnLock() {
    try {
      const fd = fs.openSync(this.spawnLockPath, 'wx')
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }))
      fs.closeSync(fd)
      return true
    } catch (error) {
      if (error?.code !== 'EEXIST') return false
      try {
        const info = JSON.parse(fs.readFileSync(this.spawnLockPath, 'utf8'))
        if ((info.pid && !pidAlive(info.pid)) || (info.at && Date.now() - info.at > 60000)) {
          try { fs.unlinkSync(this.spawnLockPath) } catch {}
          const fd = fs.openSync(this.spawnLockPath, 'wx')
          fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }))
          fs.closeSync(fd)
          return true
        }
      } catch {}
      return false
    }
  }

  releaseSpawnLock() {
    try { fs.unlinkSync(this.spawnLockPath) } catch {}
  }

  async applySavedSelection() {
    const selection = this.state.selection
    if (!selection || typeof selection !== 'object') return
    for (const [group, name] of Object.entries(selection)) {
      if (typeof group !== 'string' || typeof name !== 'string' || !group || !name) continue
      try { await this.core.select(group, name) } catch {}
    }
  }

  async stopCore(options = {}) {
    // keepProxy: internal reload (apply new listeners / profile) must NOT touch
    // Magpie's proxy setting: Magpie restarts the plugin host whenever the proxy
    // setting changes ("the proxy moved … a new host takes over"), which would
    // kill us mid-reload and retrigger the whole core start.
    if (this.settings().takeOverMagpie && !options.keepProxy) {
      try { restoreProxy(this.proxyBackup); this.saveProxyBackup() } catch {}
    }
    // Kill whichever process owns the shared core (this host may have attached
    // to it rather than spawned it).
    const shared = this.readCoreInfo()
    if (shared && pidAlive(shared.pid)) {
      try { process.kill(shared.pid, 'SIGKILL') } catch {}
    }
    if (this.core?.child) {
      try { await this.core.stop() } catch (error) { this.log(`stop failed: ${errorText(error)}`) }
    } else if (this.core) {
      this.core.running = false
      this.core.ready = false
      this.core.child = null
      this.core._stopTraffic?.()
    }
    try { fs.writeFileSync(path.join(this.dataDir, 'core.pid'), '') } catch {}
    this.clearCoreInfo()
    this.proxyInfo = { mixedPort: null, controllerPort: null, version: null }
    this.startedAt = 0
    if (!options.keepError) this.lastError = null
  }

  async handleCoreExit() {
    const shared = this.readCoreInfo()
    if (shared && (!this.core?.child || shared.pid === this.core.child.pid)) {
      try { fs.writeFileSync(path.join(this.dataDir, 'core.pid'), '') } catch {}
      this.clearCoreInfo()
    }
    this.proxyInfo = { mixedPort: null, controllerPort: null, version: null }
    this.startedAt = 0
    try { restoreProxy(this.proxyBackup); this.saveProxyBackup() } catch {}
    if (!this.disposed) this.lastError = 'mihomo 核心已退出'
  }

  async syncMagpieProxy() {
    const settings = this.settings()
    const should = Boolean(this.core?.running && this.core.ready && settings.takeOverMagpie)
    if (!should) return
    try {
      const url = `http://127.0.0.1:${this.core.mixedPort}`
      const result = activateProxy(url, this.proxyBackup)
      this.saveProxyBackup()
      this.log(`Magpie proxy -> ${url} (saved previous: ${result.saved || '<empty>'})`)
    } catch (error) {
      this.lastError = `Magpie 代理设置失败：${errorText(error)}`
      this.log(this.lastError)
    }
  }

  async dispose() {
    this.disposed = true
    try { restoreProxy(this.proxyBackup); this.saveProxyBackup() } catch {}
    try { await this.core?.dispose() } catch {}
    if (this.loaded) { try { await this.saveState() } catch {} }
  }

  parseProfile(text) {
    let data
    try { data = parseYaml(text) } catch (error) { throw new Error(`YAML 解析失败：${errorText(error)}`) }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('配置必须是一个 YAML 对象')
    const proxies = Array.isArray(data.proxies) ? data.proxies : []
    const providers = data['proxy-providers'] && typeof data['proxy-providers'] === 'object' ? data['proxy-providers'] : null
    const groups = Array.isArray(data['proxy-groups']) ? data['proxy-groups'] : []
    if (proxies.length === 0 && !providers && groups.length === 0) throw new Error('配置中没有 proxies / proxy-providers / proxy-groups')
    const names = new Set()
    for (const proxy of proxies) {
      if (!proxy || typeof proxy !== 'object' || typeof proxy.name !== 'string' || !proxy.name.trim()) throw new Error('proxies 中存在缺少 name 的节点')
      if (names.has(proxy.name)) throw new Error(`节点名称重复：${proxy.name}`)
      names.add(proxy.name)
    }
    return { data, proxyCount: proxies.length, providerCount: providers ? Object.keys(providers).length : 0, groupCount: groups.length }
  }

  async fetchSubscription(url) {
    let parsed
    try { parsed = new URL(url) } catch { throw new Error('订阅链接格式不正确') }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('订阅链接必须是 http(s)')
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 30000)
    try {
      const response = await fetch(parsed, {
        signal: controller.signal,
        redirect: 'follow',
        headers: {
          // Airports sniff the User-Agent to pick a subscription format: some
          // answer an unknown UA with placeholder nodes ("当前 Clash 客户端不支持
          // 本机场协议") and only serve real nodes to a Clash-family UA.
          'user-agent': 'clash-verge/v1.7.7',
          'accept': 'text/yaml, application/yaml, text/plain, */*',
        },
      })
      if (!response.ok) throw new Error(`订阅下载失败：HTTP ${response.status}`)
      const text = await response.text()
      if (!text.trim()) throw new Error('订阅返回了空内容')
      if (/^\s*</.test(text)) throw new Error('订阅返回了 HTML 页面，请检查链接是否需要登录或已失效')
      return maybeDecodeBase64(text) ?? text
    } catch (error) {
      if (error?.name === 'AbortError') throw new Error('订阅下载超时（30 秒）')
      throw error
    } finally { clearTimeout(timer) }
  }

  async addProfile(input = {}) {
    const name = cleanName(input.name)
    const content = typeof input.content === 'string' ? input.content.trim() : ''
    const url = typeof input.url === 'string' ? input.url.trim() : ''
    if (!content && !url) throw new Error('请填写订阅链接或粘贴 YAML 配置')
    let text = content
    let type = 'file'
    let sourceUrl = null
    if (url) { text = await this.fetchSubscription(url); type = 'url'; sourceUrl = url }
    const parsed = this.parseProfile(text)
    const profile = {
      id: crypto.randomUUID(),
      name: name || (sourceUrl ? new URL(sourceUrl).hostname : `配置 ${this.state.profiles.length + 1}`),
      type, url: sourceUrl, createdAt: Date.now(), updatedAt: Date.now(),
      proxyCount: parsed.proxyCount, groupCount: parsed.groupCount,
    }
    await fsp.writeFile(this.profilePath(profile), text, 'utf8')
    this.state.profiles.push(profile)
    this.state.activeProfileId = profile.id
    await this.saveState()
    if (this.core?.running || this.starting) await this.reload()
    else if (this.settings().autoStart) this.ensureRunning().catch((error) => { this.lastError = errorText(error) })
    return { profile: publicProfile(profile), activeId: this.state.activeProfileId }
  }

  async updateProfile(input = {}) {
    const profile = this.state.profiles.find((item) => item.id === input.id)
    if (!profile) throw new Error('配置不存在')
    let text
    if (typeof input.content === 'string' && input.content.trim()) text = input.content.trim()
    else if (profile.type === 'url' && profile.url) text = await this.fetchSubscription(profile.url)
    else throw new Error('没有可更新的内容')
    const parsed = this.parseProfile(text)
    await fsp.writeFile(this.profilePath(profile), text, 'utf8')
    profile.updatedAt = Date.now()
    profile.proxyCount = parsed.proxyCount
    profile.groupCount = parsed.groupCount
    if (typeof input.name === 'string' && input.name.trim()) profile.name = cleanName(input.name)
    await this.saveState()
    if (profile.id === this.state.activeProfileId && this.core?.running) await this.reload()
    return { profile: publicProfile(profile) }
  }

  async deleteProfile(input = {}) {
    const index = this.state.profiles.findIndex((item) => item.id === input.id)
    if (index < 0) throw new Error('配置不存在')
    const [profile] = this.state.profiles.splice(index, 1)
    try { await fsp.unlink(this.profilePath(profile)) } catch {}
    if (this.state.activeProfileId === profile.id) { await this.stopCore(); this.state.activeProfileId = null }
    await this.saveState()
    return { activeId: this.state.activeProfileId }
  }

  async activateProfile(input = {}) {
    const profile = this.state.profiles.find((item) => item.id === input.id)
    if (!profile) throw new Error('配置不存在')
    this.state.activeProfileId = profile.id
    await this.saveState()
    if (this.core?.running) await this.reload()
    else if (this.settings().autoStart) this.ensureRunning().catch((error) => { this.lastError = errorText(error) })
    return { activeId: profile.id }
  }

  async reload() {
    this.event('重启核心…')
    if (this.starting && this.ready) { try { await this.ready } catch {} }
    const previous = this.reloadChain
    let release
    this.reloadChain = new Promise((resolve) => { release = resolve })
    await previous
    try {
      if (!this.core?.running && !this.starting) {
        if (this.settings().autoStart) await this.ensureRunning()
        return this.status()
      }
      await this.stopCore({ keepError: true, keepProxy: true })
      return await this.ensureRunning()
    } finally { release() }
  }

  async updateSettings(input = {}) {
    const before = { ...this.state.settings }
    const next = { ...this.state.settings }
    if (typeof input.autoStart === 'boolean') next.autoStart = input.autoStart
    if (typeof input.takeOverMagpie === 'boolean') next.takeOverMagpie = input.takeOverMagpie
    if (typeof input.mode === 'string' && ['rule', 'global', 'direct'].includes(input.mode)) next.mode = input.mode
    if (typeof input.delayTestUrl === 'string' && /^https?:\/\//.test(input.delayTestUrl)) next.delayTestUrl = input.delayTestUrl
    this.state.settings = next
    this.core.delayTestUrl = next.delayTestUrl
    await this.saveState()
    if (next.mode !== before.mode) this.event(`切换模式：${before.mode} → ${next.mode}`)
    if (next.takeOverMagpie !== before.takeOverMagpie) this.event(`接管 Magpie 全局代理：${next.takeOverMagpie ? '开启' : '关闭'}`)
    if (next.autoStart !== before.autoStart) this.event(`启动时自动连接：${next.autoStart ? '开启' : '关闭'}`)
    if (this.core.running) {
      // Always push the mode to the core: after attach, this.core.mode may be
      // stale, so comparing with it would silently skip the change.
      try { if (this.core.ready) await this.core.setMode(next.mode) } catch {}
      if (next.takeOverMagpie) await this.syncMagpieProxy()
      else { restoreProxy(this.proxyBackup); this.saveProxyBackup() }
    } else if (next.autoStart && this.state.activeProfileId) {
      this.ensureRunning().catch((error) => { this.lastError = errorText(error) })
    }
    return this.status()
  }

  /** Single-flight batch delay test: concurrent requests join the same run. */
  runBatchTest(input = {}, onEvent = () => {}) {
    if (this._batchPromise) return this._batchPromise
    this._batchPromise = (async () => {
      if (!this.core?.running || !this.core.ready) throw new Error('核心正在启动，请稍候')
      const timeout = Number(input.timeout) || 3500
      const group = typeof input.group === 'string' ? input.group : ''
      const result = await this.core.testBatch({ group, timeout }, onEvent)
      this.lastBatch = result
      return result
    })().finally(() => { this._batchPromise = null })
    return this._batchPromise
  }

  async status(includeLogs = true) {
    const now = Date.now()
    if (!this._lastProxyEnsure || now - this._lastProxyEnsure > 30000) {
      this._lastProxyEnsure = now
      this.ensureProviderProxies()
    }
    const settings = this.settings()
    const profile = this.activeProfile()
    const running = Boolean(this.core?.running)
    return {
      running,
      ready: Boolean(this.core?.ready),
      starting: Boolean(running ? !this.core?.ready : this.starting),
      coreVersion: this.proxyInfo.version,
      mixedPort: running ? this.core.mixedPort : null,
      controllerPort: running ? this.core.controllerPort : null,
      mode: this.core?.mode ?? settings.mode,
      autoStart: settings.autoStart,
      takeOverMagpie: settings.takeOverMagpie,
      magpieProxy: currentProxy(),
      delayTestUrl: settings.delayTestUrl,
      activeProfileId: this.state.activeProfileId,
      activeProfileName: profile?.name ?? null,
      profilesCount: this.state.profiles.length,
      uptimeMs: running && this.startedAt ? Date.now() - this.startedAt : 0,
      up: this.core?.stats.up ?? 0,
      down: this.core?.stats.down ?? 0,
      upTotal: this.core?.stats.upTotal ?? 0,
      downTotal: this.core?.stats.downTotal ?? 0,
      lastError: this.lastError,
      platform: process.platform,
      dataDir: this.dataDir,
      currentNode: running && this.core?.ready ? await this.core.currentNode().catch(() => null) : null,
      routeSummary: Object.entries(this.state.providerRoutes || {}).map(([id, r]) => ({ id, node: r.node, port: r.port })),
      ...(includeLogs ? { logs: this.tailCoreLog(80) } : {}),
    }
  }

  /**
   * Bounded tail read: seeks to at most `windowBytes` (≤32KB) from the end and
   * reads only that slice. Cost is constant regardless of how large core.log is.
   */
  readTailBytes(file, windowBytes = 32 * 1024) {
    const cap = Math.min(Math.max(1024, windowBytes), 32 * 1024)
    const st = fs.statSync(file)
    const size = Math.min(st.size, cap)
    if (!size) return { text: '', truncated: st.size > cap, size: st.size }
    const buf = Buffer.allocUnsafe(size)
    const fd = fs.openSync(file, 'r')
    try {
      const read = fs.readSync(fd, buf, 0, size, st.size - size)
      return { text: buf.subarray(0, read).toString('utf8'), truncated: st.size > size, size: st.size }
    } finally { fs.closeSync(fd) }
  }

  tailCoreLog(count = 30) {
    const n = Number(count) > 0 ? Number(count) : 30
    const file = this.core?.logPath || path.join(this.dataDir, 'runtime', 'core.log')
    try {
      const { text, truncated } = this.readTailBytes(file, 32 * 1024)
      const lines = text.split(/\r?\n/).filter(Boolean)
      // Drop the first line when seek started mid-line so no U+FFFD half-line leaks.
      if (truncated && lines.length) lines.shift()
      if (lines.length) return lines.slice(-n)
    } catch {}
    return this.core?.tail(n) ?? this.logLines.slice(-n)
  }

  /** Keep core.log below maxBytes (default 5MB): when over, keep the newest half
   *  plus a rotation marker, rewritten in place so external appenders keep working. */
  rotateCoreLog(maxBytes = 5 * 1024 * 1024) {
    const file = this.core?.logPath || path.join(this.dataDir, 'runtime', 'core.log')
    try {
      const st = fs.statSync(file)
      if (st.size <= maxBytes) return false
      const keep = Math.min(Math.floor(maxBytes / 2), 32 * 1024)
      let tail = ''
      try { tail = this.readTailBytes(file, keep).text } catch {}
      if (tail.length > keep - 200) tail = tail.slice(-(keep - 200))
      const body = `[log rotated ${new Date().toISOString()}]\n` + tail.replace(/^[^\n]*\n/, '')
      fs.writeFileSync(file, body, 'utf8')
      return true
    } catch { return false }
  }

  async dispatch(action, payload = {}) {
    switch (action) {
      case 'status': return await this.status()
      case 'profiles.list': return {
        activeId: this.state.activeProfileId,
        profiles: this.state.profiles.map((profile) => publicProfile(profile, this.state.activeProfileId)),
      }
      case 'profiles.read': {
        const profile = this.state.profiles.find((item) => item.id === payload.id)
        if (!profile) throw new Error('配置不存在')
        return { profile: publicProfile(profile, this.state.activeProfileId), content: await this.readProfileText(profile) }
      }
      case 'profiles.add': { const r = await this.addProfile(payload); this.event(`添加配置：${payload?.name || (payload?.url ? 'subscription' : 'YAML')}`); return r }
      case 'profiles.update': { const r = await this.updateProfile(payload); this.event(`更新配置：${payload?.id || ''}`); return r }
      case 'profiles.delete': { const r = await this.deleteProfile(payload); this.event(`删除配置：${payload?.id || ''}`); return r }
      case 'profiles.activate': { const r = await this.activateProfile(payload); this.event(`启用配置：${payload?.id || ''}`); return r }
      case 'core.start': this.userStopped = false; await this.ensureRunning(); return await this.status()
      case 'core.stop': this.userStopped = true; this.event('停止核心'); await this.stopCore(); return await this.status()
      case 'core.restart': await this.reload(); return await this.status()
      case 'settings.update': return await this.updateSettings(payload)
      case 'proxies.list': {
        if (!this.core?.running) return { running: false, groups: [], mode: this.settings().mode, delayTestUrl: this.settings().delayTestUrl }
        if (!this.core.ready) return { running: true, starting: true, groups: [], mode: this.settings().mode, delayTestUrl: this.settings().delayTestUrl }
        try { return { running: true, ...(await this.core.snapshotProxies()) } }
        catch (error) { return { running: true, groups: [], mode: this.settings().mode, delayTestUrl: this.settings().delayTestUrl, error: errorText(error) } }
      }
      case 'proxies.select': {
        if (!this.core?.running || !this.core.ready) throw new Error('核心正在启动，请稍候')
        if (!payload.group || !payload.name) throw new Error('缺少分组或节点')
        await this.core.select(String(payload.group), String(payload.name))
        const group = String(payload.group), name = String(payload.name)
        if ((this.state.selection || {})[group] !== name) {
          this.state.selection = { ...(this.state.selection || {}), [group]: name }
          await this.saveState()
        }
        this.event(`切换节点：[${String(payload.group)}] → ${String(payload.name)}`)
        return { running: true, group, name }
      }
      case 'providerRoutes.list': return await this.listProviderRoutes()
      case 'providerRoutes.set': return await this.setProviderRoute(payload)
      case 'providerRoutes.clear': return await this.clearAllProviderRoutes()
      case 'proxies.test': {
        if (!this.core?.running || !this.core.ready) throw new Error('核心正在启动，请稍候')
        const delay = await this.core.testNode(String(payload.name), Number(payload.timeout) || 5000)
        return { name: payload.name, delay }
      }
      case 'proxies.testAll':
      case 'proxies.testAllLive': {
        if (!this.core?.running || !this.core.ready) throw new Error('核心正在启动，请稍候')
        return { running: true, ...(await this.runBatchTest(payload)) }
      }
      case 'logs': return { logs: this.tailCoreLog(120) }
      default: throw new Error(`未知操作：${action}`)
    }
  }

  async handleRpc(payload) {
    try {
      if (!payload || typeof payload.action !== 'string') throw new Error('缺少 action')
      return { ok: true, value: await this.dispatch(payload.action, payload) }
    } catch (error) {
      return { ok: false, error: { code: 'magpie-flclash/error', message: errorText(error) } }
    }
  }
}

function pidAlive(pid) {
  if (!pid || !Number.isInteger(pid)) return false
  try { process.kill(pid, 0); return true } catch (error) { return error?.code === 'EPERM' }
}

/** Per-provider routing table: { [providerId]: { node: string, port: number } }. */
function normalizeProviderRoutes(value) {
  const out = {}
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out
  for (const [id, r] of Object.entries(value)) {
    if (!id || !r || typeof r !== 'object') continue
    const node = typeof r.node === 'string' ? r.node : ''
    const port = Number(r.port)
    if (!node) continue
    if (!Number.isInteger(port) || port < 1024 || port > 65535) continue
    out[String(id)] = { node, port }
  }
  return out
}

function pickSettings(config) {
  const out = {}
  if (typeof config.autoStart === 'boolean') out.autoStart = config.autoStart
  if (typeof config.takeOverMagpie === 'boolean') out.takeOverMagpie = config.takeOverMagpie
  if (typeof config.mode === 'string' && ['rule', 'global', 'direct'].includes(config.mode)) out.mode = config.mode
  if (typeof config.delayTestUrl === 'string' && /^https?:\/\//.test(config.delayTestUrl)) out.delayTestUrl = config.delayTestUrl
  return out
}
function isProfileRecord(value) { return Boolean(value && typeof value === 'object' && typeof value.id === 'string' && typeof value.name === 'string') }
function publicProfile(profile, activeId) {
  return { id: profile.id, name: profile.name, type: profile.type === 'url' ? 'url' : 'file', url: profile.url ?? null, createdAt: profile.createdAt ?? null, updatedAt: profile.updatedAt ?? null, proxyCount: profile.proxyCount ?? 0, groupCount: profile.groupCount ?? 0, active: profile.id === activeId }
}
function cleanName(value) { return typeof value !== 'string' ? '' : value.replace(/[\u0000-\u001f]/g, '').trim().slice(0, PROFILE_NAME_LIMIT) }
function errorText(error) { return String(error?.message ?? error ?? 'unknown error') }
function maybeDecodeBase64(text) {
  const trimmed = text.trim()
  if (!/^[A-Za-z0-9+/=\s]+$/.test(trimmed) || trimmed.length < 40) return undefined
  try {
    const decoded = Buffer.from(trimmed.replace(/\s+/g, ''), 'base64').toString('utf8')
    if (!decoded.includes(':') || !/(proxies|proxy-groups|proxy-providers)\s*:/.test(decoded)) return undefined
    return decoded
  } catch { return undefined }
}
