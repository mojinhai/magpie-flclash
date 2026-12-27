// Auto-fetch the official mihomo core from MetaCubeX/mihomo GitHub releases when
// the repository does not bundle a binary for the running platform (e.g. a
// Windows user installing via `github:owner/repo`, where only bin/mihomo exists).
// The binary is cached in <dataDir>/core/<platform>-<arch>/ so plugin updates do
// not re-download it.
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import zlib from 'node:zlib'

export const CORE_VERSION = '1.19.33'

const ASSETS = {
  'win32-x64': { asset: `mihomo-windows-amd64-compatible-v${CORE_VERSION}.zip`, kind: 'zip', exe: 'mihomo.exe' },
  'win32-arm64': { asset: `mihomo-windows-arm64-v${CORE_VERSION}.zip`, kind: 'zip', exe: 'mihomo.exe' },
  'win32-ia32': { asset: `mihomo-windows-386-v${CORE_VERSION}.zip`, kind: 'zip', exe: 'mihomo.exe' },
  'darwin-arm64': { asset: `mihomo-darwin-arm64-v${CORE_VERSION}.gz`, kind: 'gz', exe: 'mihomo' },
  'darwin-x64': { asset: `mihomo-darwin-amd64-v${CORE_VERSION}.gz`, kind: 'gz', exe: 'mihomo' },
  'linux-x64': { asset: `mihomo-linux-amd64-compatible-v${CORE_VERSION}.gz`, kind: 'gz', exe: 'mihomo' },
  'linux-arm64': { asset: `mihomo-linux-arm64-v${CORE_VERSION}.gz`, kind: 'gz', exe: 'mihomo' },
  'android-arm64': { asset: `mihomo-android-arm64-v8-v${CORE_VERSION}.gz`, kind: 'gz', exe: 'mihomo' },
}

export function coreAssetFor(platform, arch) {
  return ASSETS[`${platform}-${arch}`] || null
}

/** Minimal zip reader: returns the bytes of the first entry matching `match`.
 *  Supports stored (0) and deflate (8) entries via central directory lookup. */
export function extractZipEntry(zip, match) {
  // End of central directory record signature 0x06054b50 (scan from tail).
  let eocd = -1
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65536); i -= 1) {
    if (zip.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('无效的 zip 文件（找不到目录结尾）')
  const count = zip.readUInt16LE(eocd + 10)
  let off = zip.readUInt32LE(eocd + 16)
  for (let n = 0; n < count; n += 1) {
    if (off + 46 > zip.length || zip.readUInt32LE(off) !== 0x02014b50) throw new Error('损坏的 zip 目录')
    const method = zip.readUInt16LE(off + 10)
    const compSize = zip.readUInt32LE(off + 20)
    const nameLen = zip.readUInt16LE(off + 28)
    const extraLen = zip.readUInt16LE(off + 30)
    const commentLen = zip.readUInt16LE(off + 32)
    const localOff = zip.readUInt32LE(off + 42)
    const name = zip.toString('utf8', off + 46, off + 46 + nameLen)
    if (match(name)) {
      if (zip.readUInt32LE(localOff) !== 0x04034b50) throw new Error('损坏的 zip 本地头')
      const lNameLen = zip.readUInt16LE(localOff + 26)
      const lExtraLen = zip.readUInt16LE(localOff + 28)
      const start = localOff + 30 + lNameLen + lExtraLen
      const data = zip.subarray(start, start + compSize)
      return method === 0 ? Buffer.from(data) : zlib.inflateRawSync(data)
    }
    off += 46 + nameLen + extraLen + commentLen
  }
  throw new Error('zip 中没有找到 mihomo 可执行文件')
}

export function looksLikeBinary(buf, platform) {
  if (!buf || buf.length < 5 * 1024 * 1024) return false
  if (platform === 'win32') return buf[0] === 0x4d && buf[1] === 0x5a // MZ
  if (platform === 'darwin') return isMachHeader(buf)
  // linux / android must be ELF — a bundled macOS Mach-O bin/mihomo is NOT runnable here
  if (platform === 'linux' || platform === 'android') return buf[0] === 0x7f && buf.toString('latin1', 1, 4) === 'ELF'
  return false
}

function isMachHeader(b) {
  const m = b.readUInt32BE(0)
  return m === 0xfeedfacf || m === 0xcffaedfe || m === 0xcafebabe || m === 0xbebafeca
}

/** Cheap header check for an on-disk candidate (reads only the first 4 bytes).
 *  Returns false only when the file has a recognizable *other*-OS executable
 *  header (e.g. bundled macOS Mach-O bin/mihomo on Android/Linux/Windows). */
export function headerMatchesPlatform(file, platform) {
  let fd = null
  try {
    fd = fs.openSync(file, 'r')
    const head = Buffer.alloc(4)
    if (fs.readSync(fd, head, 0, 4, 0) < 4) return true // tiny/unknown stub: keep legacy behaviour
    const isMach = isMachHeader(head)
    const isElf = head[0] === 0x7f && head.toString('latin1', 1, 4) === 'ELF'
    const isMz = head[0] === 0x4d && head[1] === 0x5a
    if (isMach && platform !== 'darwin') return false
    if (isElf && platform !== 'linux' && platform !== 'android') return false
    if (isMz && platform !== 'win32') return false
    return true
  } catch {
    return true
  } finally {
    if (fd !== null) { try { fs.closeSync(fd) } catch {} }
  }
}

async function makeExecutable(file) {
  try { await fsp.chmod(file, 0o755) } catch {}
}

/** Resolve a runnable mihomo for this machine. `pickLocal` is the bin/corePath
 *  lookup; when it finds nothing and no explicit corePath is set, download and
 *  cache the official release binary. */
export async function ensureCoreBinary({ platform, arch, rootDir, dataDir, corePath, log = () => {}, pickLocal, fetchImpl = globalThis.fetch }) {
  try {
    return await pickLocal({ platform, rootDir, corePath })
  } catch (localErr) {
    // Explicit corePath pointing at a non-existent file is a config error — surface it.
    if (corePath) throw localErr
    const spec = coreAssetFor(platform, arch)
    if (!spec) throw localErr
    const destDir = path.join(dataDir, 'core', `${platform}-${arch}`)
    const dest = path.join(destDir, spec.exe)
    try {
      await fsp.access(dest, fs.constants.X_OK)
      if (looksLikeBinary(await fsp.readFile(dest), platform)) return dest
    } catch {}

    if (typeof fetchImpl !== 'function') throw new Error(`未找到 ${platform} 核心，且当前运行时无 fetch 可下载：请设置 corePath`)
    const url = `https://github.com/MetaCubeX/mihomo/releases/download/v${CORE_VERSION}/${spec.asset}`
    log(`正在下载 mihomo v${CORE_VERSION} 核心（${platform}/${arch}）…`)
    const res = await fetchImpl(url, { redirect: 'follow', signal: AbortSignal.timeout(180000) })
    if (!res || !res.ok) {
      throw new Error(`下载 mihomo 核心失败（HTTP ${res ? res.status : '无响应'}）：${url}。可手动下载后设置 corePath。`)
    }
    const raw = Buffer.from(await res.arrayBuffer())
    let bin
    try {
      bin = spec.kind === 'gz'
        ? zlib.gunzipSync(raw)
        : extractZipEntry(raw, (name) => !name.endsWith('/') && /mihomo.*\.exe$/i.test(path.basename(name)))
    } catch (error) {
      throw new Error(`解压 mihomo 核心失败：${String(error?.message ?? error)}。可手动下载后设置 corePath。`)
    }
    if (!looksLikeBinary(bin, platform)) {
      throw new Error(`下载到的 mihomo 文件校验未通过（不是有效的可执行文件）。可手动下载后设置 corePath。`)
    }
    await fsp.mkdir(destDir, { recursive: true })
    const tmp = `${dest}.tmp-${process.pid}`
    await fsp.writeFile(tmp, bin)
    await makeExecutable(tmp)
    await fsp.rename(tmp, dest)
    await makeExecutable(dest)
    log(`mihomo 核心已就绪：${dest}（${(bin.length / 1048576).toFixed(1)} MB）`)
    return dest
  }
}
