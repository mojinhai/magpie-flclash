// js-yaml loader: resolves the npm dependency 'js-yaml' synchronously when
// installed (normal Magpie plugin install runs package manager), falling back to
// a cached UMD build on disk prefetched from CDN when node_modules is absent.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { magpieConfigDir } from './magpie-config.mjs'

const require = createRequire(import.meta.url)
const CDN_UMD = 'https://cdn.jsdelivr.net/npm/js-yaml@4.1.0/dist/js-yaml.min.js'
let cachedLoad = null
let prefetchPromise = null

function loadFromUmd(code) {
  const mod = { exports: {} }
  new Function('module', 'exports', code)(mod, mod.exports)
  return (mod.exports && mod.exports.load) || mod.load
}

function cacheFile() {
  return path.join(magpieConfigDir(), 'flclash-plugin', 'vendor', 'js-yaml.min.js')
}

export function loadYaml(text) {
  if (!cachedLoad) {
    try { cachedLoad = require('js-yaml').load }
    catch {
      const f = cacheFile()
      if (fs.existsSync(f)) cachedLoad = loadFromUmd(fs.readFileSync(f, 'utf8'))
      else throw new Error('js-yaml 依赖未安装（请安装插件依赖，或联网后稍候让解析器缓存完成）')
    }
  }
  return cachedLoad(text)
}

/** Warm the offline UMD cache only when node_modules/js-yaml is not resolvable. */
export function prefetchYamlFallback() {
  try { require.resolve('js-yaml'); return Promise.resolve() } catch {}
  if (prefetchPromise) return prefetchPromise
  prefetchPromise = (async () => {
    const dest = cacheFile()
    if (fs.existsSync(dest)) return
    const res = await fetch(CDN_UMD, { signal: AbortSignal.timeout(20000) })
    if (!res.ok) throw new Error('js-yaml CDN HTTP ' + res.status)
    const code = await res.text()
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest + '.tmp', code)
    fs.renameSync(dest + '.tmp', dest)
    if (!cachedLoad) cachedLoad = loadFromUmd(code)
  })().catch(() => { prefetchPromise = null })
  return prefetchPromise
}
