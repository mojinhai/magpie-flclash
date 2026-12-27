# Windows 适配笔记（fork 内）

上游 `mojinhai/magpie-flclash` 的起点是 macOS arm64，`bin/mihomo` 是 Mach-O arm64。
本 fork 把「Windows 这台机器上装完能跑」当作第一个要修的问题。

## 现状核实（2026-12-27，上游 e2244c3）

- `bin/mihomo` 是 `Mach-O 64-bit arm64 executable`（56.8 MB），Windows 无法执行。
- `lib/mihomo.js` 的 `resolveBinary()` 在 `win32` 只找 `bin/mihomo.exe`：仓库里没有这个文件。
- `corePath` 被 `lib/mihomo.js` 读取，但 `index.mjs:getHost()` 没把它传进 `MagpieFlClashHost`，
  所以 `magpie plugin options ... corePath=...` 根本到不了 `MihomoCore`。
- `lib/mihomo.js:217` 的 `const detached = process.platform !== 'win32'`。
  Windows 下子进程走普通 spawn，Magpie 每次 `options.set` 会重起 host，host 没了 core 也跟着没了。
- `lib/mihomo.js:327` 的 stop 在 win32 下有 `taskkill /pid <pid> /t /f` 的兜底。

## 设计（三条）

### A. 二进制定位：把「找核心」拔成一处

`resolveBinary()` 改成一个纯函数 `pickCoreBinary({platform, rootDir, corePath})` 决定候选，
`MihomoCore` 只管调它。候选顺序：

1. `config.corePath`（存在就用；不存在就报错，不再静默回落）
2. `bin/mihomo.exe`（Windows）
3. `bin/mihomo`、`bin/mihomo-darwin`（macOS）
4. `bin/mihomo-linux`（Linux）

### B. 让 corePath 真的能到 core

`index.mjs:getHost()` 把 `options.corePath` 透传给 `MagpieFlClashHost`，
`MagpieFlClashHost` 原样放进 `MihomoCore` 的 `config`。

### C. Windows 的 core 生命周期

1. spawn 时 win32 也要 `windowsHide: true`（已有）。
2. Windows 用 `detached: true` + `stdio: 'ignore'`（等价于 POSIX 的脱管），
   pid 写进 `core-info.json`，看门狗用 pid 存活判断。
3. `stop()` 在 win32 的兜底 `taskkill /t /f` 保留。

（待实现：代码 + 测试 + 真实 Windows mihomo.exe 验证。）
